# Rotación de inferencia gratuita

`free_rotation.py` implementa un selector común con enfriamiento por cuota/caídas, hasta tres intentos y Ollama opcional si cumple el contexto mínimo. No modifica la pasarela offline existente ni expone un puerto. No es una integración de herramientas de Hermes: el adaptador actual devuelve texto y debe permanecer fuera de agentes que requieran interfaces no verificadas.

- La nube requiere consentimiento explícito por llamada (`allow_cloud=True`). No hacer que un flujo confidencial cruce de local a nube al fallar, ni guardar mensajes o claves en logs.
- Primera conexión: [OpenRouter](https://openrouter.ai/collections/free-models), clave dedicada a la central con límite 0 USD. Antes de activar, comprobar el límite de la clave y la ficha API de cada modelo candidato (disponibilidad, contexto, herramientas y precio). El adaptador solo acepta IDs gratuitos aprobados, fija techo de precio en cero, impide fallback opaco y exige coste cero en la respuesta.
- Segunda conexión preferida: [Gemini API](https://ai.google.dev/gemini-api/docs/billing) en proyecto independiente sin facturación y con cuota efectiva. El plan de la app no certifica el estado de ese proyecto.
- Otras cuotas independientes: [Workers AI Free](https://developers.cloudflare.com/workers-ai/platform/pricing/) con proyecto permitido y sin facturación, NVIDIA o Hugging Face solo tras constatar que no permiten cobro automático. OpenCode conserva sus modelos gratis en su cliente; no reenviar sus credenciales para usarlos como una API general.
- No multiplicar cuentas ni claves para eludir límites de un proveedor. Un 4xx de autorización, seguridad o validación no dispara la rotación; un 429 sí.
- Cerrado por defecto: si no se puede servir con cuota gratuita ni con un Ollama compatible, informar sin pagar. Hermes necesita 64k reales: excluir el Qwen actual de 1k de su respaldo.
- Antes de enchufar el módulo a un servicio real, usar una pasarela de salida separada y limitada a destinos autorizados. No abrir la red de la pasarela offline actual. No incorporar un proveedor sin demostrar una llamada a coste cero sobre una cuenta apta.

Prueba local sin red: `python3 -m unittest test_free_rotation.py`.
