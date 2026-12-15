# OpenHands · revisión de documentación pública

Tarea nativa del SDK de OpenHands 1.69.0. Lee exclusivamente el README público de
`manu-alvarez/suite-soporte` fijado por commit y SHA-256, y entrega una revisión enfocada a
reclutadores. No revisa el código ni comprueba en vivo las demos. Solo tiene la herramienta
`read_public_readme` (sin parámetros de ruta) y `finish`. No usa shell, Git, navegador,
MCP, credenciales de usuario, sockets del host ni contexto privado.

- `runner.py`: trabajador aislado con la imagen existente `openhands-private-tool-canary:1.69.0`.
- `relay.py`: pasarela interna con tarea y documento fijos, sin forwarding genérico. Exige
  precio cero y comprobación del coste real, no permite alternativas de pago.
- `contract.py`: referencia y hash del README, instrucciones y nombre de modelo autorizado.
- `test_relay.py`: contrato fijo, reconstrucción de mensajes y rechazo de cobro.
- `run-on-vps.sh`: ejecución puntual y reversible sin reiniciar servicios ni publicar puertos.

Solo el README público de la revisión fijada sale a OpenRouter. No copiar aquí claves ni
documentos privados. La clave existente debe estar limitada a cero gasto. Este comando
entrega una revisión puntual; no habilita todavía una entrada en el panel.
