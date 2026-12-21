# P7 · SourceProject — extensión de navegador local MV3

Se amplía el target SourceProject, sin añadir un tipo UES ni romper el API Contract Lab. El antiguo input {apiId, apiVersion?, version?, onConflict?} continúa válido. Nuevo input:

    {"target":"browser-extension","applicationId":"mi-app","applicationVersion":"1.0.0","version":"1.0.0"}

La Application debe estar registrada. Se utiliza únicamente su nombre e identidad versionada; no se convierten módulos declarativos, agentes, integraciones ni variables en código arbitrario. El resultado registrado es SourceProject, runtime browser-extension-mv3, y contiene un ZIP determinista con proyectos chromium/ y firefox/, README y pruebas Node. UI Generator ofrece preset específico. No se instala, firma, publica ni ejecuta desde el host UIEP.

## Funcionalidad real

Popup autosuficiente con tablero de tareas/notas, creación, edición, completar/reabrir, borrado confirmado, exportación JSON y fusión importada validada. Hasta 80 tareas, 400 caracteres cada una y 128000 bytes por importación. IDs duplicados o conflictivos rechazan la importación completa sin cambiar datos. IDs solo cadenas, texto visible mediante textContent. Almacenamiento browser.storage.local/chrome.storage.local, no sincronización. Una sesión popup; edición simultánea desde varias ventanas no es transaccional.

Solo permiso storage. No host permissions, background worker, content scripts, acceso a páginas, red, modelos, APIs ni telemetría. CSP script local y connect-src none. Datos del tablero no viajan a UIEP. Exportar JSON crea un archivo local por acción del usuario; la importación no solicita acceso general al filesystem.

## Aceptación

- Generación desde Application real, validación de referencias/versiones del manifiesto e incompatibilidades, hash ZIP determinista, estructura extraída, build/sintaxis, pruebas Node de CRUD/validación y ambos manifests. La prueba API Contract Lab anterior sigue pasando.
- scripts/extension-acceptance/smoke-mv3.py: Chromium real con perfil temporal persistente y extensión desempaquetada en headless. Verifica permisos, CRUD, reload, export JSON, import correcto y conflicto, markup visible como texto sin ejecutarlo, cero errores JS/peticiones externas observadas, captura.
- Firefox MV3: contrato estático y archivos completos, carga temporal documentada, no prueba ejecutada en Firefox. Safari no soportado. Chrome/Edge/Brave comparten formato Chromium; se comprobó Chromium, no esos productos concretos. No se reclama distribución en tiendas.
- Ejecutar test backend compilado con UIEP_ACCEPTANCE_EXTENSION_OUTPUT apuntando a una carpeta nueva para conservar el proyecto extraído; omitir opción si no se necesita. Luego python scripts/extension-acceptance/smoke-mv3.py /ruta/proyecto --screenshot /ruta/captura.png (Playwright y Chromium ya instalados).

Contratos oficiales: [Chrome Manifest](https://developer.chrome.com/docs/extensions/reference/manifest), [Chrome permisos](https://developer.chrome.com/docs/extensions/develop/concepts/declare-permissions), [MDN action](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/action), [MDN gecko/data collection](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/browser_specific_settings), [Playwright Chromium extensions](https://playwright.dev/python/docs/chrome-extensions).
