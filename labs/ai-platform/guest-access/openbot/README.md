# OpenBot: conexión y vinculación de invitados

El servicio de cada invitado conserva su red privada y su volumen. Una
pasarela por invitado ofrece TLS directo exclusivamente hacia los nombres
oficiales `api.openbot.run` y `signal.openbot.run`. No termina TLS, no registra
su contenido, no es un proxy HTTP genérico y no publica puertos. El contenedor
del agente no se une a la red externa. El verificador de Cloudflare del portal
no da identidad en OpenBot.

La pasarela usa las direcciones IPv4 públicas resueltas en el despliegue. Si
OpenBot las cambia, volver a resolver y revisar antes de recrear la pasarela.
No ampliar a destino comodín. TURN/WebRTC no está incluido: autenticar no
implica que el control remoto o los agentes ya funcionen.

## Propiedad y activación

- La cuenta que vaya a ser propietaria debe participar mediante el
  [flujo oficial de OpenBot](https://github.com/openbot-hub/openbot/blob/v0.89.0/docs/self-hosted-server.md#install-from-the-app).
- El escritorio de OpenBot puede emitir una autorización de servidor de un
  solo uso desde **Add server → Other options → New server on another computer**.
  Se aplica únicamente a la instancia que se vaya a vincular, sin reinstalar
  la existente ni ejecutar un instalador global. La interfaz segura de
  entrega de dicha autorización no forma parte de este despliegue.
- No pedir contraseñas, códigos de correo ni autorizaciones por chat o correo.
  No intentar usar el servicio administrativo del proveedor para sustituir
  la aprobación de la persona.
- Para cerrar: confirmar el vínculo y una respuesta real en la cuenta
  propietaria, sin acceso a las otras cuentas. Verificar conectividad y
  proveedores por separado antes de publicar Harry y Smith como disponibles.

## Entrega controlada de la autorización

`redeem_guest_claim.py <invitado>` es un paso de operador local, no un
servicio de Internet ni un enlace listo para enviar. Solo lee una autorización
con la entrada oculta desde un terminal, comprueba que la instancia no tiene
sesión y entrega el valor por entrada estándar al cliente oficial. Tras la
operación compara la identidad observada con el correo autorizado del portal.
Ante un error no imprime ni almacena el valor, no reintenta y no marca la
cuenta como vinculada. Usar únicamente con la persona presente y su
autorización explícita. Este paso de operador no es necesario para la vía móvil publicada.

## Vinculación desde el móvil

La ruta exacta `/vincular-openbot` existe dentro de cada portal individual.
El titular inicia sesión en su portal y solicita expresamente el código que
envía OpenBot. El formulario no acepta correos arbitrarios: usa exclusivamente
la identidad verificada de ese espacio. El código solo pasa al cliente local
oficial por entrada estándar; no se registra ni se guarda. El servicio
distingue cuenta vinculada y servidor en línea. No entrega privilegios de
servidor ni acceso a otras cuentas.

Se verificaron el aislamiento de la ruta y el flujo con identidades ficticias.
El envío de un código real y la conexión final desde el navegador requieren la
acción del titular. Si el servidor no aparece en línea, no se debe pedir de
nuevo el código sin confirmar su estado.

## Reversión

Retirar solo la pasarela y su red externa dedicada. No reiniciar el agente
ni eliminar su red privada o volumen. No tocar el resto del cortafuegos.
