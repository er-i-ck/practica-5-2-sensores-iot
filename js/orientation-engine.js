/**
 * Motor puro de orientación inercial (sin DOM ni red).
 * Calcula calibración neutral, diferencias relativas, cruce circular 359° <-> 0°,
 * remapeo por orientación de pantalla, EMA, histéresis, arbitraje de eje único
 * y detección de giro de cabina con verificación dinámica contra el catálogo RDS.
 */

import {
  CABIN_BLOCKED_MESSAGE,
  COMMAND_CODES,
  DEFAULT_SENSOR_CONFIG
} from './config.js';

/**
 * Normaliza un ángulo cualquiera al intervalo cerrado [-180, 180].
 * @param {number} deg
 * @returns {number}
 */
export function normalizeSignedAngleDeg(deg) {
  if (!Number.isFinite(deg)) {
    return 0;
  }
  let wrapped = ((deg % 360) + 360) % 360;
  if (wrapped > 180) {
    wrapped -= 360;
  }
  return Object.is(wrapped, -0) ? 0 : wrapped;
}

/**
 * Diferencia angular circular (currentDeg - referenceDeg) en [-180, 180].
 * Evita saltos discontinuos al cruzar 359° <-> 0°.
 * @param {number} currentDeg
 * @param {number} referenceDeg
 * @returns {number}
 */
export function circularAngleDeltaDeg(currentDeg, referenceDeg) {
  if (!Number.isFinite(currentDeg) || !Number.isFinite(referenceDeg)) {
    return 0;
  }
  return normalizeSignedAngleDeg(currentDeg - referenceDeg);
}

/**
 * Normaliza el ángulo de pantalla a {0, 90, 180, 270}.
 * @param {number} angle
 * @returns {0|90|180|270}
 */
export function normalizeScreenAngle(angle) {
  if (!Number.isFinite(angle)) {
    return 0;
  }
  const snapped = ((Math.round(angle / 90) * 90) % 360 + 360) % 360;
  if (snapped === 90 || snapped === 180 || snapped === 270) {
    return snapped;
  }
  return 0;
}

/**
 * Remapea los ejes de inclinación (beta, gamma) según screen.orientation.angle.
 * @param {number} betaRel
 * @param {number} gammaRel
 * @param {number} screenAngle
 */
export function remapTiltForScreenOrientation(betaRel, gammaRel, screenAngle = 0) {
  const normalizedAngle = normalizeScreenAngle(screenAngle);
  let pitch = betaRel;
  let roll = gammaRel;

  switch (normalizedAngle) {
    case 90:
      pitch = -gammaRel;
      roll = betaRel;
      break;
    case 180:
      pitch = -betaRel;
      roll = -gammaRel;
      break;
    case 270:
      pitch = gammaRel;
      roll = -betaRel;
      break;
    case 0:
    default:
      pitch = betaRel;
      roll = gammaRel;
      break;
  }

  const isPortrait = normalizedAngle === 0 || normalizedAngle === 180;
  return {
    pitch: Object.is(pitch, -0) ? 0 : pitch,
    roll: Object.is(roll, -0) ? 0 : roll,
    normalizedAngle,
    isPortrait,
    orientationWarning: isPortrait
      ? null
      : `Orientación horizontal (${normalizedAngle}°) detectada: ejes remapeados; se recomienda modo vertical.`
  };
}

/**
 * Captura la orientación neutral de referencia desde una muestra válida.
 * @param {object} sample
 */
export function createOrientationCalibration(sample) {
  const valid = Boolean(
    sample &&
      Number.isFinite(sample.beta) &&
      Number.isFinite(sample.gamma)
  );
  const alphaAvailable = Boolean(valid && Number.isFinite(sample.alpha));

  return {
    valid,
    alpha0: alphaAvailable ? sample.alpha : 0,
    beta0: valid ? sample.beta : 0,
    gamma0: valid ? sample.gamma : 0,
    alphaAvailable,
    screenAngle0: normalizeScreenAngle(sample?.screenAngle ?? 0),
    calibratedAtMs: Number.isFinite(sample?.timestampMs) ? sample.timestampMs : 0
  };
}

/**
 * Estado inicial del filtro EMA e histéresis de orientación.
 */
export function createOrientationState() {
  return {
    initialized: false,
    filteredBeta: 0,
    filteredGamma: 0,
    filteredAlpha: 0,
    activeGestureId: 'NEUTRAL',
    lastTimestampMs: null
  };
}

function isCodeAllowed(code, allowedCodes) {
  if (code == null) {
    return false;
  }
  if (!allowedCodes) {
    return true;
  }
  if (allowedCodes instanceof Set) {
    return allowedCodes.has(code);
  }
  if (Array.isArray(allowedCodes)) {
    return allowedCodes.includes(code);
  }
  return true;
}

/**
 * Evalúa una muestra de orientación y devuelve comando candidato + telemetría normalizada.
 * @param {object} sample
 * @param {object|null} calibration
 * @param {object} [config]
 * @param {object} [state]
 */
export function evaluateOrientation(
  sample,
  calibration,
  config = {},
  state = createOrientationState()
) {
  const cfg = {
    ...DEFAULT_SENSOR_CONFIG,
    ...config
  };

  const prevState = state ?? createOrientationState();
  const sampleTs = Number.isFinite(sample?.timestampMs) ? sample.timestampMs : null;
  const nowMs = Number.isFinite(cfg.nowMs) ? cfg.nowMs : sampleTs;

  if (
    sampleTs !== null &&
    nowMs !== null &&
    nowMs - sampleTs > cfg.sampleStaleMs
  ) {
    return {
      nextState: {
        ...prevState,
        activeGestureId: 'NEUTRAL'
      },
      gestureId: 'STALE_SAMPLE',
      commandCode: COMMAND_CODES.PARAR,
      catalogBlocked: false,
      blockedReason: null,
      isNeutral: false,
      isInvalid: false,
      isStale: true,
      conflict: false,
      telemetry: {
        alphaRaw: Number.isFinite(sample?.alpha) ? sample.alpha : null,
        betaRaw: Number.isFinite(sample?.beta) ? sample.beta : null,
        gammaRaw: Number.isFinite(sample?.gamma) ? sample.gamma : null,
        alphaRel: prevState.filteredAlpha,
        betaRel: prevState.filteredBeta,
        gammaRel: prevState.filteredGamma,
        screenAngle: normalizeScreenAngle(sample?.screenAngle ?? 0),
        isPortrait: true,
        orientationWarning: null,
        alphaAvailable: Boolean(calibration?.alphaAvailable),
        sampleAgeMs: nowMs - sampleTs
      }
    };
  }

  const hasValidTilt = Boolean(
    sample &&
      Number.isFinite(sample.beta) &&
      Number.isFinite(sample.gamma)
  );

  if (!hasValidTilt) {
    return {
      nextState: {
        ...prevState,
        activeGestureId: 'NEUTRAL'
      },
      gestureId: 'INVALID_SAMPLE',
      commandCode: COMMAND_CODES.PARAR,
      catalogBlocked: false,
      blockedReason: null,
      isNeutral: false,
      isInvalid: true,
      isStale: false,
      conflict: false,
      telemetry: {
        alphaRaw: null,
        betaRaw: null,
        gammaRaw: null,
        alphaRel: 0,
        betaRel: 0,
        gammaRel: 0,
        screenAngle: normalizeScreenAngle(sample?.screenAngle ?? 0),
        isPortrait: true,
        orientationWarning: null,
        alphaAvailable: false,
        sampleAgeMs: sampleTs !== null && nowMs !== null ? nowMs - sampleTs : 0
      }
    };
  }

  const screenInfo = remapTiltForScreenOrientation(0, 0, sample.screenAngle ?? 0);

  if (!calibration || !calibration.valid) {
    return {
      nextState: {
        ...prevState,
        activeGestureId: 'NEUTRAL',
        lastTimestampMs: sampleTs
      },
      gestureId: 'UNCALIBRATED',
      commandCode: COMMAND_CODES.PARAR,
      catalogBlocked: false,
      blockedReason: null,
      isNeutral: true,
      isInvalid: false,
      isStale: false,
      conflict: false,
      telemetry: {
        alphaRaw: Number.isFinite(sample.alpha) ? sample.alpha : null,
        betaRaw: sample.beta,
        gammaRaw: sample.gamma,
        alphaRel: 0,
        betaRel: 0,
        gammaRel: 0,
        screenAngle: screenInfo.normalizedAngle,
        isPortrait: screenInfo.isPortrait,
        orientationWarning: screenInfo.orientationWarning,
        alphaAvailable: Number.isFinite(sample.alpha),
        sampleAgeMs: sampleTs !== null && nowMs !== null ? nowMs - sampleTs : 0
      }
    };
  }

  const rawBetaRel = sample.beta - calibration.beta0;
  const rawGammaRel = sample.gamma - calibration.gamma0;
  const alphaAvailable = Boolean(calibration.alphaAvailable && Number.isFinite(sample.alpha));
  const rawAlphaRel = alphaAvailable
    ? circularAngleDeltaDeg(sample.alpha, calibration.alpha0)
    : 0;

  const remapped = remapTiltForScreenOrientation(
    rawBetaRel,
    rawGammaRel,
    sample.screenAngle ?? 0
  );

  const signedBeta = cfg.invertBeta ? -remapped.pitch : remapped.pitch;
  const signedGamma = cfg.invertGamma ? -remapped.roll : remapped.roll;
  const signedAlpha = cfg.invertAlpha ? -rawAlphaRel : rawAlphaRel;

  const emaAlpha = Math.min(1, Math.max(0.05, Number(cfg.emaAlpha) || 0.35));

  let filteredBeta;
  let filteredGamma;
  let filteredAlpha;

  if (!prevState.initialized) {
    filteredBeta = signedBeta;
    filteredGamma = signedGamma;
    filteredAlpha = signedAlpha;
  } else {
    filteredBeta = prevState.filteredBeta + emaAlpha * (signedBeta - prevState.filteredBeta);
    filteredGamma = prevState.filteredGamma + emaAlpha * (signedGamma - prevState.filteredGamma);
    const alphaDiff = circularAngleDeltaDeg(signedAlpha, prevState.filteredAlpha);
    filteredAlpha = normalizeSignedAngleDeg(prevState.filteredAlpha + emaAlpha * alphaDiff);
  }

  const trackEnter = Math.max(1, Number(cfg.trackDeadzoneDeg) || 10);
  const cabinEnter = Math.max(1, Number(cfg.cabinDeadzoneDeg) || 15);
  const hyst = Math.max(0, Number(cfg.hysteresisDeg) || 0);
  const trackExit = Math.max(0.5, trackEnter - hyst);
  const cabinExit = Math.max(0.5, cabinEnter - hyst);
  const prevGesture = prevState.activeGestureId;

  const candidates = [];

  const betaForwardThreshold = prevGesture === 'AVANZAR' ? trackExit : trackEnter;
  const betaBackwardThreshold = prevGesture === 'RETROCEDER' ? trackExit : trackEnter;
  if (filteredBeta <= -betaForwardThreshold) {
    candidates.push({
      axis: 'BETA',
      gestureId: 'AVANZAR',
      commandCode: COMMAND_CODES.AVANZAR,
      ratio: Math.abs(filteredBeta) / trackEnter,
      isCabin: false
    });
  } else if (filteredBeta >= betaBackwardThreshold) {
    candidates.push({
      axis: 'BETA',
      gestureId: 'RETROCEDER',
      commandCode: COMMAND_CODES.RETROCEDER,
      ratio: Math.abs(filteredBeta) / trackEnter,
      isCabin: false
    });
  }

  const gammaLeftThreshold = prevGesture === 'GIRAR_IZQUIERDA' ? trackExit : trackEnter;
  const gammaRightThreshold = prevGesture === 'GIRAR_DERECHA' ? trackExit : trackEnter;
  if (filteredGamma <= -gammaLeftThreshold) {
    candidates.push({
      axis: 'GAMMA',
      gestureId: 'GIRAR_IZQUIERDA',
      commandCode: COMMAND_CODES.GIRAR_IZQUIERDA,
      ratio: Math.abs(filteredGamma) / trackEnter,
      isCabin: false
    });
  } else if (filteredGamma >= gammaRightThreshold) {
    candidates.push({
      axis: 'GAMMA',
      gestureId: 'GIRAR_DERECHA',
      commandCode: COMMAND_CODES.GIRAR_DERECHA,
      ratio: Math.abs(filteredGamma) / trackEnter,
      isCabin: false
    });
  }

  if (alphaAvailable) {
    const alphaLeftThreshold = prevGesture === 'CABINA_IZQUIERDA' ? cabinExit : cabinEnter;
    const alphaRightThreshold = prevGesture === 'CABINA_DERECHA' ? cabinExit : cabinEnter;
    if (filteredAlpha >= alphaLeftThreshold) {
      candidates.push({
        axis: 'ALPHA',
        gestureId: 'CABINA_IZQUIERDA',
        commandCode: null,
        ratio: Math.abs(filteredAlpha) / cabinEnter,
        isCabin: true
      });
    } else if (filteredAlpha <= -alphaRightThreshold) {
      candidates.push({
        axis: 'ALPHA',
        gestureId: 'CABINA_DERECHA',
        commandCode: null,
        ratio: Math.abs(filteredAlpha) / cabinEnter,
        isCabin: true
      });
    }
  }

  const telemetry = {
    alphaRaw: Number.isFinite(sample.alpha) ? sample.alpha : null,
    betaRaw: sample.beta,
    gammaRaw: sample.gamma,
    alphaRel: Number(filteredAlpha.toFixed(2)),
    betaRel: Number(filteredBeta.toFixed(2)),
    gammaRel: Number(filteredGamma.toFixed(2)),
    screenAngle: remapped.normalizedAngle,
    isPortrait: remapped.isPortrait,
    orientationWarning: remapped.orientationWarning,
    alphaAvailable,
    sampleAgeMs: sampleTs !== null && nowMs !== null ? Math.max(0, nowMs - sampleTs) : 0
  };

  if (candidates.length === 0) {
    return {
      nextState: {
        initialized: true,
        filteredBeta,
        filteredGamma,
        filteredAlpha,
        activeGestureId: 'NEUTRAL',
        lastTimestampMs: sampleTs
      },
      gestureId: 'NEUTRAL',
      commandCode: COMMAND_CODES.PARAR,
      catalogBlocked: false,
      blockedReason: null,
      isNeutral: true,
      isInvalid: false,
      isStale: false,
      conflict: false,
      telemetry
    };
  }

  if (candidates.length > 1) {
    candidates.sort((a, b) => b.ratio - a.ratio);
    const dominance = candidates[0].ratio / Math.max(0.001, candidates[1].ratio);
    if (dominance < cfg.axisDominanceRatio) {
      return {
        nextState: {
          initialized: true,
          filteredBeta,
          filteredGamma,
          filteredAlpha,
          activeGestureId: 'AXIS_CONFLICT',
          lastTimestampMs: sampleTs
        },
        gestureId: 'AXIS_CONFLICT',
        commandCode: COMMAND_CODES.PARAR,
        catalogBlocked: false,
        blockedReason: null,
        isNeutral: false,
        isInvalid: false,
        isStale: false,
        conflict: true,
        telemetry
      };
    }
  }

  const winner = candidates[0];

  if (winner.isCabin) {
    const cabinSupport = cfg.cabinSupport ?? { supported: false, leftCode: null, rightCode: null };
    const candidateCode =
      winner.gestureId === 'CABINA_IZQUIERDA'
        ? cabinSupport.leftCode
        : cabinSupport.rightCode;

    if (
      candidateCode != null &&
      isCodeAllowed(candidateCode, cfg.allowedCodes)
    ) {
      return {
        nextState: {
          initialized: true,
          filteredBeta,
          filteredGamma,
          filteredAlpha,
          activeGestureId: winner.gestureId,
          lastTimestampMs: sampleTs
        },
        gestureId: winner.gestureId,
        commandCode: Number(candidateCode),
        catalogBlocked: false,
        blockedReason: null,
        isNeutral: false,
        isInvalid: false,
        isStale: false,
        conflict: false,
        telemetry
      };
    }

    return {
      nextState: {
        initialized: true,
        filteredBeta,
        filteredGamma,
        filteredAlpha,
        activeGestureId: winner.gestureId,
        lastTimestampMs: sampleTs
      },
      gestureId: winner.gestureId,
      commandCode: COMMAND_CODES.PARAR,
      catalogBlocked: true,
      blockedReason: CABIN_BLOCKED_MESSAGE,
      isNeutral: false,
      isInvalid: false,
      isStale: false,
      conflict: false,
      telemetry
    };
  }

  if (!isCodeAllowed(winner.commandCode, cfg.allowedCodes)) {
    return {
      nextState: {
        initialized: true,
        filteredBeta,
        filteredGamma,
        filteredAlpha,
        activeGestureId: winner.gestureId,
        lastTimestampMs: sampleTs
      },
      gestureId: winner.gestureId,
      commandCode: COMMAND_CODES.PARAR,
      catalogBlocked: true,
      blockedReason: `Comando ${winner.commandCode} (${winner.gestureId}) no permitido en el catálogo activo.`,
      isNeutral: false,
      isInvalid: false,
      isStale: false,
      conflict: false,
      telemetry
    };
  }

  return {
    nextState: {
      initialized: true,
      filteredBeta,
      filteredGamma,
      filteredAlpha,
      activeGestureId: winner.gestureId,
      lastTimestampMs: sampleTs
    },
    gestureId: winner.gestureId,
    commandCode: winner.commandCode,
    catalogBlocked: false,
    blockedReason: null,
    isNeutral: false,
    isInvalid: false,
    isStale: false,
    conflict: false,
    telemetry
  };
}
