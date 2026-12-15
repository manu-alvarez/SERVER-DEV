# Hermes: enlace privado a un modelo gratuito de contexto largo

Ruta dedicada y autenticada a `liquid/lfm-3-1.7b:free`. Antes de desplegar se verifica en OpenRouter la clave dedicada con límite 0 USD, el contexto del modelo y una respuesta real a 0 USD. La pasarela fija modelo y URL, impide fallback al proveedor y exige coste declarado 0 en la respuesta. No publica puertos.

El contenedor de Hermes solo se conecta a `ai-suite-hermes-private`, red interna, y recibe una credencial propia de la pasarela, no la clave de OpenRouter. La pasarela también necesita la red separada de salida `ai-suite-cloud-egress`. Montar este archivo y `qwen.py` solo lectura sobre la imagen Python ya fijada por el laboratorio. El secreto se inyecta desde archivo local privado (nunca desde GitHub).

Esta conexión admite texto; para clientes que solicitan SSE, empaqueta la respuesta verificada a coste cero como eventos. Rechaza funciones, herramientas, adjuntos, modelos inesperados, rutas distintas y solicitudes no autenticadas. Hermes debe ejecutarse sin acceso a Docker, shell del host, cuentas, autenticación de la nube o archivos personales. El perfil inicial emplea un home temporal y un contexto conservador de 64 000 tokens, por debajo de los 262 144 reportados por el catálogo. En caso de cuota agotada, se detiene: el Qwen local de 1 024 no es un respaldo válido de Hermes.

## Entrada en el panel

`panel_runtime.py` ejecuta el SDK real de Hermes mediante la pasarela anterior. El contenedor de Hermes no publica puertos: se une solo a la red interna de su proveedor y a otra red interna privada del panel. Home temporal; no montar archivos personales ni añadir herramientas implícitas. En el arranque, pasar `OPENAI_API_KEY` con token cliente de la pasarela (no la clave de OpenRouter) y `PANEL_TOKEN` propio. Ejecutar con `PYTHONPATH=/opt/hermes` dentro de la imagen Hermes fijada. `panel_pipe.py` se instala como función privada `hermes_nube_gratuita`, deniega cualquier usuario fuera de la lista aprobada y no envía historial, adjuntos o herramientas.
