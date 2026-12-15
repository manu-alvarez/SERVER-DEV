# Centinela desde el panel
El pipe queda inactivo para usuarios sin autorización explícita, aunque sean
miembros del panel. Los administradores pueden probarlo, y después deben añadir
en la válvula approved_users solo identificadores de usuarios aprobados.
No insertar identificadores, credenciales ni enlaces de invitación en Git.

Importar y publicar webhook.json en el n8n privado. Mantener el editor fuera
de la red del panel. Crear una red Docker interna para el proxy y Open WebUI;
conectar el proxy también a la red privada flows y usar el alias
centinela-panel-bridge en la red del panel. Usar Caddy fijado por digest,
sin puertos publicados, no root cuando la imagen lo permita, sin capacidades,
y montar Caddyfile como solo lectura. El proxy solo acepta POST /run y no
expone ni el editor ni otros webhooks. No agregar DNS público.

Importar pipe.py vía el administrador de Open WebUI con ID centinela_privado.
Activar sin convertirlo en global. Seleccionarlo en un chat y escribir
diagnosticar. No recibe el texto de conversación el servicio de diagnóstico.
Reversión: desactivar el pipe antes de quitar el proxy y despublicar ese
workflow; no borrar el estado de Centinela ni tocar el caso manual.
