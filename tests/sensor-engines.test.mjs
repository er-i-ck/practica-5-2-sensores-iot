import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COMMAND_CODES,
  DEFAULT_SENSOR_CONFIG,
  maskTokenInText
} from '../js/config.js';
import {
  circularAngleDeltaDeg,
  createOrientationCalibration,
  createOrientationState,
  evaluateOrientation,
  normalizeScreenAngle,
  normalizeSignedAngleDeg
} from '../js/orientation-engine.js';
import {
  computeEulerZXYMatrix,
  createGravityState,
  createShakeState,
  evaluateShake,
  projectLinearAccelerationToWorldZ,
  updateGravityEstimate
} from '../js/shake-engine.js';
import {
  CommandController,
  CONTROLLER_STATES
} from '../js/command-controller.js';
import { resolveActiveCatalog } from '../js/api-client.js';

const REAL_13_COMMANDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14].map((code) => ({
  id_comando: code,
  codigo: code,
  nombre: Object.keys(COMMAND_CODES).find((k) => COMMAND_CODES[k] === code),
  activo: 1
}));

test('1. Normalización angular circular [-180, 180] y cruce 359° <-> 0° en ambos sentidos', () => {
  assert.equal(normalizeSignedAngleDeg(359), -1);
  assert.equal(normalizeSignedAngleDeg(180), 180);
  assert.equal(normalizeSignedAngleDeg(-181), 179);

  // De 359° a 1° (+2°) y de 1° a 359° (-2°)
  assert.equal(circularAngleDeltaDeg(1, 359), 2);
  assert.equal(circularAngleDeltaDeg(359, 1), -2);
  assert.equal(circularAngleDeltaDeg(350, 10), -20);
  assert.equal(circularAngleDeltaDeg(10, 350), 20);

  // EMA circular cruzando 359° -> 2° con referencia en 359°
  const cal = createOrientationCalibration({ alpha: 359, beta: 0, gamma: 0, timestampMs: 100 });
  let state = createOrientationState();
  let res = evaluateOrientation(
    { alpha: 358, beta: 0, gamma: 0, timestampMs: 110 },
    cal,
    { emaAlpha: 0.5 },
    state
  );
  state = res.nextState;
  res = evaluateOrientation(
    { alpha: 2, beta: 0, gamma: 0, timestampMs: 120 },
    cal,
    { emaAlpha: 0.5 },
    state
  );
  assert.ok(Math.abs(res.telemetry.alphaRel) < 5, `Sin salto en cruce 359<->0: ${res.telemetry.alphaRel}`);
});

test('2. Orientación neutral, sin calibrar, límites 10°/15°, EMA e histéresis 3°', () => {
  const uncal = evaluateOrientation({ alpha: 0, beta: 0, gamma: 0, timestampMs: 100 }, null);
  assert.equal(uncal.gestureId, 'UNCALIBRATED');
  assert.equal(uncal.commandCode, COMMAND_CODES.PARAR);
  assert.equal(uncal.isNeutral, true);

  const cal = createOrientationCalibration({ alpha: 10, beta: 20, gamma: 5, timestampMs: 100 });
  const cfg = { emaAlpha: 1, trackDeadzoneDeg: 10, hysteresisDeg: 3 };

  // En el límite exacto < 10° permanece neutral
  let res = evaluateOrientation(
    { alpha: 10, beta: 10.1, gamma: 5, timestampMs: 120 },
    cal,
    cfg,
    createOrientationState()
  );
  assert.equal(res.isNeutral, true);
  assert.equal(res.commandCode, COMMAND_CODES.PARAR);

  // Supera -10° -> AVANZAR (1)
  res = evaluateOrientation(
    { alpha: 10, beta: 9.5, gamma: 5, timestampMs: 140 },
    cal,
    cfg,
    res.nextState
  );
  assert.equal(res.gestureId, 'AVANZAR');
  assert.equal(res.commandCode, COMMAND_CODES.AVANZAR);

  // Ruido que regresa a -8° (dentro de 10°, pero fuera de histéresis 10-3 = 7°) -> mantiene AVANZAR
  res = evaluateOrientation(
    { alpha: 10, beta: 12, gamma: 5, timestampMs: 160 },
    cal,
    cfg,
    res.nextState
  );
  assert.equal(res.gestureId, 'AVANZAR');

  // Regresa dentro de 7° (-6.5°) -> vuelve a NEUTRAL (PARAR 5)
  res = evaluateOrientation(
    { alpha: 10, beta: 13.5, gamma: 5, timestampMs: 180 },
    cal,
    cfg,
    res.nextState
  );
  assert.equal(res.isNeutral, true);
  assert.equal(res.commandCode, COMMAND_CODES.PARAR);
});

test('3. Mapeo de desplazamiento (1, 2, 8, 9), inversión de ejes y remapeo de pantalla (0, 90, 180, 270/-90)', () => {
  assert.equal(normalizeScreenAngle(-90), 270);
  const cal = createOrientationCalibration({ alpha: 0, beta: 0, gamma: 0, timestampMs: 100 });
  const cfg = { emaAlpha: 1, trackDeadzoneDeg: 10 };

  // Retrato 0°: gamma +15 -> DIAG_DER (9); gamma -15 -> DIAG_IZQ (8)
  assert.equal(
    evaluateOrientation({ alpha: 0, beta: 0, gamma: 15, screenAngle: 0, timestampMs: 110 }, cal, cfg).commandCode,
    COMMAND_CODES.DIAG_DER
  );
  assert.equal(
    evaluateOrientation({ alpha: 0, beta: 0, gamma: -15, screenAngle: 0, timestampMs: 110 }, cal, cfg).commandCode,
    COMMAND_CODES.DIAG_IZQ
  );
  // Retrato 0°: beta +15 -> RETROCEDER (2)
  assert.equal(
    evaluateOrientation({ alpha: 0, beta: 15, gamma: 0, screenAngle: 0, timestampMs: 110 }, cal, cfg).commandCode,
    COMMAND_CODES.RETROCEDER
  );

  // Inversión de signo en Beta
  assert.equal(
    evaluateOrientation(
      { alpha: 0, beta: 15, gamma: 0, screenAngle: 0, timestampMs: 110 },
      cal,
      { ...cfg, invertBeta: true }
    ).commandCode,
    COMMAND_CODES.AVANZAR
  );

  // Pantalla rotada 90°: pitch = -gammaRel, roll = betaRel
  const rot90 = evaluateOrientation(
    { alpha: 0, beta: 0, gamma: 16, screenAngle: 90, timestampMs: 110 },
    cal,
    cfg
  );
  assert.equal(rot90.commandCode, COMMAND_CODES.AVANZAR);
  assert.equal(rot90.telemetry.isPortrait, false);
  assert.ok(rot90.telemetry.orientationWarning);

  // Pantalla -90° (270°): pitch = gammaRel, roll = -betaRel
  const rot270 = evaluateOrientation(
    { alpha: 0, beta: 0, gamma: -16, screenAngle: -90, timestampMs: 110 },
    cal,
    cfg
  );
  assert.equal(rot270.commandCode, COMMAND_CODES.AVANZAR);
});

test('4. Conflicto simultáneo entre ejes sin dominancia -> PARAR (5), y valores null/atrasados', () => {
  const cal = createOrientationCalibration({ alpha: 0, beta: 0, gamma: 0, timestampMs: 100 });
  const cfg = { emaAlpha: 1, trackDeadzoneDeg: 10, axisDominanceRatio: 1.35 };

  // Ambos ejes ~15° -> relación 1.0 < 1.35 -> AXIS_CONFLICT -> PARAR (5)
  const conflict = evaluateOrientation(
    { alpha: 0, beta: -15, gamma: 15, timestampMs: 120 },
    cal,
    cfg
  );
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.gestureId, 'AXIS_CONFLICT');
  assert.equal(conflict.commandCode, COMMAND_CODES.PARAR);

  // Eje beta dominante (28° vs 12° -> 2.33 >= 1.35) -> AVANZAR (1)
  const dominant = evaluateOrientation(
    { alpha: 0, beta: -28, gamma: 12, timestampMs: 130 },
    cal,
    cfg
  );
  assert.equal(dominant.conflict, false);
  assert.equal(dominant.commandCode, COMMAND_CODES.AVANZAR);

  // Valores null
  const invalid = evaluateOrientation({ alpha: null, beta: null, gamma: null, timestampMs: 140 }, cal, cfg);
  assert.equal(invalid.isInvalid, true);
  assert.equal(invalid.commandCode, COMMAND_CODES.PARAR);

  // Muestra atrasada > 1000 ms
  const stale = evaluateOrientation(
    { alpha: 0, beta: -20, gamma: 0, timestampMs: 100 },
    cal,
    { ...cfg, nowMs: 1250 }
  );
  assert.equal(stale.isStale, true);
  assert.equal(stale.commandCode, COMMAND_CODES.PARAR);
});

test('5. Giro de cabina activo en RDS (3/4) por eje alpha y deshabilitación selectiva de eje gamma (8/9)', () => {
  const realCatalog = resolveActiveCatalog(REAL_13_COMMANDS, [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14]);
  assert.equal(realCatalog.allowedCodes.size, 13);
  assert.equal(realCatalog.allowedCodes.has(10), false);
  assert.equal(realCatalog.cabinSupport.supported, true);
  assert.equal(realCatalog.cabinSupport.leftCode, COMMAND_CODES.GIRAR_IZQUIERDA);
  assert.equal(realCatalog.cabinSupport.rightCode, COMMAND_CODES.GIRAR_DERECHA);
  assert.equal(realCatalog.lateralSupport.supported, true);

  const cal = createOrientationCalibration({ alpha: 0, beta: 0, gamma: 0, timestampMs: 100 });

  // Alpha +24° -> GIRAR_IZQUIERDA (3) habilitado en catálogo RDS
  const cabinLeft = evaluateOrientation(
    { alpha: 24, beta: 0, gamma: 0, timestampMs: 120 },
    cal,
    {
      emaAlpha: 1,
      cabinDeadzoneDeg: 15,
      allowedCodes: realCatalog.allowedCodes
    }
  );
  assert.equal(cabinLeft.gestureId, 'GIRAR_IZQUIERDA');
  assert.equal(cabinLeft.catalogBlocked, false);
  assert.equal(cabinLeft.commandCode, COMMAND_CODES.GIRAR_IZQUIERDA);

  // Alpha 340° (-20° circular) -> GIRAR_DERECHA (4)
  const cabinRight = evaluateOrientation(
    { alpha: 340, beta: 0, gamma: 0, timestampMs: 130 },
    cal,
    {
      emaAlpha: 1,
      cabinDeadzoneDeg: 15,
      allowedCodes: realCatalog.allowedCodes
    }
  );
  assert.equal(cabinRight.gestureId, 'GIRAR_DERECHA');
  assert.equal(cabinRight.catalogBlocked, false);
  assert.equal(cabinRight.commandCode, COMMAND_CODES.GIRAR_DERECHA);

  // Unidad sin códigos 8/9 en allowedCodes: deshabilita solo eje gamma sin inventar códigos ni bloquear beta
  const catalogWithoutLateral = resolveActiveCatalog(REAL_13_COMMANDS, [1, 2, 3, 4, 5, 6, 7, 11, 12, 13, 14]);
  assert.equal(catalogWithoutLateral.lateralSupport.supported, false);

  const gammaBlocked = evaluateOrientation(
    { alpha: 0, beta: 0, gamma: -18, timestampMs: 140 },
    cal,
    {
      emaAlpha: 1,
      trackDeadzoneDeg: 10,
      allowedCodes: catalogWithoutLateral.allowedCodes
    }
  );
  assert.equal(gammaBlocked.gestureId, 'DIAG_IZQ');
  assert.equal(gammaBlocked.catalogBlocked, true);
  assert.equal(gammaBlocked.commandCode, COMMAND_CODES.PARAR);

  // Con gamma deshabilitado en catálogo, beta sigue operando sin conflicto
  const betaStillWorks = evaluateOrientation(
    { alpha: 0, beta: -15, gamma: -15, timestampMs: 150 },
    cal,
    {
      emaAlpha: 1,
      trackDeadzoneDeg: 10,
      allowedCodes: catalogWithoutLateral.allowedCodes
    }
  );
  assert.equal(betaStillWorks.catalogBlocked, false);
  assert.equal(betaStillWorks.commandCode, COMMAND_CODES.AVANZAR);
});

test('6. Proyección Euler Z-X\'-Y\'\', sacudida arriba/abajo, frenado sin doble disparo, cooldown 800 ms y pulso 500 ms', () => {
  // Teléfono vertical (beta=90°): el eje Y del teléfono apunta al eje Z del mundo
  const mat = computeEulerZXYMatrix(0, 90, 0);
  assert.ok(Math.abs(mat[2][1] - 1) < 1e-6);

  const proj = projectLinearAccelerationToWorldZ(
    { x: 0, y: 6.5, z: 0 },
    { alpha: 0, beta: 90, gamma: 0, valid: true }
  );
  assert.equal(proj.valid, true);
  assert.equal(proj.method, 'EULER_ZXY');
  assert.ok(Math.abs(proj.azWorld - 6.5) < 1e-6);

  // Sin orientación ni gravedad válida: no dispara
  const invalidProj = projectLinearAccelerationToWorldZ({ x: 0, y: 0, z: 9 }, null, null);
  assert.equal(invalidProj.valid, false);

  let sState = createShakeState();
  const oriFlat = { alpha: 0, beta: 0, gamma: 0, valid: true };
  const cfg = { allowedCodes: new Set([6, 7]) };

  // Sacudida ARRIBA: impulso +6.8 m/s² en t=1000 ms, frenado -4.2 m/s² en t=1150 ms
  let sRes = evaluateShake({ accel: { x: 0, y: 0, z: 6.8 }, shakeAvailable: true, timestampMs: 1000 }, oriFlat, cfg, sState);
  assert.equal(sRes.detected, false);
  assert.equal(sRes.phase, 'AWAITING_BRAKING');
  sState = sRes.nextState;

  sRes = evaluateShake({ accel: { x: 0, y: 0, z: -4.2 }, shakeAvailable: true, timestampMs: 1150 }, oriFlat, cfg, sState);
  assert.equal(sRes.detected, true);
  assert.equal(sRes.gestureId, 'GRUA_SUBIR');
  assert.equal(sRes.commandCode, COMMAND_CODES.GRUA_SUBIR);
  assert.equal(sRes.phase, 'COOLDOWN');
  assert.equal(sRes.pulseActive, true);
  sState = sRes.nextState;

  // Rebote fuerte dentro de 800 ms de cooldown NO dispara GRUA_BAJAR
  sRes = evaluateShake({ accel: { x: 0, y: 0, z: -7.5 }, shakeAvailable: true, timestampMs: 1400 }, oriFlat, cfg, sState);
  assert.equal(sRes.detected, false);
  sState = sRes.nextState;
  sRes = evaluateShake({ accel: { x: 0, y: 0, z: 5.0 }, shakeAvailable: true, timestampMs: 1550 }, oriFlat, cfg, sState);
  assert.equal(sRes.detected, false);
  sState = sRes.nextState;

  // Al cruzar t=1650 ms (500 ms desde 1150 ms) expira pulso y exige PARAR (5)
  sRes = evaluateShake({ accel: { x: 0, y: 0, z: 0 }, shakeAvailable: true, timestampMs: 1660 }, oriFlat, cfg, sState);
  assert.equal(sRes.pulseCompleted, true);
  assert.equal(sRes.requiresStop, true);
  sState = sRes.nextState;

  // Después del cooldown (1150 + 800 = 1950 ms), sacudida ABAJO -> GRUA_BAJAR (7)
  sRes = evaluateShake({ accel: { x: 0, y: 0, z: -6.4 }, shakeAvailable: true, timestampMs: 2000 }, oriFlat, cfg, sState);
  sState = sRes.nextState;
  sRes = evaluateShake({ accel: { x: 0, y: 0, z: 4.1 }, shakeAvailable: true, timestampMs: 2160 }, oriFlat, cfg, sState);
  assert.equal(sRes.detected, true);
  assert.equal(sRes.gestureId, 'GRUA_BAJAR');
  assert.equal(sRes.commandCode, COMMAND_CODES.GRUA_BAJAR);

  // shakeAvailable = false nunca dispara
  const disabledRes = evaluateShake(
    { accel: { x: 0, y: 0, z: 12 }, shakeAvailable: false, timestampMs: 3000 },
    oriFlat,
    cfg,
    createShakeState()
  );
  assert.equal(disabledRes.detected, false);
  assert.equal(disabledRes.shakeAvailable, false);
});

test('7. Estimador de gravedad pasa-bajos: estabilización, norma ~9.81 m/s² y rechazo de datos inválidos', () => {
  let gState = createGravityState();
  let gRes = null;

  for (let i = 0; i < 15; i += 1) {
    gRes = updateGravityEstimate({ x: 0, y: 0, z: 9.81 }, i * 30, gState);
    gState = gRes.nextState;
  }
  assert.equal(gRes.valid, true);
  assert.equal(gRes.shakeAvailable, true);
  assert.ok(Math.abs(gRes.norm - 9.81) < 0.05);

  // Norma fuera de rango (p. ej. 2.0 m/s²) debe marcar shakeAvailable = false
  let badState = createGravityState();
  let badRes = null;
  for (let i = 0; i < 15; i += 1) {
    badRes = updateGravityEstimate({ x: 0, y: 0, z: 2.0 }, i * 30, badState);
    badState = badRes.nextState;
  }
  assert.equal(badRes.valid, false);
  assert.equal(badRes.shakeAvailable, false);

  // Null -> inválido sin crashear
  const nullRes = updateGravityEstimate(null, 500, gState);
  assert.equal(nullRes.valid, false);
  assert.equal(nullRes.shakeAvailable, false);
});

test('8. CommandController: inicio seguro, habilitación mantenida, neutral obligatorio, estabilidad 250 ms, STOP 0 ms, WSS drop y epoch', async () => {
  const sent = [];
  let remoteOk = true;
  let stopOk = true;
  let pendingResolve = null;

  const adapter = {
    canSendRemote() {
      return remoteOk ? { ok: true, reasons: [] } : { ok: false, reasons: ['WSS desconectado'] };
    },
    canAttemptStop() {
      return stopOk;
    },
    sendCommand(codigo, meta) {
      sent.push({ codigo, meta });
      if (meta?.holdPromise) {
        return new Promise((resolve) => {
          pendingResolve = resolve;
        });
      }
      return Promise.resolve({ ok: true, status: 200, data: { status: 'success' } });
    }
  };

  const safetyEvents = [];
  const controller = new CommandController({
    commandAdapter: adapter,
    callbacks: {
      onSafetyEvent(ev) {
        safetyEvents.push(ev);
      }
    }
  });

  // Inicia siempre DESARMADO y en Modo Local
  assert.equal(controller.getSnapshot().state, CONTROLLER_STATES.DESARMADO);
  assert.equal(controller.getSnapshot().modoLocal, true);

  controller.iniciar();
  assert.equal(controller.getSnapshot().state, CONTROLLER_STATES.LOCAL);

  // Pasar a modo remoto siempre permanece DESARMADO
  await controller.setModoLocal(false);
  assert.equal(controller.getSnapshot().state, CONTROLLER_STATES.DESARMADO);

  // No permite armar si no está en neutral
  let armRes = await controller.setHoldEnabled(true, 100);
  assert.equal(armRes.ok, false);
  assert.equal(controller.getSnapshot().state, CONTROLLER_STATES.DESARMADO);

  // Actualizar con muestra neutral -> ahora sí arma al mantener habilitación
  const neutralEval = {
    orientation: { isNeutral: true, isInvalid: false, isStale: false, gestureId: 'NEUTRAL', commandCode: 5 },
    shake: null
  };
  controller.actualizar(neutralEval, 110);
  armRes = await controller.setHoldEnabled(true, 120);
  assert.equal(armRes.ok, true);
  assert.equal(controller.getSnapshot().state, CONTROLLER_STATES.ARMADO);

  // Estabilidad 250 ms y anti-duplicados (cero ráfagas)
  const forwardEval = {
    orientation: { isNeutral: false, isInvalid: false, isStale: false, gestureId: 'AVANZAR', commandCode: COMMAND_CODES.AVANZAR },
    shake: null
  };
  controller.actualizar(forwardEval, 200);
  assert.equal(sent.length, 0);
  controller.actualizar(forwardEval, 350);
  assert.equal(sent.length, 0);
  controller.actualizar(forwardEval, 460); // >= 250 ms -> emite AVANZAR (1)
  assert.equal(sent.length, 1);
  assert.equal(sent[0].codigo, COMMAND_CODES.AVANZAR);

  // Muestras consecutivas del mismo gesto no reemiten
  controller.actualizar(forwardEval, 520);
  controller.actualizar(forwardEval, 600);
  assert.equal(sent.length, 1);

  // Sacudida suspende inclinación, emite GRUA_SUBIR (6) y auto-PARAR (5) a los 500 ms
  controller.actualizar(
    {
      orientation: forwardEval.orientation,
      shake: { detected: true, gestureId: 'GRUA_SUBIR', commandCode: COMMAND_CODES.GRUA_SUBIR }
    },
    700
  );
  assert.equal(sent.length, 2);
  assert.equal(sent[1].codigo, COMMAND_CODES.GRUA_SUBIR);

  // Mientras dura el pulso (< 1200 ms), inclinación queda suspendida
  controller.actualizar(
    {
      orientation: { isNeutral: false, isInvalid: false, isStale: false, gestureId: 'RETROCEDER', commandCode: COMMAND_CODES.RETROCEDER },
      shake: null
    },
    900
  );
  assert.equal(sent.length, 2);

  // Al vencer 500 ms (t=1210 ms), emite PARAR (5) automáticamente
  controller.tick(1210);
  assert.equal(sent.length, 3);
  assert.equal(sent[2].codigo, COMMAND_CODES.PARAR);

  // Exige volver a neutral tras la acción antes de aceptar otro movimiento
  controller.actualizar(forwardEval, 1300);
  controller.actualizar(forwardEval, 1600);
  assert.equal(sent.length, 3);

  controller.actualizar(neutralEval, 1650);
  controller.actualizar(forwardEval, 1700);
  controller.actualizar(forwardEval, 1960);
  assert.equal(sent.length, 4);
  assert.equal(sent[3].codigo, COMMAND_CODES.AVANZAR);

  // Soltar habilitación mantenida -> desarma inmediato y solicita PARAR (5)
  await controller.setHoldEnabled(false, 2000);
  assert.equal(controller.getSnapshot().state, CONTROLLER_STATES.DESARMADO);
  assert.equal(sent[4].codigo, COMMAND_CODES.PARAR);

  // Desconexión sin red (canAttemptStop = false) no afirma parada física remota
  controller.actualizar(neutralEval, 2050);
  await controller.setHoldEnabled(true, 2060);
  stopOk = false;
  await controller.onExternalFault('NAVEGADOR_OFFLINE', { attemptRemoteStop: false });
  assert.equal(controller.getSnapshot().state, CONTROLLER_STATES.ERROR);
  assert.equal(sent.length, 5);

  // Invalidación por epoch ante respuesta HTTP tardía tras STOP
  stopOk = true;
  remoteOk = true;
  const epochController = new CommandController({
    commandAdapter: {
      canSendRemote: () => ({ ok: true, reasons: [] }),
      canAttemptStop: () => true,
      sendCommand: (codigo) => {
        if (codigo === COMMAND_CODES.AVANZAR) {
          return new Promise((resolve) => {
            pendingResolve = resolve;
          });
        }
        return Promise.resolve({ ok: true, status: 200 });
      }
    },
    callbacks: {
      onSafetyEvent: (ev) => safetyEvents.push(ev)
    }
  });
  epochController.iniciar();
  await epochController.setModoLocal(false);
  epochController.actualizar(neutralEval, 100);
  await epochController.setHoldEnabled(true, 110);
  epochController.actualizar(forwardEval, 200);
  epochController.actualizar(forwardEval, 460); // queda ENVIANDO
  assert.equal(epochController.getSnapshot().state, CONTROLLER_STATES.ENVIANDO);

  await epochController.emergenciaStop('TEST_EPOCH', { disarm: true });
  assert.equal(epochController.getSnapshot().state, CONTROLLER_STATES.DESARMADO);

  // Resolver la respuesta tardía de AVANZAR: debe ser ignorada y no rearmar
  pendingResolve({ ok: true, status: 200 });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(epochController.getSnapshot().state, CONTROLLER_STATES.DESARMADO);
  assert.ok(safetyEvents.some((e) => e.type === 'STALE_RESPONSE_IGNORED'));
});

test('9. Enmascaramiento de tokens WSS en logs', () => {
  const masked = maskTokenInText(
    'Conectando wss://api-vehiculo-erick.duckdns.org/ws/1?token=eyJhbGciOiJIUzI1NiJ9.secret&foo=1'
  );
  assert.equal(
    masked,
    'Conectando wss://api-vehiculo-erick.duckdns.org/ws/1?token=***&foo=1'
  );
  assert.ok(!masked.includes('secret'));
  assert.equal(DEFAULT_SENSOR_CONFIG.cabinDeadzoneDeg, 15);
});
