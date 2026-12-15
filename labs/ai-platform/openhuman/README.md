# OpenHuman core privado
Servicio OpenHuman 0.64.15: sólo loopback dentro del contenedor, sin red,
sin acceso a datos de otros servicios, no root, sin modelo ni cuenta externa.
El endpoint /health verifica que arrancó, no que resuelva tareas.
Preparar runtime.env de modo 0600 fuera de Git y generar una credencial propia:

    (umask 077; printf 'OPENHUMAN_CORE_TOKEN=%s\n' "$(openssl rand -hex 32)" > runtime.env)

En un despliegue nuevo, ejecutar docker compose up -d. Si ya existe un
contenedor manual con ese nombre, no superponer Compose: planificar su transición
preservando el volumen. Para revertir, detener únicamente el core; no borrar el volumen.
