/**
 * Máquina de estados determinista y capa de seguridad para despacho de comandos IoT.
 * Módulo puro sin dependencia de DOM ni red; reutilizable en control-excavadora-iot
 * mediante `commandAdapter` inyectable ({ canSendRemote(), canAttemptStop(), sendCommand(codigo, meta) }).
 */

import {
  COMMAND_CODES,
  CONTINUOUS_COMMAND_CODES,
  DEFAULT_SENSOR_CONFIG,
  KNOWN_CATALOG
} from './config.js';

export const CONTROLLER_STATES = Object.freeze({
  DESARMADO: 'DESARMADO',
  LOCAL: 'LOCAL',
  ARMADO: 'ARMADO',
  ENVIANDO: 'ENVIANDO',
  ERROR: 'ERROR'
});

const CONTINUOUS_SET = new Set(CONTINUOUS_COMMAND_CODES);

function noop() {}

export class CommandController {
  constructor({ commandAdapter, config = {}, callbacks = {} } = {}) {
    if (!commandAdapter) {
      throw new Error('CommandController requiere un commandAdapter.');
    }

    this.commandAdapter = commandAdapter;
    this.config = {
      stabilityMs: DEFAULT_SENSOR_CONFIG.stabilityMs,
      cranePulseMs: DEFAULT_SENSOR_CONFIG.cranePulseMs,
      ...config
    };

    this.callbacks = {
      onStateChange: callbacks.onStateChange ?? noop,
      onCommandRequested: callbacks.onCommandRequested ?? noop,
      onHttpResult: callbacks.onHttpResult ?? noop,
      onLocalDispatch: callbacks.onLocalDispatch ?? noop,
      onSafetyEvent: callbacks.onSafetyEvent ?? noop,
      onLog: callbacks.onLog ?? noop
    };

    // Siempre inicia DESARMADO y en Modo Local por seguridad
    this.state = CONTROLLER_STATES.DESARMADO;
    this.modoLocal = true;
    this.running = false;
    this.holdEnabled = false;
    this.lastOrientationNeutral = false;
    this.epoch = 0;

    this.activeCommandCode = null;
    this.lastDispatchedGestureId = null;
    this.candidate = null;
    this.activeCranePulse = null;
    this.requireNeutralAfterAction = false;
    this.lastErrorMessage = null;
  }

  getSnapshot() {
    return {
      state: this.state,
      modoLocal: this.modoLocal,
      running: this.running,
      holdEnabled: this.holdEnabled,
      lastOrientationNeutral: this.lastOrientationNeutral,
      epoch: this.epoch,
      activeCommandCode: this.activeCommandCode,
      activeCranePulse: this.activeCranePulse ? { ...this.activeCranePulse } : null,
      requireNeutralAfterAction: this.requireNeutralAfterAction,
      lastErrorMessage: this.lastErrorMessage,
      config: { ...this.config }
    };
  }

  updateConfig(partial = {}) {
    if (typeof partial.stabilityMs === 'number' && partial.stabilityMs >= 50) {
      this.config.stabilityMs = partial.stabilityMs;
    }
    if (typeof partial.cranePulseMs === 'number' && partial.cranePulseMs >= 100) {
      this.config.cranePulseMs = partial.cranePulseMs;
    }
  }

  iniciar() {
    this.running = true;
    this.holdEnabled = false;
    this.lastErrorMessage = null;
    this._resetTrackingFilters();
    this.activeCranePulse = null;
    this.requireNeutralAfterAction = false;

    if (this.modoLocal) {
      this._setState(
        CONTROLLER_STATES.LOCAL,
        'Motor sensorial iniciado en Modo Local (mantén habilitación para simular comandos)'
      );
    } else {
      this._setState(
        CONTROLLER_STATES.DESARMADO,
        'Motor sensorial iniciado DESARMADO (mantén habilitación en posición neutral para armar)'
      );
    }
    return this.getSnapshot();
  }

  async detener(reason = 'SENSORES_DETENIDOS') {
    const hadMotion =
      !this.modoLocal &&
      (this.state === CONTROLLER_STATES.ARMADO ||
        this.state === CONTROLLER_STATES.ENVIANDO ||
        Boolean(this.activeCranePulse) ||
        (this.activeCommandCode !== null &&
          this.activeCommandCode !== COMMAND_CODES.PARAR &&
          CONTINUOUS_SET.has(this.activeCommandCode)));

    this.epoch += 1;
    this.running = false;
    this.holdEnabled = false;
    this.lastOrientationNeutral = false;
    this.activeCranePulse = null;
    this.requireNeutralAfterAction = false;
    this._resetTrackingFilters();
    this.activeCommandCode = null;
    this.lastDispatchedGestureId = null;

    this._setState(CONTROLLER_STATES.DESARMADO, `Detenido (${reason})`);

    if (hadMotion) {
      await this._attemptFailsafeStop(reason, this.epoch);
    }
    return this.getSnapshot();
  }

  async setModoLocal(enabled) {
    const nextLocal = Boolean(enabled);
    if (nextLocal === this.modoLocal) {
      return this.getSnapshot();
    }

    const hadRemoteActive =
      !this.modoLocal &&
      (this.state === CONTROLLER_STATES.ARMADO ||
        this.state === CONTROLLER_STATES.ENVIANDO ||
        Boolean(this.activeCranePulse) ||
        (this.activeCommandCode !== null &&
          this.activeCommandCode !== COMMAND_CODES.PARAR &&
          CONTINUOUS_SET.has(this.activeCommandCode)));

    this.epoch += 1;
    this.holdEnabled = false;
    this.activeCranePulse = null;
    this.requireNeutralAfterAction = false;
    this._resetTrackingFilters();
    this.activeCommandCode = null;
    this.lastDispatchedGestureId = null;
    this.modoLocal = nextLocal;

    if (hadRemoteActive) {
      await this._attemptFailsafeStop('CAMBIO_A_MODO_LOCAL', this.epoch);
    }

    if (this.modoLocal) {
      this._setState(
        this.running ? CONTROLLER_STATES.LOCAL : CONTROLLER_STATES.DESARMADO,
        'Modo Local activado (sin envío remoto)'
      );
    } else {
      this._setState(
        CONTROLLER_STATES.DESARMADO,
        'Modo Remoto seleccionado (permanece DESARMADO hasta mantener habilitación)'
      );
    }

    return this.getSnapshot();
  }

  /**
   * Control de habilitación mantenida (deadman switch).
   * Exige sensores activos y posición neutral antes de armar; al soltar desarma y solicita PARAR (5).
   */
  async setHoldEnabled(pressed, nowMs = 0) {
    const nextPressed = Boolean(pressed);
    if (nextPressed === this.holdEnabled) {
      return { ok: true, reasons: [] };
    }

    if (nextPressed) {
      const reasons = [];
      if (!this.running) {
        reasons.push('Sensores no activos');
      }
      if (!this.lastOrientationNeutral) {
        reasons.push('Coloca y calibra el dispositivo en posición neutral antes de armar');
      }

      if (!this.modoLocal) {
        const adapterCheck = this.commandAdapter.canSendRemote();
        if (!adapterCheck?.ok) {
          const checkReasons = Array.isArray(adapterCheck?.reasons)
            ? adapterCheck.reasons
            : ['Precondiciones de red/sesión/WSS incompletas'];
          reasons.push(...checkReasons);
        }
      }

      if (reasons.length > 0) {
        this.holdEnabled = false;
        if (!this.modoLocal) {
          this._setState(CONTROLLER_STATES.DESARMADO, `Armado bloqueado: ${reasons[0]}`);
        }
        this.callbacks.onSafetyEvent({
          type: 'ARM_BLOCKED',
          reasons
        });
        return { ok: false, reasons };
      }

      this.epoch += 1;
      this.holdEnabled = true;
      this.lastErrorMessage = null;
      this.requireNeutralAfterAction = false;
      this.activeCranePulse = null;
      this._resetTrackingFilters();
      this.activeCommandCode = null;
      this.lastDispatchedGestureId = null;

      if (this.modoLocal) {
        this._setState(
          CONTROLLER_STATES.LOCAL,
          'Habilitación mantenida activa en Modo Local'
        );
      } else {
        this._setState(
          CONTROLLER_STATES.ARMADO,
          'Envío remoto ARMADO (habilitación mantenida activa)'
        );
      }
      return { ok: true, reasons: [], atMs: nowMs };
    }

    // Al soltar: desarme inmediato + PARAR (5) si estaba armado o en movimiento
    const wasArmedOrMoving =
      this.state === CONTROLLER_STATES.ARMADO ||
      this.state === CONTROLLER_STATES.ENVIANDO ||
      Boolean(this.activeCranePulse) ||
      (this.activeCommandCode !== null &&
        this.activeCommandCode !== COMMAND_CODES.PARAR &&
        CONTINUOUS_SET.has(this.activeCommandCode));

    this.epoch += 1;
    const releaseEpoch = this.epoch;
    this.holdEnabled = false;
    this.activeCranePulse = null;
    this.requireNeutralAfterAction = false;
    this._resetTrackingFilters();

    if (this.modoLocal) {
      if (wasArmedOrMoving) {
        this._dispatchLocal(COMMAND_CODES.PARAR, 'PARAR', 'HABILITACION_LIBERADA', releaseEpoch, true);
      }
      this.activeCommandCode = COMMAND_CODES.PARAR;
      this.lastDispatchedGestureId = 'PARAR';
      this._setState(
        this.running ? CONTROLLER_STATES.LOCAL : CONTROLLER_STATES.DESARMADO,
        'Habilitación mantenida liberada (Modo Local)'
      );
      return { ok: true, reasons: [] };
    }

    this.activeCommandCode = null;
    this.lastDispatchedGestureId = null;
    this._setState(
      CONTROLLER_STATES.DESARMADO,
      'Habilitación mantenida liberada → DESARMADO'
    );

    if (wasArmedOrMoving) {
      await this._attemptFailsafeStop('HABILITACION_LIBERADA', releaseEpoch);
    }

    return { ok: true, reasons: [] };
  }

  /**
   * Método compatible con control-excavadora-iot para armar explícitamente.
   */
  habilitarEnvio() {
    const reasons = [];
    if (!this.running) {
      reasons.push('Motor de sensores no iniciado');
    }
    if (this.modoLocal) {
      reasons.push('Desactiva Modo Local antes de armar envío remoto');
    }
    if (!this.lastOrientationNeutral) {
      reasons.push('El dispositivo debe estar en posición neutral');
    }

    const adapterCheck = this.commandAdapter.canSendRemote();
    if (!adapterCheck?.ok) {
      const checkReasons = Array.isArray(adapterCheck?.reasons)
        ? adapterCheck.reasons
        : ['Precondiciones de red/sesión/WSS incompletas'];
      reasons.push(...checkReasons);
    }

    if (reasons.length > 0) {
      this.callbacks.onSafetyEvent({
        type: 'ARM_BLOCKED',
        reasons
      });
      return { ok: false, reasons };
    }

    this.epoch += 1;
    this.holdEnabled = true;
    this.lastErrorMessage = null;
    this.requireNeutralAfterAction = false;
    this.activeCranePulse = null;
    this._resetTrackingFilters();
    this.activeCommandCode = null;
    this.lastDispatchedGestureId = null;
    this._setState(CONTROLLER_STATES.ARMADO, 'Envío real ARMADO por operador');
    return { ok: true, reasons: [] };
  }

  async desarmar(reason = 'DESARME_MANUAL', { asError = false, attemptStop = true } = {}) {
    const shouldAttemptStop =
      attemptStop &&
      !this.modoLocal &&
      (this.state === CONTROLLER_STATES.ARMADO ||
        this.state === CONTROLLER_STATES.ENVIANDO ||
        Boolean(this.activeCranePulse) ||
        CONTINUOUS_SET.has(this.activeCommandCode));

    this.epoch += 1;
    const stopEpoch = this.epoch;
    this.holdEnabled = false;
    this.activeCranePulse = null;
    this.requireNeutralAfterAction = false;
    this._resetTrackingFilters();
    this.activeCommandCode = null;
    this.lastDispatchedGestureId = null;

    if (asError) {
      this.lastErrorMessage = reason;
      this._setState(CONTROLLER_STATES.ERROR, `Desarme por fallo: ${reason}`);
    } else {
      this._setState(CONTROLLER_STATES.DESARMADO, `Desarmado (${reason})`);
    }

    if (shouldAttemptStop) {
      await this._attemptFailsafeStop(reason, stopEpoch);
    }
    return this.getSnapshot();
  }

  /**
   * Parada prioritaria inmediata (0 ms). Invalida comandos en curso por epoch y no reanuda automáticamente.
   */
  async emergenciaStop(reason = 'BOTON_DETENER', { disarm = true } = {}) {
    this.epoch += 1;
    const stopEpoch = this.epoch;
    this.activeCranePulse = null;
    this._resetTrackingFilters();
    this.requireNeutralAfterAction = true;

    if (disarm) {
      this.holdEnabled = false;
    }

    this.activeCommandCode = COMMAND_CODES.PARAR;
    this.lastDispatchedGestureId = 'PARAR';

    if (this.modoLocal) {
      this._dispatchLocal(COMMAND_CODES.PARAR, 'PARAR', reason, stopEpoch, true);
      if (disarm && !this.running) {
        this._setState(CONTROLLER_STATES.DESARMADO, `STOP prioritario (${reason})`);
      } else if (disarm) {
        this._setState(CONTROLLER_STATES.LOCAL, `STOP local (${reason}) · Habilitación liberada`);
      }
      return { ok: true, local: true, epoch: stopEpoch };
    }

    if (disarm) {
      this._setState(CONTROLLER_STATES.DESARMADO, `STOP prioritario (${reason}) · DESARMADO`);
    }

    return this._attemptFailsafeStop(reason, stopEpoch);
  }

  async onExternalFault(reason, { attemptRemoteStop = false } = {}) {
    return this.desarmar(reason, {
      asError: true,
      attemptStop: attemptRemoteStop
    });
  }

  /**
   * Despacha comando táctil manual (p. ej. DIAG_IZQ, SONIDO, LUZ, prueba manual de grúa).
   */
  async sendManualCommand(code, meta = {}) {
    const numericCode = Number(code);
    const entry = KNOWN_CATALOG[numericCode];
    const key = meta.key ?? entry?.key ?? `CMD_${numericCode}`;
    const label = meta.label ?? entry?.label ?? key;

    if (this.modoLocal) {
      this._dispatchLocal(numericCode, key, meta.reason ?? 'BOTON_TACTIL', this.epoch, true);
      return { ok: true, local: true, code: numericCode };
    }

    const adapterCheck = this.commandAdapter.canSendRemote();
    if (!adapterCheck?.ok) {
      const reasons = Array.isArray(adapterCheck?.reasons)
        ? adapterCheck.reasons
        : ['Precondiciones remotas incompletas'];
      this.callbacks.onSafetyEvent({
        type: 'MANUAL_COMMAND_BLOCKED',
        code: numericCode,
        reasons
      });
      return { ok: false, reasons };
    }

    const callEpoch = this.epoch;
    this.callbacks.onCommandRequested({
      code: numericCode,
      key,
      label,
      mode: 'REMOTE',
      reason: meta.reason ?? 'BOTON_TACTIL',
      immediate: true,
      epoch: callEpoch
    });

    const result = await this.commandAdapter.sendCommand(numericCode, {
      gestureId: key,
      reason: meta.reason ?? 'BOTON_TACTIL',
      isManualTactile: true,
      epoch: callEpoch
    });

    if (callEpoch !== this.epoch) {
      this.callbacks.onSafetyEvent({
        type: 'STALE_RESPONSE_IGNORED',
        code: numericCode,
        callEpoch,
        currentEpoch: this.epoch
      });
      return { ok: false, stale: true, result };
    }

    this.callbacks.onHttpResult({
      code: numericCode,
      key,
      epoch: callEpoch,
      ...result
    });
    return result;
  }

  /**
   * Avanza el temporizador de pulso de grúa aunque no haya nuevas muestras de sensores.
   */
  tick(nowMs) {
    if (!this.activeCranePulse) {
      return;
    }
    if (nowMs >= this.activeCranePulse.untilMs) {
      this._completeCranePulse();
    }
  }

  /**
   * Evalúa un ciclo de sensores { orientation, shake } en `nowMs`.
   */
  actualizar(evaluation, nowMs) {
    const orientation = evaluation?.orientation ?? evaluation ?? null;
    const shake = evaluation?.shake ?? null;

    if (orientation && !orientation.isInvalid && !orientation.isStale) {
      this.lastOrientationNeutral = Boolean(orientation.isNeutral);
    } else if (orientation && (orientation.isInvalid || orientation.isStale)) {
      this.lastOrientationNeutral = false;
    }

    if (this.activeCranePulse && (nowMs >= this.activeCranePulse.untilMs || shake?.pulseCompleted)) {
      this._completeCranePulse();
    }

    if (!this.running) {
      return;
    }
    if (
      this.state === CONTROLLER_STATES.DESARMADO ||
      this.state === CONTROLLER_STATES.ERROR
    ) {
      return;
    }

    if (!this.holdEnabled) {
      return;
    }

    // 1. Pérdida de frescura o datos inválidos -> desarme inmediato
    if (orientation?.isStale || orientation?.isInvalid) {
      const faultReason = orientation.isStale ? 'MUESTRA_SENSOR_OBSOLETA' : 'MUESTRA_SENSOR_INVALIDA';
      this.onExternalFault(faultReason, { attemptRemoteStop: !this.modoLocal });
      return;
    }

    // 2. Mientras un pulso de grúa de 500 ms está activo, suspender inclinación/rotación
    if (this.activeCranePulse) {
      this.candidate = null;
      return;
    }

    // 3. Sacudida vertical detectada -> pulso inmediato (6 o 7) + retorno a neutral obligatorio
    if (shake?.detected && shake.commandCode) {
      this.candidate = null;
      this.requireNeutralAfterAction = true;
      this.activeCranePulse = {
        code: shake.commandCode,
        gestureId: shake.gestureId,
        untilMs: nowMs + this.config.cranePulseMs
      };
      this._dispatchTransition(shake.commandCode, shake.gestureId, 'SACUDIDA_VERTICAL');
      return;
    }

    if (shake?.catalogBlocked && shake.blockedReason) {
      this.callbacks.onSafetyEvent({
        type: 'CATALOG_BLOCKED',
        gestureId: shake.gestureId,
        reason: shake.blockedReason
      });
    }

    // 4. Gesto bloqueado por catálogo (p. ej. giro de cabina sin código en RDS)
    if (orientation?.catalogBlocked) {
      this.candidate = null;
      this.callbacks.onSafetyEvent({
        type: 'CATALOG_BLOCKED',
        gestureId: orientation.gestureId,
        reason: orientation.blockedReason
      });

      if (
        this.activeCommandCode !== null &&
        this.activeCommandCode !== COMMAND_CODES.PARAR &&
        CONTINUOUS_SET.has(this.activeCommandCode)
      ) {
        this._dispatchTransition(COMMAND_CODES.PARAR, 'PARAR', 'GESTO_BLOQUEADO_CATALOGO');
      }
      return;
    }

    // 5. Neutral o conflicto de ejes -> PARAR inmediato (0 ms) si venía en movimiento
    if (orientation?.isNeutral || orientation?.conflict) {
      if (orientation.isNeutral) {
        this.requireNeutralAfterAction = false;
      }
      this.candidate = null;
      if (
        this.activeCommandCode !== null &&
        this.activeCommandCode !== COMMAND_CODES.PARAR &&
        CONTINUOUS_SET.has(this.activeCommandCode)
      ) {
        const reason = orientation.conflict ? 'CONFLICTO_EJES_PARAR' : 'RETORNO_NEUTRAL';
        this._dispatchTransition(COMMAND_CODES.PARAR, 'PARAR', reason);
      }
      return;
    }

    // Tras sacudida o STOP, exige volver a neutral antes de aceptar otra inclinación
    if (this.requireNeutralAfterAction) {
      return;
    }

    // 6. Filtro de estabilidad temporal (250 ms) para movimiento continuo de orugas (1..4)
    const gestureId = orientation?.gestureId ?? 'NEUTRAL';
    const commandCode = orientation?.commandCode ?? null;
    if (!commandCode) {
      return;
    }

    if (!this.candidate || this.candidate.gestureId !== gestureId) {
      this.candidate = {
        gestureId,
        commandCode,
        sinceMs: nowMs
      };
      return;
    }

    if (nowMs - this.candidate.sinceMs < this.config.stabilityMs) {
      return;
    }

    // Emisión únicamente por transición (anti-duplicados, cero ráfagas)
    if (
      this.lastDispatchedGestureId === gestureId &&
      this.activeCommandCode === commandCode
    ) {
      return;
    }

    this._dispatchTransition(commandCode, gestureId, 'INCLINACION_ESTABLE');
  }

  _completeCranePulse() {
    this.activeCranePulse = null;
    this.requireNeutralAfterAction = true;

    if (
      !this.running ||
      this.state === CONTROLLER_STATES.DESARMADO ||
      this.state === CONTROLLER_STATES.ERROR
    ) {
      return;
    }

    this._dispatchTransition(COMMAND_CODES.PARAR, 'PARAR', 'PULSO_GRUA_500MS_COMPLETADO');
  }

  _dispatchLocal(commandCode, gestureId, reason, epoch, immediate = false) {
    const entry = KNOWN_CATALOG[commandCode];
    const label = entry?.label ?? gestureId;

    this.callbacks.onCommandRequested({
      code: commandCode,
      key: gestureId,
      label,
      mode: 'LOCAL',
      reason,
      immediate,
      epoch
    });
    this.callbacks.onLocalDispatch({
      code: commandCode,
      key: gestureId,
      reason,
      epoch
    });
  }

  _dispatchTransition(commandCode, gestureId, reason) {
    const entry = KNOWN_CATALOG[commandCode];
    const label = entry?.label ?? gestureId;
    const callEpoch = this.epoch;

    this.activeCommandCode = commandCode;
    this.lastDispatchedGestureId = gestureId;

    if (this.modoLocal) {
      this._dispatchLocal(
        commandCode,
        gestureId,
        reason,
        callEpoch,
        commandCode === COMMAND_CODES.PARAR
      );
      return;
    }

    const adapterCheck = this.commandAdapter.canSendRemote();
    if (!adapterCheck?.ok) {
      const msg = (adapterCheck?.reasons ?? ['Canal remoto no disponible']).join('; ');
      this.onExternalFault(msg, { attemptRemoteStop: false });
      return;
    }

    this.callbacks.onCommandRequested({
      code: commandCode,
      key: gestureId,
      label,
      mode: 'REMOTE',
      reason,
      immediate: commandCode === COMMAND_CODES.PARAR,
      epoch: callEpoch
    });

    this._setState(CONTROLLER_STATES.ENVIANDO, `Enviando ${gestureId} (${commandCode})`);
    this._sendRemoteAsync(commandCode, gestureId, reason, callEpoch);
  }

  async _sendRemoteAsync(commandCode, gestureId, reason, callEpoch) {
    let result;
    try {
      result = await this.commandAdapter.sendCommand(commandCode, {
        gestureId,
        reason,
        epoch: callEpoch
      });
    } catch (error) {
      result = {
        ok: false,
        status: 0,
        errorType: 'NETWORK',
        message: error?.message ?? 'Error inesperado enviando comando',
        data: null
      };
    }

    if (callEpoch !== this.epoch) {
      this.callbacks.onSafetyEvent({
        type: 'STALE_RESPONSE_IGNORED',
        code: commandCode,
        callEpoch,
        currentEpoch: this.epoch
      });
      return;
    }

    this.callbacks.onHttpResult({
      code: commandCode,
      key: gestureId,
      epoch: callEpoch,
      ...result
    });

    if (!result.ok) {
      this.lastErrorMessage = result.message;
      this.holdEnabled = false;
      this.activeCranePulse = null;
      this._setState(
        CONTROLLER_STATES.ERROR,
        `Fallo HTTP ${result.status || result.errorType}: ${result.message}`
      );
      this.callbacks.onSafetyEvent({
        type: 'HTTP_DISPATCH_FAILED',
        result
      });
      return;
    }

    if (this.state === CONTROLLER_STATES.ENVIANDO && !this.modoLocal && this.holdEnabled) {
      this._setState(
        CONTROLLER_STATES.ARMADO,
        `Comando ${gestureId} (${commandCode}) aceptado por API`
      );
    }
  }

  async _attemptFailsafeStop(reason, stopEpoch = this.epoch) {
    if (!this.commandAdapter.canAttemptStop()) {
      this.callbacks.onSafetyEvent({
        type: 'LOCAL_STOP_ONLY',
        reason,
        message:
          'Sin red o sesión activa: STOP aplicado solo en estado local (no se confirma parada física).'
      });
      return { ok: false, localOnly: true, epoch: stopEpoch };
    }

    this.callbacks.onCommandRequested({
      code: COMMAND_CODES.PARAR,
      key: 'PARAR',
      label: KNOWN_CATALOG[COMMAND_CODES.PARAR].label,
      mode: 'REMOTE',
      reason,
      immediate: true,
      epoch: stopEpoch
    });

    let result;
    try {
      result = await this.commandAdapter.sendCommand(COMMAND_CODES.PARAR, {
        gestureId: 'PARAR',
        reason,
        isFailsafeStop: true,
        epoch: stopEpoch
      });
    } catch (error) {
      result = {
        ok: false,
        status: 0,
        errorType: 'NETWORK',
        message: error?.message ?? 'Error al enviar STOP prioritario',
        data: null
      };
    }

    this.callbacks.onHttpResult({
      code: COMMAND_CODES.PARAR,
      key: 'PARAR',
      epoch: stopEpoch,
      isFailsafeStop: true,
      ...result
    });

    return result;
  }

  _resetTrackingFilters() {
    this.candidate = null;
  }

  _setState(nextState, logMessage) {
    const prevState = this.state;
    this.state = nextState;
    this.callbacks.onStateChange({
      prevState,
      state: nextState,
      modoLocal: this.modoLocal,
      running: this.running,
      holdEnabled: this.holdEnabled,
      epoch: this.epoch,
      activeCommandCode: this.activeCommandCode,
      lastErrorMessage: this.lastErrorMessage
    });
    if (logMessage) {
      const level = nextState === CONTROLLER_STATES.ERROR ? 'error' : 'info';
      this.callbacks.onLog(level, logMessage);
    }
  }
}
