# Orden y mantenimiento seguro del VPS

Este procedimiento no instala la plataforma de agentes. Mantiene separado lo **activo**, lo **obsoleto comprobado** y lo **recuperable o de estado no demostrado**.

- Mantener inventario de contenedores actuales y detenidos, proyectos Compose, revisiones Git, imágenes por ID/digest, dependencias persistentes y rutas públicas/privadas. Un HTTP 200 de la web estática no prueba el backend.
- Un monitor Docker cuyo contenedor no existe en el socket local no acredita una caída productiva. Antes de pausarlo, confirmar que su objetivo no forma parte del Compose activo y distinguirlo de los contenedores detenidos que sí siguen inventariados.
- Preferir editar/pausar desde la interfaz autenticada de Kuma. Para mantenimiento local excepcional de una versión con SQLite, el helper de este directorio cambia únicamente el indicador de activación en IDs explicitados y deja la historia, configuración y datos intactos. Probar primero sobre una copia.
- Antes de actuar, disponer de copia de SQLite consistente, probar su integridad y guardar resolución de Git, mapa de imágenes y configuración. No subir bases, archivos de reversión reales, tokens, nombres internos o credenciales a este repositorio público.
- Ejecución: preparar una vista previa con **`python3 retire_kuma_docker_monitors.py preview --db <ruta> --id <id>`**. Para varios IDs repetir la opción. Solo tras revisar, detener exclusivamente Kuma, ejecutar **`pause`** con los mismos IDs y **`--rollback <archivo-nuevo-en-directorio-privado>`**, y volver a arrancarlo incluso si el cambio falla. Confirmar salud, filas pausadas, conservación de historia y el mismo conjunto de contenedores de apps. Para revertir, repetir la ventana solo Kuma con **`resume --db ... --rollback ...`**. No usar este script contra DB activa.
- No ejecutar a ciegas flujos heredados con **`git reset --hard`**, **`rsync --delete`** o **`docker image prune`**. Los datos locales, volúmenes e imágenes de vuelta atrás no son residuos. Hacer revisión separada y restauración probada fuera del host antes de eliminar nada.
- Mantener la web estática fuera de este cambio. No arrancar el proxy de legado si eso reexpone rutas antiguas, y no reutilizar certificados vencidos. Validar DNS, titularidad, TLS, dependencias y acceso antes de aprobar otra ruta.
- Toda retirada posterior tiene que dejar prueba de no uso, versión, copia, plan de vuelta atrás y verificación. Si no puede demostrarse la dependencia, conservar.

Pruebas del helper: desde `scripts/maintenance`, ejecutar **`python3 -m unittest -v`**. Los datos de prueba son ficticios.
