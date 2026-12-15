# OpenHuman · Texto local en el panel

El panel invoca `/prompt` en un puente con credencial propia. Ese puente solo ejecuta el RPC fijo `openhuman.inference_prompt`; no acepta otros métodos, adjuntos, credenciales de usuario, historial o herramientas. Qwen permanece local. Límite: 640 bytes y una generación simultánea.

En el VPS, núcleo y puente comparten la red Docker interna `ai-suite-openhuman-infer`. El panel y puente comparten otra red interna independiente, `ai-suite-openhuman-ui`. No publicar puertos en ninguno de los dos. El núcleo que usa el volumen de inferencia escucha dentro de su red Docker y mantiene su token; el núcleo inicial `ai-suite-openhuman-core` se conserva sin cambios como referencia. El puente usa `CORE_TOKEN` y `PANEL_TOKEN` desde un archivo privado. Montar `bridge.py` y el módulo `qwen.py` existente solo lectura en la imagen Python fijada del laboratorio. Ejecutar sin root ni capabilities. No incluir credenciales en GitHub.

Instalar `pipe.py` como función privada `openhuman_texto_local` y rellenar `approved_users` con los IDs de las cuentas verificadas, y `bridge_token` con la credencial separada del puente. No activar para todos. Para revertir, desactivar solo la función y parar el puente. Si se restaura el contenedor anterior, no arrancar ambos sobre el mismo volumen.
