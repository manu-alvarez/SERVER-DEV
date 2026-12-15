# OpenHuman: inferencia privada de contingencia

La instancia de inferencia del VPS usa la imagen fijada del núcleo, el volumen separado `ai-suite-openhuman-infer-state` y la red Docker interna `ai-suite-openhuman-infer`. El núcleo escucha solo en su loopback, sin puertos publicados. El núcleo original aislado se conserva sin cambios.

El relé es el único componente conectado también a `ai-platform-lab_chat`. Solo acepta GET `/v1/models` y POST `/v1/chat/completions`, y reenvía al gateway fijo. Debe escuchar únicamente en su dirección IPv4 de la red de inferencia, nunca en todas las interfaces. En la instalación manual el literal se toma de `docker inspect`; para recrear, fijar la IP reservada o volver a derivarla y aplicar el Caddyfile. Puede mantenerse el Caddy ya instalado, fijado por digest o ID local. Sin puertos publicados, privilegios adicionales, socket Docker, backend de terceros ni registro del cuerpo.

La variable `RELAY_GATEWAY_TOKEN` se carga desde un archivo privado del servidor, solo en el relé. No commitearlo. El cliente no recibe este token. Configurar el núcleo por su JSON-RPC autenticado por loopback:

```json
{
  "method": "openhuman.inference_update_local_settings",
  "params": {
    "runtime_enabled": true,
    "opt_in_confirmed": true,
    "provider": "lm_studio",
    "base_url": "http://inference:8780/v1",
    "model_id": "vps-qwen",
    "chat_model_id": "vps-qwen",
    "usage_embeddings": false
  }
}
```

Validación: `openhuman.inference_prompt` devolvió texto real desde Qwen con una solicitud sintética. El enlace habilita inferencia de texto en el núcleo, no el escritorio remoto, herramientas, cuentas externas ni el acceso de ambos usuarios. No enlaza todavía ningún modelo de nube.

Si el relé falla, revisar la IP de escucha y la presencia de ambos enlaces de red, sin imprimir el token. Para revertir, detener solo `ai-suite-openhuman-infer-core` y `ai-suite-openhuman-relay`. No eliminar los volúmenes.
