# OpenBot oficial en Contabo

v0.89.0 Linux amd64, manifiesto publicado en GHCR `sha256:d73f88f60b1aa16cd50760ccd540f6849c46c843bcc16c523d9a85df29a012fc`. Ante fallos de transporte IPv6, se descargó el mismo manifiesto y sus capas desde el Mac, se comprobaron sus SHA y se transfirió el archivo OCI por SSH. Docker confirmó el mismo manifiesto. El endpoint de attestations de GitHub no devolvió una firma para el digest consultado; no confundir verificación de integridad con firma de procedencia.

Usar `docker/seccomp.json` del tag oficial `v0.89.0`, guardado como `seccomp-v0.89.0.json` a la izquierda de Compose. Mantener el sandbox de Electron activo; no aplicar modo privileged, no-sandbox, acceso al socket Docker, montajes del host o red del host. `SYS_CHROOT` se conserva como única capability para el sandbox, sin ampliar al conjunto por defecto. Los dos contenedores actuales se iniciaron manualmente con los mismos ajustes y una sola imagen; no arrancar duplicados con Compose en producción.

Cada instancia arranca primero en su propia red interna, con su propio volumen. La salida requiere una ACL de red activa en el namespace del contenedor antes de conectar su red de egress de propietario. Solo permite destinos IPv4 públicos de cuenta/señalización/relay verificados. No exponer entrada ni compartir red ni volumen de cuentas. No activar reinicio automático sin garantizar que la ACL se vuelve a crear antes de conectar egress. Los namespaces no son permanentes tras recrear contenedores. Si cambia un endpoint oficial, actualizar el conjunto y revalidar desde dentro. El HTTP 200 contra la API de cuenta no acredita login ni ICE/TURN de extremo a extremo.

Manu: `docker exec -it ai-suite-openbot-manu openbot login --name Manu-VPS`. Rubén: vinculación separada en `ai-suite-openbot-ruben`; puede usar un claim oficial generado por su cuenta y redimido por un canal seguro. Nunca compartir códigos ni conceder SSH de administrador para vincular. Luego usar la interfaz oficial [OpenBot](https://openbot.run/app) con la cuenta del titular y el anfitrión correcto. Los perfiles de Smith y Harry se importan desde el paquete del directorio superior, evitando duplicados. No confundir la API de OpenBot con los modelos y agentes que viven en Open WebUI.

### Gemini gratuito en Manu-VPS
Se usa como proveedor personalizado de OpenCode en OpenBot, con la URL oficial
`https://generativelanguage.googleapis.com/v1beta/openai/` y
`gemini-3.5-flash-lite`. La clave solo se guarda en la configuración privada
de la instancia; no va en Git ni en el Compose. No activar facturación y no
añadir este proveedor a la instancia de Rubén con credenciales de Manu.
Verificar con un hilo nuevo que contenga únicamente una petición sintética.

Después de recrear la ACL base de Manu, ejecuta `./refresh-gemini-egress.sh`
desde el VPS. También sirve para refrescar el DNS con Manu-VPS en marcha. El
script comprueba que la red no sea la del host y que la ACL base siga siendo
de denegación por defecto; añade solo destinos IPv4 de Gemini por HTTPS.
La misma función no toca contenedores, volúmenes ni accesos de Rubén.
