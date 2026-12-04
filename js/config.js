/**
 * Configuración inmutable y contratos reales verificados del backend IoT (Práctica 5.2).
 * Módulo puro compatible con navegador y Node.js (sin dependencias de DOM ni credenciales).
 */

export const API_CONFIG = Object.freeze({
  BASE_URL: 'https://api-vehiculo-erick.duckdns.org',
  WS_BASE_URL: 'wss://api-vehiculo-erick.duckdns.org',
  DOCS_URL: 'https://api-vehiculo-erick.duckdns.org/docs',
  OPENAPI_URL: 'https://api-vehiculo-erick.duckdns.org/openapi.json',
  DEFAULT_VEHICLE_ID: 1,
  COMMAND_ORIGIN: 'Sensores-Lab-5.2',
  HTTP_TIMEOUT_MS: 8000,
  ENDPOINTS: Object.freeze({
    ROOT: '/',
    HEALTH: '/salud',
    LOGIN: '/auth/login',
    ME: '/auth/me',
    LOGOUT: '/auth/logout',
    MY_VEHICLES: '/mis-vehiculos',
    VEHICLE_COMMANDS: (id) => `/comandos/vehiculo/${encodeURIComponent(id)}`,
    VEHICLE_STATE: (id) => `/estado/${encodeURIComponent(id)}`,
    MOVEMENTS: '/movimientos/',
    WS_VEHICLE: (id, token) =>
      `wss://api-vehiculo-erick.duckdns.org/ws/${encodeURIComponent(id)}?token=${encodeURIComponent(token)}`
  })
});

export const STORAGE_KEYS = Object.freeze({
  ACCESS_TOKEN: 'sensor_lab_5_2_access_token'
});

export const WS_CONFIG = Object.freeze({
  PING_INTERVAL_MS: 25000,
  MAX_RECONNECT_ATTEMPTS: 5,
  BASE_RECONNECT_DELAY_MS: 1000,
  MAX_RECONNECT_DELAY_MS: 16000,
  AUTH_CLOSE_CODES: Object.freeze([4401, 4403])
});

/**
 * Catálogo real actual de 13 comandos en RDS (el código 10 NO existe y NO hay códigos de cabina).
 */
export const COMMAND_CODES = Object.freeze({
  AVANZAR: 1,
  RETROCEDER: 2,
  GIRAR_IZQUIERDA: 3,
  GIRAR_DERECHA: 4,
  PARAR: 5,
  GRUA_SUBIR: 6,
  GRUA_BAJAR: 7,
  DIAG_IZQ: 8,
  DIAG_DER: 9,
  SONIDO: 11,
  ENCENDER: 12,
  APAGAR: 13,
  LUZ: 14
});

export const CONTINUOUS_COMMAND_CODES = Object.freeze([1, 2, 3, 4, 6, 7, 8, 9]);
export const TRACK_COMMAND_CODES = Object.freeze([1, 2, 3, 4]);
export const CRANE_PULSE_CODES = Object.freeze([6, 7]);
export const TACTILE_MECHANISM_CODES = Object.freeze([8, 9, 11, 12, 13, 14]);

export const CABIN_BLOCKED_MESSAGE = 'No soportado en catálogo RDS activo (bloqueo documentado)';

export const KNOWN_CATALOG = Object.freeze({
  1: Object.freeze({
    code: 1,
    key: 'AVANZAR',
    label: 'Avanzar',
    category: 'ORUGAS',
    mode: 'CONTINUOUS',
    gestureHint: 'Inclinación frontal (beta ≤ -10°)'
  }),
  2: Object.freeze({
    code: 2,
    key: 'RETROCEDER',
    label: 'Retroceder',
    category: 'ORUGAS',
    mode: 'CONTINUOUS',
    gestureHint: 'Inclinación trasera (beta ≥ +10°)'
  }),
  3: Object.freeze({
    code: 3,
    key: 'GIRAR_IZQUIERDA',
    label: 'Girar izquierda',
    category: 'ORUGAS',
    mode: 'CONTINUOUS',
    gestureHint: 'Alabeo izquierda (gamma ≤ -10°)'
  }),
  4: Object.freeze({
    code: 4,
    key: 'GIRAR_DERECHA',
    label: 'Girar derecha',
    category: 'ORUGAS',
    mode: 'CONTINUOUS',
    gestureHint: 'Alabeo derecha (gamma ≥ +10°)'
  }),
  5: Object.freeze({
    code: 5,
    key: 'PARAR',
    label: 'Parar (Detener)',
    category: 'EMERGENCIA',
    mode: 'PRIORITY_STOP',
    gestureHint: 'Zona neutral, soltar habilitación o botón DETENER'
  }),
  6: Object.freeze({
    code: 6,
    key: 'GRUA_SUBIR',
    label: 'Grúa subir',
    category: 'GRUA',
    mode: 'PULSE_500MS',
    gestureHint: 'Sacudida vertical arriba (azWorld ≥ +5 m/s² + frenado)'
  }),
  7: Object.freeze({
    code: 7,
    key: 'GRUA_BAJAR',
    label: 'Grúa bajar',
    category: 'GRUA',
    mode: 'PULSE_500MS',
    gestureHint: 'Sacudida vertical abajo (azWorld ≤ -5 m/s² + frenado)'
  }),
  8: Object.freeze({
    code: 8,
    key: 'DIAG_IZQ',
    label: 'Diagonal izquierda',
    category: 'MECANISMO_TACTIL',
    mode: 'TACTILE',
    gestureHint: 'Botón táctil en panel'
  }),
  9: Object.freeze({
    code: 9,
    key: 'DIAG_DER',
    label: 'Diagonal derecha',
    category: 'MECANISMO_TACTIL',
    mode: 'TACTILE',
    gestureHint: 'Botón táctil en panel'
  }),
  11: Object.freeze({
    code: 11,
    key: 'SONIDO',
    label: 'Sonido',
    category: 'MECANISMO_TACTIL',
    mode: 'PULSE',
    gestureHint: 'Botón táctil en panel'
  }),
  12: Object.freeze({
    code: 12,
    key: 'ENCENDER',
    label: 'Encender',
    category: 'MECANISMO_TACTIL',
    mode: 'PULSE',
    gestureHint: 'Botón táctil en panel'
  }),
  13: Object.freeze({
    code: 13,
    key: 'APAGAR',
    label: 'Apagar',
    category: 'MECANISMO_TACTIL',
    mode: 'PULSE',
    gestureHint: 'Botón táctil en panel'
  }),
  14: Object.freeze({
    code: 14,
    key: 'LUZ',
    label: 'Luz',
    category: 'MECANISMO_TACTIL',
    mode: 'PULSE',
    gestureHint: 'Botón táctil en panel'
  })
});

export const DEFAULT_SENSOR_CONFIG = Object.freeze({
  trackDeadzoneDeg: 10,
  cabinDeadzoneDeg: 15,
  hysteresisDeg: 3,
  axisDominanceRatio: 1.35,
  emaAlpha: 0.35,
  invertBeta: false,
  invertGamma: false,
  invertAlpha: false,
  sampleStaleMs: 1000,
  stabilityMs: 250,
  shakeThresholdMs2: 5.0,
  shakeBrakingRatio: 0.35,
  shakeBrakingMinMs: 100,
  shakeBrakingMaxMs: 300,
  shakeCooldownMs: 800,
  cranePulseMs: 500,
  gravityLpfAlpha: 0.8,
  gravityMinSamples: 12,
  gravityMinWarmupMs: 250,
  gravityNormMin: 8.3,
  gravityNormMax: 11.3,
  maxLogEntries: 150
});

/**
 * Formatea una fecha local como HH:MM:SS.mmm para bitácoras y telemetría.
 * @param {Date} [date]
 * @returns {string}
 */
export function formatLocalTime(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

/**
 * Enmascara tokens en URLs o mensajes diagnósticos antes de registrarlos en consola/UI.
 * @param {string} text
 * @returns {string}
 */
export function maskTokenInText(text) {
  return String(text ?? '').replace(/([?&]token=)[^&\s]+/gi, '$1***');
}
