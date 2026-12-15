# Centinela
n8n ejecuta un diagnóstico de solo lectura contra un servicio LangGraph privado.
Las comprobaciones HTTP son fijas: readiness de n8n y salud superficial del gateway.
El grafo registra los resultados y su propuesta en SQLite; no acepta entradas externas,
no ejecuta comandos ni envía alertas. HTTP 200 no acredita disponibilidad de inferencia.
No hay puertos publicados, acceso al socket Docker ni rutas a redes de producción.

Desde el directorio de la pila y con su .env local ya configurado:

    docker compose -p ai-platform-lab -f compose.yaml -f compose.centinela.yaml up -d --build --no-deps centinela

Importar centinela/workflow.json en el n8n de la pila y ejecutar «Centinela | Diagnóstico interno».
El resultado debe incluir run_id, captured_at, checks, status y requires_review.
Ante un fallo, investigar la sonda indicada; el grafo no cambia servicios.

Reversión: detener solo centinela con el mismo par de archivos Compose y desactivar
o archivar ese workflow. No borrar el volumen centinela_state para preservar el historial.
