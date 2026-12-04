/**
 * Capa de presentación DOM para Práctica 5.2 (mobile-first).
 * Todos los datos remotos o dinámicos se insertan exclusivamente con `textContent`.
 */

import {
  DEFAULT_SENSOR_CONFIG,
  KNOWN_CATALOG,
  TACTILE_MECHANISM_CODES,
  CRANE_PULSE_CODES,
  formatLocalTime,
  maskTokenInText
} from './config.js';
import { CONTROLLER_STATES } from './command-controller.js';
import { WS_STATUS } from './ws-client.js';

const SYSTEM_BADGE_MAP = {
  [CONTROLLER_STATES.DESARMADO]: 'text-bg-secondary',
  [CONTROLLER_STATES.LOCAL]: 'text-bg-info',
  [CONTROLLER_STATES.ARMADO]: 'text-bg-success',
  [CONTROLLER_STATES.ENVIANDO]: 'text-bg-warning',
  [CONTROLLER_STATES.ERROR]: 'text-bg-danger'
};

const WS_BADGE_MAP = {
  [WS_STATUS.DISCONNECTED]: 'text-bg-secondary',
  [WS_STATUS.CONNECTING]: 'text-bg-warning',
  [WS_STATUS.CONNECTED]: 'text-bg-success',
  [WS_STATUS.RECONNECTING]: 'text-bg-warning',
  [WS_STATUS.AUTH_ERROR]: 'text-bg-danger',
  [WS_STATUS.ERROR]: 'text-bg-danger'
};

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function setBadge(el, text, badgeClass) {
  if (!el) {
    return;
  }
  el.textContent = text;
  el.className = `badge ${badgeClass}`;
}

export class UiController {
  constructor() {
    this.el = {
      badgeSystem: document.getElementById('badge-system'),
      badgeSensors: document.getElementById('badge-sensors'),
      badgeWss: document.getElementById('badge-wss'),
      badgeApi: document.getElementById('badge-api'),
      badgeRds: document.getElementById('badge-rds'),
      badgeMode: document.getElementById('badge-mode'),
      badgeCalibration: document.getElementById('badge-calibration'),
      badgeAuth: document.getElementById('badge-auth'),
      armRequirements: document.getElementById('arm-requirements'),

      btnCheckHealth: document.getElementById('btn-check-health'),
      btnStopEmergency: document.getElementById('btn-stop-emergency'),
      btnToggleSensors: document.getElementById('btn-toggle-sensors'),
      btnCalibrate: document.getElementById('btn-calibrate'),
      toggleRemoteMode: document.getElementById('toggle-remote-mode'),
      labelRemoteStatus: document.getElementById('label-remote-status'),
      btnHoldEnable: document.getElementById('btn-hold-enable'),

      valScreenAngle: document.getElementById('val-screen-angle'),
      screenWarning: document.getElementById('screen-warning'),
      valShakeStatus: document.getElementById('val-shake-status'),
      valShakeSource: document.getElementById('val-shake-source'),

      phoneModel3d: document.getElementById('phone-model-3d'),
      phoneTiltBadge: document.getElementById('phone-tilt-badge'),
      visBeta: document.getElementById('vis-beta'),
      visGamma: document.getElementById('vis-gamma'),
      compassNeedle: document.getElementById('compass-needle'),
      visAlpha: document.getElementById('vis-alpha'),
      visCabinState: document.getElementById('vis-cabin-state'),
      azMeterFill: document.getElementById('az-meter-fill'),
      visAzWorld: document.getElementById('vis-az-world'),

      valEulerTriplet: document.getElementById('val-euler-triplet'),
      valRelTriplet: document.getElementById('val-rel-triplet'),
      valAccelTriplet: document.getElementById('val-accel-triplet'),
      valCalDetail: document.getElementById('val-cal-detail'),

      telGesture: document.getElementById('tel-gesture'),
      telGestureMeta: document.getElementById('tel-gesture-meta'),
      telRequested: document.getElementById('tel-requested'),
      telRequestedMeta: document.getElementById('tel-requested-meta'),
      telHttp: document.getElementById('tel-http'),
      telHttpMeta: document.getElementById('tel-http-meta'),
      telWss: document.getElementById('tel-wss'),
      telWssMeta: document.getElementById('tel-wss-meta'),

      catalogSummaryBadge: document.getElementById('catalog-summary-badge'),
      tactileControlsGrid: document.getElementById('tactile-controls-grid'),

      rangeTrackDeadzone: document.getElementById('range-track-deadzone'),
      outTrackDeadzone: document.getElementById('out-track-deadzone'),
      rangeCabinDeadzone: document.getElementById('range-cabin-deadzone'),
      outCabinDeadzone: document.getElementById('out-cabin-deadzone'),
      rangeStability: document.getElementById('range-stability'),
      outStability: document.getElementById('out-stability'),
      rangeShakeThreshold: document.getElementById('range-shake-threshold'),
      outShakeThreshold: document.getElementById('out-shake-threshold'),
      rangeShakeCooldown: document.getElementById('range-shake-cooldown'),
      outShakeCooldown: document.getElementById('out-shake-cooldown'),
      rangeCranePulse: document.getElementById('range-crane-pulse'),
      outCranePulse: document.getElementById('out-crane-pulse'),
      toggleInvertBeta: document.getElementById('toggle-invert-beta'),
      toggleInvertGamma: document.getElementById('toggle-invert-gamma'),
      toggleInvertAlpha: document.getElementById('toggle-invert-alpha'),
      btnResetSettings: document.getElementById('btn-reset-settings'),

      btnSimToggle: document.getElementById('btn-sim-toggle'),
      btnSimNeutral: document.getElementById('btn-sim-neutral'),
      btnSimShakeUp: document.getElementById('btn-sim-shake-up'),
      btnSimShakeDown: document.getElementById('btn-sim-shake-down'),
      simBeta: document.getElementById('sim-beta'),
      outSimBeta: document.getElementById('out-sim-beta'),
      simGamma: document.getElementById('sim-gamma'),
      outSimGamma: document.getElementById('out-sim-gamma'),
      simAlpha: document.getElementById('sim-alpha'),
      outSimAlpha: document.getElementById('out-sim-alpha'),
      simScreenAngle: document.getElementById('sim-screen-angle'),

      loginForm: document.getElementById('login-form'),
      inputEmail: document.getElementById('input-email'),
      inputPassword: document.getElementById('input-password'),
      btnLogin: document.getElementById('btn-login'),
      btnLogout: document.getElementById('btn-logout'),
      selectVehicle: document.getElementById('select-vehicle'),
      valVehicleState: document.getElementById('val-vehicle-state'),
      btnRefreshState: document.getElementById('btn-refresh-state'),

      diagnosticConsole: document.getElementById('diagnostic-console'),
      btnClearLog: document.getElementById('btn-clear-log')
    };

    this.tactileButtonsByCode = new Map();
  }

  renderControllerSnapshot(snapshot, { simulatorActive = false } = {}) {
    const state = snapshot?.state ?? CONTROLLER_STATES.DESARMADO;
    setBadge(this.el.badgeSystem, state, SYSTEM_BADGE_MAP[state] ?? 'text-bg-secondary');

    if (simulatorActive) {
      setBadge(this.el.badgeMode, 'SIMULADOR DE ESCRITORIO · SOLO LOCAL', 'text-bg-warning');
    } else if (snapshot?.modoLocal) {
      setBadge(this.el.badgeMode, 'MODO LOCAL (SIN ENVÍO)', 'text-bg-info');
    } else {
      setBadge(this.el.badgeMode, 'MODO REMOTO (BACKEND)', 'text-bg-success');
    }

    this.el.toggleRemoteMode.checked = !snapshot?.modoLocal;
    this.el.toggleRemoteMode.disabled = simulatorActive;
    this.el.labelRemoteStatus.textContent = simulatorActive
      ? 'bloqueado por simulador local'
      : snapshot?.modoLocal
        ? 'desactivado · Modo Local'
        : 'habilitado · Envío Remoto';

    const held = Boolean(snapshot?.holdEnabled);
    this.el.btnHoldEnable.classList.toggle('is-held', held);
    this.el.btnHoldEnable.setAttribute('aria-pressed', held ? 'true' : 'false');
    this.el.btnHoldEnable.textContent = held
      ? 'HABILITACIÓN ACTIVA (suelta para PARAR 5)'
      : 'MANTENER PRESIONADO PARA MOVER (Habilitación mantenida · Tecla H)';
  }

  renderSensorSnapshot(sensorSnap) {
    if (!sensorSnap?.active) {
      setBadge(this.el.badgeSensors, 'INACTIVOS', 'text-bg-secondary');
      this.el.btnToggleSensors.textContent = 'Activar sensores';
      this.el.btnToggleSensors.className = 'btn btn-primary fw-semibold';
      this.el.btnCalibrate.disabled = true;
      this.el.valShakeSource.textContent = 'Inactivo';
      return;
    }

    if (sensorSnap.isSimulator) {
      setBadge(this.el.badgeSensors, 'SIMULADOR LOCAL', 'text-bg-warning');
    } else {
      setBadge(this.el.badgeSensors, 'ACTIVOS', 'text-bg-success');
    }

    this.el.btnToggleSensors.textContent = sensorSnap.isSimulator
      ? 'Detener simulador'
      : 'Desactivar sensores';
    this.el.btnToggleSensors.className = 'btn btn-outline-danger fw-semibold';
    this.el.btnCalibrate.disabled = false;

    if (!sensorSnap.shakeAvailable) {
      this.el.valShakeSource.textContent = sensorSnap.usingGravityFallback
        ? 'Calibrando gravedad (sacudida inhabilitada aún)'
        : 'No disponible (sin aceleración válida)';
    } else {
      this.el.valShakeSource.textContent = sensorSnap.usingGravityFallback
        ? 'Estimador gravedad pasa-bajos activo'
        : 'Aceleración lineal nativa activa';
    }
  }

  renderSimulatorControls(active) {
    this.el.btnSimToggle.textContent = active ? 'Detener simulador local' : 'Iniciar simulador local';
    this.el.btnSimToggle.className = active
      ? 'btn btn-sm btn-warning fw-semibold'
      : 'btn btn-sm btn-outline-warning fw-semibold';
    this.el.btnSimNeutral.disabled = !active;
    this.el.btnSimShakeUp.disabled = !active;
    this.el.btnSimShakeDown.disabled = !active;
    this.el.simBeta.disabled = !active;
    this.el.simGamma.disabled = !active;
    this.el.simAlpha.disabled = !active;
    this.el.simScreenAngle.disabled = !active;
  }

  renderHealth({ apiStatus, rdsStatus }) {
    setBadge(
      this.el.badgeApi,
      apiStatus ?? 'Sin verificar',
      apiStatus === 'DISPONIBLE'
        ? 'text-bg-success'
        : apiStatus === 'NO_DISPONIBLE'
          ? 'text-bg-danger'
          : 'text-bg-secondary'
    );

    setBadge(
      this.el.badgeRds,
      rdsStatus ?? 'Sin verificar',
      rdsStatus === 'DISPONIBLE'
        ? 'text-bg-success'
        : rdsStatus === 'NO_DISPONIBLE'
          ? 'text-bg-danger'
          : 'text-bg-secondary'
    );
  }

  renderWsStatus(status) {
    setBadge(
      this.el.badgeWss,
      status ?? WS_STATUS.DISCONNECTED,
      WS_BADGE_MAP[status] ?? 'text-bg-secondary'
    );
  }

  renderAuthState({ authenticated, user, vehicles = [], selectedVehicleId = 1 }) {
    if (authenticated && user) {
      const label = user.nombre ? `${user.nombre} (${user.rol ?? 'USER'})` : 'AUTENTICADO';
      setBadge(this.el.badgeAuth, label, 'text-bg-success');
      this.el.btnLogin.disabled = true;
      this.el.btnLogout.disabled = false;
      this.el.selectVehicle.disabled = false;
      this.el.btnRefreshState.disabled = false;
    } else {
      setBadge(this.el.badgeAuth, 'SIN SESIÓN', 'text-bg-secondary');
      this.el.btnLogin.disabled = false;
      this.el.btnLogout.disabled = true;
      this.el.selectVehicle.disabled = true;
      this.el.btnRefreshState.disabled = true;
    }

    this.el.selectVehicle.textContent = '';
    if (vehicles.length > 0) {
      for (const v of vehicles) {
        const option = document.createElement('option');
        option.value = String(v.id_vehiculo);
        const modelo = v.modelo_nombre ? ` · ${v.modelo_nombre}` : '';
        option.textContent = `${v.id_vehiculo} · ${v.nombre ?? 'Unidad'}${modelo}`;
        if (Number(v.id_vehiculo) === Number(selectedVehicleId)) {
          option.selected = true;
        }
        this.el.selectVehicle.appendChild(option);
      }
    } else {
      const option = document.createElement('option');
      option.value = String(selectedVehicleId || 1);
      option.textContent = `${selectedVehicleId || 1} · EXC-RC-01 (por defecto)`;
      this.el.selectVehicle.appendChild(option);
    }
  }

  renderArmRequirements(reasons = [], { modoLocal = true } = {}) {
    if (modoLocal) {
      this.el.armRequirements.className = 'small text-info';
      this.el.armRequirements.textContent =
        reasons.length > 0
          ? `Modo Local: ${reasons.join(' · ')}`
          : 'Modo Local listo: mantén presionado el botón de habilitación para probar gestos sin red.';
      return;
    }

    if (reasons.length === 0) {
      this.el.armRequirements.className = 'small text-success';
      this.el.armRequirements.textContent =
        'Precondiciones remotas completas. Coloca el teléfono en neutral y mantén habilitación para armar.';
    } else {
      this.el.armRequirements.className = 'small text-warning-emphasis';
      this.el.armRequirements.textContent = `Requisitos pendientes para envío remoto: ${reasons.join(' · ')}`;
    }
  }

  renderCalibration(calibration) {
    if (!calibration || !calibration.valid) {
      setBadge(this.el.badgeCalibration, 'SIN CALIBRAR', 'text-bg-secondary');
      this.el.valCalDetail.textContent = 'Pendiente';
      this.el.valCalDetail.className = 'metric-value d-block text-secondary';
      return;
    }

    setBadge(this.el.badgeCalibration, 'CALIBRADO', 'text-bg-success');
    const a0 = calibration.alphaAvailable ? `${calibration.alpha0.toFixed(1)}°` : 'N/A';
    this.el.valCalDetail.textContent = `α₀ ${a0} · β₀ ${calibration.beta0.toFixed(1)}° · γ₀ ${calibration.gamma0.toFixed(1)}°`;
    this.el.valCalDetail.className = 'metric-value d-block text-success';
  }

  renderOrientationEvaluation(evalResult) {
    const t = evalResult?.telemetry;
    if (!t) {
      return;
    }

    const aRaw = t.alphaRaw !== null ? `${t.alphaRaw.toFixed(1)}` : 'N/A';
    const bRaw = t.betaRaw !== null ? `${t.betaRaw.toFixed(1)}` : 'N/A';
    const gRaw = t.gammaRaw !== null ? `${t.gammaRaw.toFixed(1)}` : 'N/A';
    this.el.valEulerTriplet.textContent = `${aRaw} / ${bRaw} / ${gRaw}`;

    const aRel = t.alphaAvailable ? `${t.alphaRel.toFixed(1)}` : 'N/A';
    this.el.valRelTriplet.textContent = `${aRel} / ${t.betaRel.toFixed(1)} / ${t.gammaRel.toFixed(1)}`;

    this.el.visBeta.textContent = `${t.betaRel.toFixed(1)}°`;
    this.el.visGamma.textContent = `${t.gammaRel.toFixed(1)}°`;
    this.el.visAlpha.textContent = t.alphaAvailable ? `${t.alphaRel.toFixed(1)}°` : 'N/A';

    // Silueta 3D del teléfono (limitada visualmente a ±40°)
    const rotX = clamp(-t.betaRel, -40, 40);
    const rotY = clamp(t.gammaRel, -40, 40);
    this.el.phoneModel3d.style.transform = `rotateX(${rotX.toFixed(1)}deg) rotateY(${rotY.toFixed(1)}deg)`;
    this.el.phoneModel3d.classList.toggle('is-active-tilt', !evalResult.isNeutral && !evalResult.catalogBlocked);
    this.el.phoneModel3d.classList.toggle('is-blocked', Boolean(evalResult.catalogBlocked));
    this.el.phoneTiltBadge.textContent = evalResult.gestureId ?? 'NEUTRAL';

    // Brújula relativa SVG (-180..180)
    const compassDeg = t.alphaAvailable ? t.alphaRel : 0;
    this.el.compassNeedle.setAttribute('transform', `rotate(${compassDeg.toFixed(1)} 90 90)`);

    if (
      evalResult.catalogBlocked &&
      (evalResult.gestureId === 'GIRAR_IZQUIERDA' || evalResult.gestureId === 'GIRAR_DERECHA')
    ) {
      this.el.visCabinState.textContent = `${evalResult.gestureId}: no permitido en RDS`;
      this.el.visCabinState.className = 'text-warning';
    } else if (evalResult.gestureId === 'GIRAR_IZQUIERDA') {
      this.el.visCabinState.textContent = 'GIRAR_IZQUIERDA · 3';
      this.el.visCabinState.className = 'text-success fw-semibold';
    } else if (evalResult.gestureId === 'GIRAR_DERECHA') {
      this.el.visCabinState.textContent = 'GIRAR_DERECHA · 4';
      this.el.visCabinState.className = 'text-success fw-semibold';
    } else if (t.alphaAvailable && Math.abs(t.alphaRel) > 15) {
      this.el.visCabinState.textContent =
        t.alphaRel > 0 ? 'GIRAR_IZQUIERDA · 3' : 'GIRAR_DERECHA · 4';
      this.el.visCabinState.className = 'text-info fw-semibold';
    } else {
      this.el.visCabinState.textContent = 'NEUTRAL (±15°)';
      this.el.visCabinState.className = 'text-secondary';
    }

    // Orientación de pantalla
    const modeLabel = t.isPortrait ? 'Retrato' : 'Horizontal';
    this.el.valScreenAngle.textContent = `${t.screenAngle}° (${modeLabel})`;
    if (t.orientationWarning) {
      this.el.screenWarning.textContent = t.orientationWarning;
      this.el.screenWarning.classList.remove('d-none');
    } else {
      this.el.screenWarning.textContent = '';
      this.el.screenWarning.classList.add('d-none');
    }

    // Etapa 1: Gesto detectado
    this.el.telGesture.textContent = evalResult.gestureId ?? 'NEUTRAL';
    if (evalResult.catalogBlocked) {
      this.el.telGesture.className = 'telemetry-value text-warning';
      this.el.telGestureMeta.textContent =
        evalResult.blockedReason ?? 'Comando no permitido en el catálogo activo.';
    } else if (evalResult.isStale) {
      this.el.telGesture.className = 'telemetry-value text-danger';
      this.el.telGestureMeta.textContent = `Muestra obsoleta (${Math.round(t.sampleAgeMs)} ms)`;
    } else if (evalResult.conflict) {
      this.el.telGesture.className = 'telemetry-value text-warning';
      this.el.telGestureMeta.textContent = 'Conflicto entre ejes → PARAR (5)';
    } else if (evalResult.isNeutral) {
      this.el.telGesture.className = 'telemetry-value text-info';
      this.el.telGestureMeta.textContent = 'Dentro de zona neutral';
    } else {
      this.el.telGesture.className = 'telemetry-value text-success';
      this.el.telGestureMeta.textContent = `Código candidato: ${evalResult.commandCode}`;
    }
  }

  renderMotionSample(motionSample, shakeResult) {
    const accel = motionSample?.accel;
    if (accel && Number.isFinite(accel.x) && Number.isFinite(accel.y) && Number.isFinite(accel.z)) {
      this.el.valAccelTriplet.textContent = `${accel.x.toFixed(2)} / ${accel.y.toFixed(2)} / ${accel.z.toFixed(2)}`;
    } else {
      this.el.valAccelTriplet.textContent = 'N/A / N/A / N/A';
    }

    const az = Number.isFinite(shakeResult?.azWorld) ? shakeResult.azWorld : 0;
    this.el.visAzWorld.textContent = `${az.toFixed(2)} m/s²`;

    // Barra bipolar (-12 a +12 m/s²)
    const pct = clamp((Math.abs(az) / 12) * 50, 0, 50);
    if (az >= 0) {
      this.el.azMeterFill.style.left = '50%';
      this.el.azMeterFill.style.width = `${pct.toFixed(1)}%`;
      this.el.azMeterFill.className = 'az-meter-fill bg-success';
    } else {
      this.el.azMeterFill.style.left = `${(50 - pct).toFixed(1)}%`;
      this.el.azMeterFill.style.width = `${pct.toFixed(1)}%`;
      this.el.azMeterFill.className = 'az-meter-fill bg-info';
    }

    if (shakeResult) {
      const label = shakeResult.pulseActive
        ? `PULSO ACTIVO (${shakeResult.activePulse?.gestureId ?? 'GRUA'})`
        : !shakeResult.shakeAvailable
          ? 'NO DISPONIBLE'
          : shakeResult.phase;
      this.el.valShakeStatus.textContent = `Sacudida: ${label}`;
    }
  }

  renderCatalogAndControls(catalog, onCommandClick) {
    const allowedCodes = catalog?.allowedCodes;

    const count = allowedCodes ? allowedCodes.size : 13;
    this.el.catalogSummaryBadge.textContent = `Permitidos: ${count}`;

    this.el.tactileControlsGrid.textContent = '';
    this.tactileButtonsByCode.clear();

    const tactileCodes = [...CRANE_PULSE_CODES, ...TACTILE_MECHANISM_CODES];
    for (const code of tactileCodes) {
      const meta = KNOWN_CATALOG[code];
      if (!meta) {
        continue;
      }
      const isAllowed = !allowedCodes || allowedCodes.has(code);

      const col = document.createElement('div');
      col.className = 'col-6 col-md-3 d-grid';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = isAllowed
        ? 'btn btn-outline-info tactile-btn'
        : 'btn btn-outline-secondary tactile-btn';
      btn.disabled = !isAllowed;
      btn.textContent = `${meta.label} (${code})`;
      btn.title = isAllowed
        ? `${meta.key} · ${meta.gestureHint}`
        : `${meta.key} no habilitado para esta unidad`;
      btn.addEventListener('click', () => onCommandClick(code, meta));

      col.appendChild(btn);
      this.el.tactileControlsGrid.appendChild(col);
      this.tactileButtonsByCode.set(code, btn);
    }
  }

  renderTelemetryRequested(payload) {
    this.el.telRequested.textContent = `${payload.key} (${payload.code})`;
    this.el.telRequested.className =
      payload.code === 5 ? 'telemetry-value text-danger' : 'telemetry-value text-info';
    this.el.telRequestedMeta.textContent = `${payload.mode} · ${payload.reason}`;
  }

  renderTelemetryHttp(result) {
    if (result?.local) {
      this.el.telHttp.textContent = `LOCAL (${result.key})`;
      this.el.telHttp.className = 'telemetry-value text-info';
      this.el.telHttpMeta.textContent = 'Simulación local sin petición HTTP';
      return;
    }

    if (result?.ok) {
      this.el.telHttp.textContent = `HTTP ${result.status || 200} OK`;
      this.el.telHttp.className = 'telemetry-value text-success';
      this.el.telHttpMeta.textContent = String(
        result.data?.mensaje ?? result.message ?? 'Movimiento aceptado'
      );
    } else {
      this.el.telHttp.textContent = `ERROR ${result?.status || result?.errorType || 'HTTP'}`;
      this.el.telHttp.className = 'telemetry-value text-danger';
      this.el.telHttpMeta.textContent = String(result?.message ?? 'Error al enviar comando');
    }
  }

  renderTelemetryWss(eventInfo) {
    if (!eventInfo) {
      return;
    }
    this.el.telWss.textContent = `${eventInfo.nombreComando} (${eventInfo.codigoComando ?? '?'})`;
    this.el.telWss.className = 'telemetry-value text-warning';
    this.el.telWssMeta.textContent = `${eventInfo.receivedAtLocal} · Origen: ${eventInfo.origen || 'N/A'} · ${eventInfo.disclaimer}`;
  }

  renderVehicleState(stateObj) {
    if (!stateObj) {
      this.el.valVehicleState.textContent = 'Sin datos';
      return;
    }
    const label =
      stateObj.ultimo_movimiento ??
      stateObj.nombre_comando ??
      stateObj.estado ??
      JSON.stringify(stateObj);
    this.el.valVehicleState.textContent = String(label);
  }

  syncSettingsInputs(cfg) {
    this.el.rangeTrackDeadzone.value = String(cfg.trackDeadzoneDeg);
    this.el.outTrackDeadzone.textContent = `${cfg.trackDeadzoneDeg}°`;

    this.el.rangeCabinDeadzone.value = String(cfg.cabinDeadzoneDeg);
    this.el.outCabinDeadzone.textContent = `${cfg.cabinDeadzoneDeg}°`;

    this.el.rangeStability.value = String(cfg.stabilityMs);
    this.el.outStability.textContent = `${cfg.stabilityMs} ms`;

    this.el.rangeShakeThreshold.value = String(cfg.shakeThresholdMs2);
    this.el.outShakeThreshold.textContent = `${Number(cfg.shakeThresholdMs2).toFixed(1)} m/s²`;

    this.el.rangeShakeCooldown.value = String(cfg.shakeCooldownMs);
    this.el.outShakeCooldown.textContent = `${cfg.shakeCooldownMs} ms`;

    this.el.rangeCranePulse.value = String(cfg.cranePulseMs);
    this.el.outCranePulse.textContent = `${cfg.cranePulseMs} ms`;

    this.el.toggleInvertBeta.checked = Boolean(cfg.invertBeta);
    this.el.toggleInvertGamma.checked = Boolean(cfg.invertGamma);
    this.el.toggleInvertAlpha.checked = Boolean(cfg.invertAlpha);
  }

  appendLog(level, message) {
    const container = this.el.diagnosticConsole;
    if (!container) {
      return;
    }

    const entry = document.createElement('div');
    const levelClass =
      level === 'error'
        ? 'log-error'
        : level === 'warn'
          ? 'log-warn'
          : level === 'success'
            ? 'log-success'
            : 'log-info';
    entry.className = `log-entry ${levelClass}`;
    entry.textContent = `[${formatLocalTime(new Date())}] ${maskTokenInText(message)}`;
    container.appendChild(entry);

    while (container.childElementCount > DEFAULT_SENSOR_CONFIG.maxLogEntries) {
      container.removeChild(container.firstElementChild);
    }
    container.scrollTop = container.scrollHeight;
  }

  clearLog() {
    if (this.el.diagnosticConsole) {
      this.el.diagnosticConsole.textContent = '';
    }
  }
}
