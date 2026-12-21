# UIEP Dives · P2 · observador local

Ruta autenticada del Control Center: `#/dives`. Primer corte independiente inspirado funcionalmente en la idea de percepción visual continua. **No es OpenAI Skydive, no usa su API ni pretende reproducir sus capacidades.**

## Contrato de sesión v1

`DiveSession` contiene id de sesión, estado, marcas de tiempo de inicio y expiración y un mensaje de error no sensible. Únicamente existe en memoria de la página. No contiene archivos ni píxeles. La propiedad del `MediaStream` pertenece al controlador del cliente y nunca al estado compartido ni al backend.

Estados: `idle → requesting → active → paused → requesting`; el cierre conduce a `stopped` o `expired`. La duración máxima es cinco minutos por sesión; reanudar no extiende el plazo. Iniciar una sesión posterior exige otro clic. Una respuesta tardía del selector nativo se descarta y se detienen todas sus pistas.

## Alcance implementado

- Selección explícita de pantalla, ventana o pestaña por el navegador con `getDisplayMedia({video:true,audio:false})` (requiere contexto seguro y API disponible).
- Vista local silenciada; si el navegador entrega audio inesperadamente, se rechaza toda la captura. El navegador decide qué superficies puede ofrecer.
- Anotaciones numeradas sobre la vista propia, deshacer y limpiar. No se escribe ni se actúa dentro de la pantalla compartida.
- Pausar detiene las pistas; reanudar pide autorización de nuevo. Detener o Escape, expiración, finalización por el navegador/sistema, ocultar/cerrar la página y desmontaje de la ruta también detienen todas las pistas. Un selector nativo pendiente no puede cancelarse por JavaScript; cualquier stream concedido después se libera sin mostrarse.
- No hay grabación, snapshots, almacenamiento, micrófono, subida, conexión con modelos, WebRTC remoto ni control de entrada. La página no llama a la API UIEP para esta funcionalidad; la autenticación del shell existente sigue siendo independiente.
- Si no hay API o contexto seguro, no se pide permiso y se muestra el fallback. Navegadores móviles o embebidos podrían no ofrecer esta API.

## Comprobaciones

`pnpm --filter @uiep/web test` (o Vitest directo) cubre los 13 casos previos y 11 casos Dives: transiciones, fallback, consentimiento, pausar/reanudar, denegación, audio inesperado, finalización por el sistema, expiración, carreras durante el selector y liberación de pistas. `tsc --noEmit` y Vite build deben pasar.

La captura real y los permisos del sistema no se han probado automáticamente ni concedido. Prueba manual opcional, con una pestaña de prueba sin contenido sensible y permiso explícito del operador:
1. Abrir la ruta, confirmar que no aparece selector sin clic.
2. Compartir una pestaña de prueba; comprobar imagen y anotaciones locales.
3. Pausar y comprobar que el indicador nativo de compartición termina; reanudar y verificar un selector nuevo.
4. Esc, botón Detener, cerrar desde el indicador del navegador y cambiar de pestaña/ruta: no debe persistir ninguna pista.
5. Dejar caducar cinco minutos; repetir negando permiso y en navegador sin API.
6. Confirmar en DevTools que no hay solicitudes de esta funcionalidad ni archivos creados.

## Siguientes fases (no implementadas)

Adaptadores Playwright/AX accesibles, anotaciones asistidas por IA, voz y transmisión remota privada con consentimiento específico. Cualquier ejecución de acciones requerirá contrato de propuesta/política independiente, límite de origen/ventana, autorización explícita y métricas de latencia medidas.

Fuentes de diseño: [OpenAI Skydive](https://openai.com/index/meet-skydive/), [W3C Screen Capture](https://www.w3.org/TR/screen-capture/).
