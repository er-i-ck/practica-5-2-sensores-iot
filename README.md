# Práctica 5.2 · Electrónica Sensorial para IoT (`practica-5-2-sensores-iot`)

Aplicación web móvil independiente construida con **HTML5**, **CSS3**, **Bootstrap 5.3.3** (`data-bs-theme="dark"` vía jsDelivr con SRI) y **JavaScript ES6+ nativo (`type="module"`)**, sin frameworks ni bundlers, para controlar de forma segura una unidad IoT mediante sensores inerciales del teléfono (`DeviceOrientationEvent` y `DeviceMotionEvent`).

- **Repositorio:** `https://github.com/er-i-ck/practica-5-2-sensores-iot`
- **URL futura en GitHub Pages:** `https://er-i-ck.github.io/practica-5-2-sensores-iot/`
- **Dispositivo objetivo de prueba:** Samsung Galaxy A50 (Android / Google Chrome), con soporte `requestPermission()` para iOS Safari y **Simulador de escritorio (SOLO LOCAL)** para pruebas sin teléfono.

---

## 1. Arquitectura y Árbol de Archivos

```text
practica-5-2-sensores-iot/
├── index.html                      # Interfaz móvil accesible (Bootstrap 5.3.3 dark + SRI)
├── .gitignore
├── README.md
├── assets/
│   └── favicon.svg                 # Ícono SVG técnico de sensores/giroscopio
├── css/
│   └── styles.css                  # Tema oscuro consistente con 5.1, focus-visible y botón STOP gigante
├── js/
│   ├── config.js                   # Contratos reales del backend, catálogo RDS (13) y umbrales
│   ├── sensor-manager.js           # Permisos iOS/Android, listeners, watchdog y simulador local
│   ├── orientation-engine.js       # Motor puro: calibración, cruce 359°↔0°, EMA, histéresis, remapeo
│   ├── shake-engine.js             # Motor puro: proyección Euler Z-X'-Y'', gravedad LPF y sacudidas
│   ├── command-controller.js       # Máquina de estados segura (DESARMADO/LOCAL/ARMADO/ENVIANDO/ERROR)
│   ├── api-client.js               # Cliente REST (AbortController 8s, cache: no-store, sessionStorage)
│   ├── ws-client.js                # Cliente WSS (ping 25s, backoff exponencial, token enmascarado)
│   ├── ui.js                       # Renderizado seguro (solo textContent) + visualizadores 3D/SVG
│   └── app.js                      # Orquestador principal y eventos de ciclo de vida
├── docs/
│   └── integracion-control.md      # Guía de integración exclusiva con Joystick y CV en CONTROL
└── tests/
    └── sensor-engines.test.mjs     # Pruebas unitarias ejecutables con Node.js
```

---

## 2. Contratos Reales Verificados del Backend (AWS EC2 + Amazon RDS)

- **API Base (HTTPS):** `https://api-vehiculo-erick.duckdns.org`
- **WebSocket (WSS):** `wss://api-vehiculo-erick.duckdns.org/ws/{id_vehiculo}?token=<ACCESS_TOKEN>`
- **Documentación OpenAPI / Swagger:** `https://api-vehiculo-erick.duckdns.org/docs` (`/openapi.json`)
- **Origen enviado en movimientos:** `"Sensores-Lab-5.2"`
- **Clave de `sessionStorage`:** `"sensor_lab_5_2_access_token"` (aislada de `5.1` y `CONTROL`)
- **CORS autorizado:** `https://er-i-ck.github.io` y `localhost`/`127.0.0.1`

### Endpoints utilizados
1. `GET /salud` (sin auth) → diagnóstico real separado de API AWS y Amazon RDS (`"Sin verificar"` si falla).
2. `POST /auth/login` → `{"correo", "password"}` → obtiene `access_token` (nunca guardado en el repo).
3. `GET /auth/me` (Bearer) → valida sesión al recargar.
4. `POST /auth/logout` (Bearer) → cierra e invalida sesión.
5. `GET /mis-vehiculos` (Bearer) → lista unidades autorizadas (`id_vehiculo`, `nombre`, `modelo_nombre`, `comandos_permitidos`).
6. `GET /comandos/vehiculo/{id_vehiculo}` (Bearer) → catálogo real en RDS (`activo === 1` cruzado con `comandos_permitidos`).
7. `POST /movimientos/` (Bearer, **nunca GET**) → `{"id_vehiculo", "id_comando", "origen": "Sensores-Lab-5.2"}`.
8. `GET /estado/{id_vehiculo}` (Bearer) → estado actual de la unidad (`[0]`).

### Bloqueo documentado del catálogo: Giro de cabina (`alpha`)
En el backend/RDS actual **no existe ningún comando para giro de cabina izquierda/derecha** (el código `10` no existe y enviar códigos inexistentes produce `HTTP 400`).
- `orientation-engine.js` implementa por completo la calibración, normalización circular `−180°…180°`, zona muerta `15°`, brújula SVG relativa y detección de `CABINA_IZQUIERDA` / `CABINA_DERECHA`.
- Al cruzar dinámicamente con `GET /comandos/vehiculo/{id}`, como actualmente no existen códigos de cabina en RDS, la aplicación muestra `"No soportado en catálogo RDS activo (bloqueo documentado)"`, **no inventa códigos**, **no envía `POST /movimientos/`** y mantiene `PARAR (5)` si venía de otro movimiento.

---

## 3. Tabla de Gestos, Códigos RDS y Umbrales

| Gesto / Control | Eje / Condición | Umbral por defecto | Código RDS | Nombre | Modo |
| :--- | :--- | :--- | :---: | :--- | :--- |
| Inclinación hacia adelante | `beta` relativo | `≤ -10°` (histéresis `3°`, estabilidad `250 ms`) | `1` | `AVANZAR` | Continuo |
| Inclinación hacia atrás | `beta` relativo | `≥ +10°` (histéresis `3°`, estabilidad `250 ms`) | `2` | `RETROCEDER` | Continuo |
| Inclinación a la izquierda | `gamma` relativo | `≤ -10°` (histéresis `3°`, estabilidad `250 ms`) | `3` | `GIRAR_IZQUIERDA` | Continuo |
| Inclinación a la derecha | `gamma` relativo | `≥ +10°` (histéresis `3°`, estabilidad `250 ms`) | `4` | `GIRAR_DERECHA` | Continuo |
| Posición neutral / conflicto / soltar / STOP | Zona neutral / `Space` / `Esc` | `0 ms` inmediato | `5` | `PARAR` | Paro prioritario |
| Sacudida vertical hacia arriba | `azWorld` (Euler Z-X'-Y'') | `≥ +5.0 m/s²` + frenado opuesto `100–300 ms` | `6` | `GRUA_SUBIR` | Pulso `500 ms` + `PARAR` |
| Sacudida vertical hacia abajo | `azWorld` (Euler Z-X'-Y'') | `≤ -5.0 m/s²` + frenado opuesto `100–300 ms` | `7` | `GRUA_BAJAR` | Pulso `500 ms` + `PARAR` |
| Rotación horizontal (`alpha`) | `alpha` circular `[-180°, 180°]` | `±15°` | — | `CABINA_IZQ/DER` | **Bloqueado en RDS** |
| Botones táctiles | Catálogo RDS | Toque manual | `8, 9, 11, 12, 13, 14` | `DIAG_IZQ`, `DIAG_DER`, `SONIDO`, `ENCENDER`, `APAGAR`, `LUZ` | Táctil / pulso |

---

## 4. Compatibilidad: Android Chrome (Samsung Galaxy A50) vs iOS Safari

- **Samsung Galaxy A50 (Android + Google Chrome):**
  - No requiere `DeviceOrientationEvent.requestPermission()` ni `DeviceMotionEvent.requestPermission()`; los listeners se activan tras el clic del operador siempre en contexto seguro (`HTTPS` o `localhost`).
  - Se recomienda mantener bloqueo de orientación en **Retrato (`0°`)**; si el usuario rota la pantalla (`90°`, `180°`, `270°`), el motor remapea automáticamente `pitch/roll` y muestra una advertencia visual.
  - Si un dispositivo reporta `event.acceleration` como `null`, `sensor-manager.js` activa el estimador de gravedad pasa-bajos (`alpha = 0.8`) sobre `accelerationIncludingGravity` validando estabilización y norma cercana a `9.81 m/s²`; si no es fiable deshabilita `shakeAvailable` sin fallar.
- **iOS Safari:**
  - Invoca `DeviceOrientationEvent.requestPermission()` y `DeviceMotionEvent.requestPermission()` exclusivamente dentro del gesto de usuario en el botón **Activar sensores**, gestionando denegación de permisos sin errores no controlados.

---

## 5. Pruebas Unitarias Automatizadas

Ejecutar con Node.js (sin dependencias externas):

```bash
node tests/sensor-engines.test.mjs
```

Cubre: neutral y sin calibrar, zonas muertas `10°`/`15°`, histéresis `3°`, cruce circular `359° ↔ 0°`, remapeo de pantalla `0°/90°/180°/270°`, conflicto entre ejes, valores `null` y muestras atrasadas (`> 1000 ms`), proyección Euler Z-X'-Y'', sacudidas arriba/abajo con fase de frenado sin doble disparo + bloqueo `800 ms` + pulso `500 ms`, estimador de gravedad pasa-bajos, bloqueo de cabina contra catálogo real de 13 comandos y seguridad de `CommandController` (`epoch`, habilitación mantenida, STOP `0 ms`, desconexión WSS/`offline`).

---

## 6. Guía de Pruebas Funcionales (A–E) y Verificación WSS en Postman

- **Prueba A — Simulador de escritorio (SOLO LOCAL):** Abre el acordeón `SIMULADOR DE ESCRITORIO · SOLO LOCAL`, inicia el simulador, mantén presionado `MANTENER PRESIONADO PARA MOVER` (o tecla `H`), mueve los sliders `Beta`/`Gamma` y verifica que los 4 pasos de telemetría cambian en modo local y que el switch `Envío Remoto` permanece bloqueado.
- **Prueba B — Permisos y calibración en Galaxy A50 (HTTPS GitHub Pages):** Abre `https://er-i-ck.github.io/practica-5-2-sensores-iot/` en Chrome sobre HTTPS, pulsa **Activar sensores**, mantén el teléfono en postura cómoda de operación y pulsa **Calibrar neutral**.
- **Prueba C — Verificación de signos e inversión:** Con `Modo Local` activo, inclina hacia adelante/atrás (`beta`) e izquierda/derecha (`gamma`). Si algún eje se siente invertido en tu agarre, usa los interruptores `Invertir eje Beta/Gamma` en **Ajustes de sensibilidad**.
- **Prueba D — Envío remoto y monitoreo WSS:** Inicia sesión en `Sesión y Unidad IoT`, confirma `API AWS: DISPONIBLE`, `Amazon RDS: DISPONIBLE` y `WSS: CONECTADO`. Desactiva `Modo Local`, vuelve a neutral y mantén la habilitación para emitir transiciones a `POST /movimientos/` y observar la difusión `NUEVO_MOVIMIENTO` (recuerda que el evento WSS es difusión del backend y **no confirma ejecución física** del microcontrolador).
- **Prueba E — Verificación paralela en Postman (WSS):** Conecta en Postman WebSocket a `wss://api-vehiculo-erick.duckdns.org/ws/1?token=<TU_ACCESS_TOKEN>`, envía `ping` para verificar `PONG` y observa los eventos `NUEVO_MOVIMIENTO` con `"origen": "Sensores-Lab-5.2"` al ejecutar gestos desde la app.

---

## 7. Checklist de Seguridad y Despliegue en GitHub Pages

- [x] Sin tokens, contraseñas, claves AWS ni credenciales RDS en el código fuente.
- [x] Token JWT almacenado solo en memoria y `sessionStorage` (`sensor_lab_5_2_access_token`).
- [x] Logs y consola diagnóstica con `?token=***` enmascarado y renderizado exclusivo con `textContent`.
- [x] `CommandController` inicia siempre `DESARMADO` y en `Modo Local`; exige habilitación mantenida + neutral antes de armar y desarma ante `visibilitychange`, `pagehide`, `offline`, pérdida WSS o pérdida de muestras.
- [x] Bootstrap 5.3.3 con hashes SRI verificados y rutas relativas (`./`) listas para publicar desde la rama `main` (raíz `/`) en **GitHub Pages**.
