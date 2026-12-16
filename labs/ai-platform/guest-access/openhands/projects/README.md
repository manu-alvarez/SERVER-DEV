# OpenHands · Proyectos

Herramienta privada (sin modelo externo ni ejecución de código del usuario).
Crea, edita y comprueba proyectos de tipo checklist HTML offline. El Pipe
devuelve una versión HTML autocontenida por mensaje, no publica nada.

- Crear: `{"op":"create","project":"mi-lista","base":0,"spec":{"title":"Mi lista","description":"Mis tareas","items":["Primer paso"]}}`
- Editar: `{"op":"edit","project":"mi-lista","base":1,"spec":{"title":"Mi lista","description":"Mis tareas","items":["Primer paso","Segundo paso"]}}`
- Probar: `{"op":"test","project":"mi-lista"}`
- Mostrar el HTML actual: `{"op":"show","project":"mi-lista"}`

Cada cambio conserva sus revisiones previas. Pruebas: integridad SHA-256,
presencia de persistencia local en el archivo, CSP sin conexión y número de
tareas. No equivale a una prueba en navegador. Hasta 12 proyectos de 12
revisiones. Los archivos generados usan JavaScript fijo y nunca se ejecutan en
el servidor. Para abrir el HTML, guardarlo en un archivo `index.html`.
`python3 -m unittest -v` verifica generación, revisiones y rechazo.

Imagen offline basada en el worker SDK local. Crear un volumen dedicado para
`/projects` (propiedad UID/GID 10001, permisos 700). Solo conectar el
trabajador a la red privada del invitado con alias `central-projects`, sin
publicar 8793. Variables `CHECKLIST_PROJECT_ROOT=/projects`,
`CHECKLIST_LISTEN=0.0.0.0`, `CHECKLIST_TOKEN` y `CHECKLIST_OWNER`. Importar
el Pipe con visibilidad no global y permiso de lectura exclusivo del titular;
sus válvulas deben llevar el mismo token y UUID, gestionados fuera del repositorio.
