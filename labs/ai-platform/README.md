# Central de agentes: laboratorio aislado

Primera entrega ejecutable a partir del [ADR de coste cero](../../docs/ADR-CENTRAL-AGENTES-COSTE-CERO.md). Monta tres bloques: **Open WebUI** (interfaz), **n8n + PostgreSQL** (flujos) y un **adaptador de inferencia simulado**. No anuncia que haya probado un modelo real, que existan agentes de producción o que custodie datos reales.

## Fronteras
- Sin puertos publicados, sin redes de producción, sin Docker socket, sin claves de proveedor ni salidas a Internet desde las redes del laboratorio. La descarga de las imágenes oficiales sí requiere red desde Docker.
- Servicios en redes internas distintas. La interfaz no llega directamente a n8n ni PostgreSQL. El adaptador solo ofrece salud, listado de un único modelo sintético y respuestas simuladas compatibles con chat. No ejecuta herramientas ni conserva prompts.
- La clave de servicio de Open WebUI no sustituye la identidad del usuario. Aislamiento de sesiones y grupos se prueba con cuentas ficticias antes de permitir accesos humanos.
- Los nombres y credenciales del laboratorio no son reutilizables para producción. No enviar el archivo .env, volcados o ejecuciones a GitHub.
- Todo evento de efecto externo, MCP de producción, acceso de Rubén, cuotas, REST enrutado a proveedores, restauración probada y Tailscale requieren una segunda validación; este proyecto **no hace esas acciones**.

## Iniciar y comprobar
1. Elegir un sistema con Docker Compose y al menos 3 GiB de RAM disponible reservable para este entorno. Crear .env local privado desde una instalación separada: variables LAB_PYTHON_IMAGE, LAB_POSTGRES_IMAGE, LAB_N8N_IMAGE y LAB_WEBUI_IMAGE con digests oficiales; generar valores distintos con `openssl rand -hex 32` para LAB_CHAT_TOKEN, LAB_FLOW_TOKEN, LAB_DB_PASSWORD, LAB_N8N_KEY, LAB_WEBUI_KEY y LAB_WEBUI_ADMIN_PASSWORD.
2. Versiones candidatas, no aliases flotantes: Open WebUI v0.14.0-slim (inferencia y embeddings no se ejecutan en el contenedor de interfaz), n8n 3.5.8, PostgreSQL 16 alpine y Python 3.12 alpine, comprobando disponibilidad y fijando el digest que se pruebe.
3. Ejecutar `docker compose -p ai-platform-lab config --quiet`, luego `docker compose -p ai-platform-lab up -d --wait --wait-timeout 180`. No usar el nombre de proyecto de producción. Leer `docker compose -p ai-platform-lab ps`.
4. Probar adaptador con `python3 -m unittest -v`; incluye autenticación, modelos/peticiones no permitidos y streaming. Verificar los servicios desde dentro por sus rutas de salud y usar exclusivamente datos ficticios.
5. Para pausar, `docker compose -p ai-platform-lab stop`. No usar `down -v` ni purgas. Publicar una interfaz solo después de comprobar autenticación, dos usuarios, permisos mínimos por usuario, cuota cero y restauración en otro entorno.

Fuentes de instalación: [Open WebUI](https://github.com/open-webui/open-webui/releases/latest), [n8n](https://docs.n8n.io/deploy/host-n8n/install-options/install-using-docker-compose.md).

## Inferencia local opcional (punto de control separado)
Por defecto solo existe `lab-local` simulado. Si el gateway interno puede alcanzar el Ollama ya instalado en el mismo host por una IP privada verificada, establecer `LAB_OLLAMA_ADDRESS` solo en el entorno privado del despliegue. El alias `vps-qwen` usa únicamente `qwen3.5:4b`, sin URLs de usuario ni cloud, con un trabajo concurrente, dos hilos y salida limitada. Si no responde, devuelve un error explícito; no inventa la salida y no llama a otro proveedor. No abrir el puerto de Ollama ni cambiar controles de SSH/red para conectar el laboratorio. Repetir pruebas de no exposición, latencia y memoria después del cambio.
