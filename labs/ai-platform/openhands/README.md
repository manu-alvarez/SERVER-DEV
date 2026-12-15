# OpenHands SDK: frontera de herramienta con coste cero

La pasarela es un adaptador privado del SDK, no una API general. La red de agente es interna. Solo el adaptador se une además a la red de salida de inferencia. El SDK recibe únicamente el token cliente; nunca ve la clave OpenRouter.

En este recorrido solo se permiten las dos funciones reconstituidas por el servidor: `read_fixture` sin argumentos y `finish` con un mensaje breve. Se fija un modelo gratuito que admite tool calls y no se permiten terminal, shell, URLs, rutas arbitrarias, adjuntos ni otras funciones. La validación no otorga permisos sobre el host. Las capacidades de repositorios reales necesitarán espacios separados y un contrato explícito.

La imagen existente del piloto usa OpenHands SDK 1.69.0 con dependencias fijadas y ya descargadas; mantener contenedor sin privilegios, sin socket Docker, root ni montajes de producción.
