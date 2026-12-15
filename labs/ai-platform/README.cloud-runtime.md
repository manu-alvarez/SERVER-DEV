# Nube gratuita · Texto

Servicio separado `ai-suite-cloud-models`, Python de la imagen fijada del gateway, sin puertos publicados, no root, sistema de archivos de solo lectura y sin Linux capabilities. Tres módulos montados solo lectura: `cloud_runtime.py`, `free_rotation.py` y `qwen.py`. Red existente `ai-platform-lab_chat` para clientes privados y Qwen; red dedicada `ai-suite-cloud-egress` para HTTPS. No conceder acceso a esta red a otros agentes. La aplicación solo llama a OpenRouter y al gateway local fijo.

Variables privadas de ejecución: `OPENROUTER_SUITE_KEY`, `OPENROUTER_APPROVED_MODELS` (pares JSON de ID gratuito y contexto verificado), `ROUTER_CLIENT_TOKEN` (aleatorio y separado del proveedor), `LOCAL_GATEWAY_TOKEN` (credencial interna) y `ROUTER_BIND`. La clave del proveedor debe tener límite 0 USD; comprobar también disponibilidad y precios del catálogo antes de incluir cada modelo. No se copian secretos a GitHub.

En el panel, `cloud_panel_pipe.py` está instalado como función local `nube_gratuita_texto`, no global, y se restringe por IDs verificados mediante las válvulas. El token del panel no permite llamar directamente al proveedor. El modelo es opt-in y procesa solo el último mensaje de texto. Sin adjuntos, herramientas, historial enviado ni acceso a credenciales de los usuarios. No presentarlo como ejecución de agentes o compatibilidad con Hermes.

Verificado: clave dedicada con límite 0 USD; llamada directa desde VPS a 0 USD; llamada desde la red del panel por la pasarela y respuesta real a través de la función. Para revertir, desactivar solo la función y parar solo `ai-suite-cloud-models`; no tocar el gateway offline, Centinela o las aplicaciones existentes.
