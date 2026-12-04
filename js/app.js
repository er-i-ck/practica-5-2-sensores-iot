/**
 * Orquestador principal de Práctica 5.2 · Electrónica Sensorial para IoT.
 * Integra SensorManager, motores puros de orientación y sacudida,
 * CommandController, ApiClient, WsClient y UiController.
 */

import { API_CONFIG, COMMAND_CODES, DEFAULT_SENSOR_CONFIG, KNOWN_CATALOG } from './config.js';
import { ApiClient, resolveActiveCatalog } from './api-client.js';
import { WsClient, WS_STATUS } from './ws-client.js';
import { SensorManager } from './sensor-manager.js';
import {
  createOrientationCalibration,
  createOrientationState,
  evaluateOrientation
} from './orientation-engine.js';
import { createShakeState, evaluateShake } from './shake-engine.js';
import { CommandController, CONTROLLER_STATES } from './command-controller.js';
import { UiController } from './ui.js';

const ui = new UiController();
const apiClient = new ApiClient();

const appState = {
  sensorConfig: { ...DEFAULT_SENSOR_CONFIG },
  calibration: null,
  orientationState: createOrientationState(),
  shakeState: createShakeState(),
  lastOrientationSample: null,
  lastOrientationEval: null,
  lastMotionSample: null,
  lastShakeEval: null,

  health: {
    apiStatus: 'Sin verificar',
    rdsStatus: 'Sin verificar'
  },
  user: null,
  vehicles: [],
  selectedVehicleId: API_CONFIG.DEFAULT_VEHICLE_ID,
  catalog: resolveActiveCatalog(
    Object.values(KNOWN_CATALOG).map((item) => ({
      id_comando: item.code,
      codigo: item.code,
      nombre: item.key,
      activo: 1
    })),
    null
  ),
  catalogLoadedFromBackend: false,
  keyHoldActive: false,
  tickTimer: null
};

function getRemotePreconditions(targetCode = null) {
  const reasons = [];

  if (sensorManager.isSimulatorActive()) {
    reasons.push('Simulador de escritorio activo (SOLO LOCAL)');
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    reasons.push('Navegador sin conexión a Internet');
  }
  if (!apiClient.hasToken()) {
    reasons.push('Inicia sesión en POST /auth/login');
  }
  if (!wsClient.isConnected()) {
    reasons.push('Conecta WebSocket (WSS)');
  }
  if (appState.health.rdsStatus !== 'DISPONIBLE') {
    reasons.push('Amazon RDS no disponible o sin verificar');
  }
  if (!appState.catalogLoadedFromBackend) {
    reasons.push('Catálogo de comandos de unidad no cargado');
  }
  if (targetCode !== null && !appState.catalog.allowedCodes.has(Number(targetCode))) {
    reasons.push(`Comando ${targetCode} no permitido en catálogo activo`);
  }

  return {
    ok: reasons.length === 0,
    reasons
  };
}

const commandAdapter = {
  canSendRemote() {
    return getRemotePreconditions(null);
  },

  canAttemptStop() {
    const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    return online && apiClient.hasToken() && Boolean(appState.selectedVehicleId);
  },

  async sendCommand(codigo) {
    return apiClient.sendMovement({
      idVehiculo: appState.selectedVehicleId,
      idComando: codigo,
      origen: API_CONFIG.COMMAND_ORIGIN
    });
  }
};

const wsClient = new WsClient({
  callbacks: {
    onStatusChange({ status }) {
      ui.renderWsStatus(status);
      refreshRequirementsUi();

      if (
        (status === WS_STATUS.DISCONNECTED ||
          status === WS_STATUS.RECONNECTING ||
          status === WS_STATUS.ERROR ||
          status === WS_STATUS.AUTH_ERROR) &&
        !commandController.modoLocal &&
        (commandController.state === CONTROLLER_STATES.ARMADO ||
          commandController.state === CONTROLLER_STATES.ENVIANDO)
      ) {
        commandController.onExternalFault(`WSS_${status}`, {
          attemptRemoteStop: commandAdapter.canAttemptStop()
        });
      }
    },
    onEstadoActual({ estado, receivedAtLocal }) {
      const current = Array.isArray(estado) ? estado[0] : estado;
      ui.renderVehicleState(current);
      ui.appendLog('info', `WSS ESTADO_ACTUAL recibido (${receivedAtLocal}).`);
    },
    onNuevoMovimiento(info) {
      ui.renderTelemetryWss(info);
      ui.appendLog(
        'success',
        `WSS NUEVO_MOVIMIENTO: ${info.nombreComando} (${info.codigoComando ?? '?'}) origen=${info.origen || 'N/A'}`
      );
    },
    onPong() {
      // Keep-alive verificado silenciosamente
    },
    onSupportRevoked({ mensaje }) {
      ui.appendLog('warn', `WSS SOPORTE_REVOCADO: ${mensaje}`);
      if (!commandController.modoLocal) {
        commandController.onExternalFault('SOPORTE_REVOCADO', {
          attemptRemoteStop: commandAdapter.canAttemptStop()
        });
      }
    },
    onDemoEvent({ evento }) {
      ui.appendLog('info', `WSS evento DEMO: ${evento}`);
    },
    onAuthError({ code, message }) {
      ui.appendLog('error', `WSS error de autenticación (${code}): ${message}`);
      handleUnauthorizedSession();
    },
    onUnexpectedClose({ code, reason }) {
      ui.appendLog('warn', `WSS cierre inesperado (${code}): ${reason}`);
    },
    onLog(level, message) {
      ui.appendLog(level, message);
    }
  }
});

const commandController = new CommandController({
  commandAdapter,
  config: {
    stabilityMs: appState.sensorConfig.stabilityMs,
    cranePulseMs: appState.sensorConfig.cranePulseMs
  },
  callbacks: {
    onStateChange(snapshot) {
      ui.renderControllerSnapshot(snapshot, {
        simulatorActive: sensorManager.isSimulatorActive()
      });
      refreshRequirementsUi();
    },
    onCommandRequested(payload) {
      ui.renderTelemetryRequested(payload);
    },
    onHttpResult(result) {
      ui.renderTelemetryHttp(result);
      if (result.status === 401) {
        handleUnauthorizedSession();
      }
    },
    onLocalDispatch(payload) {
      ui.renderTelemetryHttp({
        local: true,
        key: payload.key,
        code: payload.code
      });
    },
    onSafetyEvent(event) {
      if (event.type === 'ARM_BLOCKED') {
        ui.appendLog('warn', `Armado bloqueado: ${(event.reasons ?? []).join(' · ')}`);
      } else if (event.type === 'CATALOG_BLOCKED') {
        ui.appendLog('warn', `Bloqueo de catálogo (${event.gestureId}): ${event.reason}`);
      } else if (event.type === 'LOCAL_STOP_ONLY') {
        ui.appendLog('warn', event.message);
      } else if (event.type === 'STALE_RESPONSE_IGNORED') {
        ui.appendLog(
          'info',
          `Respuesta HTTP tardía descartada por epoch (${event.callEpoch} != ${event.currentEpoch}).`
        );
      } else if (event.type === 'MANUAL_COMMAND_BLOCKED') {
        ui.appendLog('warn', `Botón táctil bloqueado: ${(event.reasons ?? []).join(' · ')}`);
      }
    },
    onLog(level, message) {
      ui.appendLog(level, message);
    }
  }
});

const sensorManager = new SensorManager({
  config: {
    sampleStaleMs: appState.sensorConfig.sampleStaleMs
  },
  callbacks: {
    onOrientationSample(sample) {
      appState.lastOrientationSample = sample;
      processEvaluationCycle(sample.timestampMs);
    },
    onMotionSample(sample) {
      appState.lastMotionSample = sample;
      processEvaluationCycle(sample.timestampMs);
    },
    onStatusChange(snap) {
      ui.renderSensorSnapshot(snap);
      ui.renderControllerSnapshot(commandController.getSnapshot(), {
        simulatorActive: snap.isSimulator
      });
      refreshRequirementsUi();
    },
    onStale({ ageMs }) {
      ui.appendLog(
        'error',
        `Watchdog: sin muestras recientes de sensores (${Math.round(ageMs)} ms). Desarme de seguridad.`
      );
      commandController.onExternalFault('SENSOR_STREAM_LOST', {
        attemptRemoteStop: !commandController.modoLocal
      });
    },
    onLog(level, message) {
      ui.appendLog(level, message);
    }
  }
});

function refreshRequirementsUi() {
  const pre = getRemotePreconditions(null);
  ui.renderArmRequirements(pre.reasons, {
    modoLocal: commandController.modoLocal
  });
}

function processEvaluationCycle(nowMs = performance.now()) {
  if (!sensorManager.isActive() || !appState.lastOrientationSample) {
    return;
  }

  const orientEval = evaluateOrientation(
    appState.lastOrientationSample,
    appState.calibration,
    {
      ...appState.sensorConfig,
      nowMs,
      allowedCodes: appState.catalog.allowedCodes
    },
    appState.orientationState
  );
  appState.orientationState = orientEval.nextState;
  appState.lastOrientationEval = orientEval;

  let shakeEval = appState.lastShakeEval;
  if (appState.lastMotionSample) {
    shakeEval = evaluateShake(
      appState.lastMotionSample,
      appState.lastOrientationSample,
      {
        ...appState.sensorConfig,
        nowMs,
        allowedCodes: appState.catalog.allowedCodes
      },
      appState.shakeState
    );
    appState.shakeState = shakeEval.nextState;
    appState.lastShakeEval = shakeEval;
  }

  ui.renderOrientationEvaluation(orientEval);
  ui.renderMotionSample(appState.lastMotionSample, shakeEval);

  commandController.actualizar(
    {
      orientation: orientEval,
      shake: shakeEval
    },
    nowMs
  );
}

function startControllerTickLoop() {
  stopControllerTickLoop();
  appState.tickTimer = globalThis.setInterval(() => {
    commandController.tick(performance.now());
  }, 50);
}

function stopControllerTickLoop() {
  if (appState.tickTimer !== null) {
    globalThis.clearInterval(appState.tickTimer);
    appState.tickTimer = null;
  }
}

function calibrateNeutralNow() {
  if (!appState.lastOrientationSample || !appState.lastOrientationSample.valid) {
    ui.appendLog('warn', 'No hay lectura de orientación válida aún para calibrar.');
    return;
  }
  appState.calibration = createOrientationCalibration(appState.lastOrientationSample);
  appState.orientationState = createOrientationState();
  ui.renderCalibration(appState.calibration);
  ui.appendLog(
    'success',
    `Neutral calibrado (β₀=${appState.calibration.beta0.toFixed(1)}°, γ₀=${appState.calibration.gamma0.toFixed(1)}°).`
  );
  processEvaluationCycle(performance.now());
}

async function checkHealth() {
  const res = await apiClient.checkHealth();
  appState.health = {
    apiStatus: res.apiStatus,
    rdsStatus: res.rdsStatus
  };
  ui.renderHealth(appState.health);
  refreshRequirementsUi();

  if (res.ok) {
    ui.appendLog(
      'info',
      `/salud → API: ${res.apiStatus} · RDS: ${res.rdsStatus}`
    );
  } else {
    ui.appendLog(
      'warn',
      `/salud sin respuesta (${res.message}). API: ${res.apiStatus} · RDS: ${res.rdsStatus}`
    );
  }
  return res;
}

async function loadVehicleCatalogAndState(vehicleId) {
  appState.selectedVehicleId = Number(vehicleId);
  const selectedVehicle = appState.vehicles.find(
    (v) => Number(v.id_vehiculo) === appState.selectedVehicleId
  );
  const permittedCodes = selectedVehicle?.comandos_permitidos ?? null;

  const [cmdRes, stateRes] = await Promise.all([
    apiClient.getVehicleCommands(appState.selectedVehicleId),
    apiClient.getVehicleState(appState.selectedVehicleId)
  ]);

  if (cmdRes.ok) {
    appState.catalog = resolveActiveCatalog(cmdRes.data, permittedCodes);
    appState.catalogLoadedFromBackend = true;
    ui.renderCatalogAndControls(appState.catalog, handleTactileCommand);
    ui.appendLog(
      'success',
      `Catálogo RDS cargado para unidad ${appState.selectedVehicleId}: ${appState.catalog.allowedCodes.size} comandos permitidos (cabina 3/4: ${appState.catalog.cabinSupport.supported ? 'activa' : 'no permitida'}, lateral 8/9: ${appState.catalog.lateralSupport.supported ? 'activo' : 'no permitido'}).`
    );
  } else {
    appState.catalogLoadedFromBackend = false;
    ui.appendLog('error', `No se pudo cargar catálogo de unidad ${appState.selectedVehicleId}: ${cmdRes.message}`);
  }

  if (stateRes.ok) {
    ui.renderVehicleState(stateRes.currentState);
  }

  if (apiClient.hasToken()) {
    wsClient.connect({
      vehicleId: appState.selectedVehicleId,
      token: apiClient.getToken()
    });
  }
  refreshRequirementsUi();
}

async function hydrateAuthenticatedSession() {
  const meRes = await apiClient.getMe();
  if (!meRes.ok) {
    handleUnauthorizedSession();
    return false;
  }

  appState.user = meRes.data?.usuario ?? meRes.data;
  const vehRes = await apiClient.getMyVehicles();
  appState.vehicles = Array.isArray(vehRes.data) ? vehRes.data : [];

  if (appState.vehicles.length > 0) {
    const hasDefault = appState.vehicles.some(
      (v) => Number(v.id_vehiculo) === API_CONFIG.DEFAULT_VEHICLE_ID
    );
    appState.selectedVehicleId = hasDefault
      ? API_CONFIG.DEFAULT_VEHICLE_ID
      : Number(appState.vehicles[0].id_vehiculo);
  } else {
    appState.selectedVehicleId = API_CONFIG.DEFAULT_VEHICLE_ID;
  }

  ui.renderAuthState({
    authenticated: true,
    user: appState.user,
    vehicles: appState.vehicles,
    selectedVehicleId: appState.selectedVehicleId
  });

  await loadVehicleCatalogAndState(appState.selectedVehicleId);
  return true;
}

async function handleUnauthorizedSession() {
  apiClient.clearToken();
  wsClient.disconnect({ reason: 'SESION_INVALIDA', silent: true });
  appState.user = null;
  appState.vehicles = [];
  appState.catalogLoadedFromBackend = false;

  if (!commandController.modoLocal) {
    await commandController.desarmar('SESION_EXPIRADA', { attemptStop: false });
  }

  ui.renderAuthState({
    authenticated: false,
    user: null,
    vehicles: [],
    selectedVehicleId: appState.selectedVehicleId
  });
  refreshRequirementsUi();
}

async function handleTactileCommand(code, meta) {
  const numericCode = Number(code);
  if (
    !commandController.modoLocal &&
    !appState.catalog.allowedCodes.has(numericCode)
  ) {
    ui.appendLog('warn', `Comando ${numericCode} (${meta.key}) no permitido en catálogo.`);
    return;
  }

  const res = await commandController.sendManualCommand(numericCode, {
    key: meta.key,
    label: meta.label,
    reason: 'BOTON_TACTIL'
  });

  if (res.ok && (numericCode === COMMAND_CODES.GRUA_SUBIR || numericCode === COMMAND_CODES.GRUA_BAJAR)) {
    const pulseMs = appState.sensorConfig.cranePulseMs;
    const cmdEpoch = commandController.getSnapshot().epoch;
    globalThis.setTimeout(() => {
      if (commandController.getSnapshot().epoch === cmdEpoch) {
        commandController.sendManualCommand(COMMAND_CODES.PARAR, {
          key: 'PARAR',
          label: 'Parar',
          reason: 'FIN_PULSO_TACTIL_GRUA'
        });
      }
    }, pulseMs);
  }
}

function bindEvents() {
  ui.el.btnCheckHealth.addEventListener('click', () => {
    checkHealth();
  });

  ui.el.btnStopEmergency.addEventListener('click', () => {
    commandController.emergenciaStop('BOTON_DETENER', { disarm: true });
  });

  ui.el.btnToggleSensors.addEventListener('click', async () => {
    if (sensorManager.isActive()) {
      await commandController.detener('DESACTIVACION_SENSORES');
      sensorManager.stop();
      stopControllerTickLoop();
      ui.renderSimulatorControls(false);
      return;
    }

    const res = await sensorManager.startFromUserGesture();
    if (res.ok) {
      appState.calibration = null;
      appState.orientationState = createOrientationState();
      appState.shakeState = createShakeState();
      ui.renderCalibration(null);
      commandController.iniciar();
      startControllerTickLoop();
    }
  });

  ui.el.btnCalibrate.addEventListener('click', () => {
    calibrateNeutralNow();
  });

  ui.el.toggleRemoteMode.addEventListener('change', async (ev) => {
    const wantsRemote = Boolean(ev.target.checked);
    if (wantsRemote && sensorManager.isSimulatorActive()) {
      ev.target.checked = false;
      ui.appendLog(
        'warn',
        'Bloqueado: el Simulador de Escritorio es SOLO LOCAL y no puede enviar comandos remotos.'
      );
      return;
    }
    await commandController.setModoLocal(!wantsRemote);
  });

  // Botón de habilitación mantenida (deadman switch)
  const holdBtn = ui.el.btnHoldEnable;
  holdBtn.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    if (holdBtn.setPointerCapture) {
      try {
        holdBtn.setPointerCapture(ev.pointerId);
      } catch {
        // ignorar si no soporta captura
      }
    }
    commandController.setHoldEnabled(true, performance.now());
  });

  const releaseHold = () => {
    commandController.setHoldEnabled(false, performance.now());
  };

  holdBtn.addEventListener('pointerup', releaseHold);
  holdBtn.addEventListener('pointercancel', releaseHold);
  holdBtn.addEventListener('lostpointercapture', releaseHold);

  // Atajos de teclado: Space / Escape -> STOP inmediato; tecla H sostenida -> habilitación mantenida
  window.addEventListener('keydown', (ev) => {
    const tag = ev.target?.tagName?.toUpperCase();
    const isInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    if (isInput) {
      return;
    }

    if (ev.code === 'Space' || ev.code === 'Escape') {
      ev.preventDefault();
      commandController.emergenciaStop(`TECLA_${ev.code.toUpperCase()}`, { disarm: true });
      return;
    }

    if (ev.code === 'KeyH' && !ev.repeat && !appState.keyHoldActive) {
      appState.keyHoldActive = true;
      commandController.setHoldEnabled(true, performance.now());
    }
  });

  window.addEventListener('keyup', (ev) => {
    if (ev.code === 'KeyH' && appState.keyHoldActive) {
      appState.keyHoldActive = false;
      commandController.setHoldEnabled(false, performance.now());
    }
  });

  // Ajustes de sensibilidad e inversión
  const updateRangeConfig = (inputEl, outEl, key, suffix, scale = 1) => {
    inputEl.addEventListener('input', () => {
      const val = Number(inputEl.value);
      appState.sensorConfig[key] = val;
      outEl.textContent = scale === 0.1 ? `${val.toFixed(1)}${suffix}` : `${val}${suffix}`;
      commandController.updateConfig({
        stabilityMs: appState.sensorConfig.stabilityMs,
        cranePulseMs: appState.sensorConfig.cranePulseMs
      });
      processEvaluationCycle(performance.now());
    });
  };

  updateRangeConfig(ui.el.rangeTrackDeadzone, ui.el.outTrackDeadzone, 'trackDeadzoneDeg', '°');
  updateRangeConfig(ui.el.rangeCabinDeadzone, ui.el.outCabinDeadzone, 'cabinDeadzoneDeg', '°');
  updateRangeConfig(ui.el.rangeStability, ui.el.outStability, 'stabilityMs', ' ms');
  updateRangeConfig(ui.el.rangeShakeThreshold, ui.el.outShakeThreshold, 'shakeThresholdMs2', ' m/s²', 0.1);
  updateRangeConfig(ui.el.rangeShakeCooldown, ui.el.outShakeCooldown, 'shakeCooldownMs', ' ms');
  updateRangeConfig(ui.el.rangeCranePulse, ui.el.outCranePulse, 'cranePulseMs', ' ms');

  ui.el.toggleInvertBeta.addEventListener('change', (e) => {
    appState.sensorConfig.invertBeta = Boolean(e.target.checked);
    processEvaluationCycle(performance.now());
  });
  ui.el.toggleInvertGamma.addEventListener('change', (e) => {
    appState.sensorConfig.invertGamma = Boolean(e.target.checked);
    processEvaluationCycle(performance.now());
  });
  ui.el.toggleInvertAlpha.addEventListener('change', (e) => {
    appState.sensorConfig.invertAlpha = Boolean(e.target.checked);
    processEvaluationCycle(performance.now());
  });

  ui.el.btnResetSettings.addEventListener('click', () => {
    appState.sensorConfig = { ...DEFAULT_SENSOR_CONFIG };
    ui.syncSettingsInputs(appState.sensorConfig);
    commandController.updateConfig({
      stabilityMs: appState.sensorConfig.stabilityMs,
      cranePulseMs: appState.sensorConfig.cranePulseMs
    });
    ui.appendLog('info', 'Ajustes de sensibilidad restaurados a valores por defecto.');
    processEvaluationCycle(performance.now());
  });

  // Simulador de escritorio (SOLO LOCAL)
  ui.el.btnSimToggle.addEventListener('click', async () => {
    if (sensorManager.isSimulatorActive()) {
      await commandController.detener('SIMULADOR_DETENIDO');
      sensorManager.stop();
      stopControllerTickLoop();
      ui.renderSimulatorControls(false);
      return;
    }

    if (!commandController.modoLocal) {
      await commandController.setModoLocal(true);
    }

    sensorManager.startSimulator({
      alpha: Number(ui.el.simAlpha.value),
      beta: Number(ui.el.simBeta.value),
      gamma: Number(ui.el.simGamma.value),
      screenAngle: Number(ui.el.simScreenAngle.value)
    });
    appState.calibration = createOrientationCalibration({
      alpha: 0,
      beta: 0,
      gamma: 0,
      screenAngle: Number(ui.el.simScreenAngle.value),
      timestampMs: performance.now()
    });
    appState.orientationState = createOrientationState();
    appState.shakeState = createShakeState();
    ui.renderCalibration(appState.calibration);
    ui.renderSimulatorControls(true);
    commandController.iniciar();
    startControllerTickLoop();
  });

  ui.el.btnSimNeutral.addEventListener('click', () => {
    ui.el.simBeta.value = '0';
    ui.el.simGamma.value = '0';
    ui.el.simAlpha.value = '0';
    ui.el.outSimBeta.textContent = '0°';
    ui.el.outSimGamma.textContent = '0°';
    ui.el.outSimAlpha.textContent = '0°';
    sensorManager.setSimulatedValues({ alpha: 0, beta: 0, gamma: 0 });
  });

  ui.el.btnSimShakeUp.addEventListener('click', () => {
    sensorManager.injectSimulatedShake('UP');
  });

  ui.el.btnSimShakeDown.addEventListener('click', () => {
    sensorManager.injectSimulatedShake('DOWN');
  });

  const syncSimSliders = () => {
    const alpha = Number(ui.el.simAlpha.value);
    const beta = Number(ui.el.simBeta.value);
    const gamma = Number(ui.el.simGamma.value);
    const screenAngle = Number(ui.el.simScreenAngle.value);
    ui.el.outSimAlpha.textContent = `${alpha}°`;
    ui.el.outSimBeta.textContent = `${beta}°`;
    ui.el.outSimGamma.textContent = `${gamma}°`;
    sensorManager.setSimulatedValues({ alpha, beta, gamma, screenAngle });
  };

  ui.el.simBeta.addEventListener('input', syncSimSliders);
  ui.el.simGamma.addEventListener('input', syncSimSliders);
  ui.el.simAlpha.addEventListener('input', syncSimSliders);
  ui.el.simScreenAngle.addEventListener('change', syncSimSliders);

  // Autenticación y vehículo
  ui.el.loginForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const correo = ui.el.inputEmail.value.trim();
    const password = ui.el.inputPassword.value;
    if (!correo || !password) {
      return;
    }

    ui.el.btnLogin.disabled = true;
    const res = await apiClient.login({ correo, password });
    ui.el.inputPassword.value = '';

    if (!res.ok) {
      ui.el.btnLogin.disabled = false;
      ui.appendLog('error', `Error de login (${res.status || res.errorType}): ${res.message}`);
      return;
    }

    ui.appendLog('success', 'Sesión autenticada correctamente.');
    await checkHealth();
    await hydrateAuthenticatedSession();
  });

  ui.el.btnLogout.addEventListener('click', async () => {
    await commandController.desarmar('LOGOUT_USUARIO', { attemptStop: true });
    wsClient.disconnect({ reason: 'LOGOUT' });
    await apiClient.logout();
    appState.user = null;
    appState.vehicles = [];
    appState.catalogLoadedFromBackend = false;
    ui.renderAuthState({
      authenticated: false,
      user: null,
      vehicles: [],
      selectedVehicleId: appState.selectedVehicleId
    });
    refreshRequirementsUi();
    ui.appendLog('info', 'Sesión cerrada.');
  });

  ui.el.selectVehicle.addEventListener('change', async (ev) => {
    const nextId = Number(ev.target.value);
    await commandController.desarmar('CAMBIO_VEHICULO', { attemptStop: true });
    await loadVehicleCatalogAndState(nextId);
  });

  ui.el.btnRefreshState.addEventListener('click', async () => {
    const res = await apiClient.getVehicleState(appState.selectedVehicleId);
    if (res.ok) {
      ui.renderVehicleState(res.currentState);
      ui.appendLog('info', `Estado actual consultado en /estado/${appState.selectedVehicleId}.`);
    } else {
      ui.appendLog('warn', `Error consultando /estado: ${res.message}`);
    }
  });

  ui.el.btnClearLog.addEventListener('click', () => {
    ui.clearLog();
  });

  // Seguridad de ciclo de vida del navegador
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      appState.keyHoldActive = false;
      if (commandController.holdEnabled || !commandController.modoLocal) {
        commandController.onExternalFault('PESTANA_OCULTA', {
          attemptRemoteStop: !commandController.modoLocal && commandAdapter.canAttemptStop()
        });
      }
    }
  });

  window.addEventListener('pagehide', () => {
    appState.keyHoldActive = false;
    commandController.onExternalFault('PAGEHIDE', {
      attemptRemoteStop: !commandController.modoLocal && commandAdapter.canAttemptStop()
    });
    sensorManager.stop({ silent: true });
  });

  window.addEventListener('blur', () => {
    appState.keyHoldActive = false;
    if (commandController.holdEnabled) {
      commandController.setHoldEnabled(false, performance.now());
    }
  });

  window.addEventListener('offline', () => {
    ui.appendLog('error', 'Evento offline del navegador: sin conexión de red.');
    refreshRequirementsUi();
    if (!commandController.modoLocal) {
      commandController.onExternalFault('NAVEGADOR_OFFLINE', {
        attemptRemoteStop: false
      });
    }
  });

  window.addEventListener('online', () => {
    ui.appendLog('info', 'Conexión de red restaurada (revisa /salud y WSS; nunca se reenvían comandos).');
    refreshRequirementsUi();
    checkHealth();
  });
}

async function bootstrap() {
  ui.syncSettingsInputs(appState.sensorConfig);
  ui.renderCatalogAndControls(appState.catalog, handleTactileCommand);
  ui.renderControllerSnapshot(commandController.getSnapshot(), { simulatorActive: false });
  ui.renderSensorSnapshot(sensorManager.getSnapshot());
  ui.renderSimulatorControls(false);
  ui.renderWsStatus(WS_STATUS.DISCONNECTED);
  ui.renderHealth(appState.health);
  ui.renderAuthState({
    authenticated: false,
    user: null,
    vehicles: [],
    selectedVehicleId: appState.selectedVehicleId
  });
  refreshRequirementsUi();

  bindEvents();
  ui.appendLog('info', 'Laboratorio 5.2 inicializado en DESARMADO / Modo Local.');

  await checkHealth();
  if (apiClient.hasToken()) {
    ui.appendLog('info', 'Token encontrado en sessionStorage; validando /auth/me...');
    await hydrateAuthenticatedSession();
  }
}

bootstrap();
