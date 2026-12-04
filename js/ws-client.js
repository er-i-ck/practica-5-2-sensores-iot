/**
 * Cliente WebSocket (WSS) con keep-alive cada 25 s, filtrado por vehículo,
 * manejo de errores de autenticación (4401/4403/ERROR_AUTH), eventos DEMO/SOPORTE
 * y reconexión exponencial sin reenviar comandos acumulados.
 */

import { API_CONFIG, WS_CONFIG, formatLocalTime, maskTokenInText } from './config.js';

export const WS_STATUS = Object.freeze({
  DISCONNECTED: 'DESCONECTADO',
  CONNECTING: 'CONECTANDO',
  CONNECTED: 'CONECTADO',
  RECONNECTING: 'RECONECTANDO',
  AUTH_ERROR: 'ERROR_AUTH',
  ERROR: 'ERROR'
});

function noop() {}

export class WsClient {
  constructor({ callbacks = {} } = {}) {
    this.callbacks = {
      onStatusChange: callbacks.onStatusChange ?? noop,
      onEstadoActual: callbacks.onEstadoActual ?? noop,
      onNuevoMovimiento: callbacks.onNuevoMovimiento ?? noop,
      onPong: callbacks.onPong ?? noop,
      onDemoEvent: callbacks.onDemoEvent ?? noop,
      onSupportRevoked: callbacks.onSupportRevoked ?? noop,
      onAuthError: callbacks.onAuthError ?? noop,
      onUnexpectedClose: callbacks.onUnexpectedClose ?? noop,
      onLog: callbacks.onLog ?? noop
    };

    this.socket = null;
    this.vehicleId = null;
    this.token = null;
    this.status = WS_STATUS.DISCONNECTED;
    this.manualClose = false;
    this.reconnectAttempts = 0;
    this.pingTimer = null;
    this.reconnectTimer = null;
  }

  isConnected() {
    return (
      this.status === WS_STATUS.CONNECTED &&
      this.socket?.readyState === WebSocket.OPEN
    );
  }

  connect({ vehicleId, token }) {
    if (!vehicleId || !token) {
      this._setStatus(WS_STATUS.ERROR, 'Falta id_vehiculo o token para conectar WSS.');
      return;
    }

    this.disconnect({ reason: 'RECONEXION_MANUAL', silent: true });

    this.vehicleId = Number(vehicleId);
    this.token = String(token);
    this.manualClose = false;
    this.reconnectAttempts = 0;

    this._openSocket(false);
  }

  disconnect({ reason = 'CIERRE_MANUAL', silent = false } = {}) {
    this.manualClose = true;
    this._clearTimers();

    if (this.socket) {
      try {
        this.socket.onopen = null;
        this.socket.onmessage = null;
        this.socket.onerror = null;
        this.socket.onclose = null;
        if (
          this.socket.readyState === WebSocket.OPEN ||
          this.socket.readyState === WebSocket.CONNECTING
        ) {
          this.socket.close(1000, reason);
        }
      } catch {
        // Ignorar fallo si el socket ya cerró
      }
      this.socket = null;
    }

    this._setStatus(
      WS_STATUS.DISCONNECTED,
      silent ? null : `WSS desconectado (${reason})`
    );
  }

  _openSocket(isRetry) {
    this._clearTimers();
    const maskedUrl = `wss://api-vehiculo-erick.duckdns.org/ws/${this.vehicleId}?token=***`;
    const fullUrl = API_CONFIG.ENDPOINTS.WS_VEHICLE(this.vehicleId, this.token);

    this._setStatus(
      isRetry ? WS_STATUS.RECONNECTING : WS_STATUS.CONNECTING,
      `${isRetry ? 'Reintentando' : 'Conectando'} WSS (${maskedUrl})`
    );

    let ws;
    try {
      ws = new WebSocket(fullUrl);
    } catch (err) {
      const safeMsg = maskTokenInText(err?.message ?? err);
      this._setStatus(WS_STATUS.ERROR, `Error al instanciar WebSocket: ${safeMsg}`);
      return;
    }

    this.socket = ws;

    ws.onopen = () => {
      if (this.socket !== ws) {
        return;
      }
      this.reconnectAttempts = 0;
      this._setStatus(WS_STATUS.CONNECTED, `WSS conectado a unidad ${this.vehicleId}`);
      this._startPing();
    };

    ws.onmessage = (event) => {
      if (this.socket !== ws) {
        return;
      }
      this._handleMessage(event.data);
    };

    ws.onerror = () => {
      if (this.socket !== ws) {
        return;
      }
      this.callbacks.onLog('error', `Error de transporte WSS en unidad ${this.vehicleId}.`);
    };

    ws.onclose = (event) => {
      if (this.socket !== ws) {
        return;
      }
      this._clearTimers();
      this.socket = null;

      if (this.manualClose) {
        return;
      }

      if (WS_CONFIG.AUTH_CLOSE_CODES.includes(event.code)) {
        const msg = `WSS cerrado por autenticación (código ${event.code}).`;
        this._setStatus(WS_STATUS.AUTH_ERROR, msg);
        this.callbacks.onAuthError({ code: event.code, message: msg });
        return;
      }

      this.callbacks.onUnexpectedClose({
        code: event.code,
        reason: maskTokenInText(event.reason || 'Cierre inesperado')
      });

      this._scheduleReconnect(event.code);
    };
  }

  _handleMessage(rawData) {
    let msg;
    try {
      msg = JSON.parse(String(rawData));
    } catch {
      this.callbacks.onLog('warn', 'Mensaje WSS recibido no es JSON válido.');
      return;
    }

    const evento = String(msg?.evento ?? '').trim().toUpperCase();

    if (evento === 'ERROR_AUTH') {
      const code = Number(msg?.codigo ?? 401);
      const mensaje = String(msg?.mensaje ?? 'Error de autenticación WSS');
      this._setStatus(WS_STATUS.AUTH_ERROR, `ERROR_AUTH (${code}): ${mensaje}`);
      this.manualClose = true;
      this._clearTimers();
      this.callbacks.onAuthError({ code, message: mensaje });
      return;
    }

    if (msg?.id_vehiculo != null && Number(msg.id_vehiculo) !== Number(this.vehicleId)) {
      return;
    }

    const receivedAtLocal = formatLocalTime(new Date());

    if (evento === 'PONG') {
      this.callbacks.onPong({ idVehiculo: this.vehicleId, receivedAtLocal });
      return;
    }

    if (evento === 'ESTADO_ACTUAL') {
      this.callbacks.onEstadoActual({
        idVehiculo: Number(msg.id_vehiculo ?? this.vehicleId),
        estado: Array.isArray(msg.estado) ? msg.estado : [],
        receivedAtLocal
      });
      return;
    }

    if (evento === 'NUEVO_MOVIMIENTO') {
      this.callbacks.onNuevoMovimiento({
        idVehiculo: Number(msg.id_vehiculo ?? this.vehicleId),
        idComando: msg.id_comando != null ? Number(msg.id_comando) : null,
        codigoComando: msg.codigo_comando != null ? Number(msg.codigo_comando) : null,
        nombreComando: String(msg.nombre_comando ?? 'DESCONOCIDO'),
        origen: String(msg.origen ?? ''),
        receivedAtLocal,
        disclaimer:
          'Difusión del backend WSS (NO confirma ejecución física del microcontrolador)'
      });
      return;
    }

    if (evento === 'SOPORTE_REVOCADO') {
      this.callbacks.onSupportRevoked({
        idVehiculo: Number(msg.id_vehiculo ?? this.vehicleId),
        mensaje: String(msg.mensaje ?? 'El Modo Soporte fue revocado.'),
        cerradoPorRol: msg.cerrado_por_rol ? String(msg.cerrado_por_rol) : null,
        receivedAtLocal
      });
      return;
    }

    if (
      evento === 'INICIO_DEMO' ||
      evento === 'MOVIMIENTO_DEMO' ||
      evento === 'DEMO_CANCELADA' ||
      evento === 'FIN_DEMO'
    ) {
      this.callbacks.onDemoEvent({
        evento,
        idVehiculo: Number(msg.id_vehiculo ?? this.vehicleId),
        payload: msg,
        receivedAtLocal
      });
    }
  }

  _startPing() {
    this._clearPing();
    this.pingTimer = globalThis.setInterval(() => {
      if (this.socket && this.socket.readyState === WebSocket.OPEN) {
        try {
          this.socket.send('ping');
        } catch {
          // onclose manejará la reconexión
        }
      }
    }, WS_CONFIG.PING_INTERVAL_MS);
  }

  _scheduleReconnect(closeCode) {
    if (this.reconnectAttempts >= WS_CONFIG.MAX_RECONNECT_ATTEMPTS) {
      this._setStatus(
        WS_STATUS.ERROR,
        `WSS desconectado (${closeCode}). Límite de ${WS_CONFIG.MAX_RECONNECT_ATTEMPTS} reintentos alcanzado.`
      );
      return;
    }

    this.reconnectAttempts += 1;
    const delayMs = Math.min(
      WS_CONFIG.BASE_RECONNECT_DELAY_MS * 2 ** (this.reconnectAttempts - 1),
      WS_CONFIG.MAX_RECONNECT_DELAY_MS
    );

    this._setStatus(
      WS_STATUS.RECONNECTING,
      `WSS cerrado (${closeCode}). Reintento ${this.reconnectAttempts}/${WS_CONFIG.MAX_RECONNECT_ATTEMPTS} en ${delayMs} ms (sin reenviar comandos).`
    );

    this.reconnectTimer = globalThis.setTimeout(() => {
      if (!this.manualClose && this.token && this.vehicleId) {
        this._openSocket(true);
      }
    }, delayMs);
  }

  _clearPing() {
    if (this.pingTimer !== null) {
      globalThis.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  _clearTimers() {
    this._clearPing();
    if (this.reconnectTimer !== null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  _setStatus(status, logMessage) {
    this.status = status;
    const safeMsg = logMessage ? maskTokenInText(logMessage) : null;
    this.callbacks.onStatusChange({
      status,
      vehicleId: this.vehicleId,
      reconnectAttempts: this.reconnectAttempts,
      message: safeMsg
    });
    if (safeMsg) {
      const level =
        status === WS_STATUS.ERROR || status === WS_STATUS.AUTH_ERROR ? 'error' : 'info';
      this.callbacks.onLog(level, safeMsg);
    }
  }
}
