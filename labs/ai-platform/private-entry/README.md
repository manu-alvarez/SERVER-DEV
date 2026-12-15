# Entrada privada al panel
Tailscale Serve termina HTTPS y reenvía a Caddy en 127.0.0.1:8081. Caddy
comparte el espacio de red del nodo dedicado y usa la red privada de Open WebUI
con alias suite-chat; no se publican puertos Docker y no se habilita Funnel.
El listener se vincula al loopback con bind y no usa un filtro Host de loopback:
Serve reenvía el nombre HTTPS original. Un filtro Host incorrecto puede
devolver HTTP 200 vacío aunque el acceso directo al proxy parezca correcto.

Actualizar el Caddyfile del proxy exclusivo del panel, validar la configuración
y reiniciar solo ese proxy. Conservar una copia anterior. Para comprobar un cambio,
solicitar /auth y /api/config por el dominio HTTPS privado desde un cliente
autorizado y verificar que ambos tienen contenido esperado; HTTP 200 solo no basta.
