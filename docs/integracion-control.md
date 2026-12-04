# Guía de Integración en `control-excavadora-iot`

Esta guía describe cómo integrar los módulos puros e independientes de `practica-5-2-sensores-iot` dentro de `control-excavadora-iot` junto al **Joystick** y al módulo de **Visión por Computadora (Práctica 5.1)**, reutilizando la capa REST/WSS ya existente en `CONTROL` y aplicando un árbitro exclusivo de fuente con `PARAR (5)` automático en cada cambio.

---

## 1. Módulos reutilizables a incorporar en `control-excavadora-iot`

Copia sin modificar sus dependencias puras (sin DOM propio del laboratorio):

1. `js/sensor-manager.js` — Gestión de permisos iOS/Android, listeners `deviceorientation`/`devicemotion`, watchdog de frescura y fallback de gravedad.
2. `js/orientation-engine.js` — Motor puro (`evaluateOrientation`, `createOrientationCalibration`, `createOrientationState`).
3. `js/shake-engine.js` — Motor puro (`evaluateShake`, `createShakeState`, `updateGravityEstimate`).
4. `js/command-controller.js` — Máquina de estados determinista (`CommandController`, `CONTROLLER_STATES`) con `iniciar()`, `detener()`, `actualizar()`, `tick()`, `setHoldEnabled()` y `emergenciaStop()`.

> **No duplicar red ni sesión:** `control-excavadora-iot` ya cuenta con `assets/js/apiClient.js` (`apiClient.enviarMovimiento`), `assets/js/wsClient.js` y `assets/js/sessionStore.js`. Envuelve esas instancias en un `commandAdapter` inyectable.

---

## 2. Adaptador `commandAdapter` sobre `apiClient` existente en `CONTROL`

```js
// Adaptador dentro de control-excavadora-iot reutilizando apiClient, wsClient y sessionStore
const sensorCommandAdapter = {
  canSendRemote() {
    const reasons = [];
    if (controlArbitrator.activeSource !== 'SENSORES') {
      reasons.push('La fuente activa actual no es SENSORES');
    }
    if (sensorManager.isSimulatorActive()) {
      reasons.push('El simulador local no puede emitir comandos remotos');
    }
    if (!sessionStore.hasToken()) {
      reasons.push('Sesión no autenticada');
    }
    if (!wsClient.isConnected()) {
      reasons.push('WebSocket desconectado');
    }
    if (!uiState.isRdsAvailable()) {
      reasons.push('Amazon RDS no disponible');
    }
    return { ok: reasons.length === 0, reasons };
  },

  canAttemptStop() {
    return navigator.onLine && sessionStore.hasToken() && Boolean(sessionStore.getActiveVehicleId());
  },

  async sendCommand(codigoComando, meta) {
    const vehicleId = sessionStore.getActiveVehicleId();
    // Reutiliza exactamente el contrato POST /movimientos/ existente en CONTROL
    return apiClient.enviarMovimiento(codigoComando, vehicleId, {
      origen: meta?.isFailsafeStop ? 'CONTROL-SENSORES-STOP' : 'CONTROL-SENSORES'
    });
  }
};
```

---

## 3. Árbitro exclusivo de fuente (`ControlSourceArbitrator`: `JOYSTICK` | `CV` | `SENSORES`)

Solo una fuente puede controlar la unidad a la vez. Cualquier transición entre fuentes desarma la anterior, libera hardware local (cámara o listeners de sensores) y envía `PARAR (5)` antes de habilitar la nueva fuente:

```js
export class ControlSourceArbitrator {
  constructor({ joystickController, cvController, sensorController, sensorManager, sendStopFn }) {
    this.activeSource = 'JOYSTICK'; // 'JOYSTICK' | 'CV' | 'SENSORES'
    this.joystickController = joystickController;
    this.cvController = cvController;
    this.sensorController = sensorController;
    this.sensorManager = sensorManager;
    this.sendStopFn = sendStopFn;
  }

  async switchSource(nextSource) {
    if (!['JOYSTICK', 'CV', 'SENSORES'].includes(nextSource)) {
      throw new Error(`Fuente no válida: ${nextSource}`);
    }
    if (nextSource === this.activeSource) {
      return;
    }

    // 1. Detener y desarmar la fuente saliente enviando PARAR (5)
    if (this.activeSource === 'SENSORES') {
      await this.sensorController.detener('CAMBIO_FUENTE');
      this.sensorManager.stop();
    } else if (this.activeSource === 'CV') {
      await this.cvController.detener('CAMBIO_FUENTE');
    } else {
      this.joystickController.lockInput();
      await this.sendStopFn('CAMBIO_FUENTE'); // POST /movimientos/ con id_comando: 5
    }

    // 2. Activar exclusivamente la fuente entrante (SENSORES/CV siempre inician DESARMADOS)
    this.activeSource = nextSource;

    if (nextSource === 'JOYSTICK') {
      this.joystickController.unlockInput();
    } else {
      this.joystickController.lockInput();
    }
  }
}
```

---

## 4. Reglas obligatorias de seguridad al integrar en `CONTROL`

1. **Exclusividad estricta:** Cuando `activeSource === 'SENSORES'`, los eventos táctiles/teclado del Joystick y el bucle de cámara de CV permanecen bloqueados.
2. **PARAR (5) obligatorio al cambiar de fuente:** Todo cambio entre `JOYSTICK`, `CV` y `SENSORES` emite `id_comando: 5` antes de aceptar comandos nuevos.
3. **Rearme manual y deadman switch:** `CommandController` siempre inicia en `DESARMADO` y exige posición neutral + habilitación mantenida para armar.
4. **Catálogo RDS por unidad:** Pasar `allowedCodes` resuelto desde `GET /comandos/vehiculo/{id}` a `evaluateOrientation` y `evaluateShake` para habilitar dinámicamente avance/retroceso (`1/2`), lateral (`8/9`), giro de cabina (`3/4`) y brazo (`6/7`) según los permisos reales de la unidad seleccionada, sin emitir códigos inexistentes.
5. **Watchdog en hardware:** La lógica web no sustituye un timeout de seguridad en el firmware del vehículo ante pérdida abrupta de Wi-Fi.
