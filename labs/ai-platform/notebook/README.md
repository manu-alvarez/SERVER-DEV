# Cuaderno privado de Central IA
- `guardar: Título | texto` crea una nota.
- `mis notas` muestra las 20 más recientes.
- `leer: ID` recupera una nota de la cuenta autenticada.

El cuaderno guarda en una base SQLite independiente en el volumen persistente de
Open WebUI. No consulta los chats ni usa un proveedor de IA para estas operaciones.
El ID y el rol provienen del panel, no del mensaje. Máximo 100 notas por cuenta,
6 KB por nota y ningún acceso externo. No está pensado para almacenar secretos.

Instala `pipe.py` como función de tipo Pipe no global
(`central_ia_notas_privadas`). `build_agent_pipes.py` puede añadir esos comandos
a Hermes y OpenHuman; conserva el control de acceso de cada función y enruta solo
los comandos explícitos antes de cualquier envío a un modelo.

Antes de actualizar funciones existentes, verifica el hash de la versión desplegada
y conserva su revisión para rollback. No leas ni sustituyas sus válvulas. Desactivar
el cuaderno o restaurar la versión anterior de un pipe no elimina las notas guardadas.

Pruebas: `cd labs/ai-platform/notebook && python3 -B -m unittest -v`.
