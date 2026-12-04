/**
 * Cliente REST para la API FastAPI en AWS EC2 (Práctica 5.2).
 * Guarda el token únicamente en memoria y sessionStorage (nunca en código fuente).
 */

import { API_CONFIG, COMMAND_CODES, STORAGE_KEYS } from './config.js';

function classifyHttpError(status) {
  switch (status) {
    case 400:
      return 'BAD_REQUEST';
    case 401:
      return 'UNAUTHORIZED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 503:
      return 'RDS_UNAVAILABLE';
    default:
      return 'HTTP_ERROR';
  }
}

function getStorage() {
  if (typeof window === 'undefined' || !window.sessionStorage) {
    return null;
  }
  return window.sessionStorage;
}

export class ApiClient {
  #token = null;

  constructor({ baseUrl = API_CONFIG.BASE_URL, timeoutMs = API_CONFIG.HTTP_TIMEOUT_MS } = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
    this.#token = this.#readSessionToken();
  }

  #readSessionToken() {
    try {
      const storage = getStorage();
      const value = storage ? storage.getItem(STORAGE_KEYS.ACCESS_TOKEN) : null;
      return value ? String(value) : null;
    } catch {
      return null;
    }
  }

  setToken(token) {
    this.#token = token ? String(token) : null;
    try {
      const storage = getStorage();
      if (!storage) {
        return;
      }
      if (this.#token) {
        storage.setItem(STORAGE_KEYS.ACCESS_TOKEN, this.#token);
      } else {
        storage.removeItem(STORAGE_KEYS.ACCESS_TOKEN);
      }
    } catch {
      // sessionStorage no disponible; se mantiene solo en memoria
    }
  }

  getToken() {
    return this.#token;
  }

  hasToken() {
    return Boolean(this.#token);
  }

  clearToken() {
    this.setToken(null);
  }

  async request(path, { method = 'GET', body = null, auth = false, timeoutMs = this.timeoutMs } = {}) {
    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
    const headers = {
      Accept: 'application/json'
    };

    if (body !== null) {
      headers['Content-Type'] = 'application/json';
    }

    if (auth) {
      if (!this.#token) {
        globalThis.clearTimeout(timer);
        return {
          ok: false,
          status: 401,
          errorType: 'UNAUTHORIZED',
          message: 'No hay access_token activo en la sesión.',
          data: null
        };
      }
      headers.Authorization = `Bearer ${this.#token}`;
    }

    const url = `${this.baseUrl}${path}`;

    try {
      const response = await fetch(url, {
        method,
        headers,
        cache: 'no-store',
        body: body !== null ? JSON.stringify(body) : undefined,
        signal: controller.signal
      });

      const rawText = await response.text();
      let parsedData = null;

      if (rawText.trim().length > 0) {
        try {
          parsedData = JSON.parse(rawText);
        } catch {
          return {
            ok: false,
            status: response.status,
            errorType: 'INVALID_JSON',
            message: `Respuesta JSON inválida del servidor (HTTP ${response.status}).`,
            data: null
          };
        }
      }

      if (!response.ok) {
        const detail =
          parsedData?.detail ??
          parsedData?.mensaje ??
          parsedData?.message ??
          `HTTP ${response.status}`;
        return {
          ok: false,
          status: response.status,
          errorType: classifyHttpError(response.status),
          message: typeof detail === 'string' ? detail : JSON.stringify(detail),
          data: parsedData
        };
      }

      return {
        ok: true,
        status: response.status,
        errorType: null,
        message: 'OK',
        data: parsedData
      };
    } catch (error) {
      if (error?.name === 'AbortError') {
        return {
          ok: false,
          status: 0,
          errorType: 'TIMEOUT',
          message: `Timeout tras ${timeoutMs} ms al consultar ${path}.`,
          data: null
        };
      }

      return {
        ok: false,
        status: 0,
        errorType: 'NETWORK',
        message: error?.message ?? 'Error de red o CORS al consultar la API.',
        data: null
      };
    } finally {
      globalThis.clearTimeout(timer);
    }
  }

  /**
   * Consulta GET /salud y distingue explícitamente API AWS y Amazon RDS.
   * Si falla la consulta o falta el campo, RDS se reporta como "Sin verificar".
   */
  async checkHealth() {
    const res = await this.request(API_CONFIG.ENDPOINTS.HEALTH, { method: 'GET' });
    if (!res.ok || !res.data || typeof res.data !== 'object') {
      return {
        ...res,
        apiStatus: 'NO_DISPONIBLE',
        rdsStatus: 'Sin verificar',
        timestampUtc: null
      };
    }

    const apiRaw = String(res.data.api ?? '').toUpperCase();
    const rdsRaw = res.data.rds != null ? String(res.data.rds).toUpperCase() : '';

    return {
      ...res,
      apiStatus: apiRaw === 'DISPONIBLE' ? 'DISPONIBLE' : apiRaw || 'Sin verificar',
      rdsStatus:
        rdsRaw === 'DISPONIBLE' || rdsRaw === 'NO_DISPONIBLE' ? rdsRaw : 'Sin verificar',
      timestampUtc: res.data.timestamp_utc ?? null
    };
  }

  async login({ correo, password }) {
    const res = await this.request(API_CONFIG.ENDPOINTS.LOGIN, {
      method: 'POST',
      body: { correo, password },
      auth: false
    });

    if (res.ok && res.data?.access_token) {
      this.setToken(res.data.access_token);
    }
    return res;
  }

  async getMe() {
    return this.request(API_CONFIG.ENDPOINTS.ME, { method: 'GET', auth: true });
  }

  async logout() {
    try {
      if (!this.#token) {
        return { ok: true, status: 200, errorType: null, message: 'Sin sesión', data: null };
      }
      return await this.request(API_CONFIG.ENDPOINTS.LOGOUT, { method: 'POST', auth: true });
    } finally {
      this.clearToken();
    }
  }

  async getMyVehicles() {
    return this.request(API_CONFIG.ENDPOINTS.MY_VEHICLES, { method: 'GET', auth: true });
  }

  async getVehicleCommands(idVehiculo) {
    return this.request(API_CONFIG.ENDPOINTS.VEHICLE_COMMANDS(idVehiculo), {
      method: 'GET',
      auth: true
    });
  }

  async getVehicleState(idVehiculo) {
    const res = await this.request(API_CONFIG.ENDPOINTS.VEHICLE_STATE(idVehiculo), {
      method: 'GET',
      auth: true
    });
    if (!res.ok) {
      return res;
    }
    const current = Array.isArray(res.data) ? (res.data[0] ?? null) : res.data;
    return {
      ...res,
      currentState: current
    };
  }

  /**
   * Envía un comando exclusivamente mediante POST /movimientos/.
   */
  async sendMovement({ idVehiculo, idComando, origen = API_CONFIG.COMMAND_ORIGIN }) {
    return this.request(API_CONFIG.ENDPOINTS.MOVEMENTS, {
      method: 'POST',
      auth: true,
      body: {
        id_vehiculo: Number(idVehiculo),
        id_comando: Number(idComando),
        origen
      }
    });
  }
}

/**
 * Cruza el catálogo real devuelto por GET /comandos/vehiculo/{id} (activo === 1)
 * con `comandos_permitidos` de GET /mis-vehiculos, resolviendo soporte de cabina (3/4) y lateral (8/9).
 */
export function resolveActiveCatalog(commandsFromRds, permittedCodes = null) {
  const list = Array.isArray(commandsFromRds)
    ? commandsFromRds
    : Array.isArray(commandsFromRds?.comandos)
      ? commandsFromRds.comandos
      : [];

  const permittedSet = Array.isArray(permittedCodes)
    ? new Set(permittedCodes.map((n) => Number(n)))
    : null;

  const allowedCodes = new Set();
  const itemsByCode = new Map();
  const items = [];

  for (const item of list) {
    const code = Number(item?.codigo ?? item?.id_comando);
    if (!Number.isFinite(code)) {
      continue;
    }

    const isActiveInRds =
      item?.activo === undefined ? true : Number(item.activo) === 1 || item.activo === true;
    const isPermitted = permittedSet ? permittedSet.has(code) : true;
    const enabled = isActiveInRds && isPermitted;
    const nombre = String(item?.nombre ?? '');

    const record = {
      idComando: Number(item?.id_comando ?? code),
      code,
      nombre,
      descripcion: String(item?.descripcion ?? ''),
      activoRds: isActiveInRds,
      permitidoActor: isPermitted,
      enabled
    };

    itemsByCode.set(code, record);
    items.push(record);

    if (enabled) {
      allowedCodes.add(code);
    }
  }

  const leftCode = allowedCodes.has(COMMAND_CODES.GIRAR_IZQUIERDA)
    ? COMMAND_CODES.GIRAR_IZQUIERDA
    : null;
  const rightCode = allowedCodes.has(COMMAND_CODES.GIRAR_DERECHA)
    ? COMMAND_CODES.GIRAR_DERECHA
    : null;
  const latLeftCode = allowedCodes.has(COMMAND_CODES.DIAG_IZQ)
    ? COMMAND_CODES.DIAG_IZQ
    : null;
  const latRightCode = allowedCodes.has(COMMAND_CODES.DIAG_DER)
    ? COMMAND_CODES.DIAG_DER
    : null;

  return {
    allowedCodes,
    itemsByCode,
    items,
    cabinSupport: {
      supported: leftCode !== null || rightCode !== null,
      leftCode,
      rightCode
    },
    lateralSupport: {
      supported: latLeftCode !== null || latRightCode !== null,
      leftCode: latLeftCode,
      rightCode: latRightCode
    }
  };
}
