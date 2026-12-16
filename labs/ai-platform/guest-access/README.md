# Acceso separado para invitados
`stage.sh jesus` o `stage.sh ruben` prepara una instancia separada, con
volumen y red interna propios. No publica puertos, no accede al entorno
principal, no permite registro y no tiene modelos ni proveedor conectado.
La imagen ya instalada se referencia por su ID exacto.

Para ofrecer acceso por navegador, crear una aplicación independiente por
persona, con Cloudflare Access y código por correo. Permitir solo el correo
confirmado, impedir altas automáticas con rol administrador y verificar
el token en el túnel u origen. Configurar el modelo con una conexión
separada, sin exponer claves ni historiales de otras personas. Antes de
entregar el enlace, probar acceso no autenticado, identidad equivocada y
funcionamiento del modelo con una cuenta autorizada. No cambiar el DNS
principal ni publicar el panel de administración actual.

Reversión no destructiva: detener la instancia invitada y desactivar su
entrada en el túnel. Mantener el volumen individual.

The allowlist also supports a separately isolated Arantxa instance. Guest email addresses and authentication secrets are never committed.
