# OpenHands · revisión de documentación pública

Tarea nativa del SDK de OpenHands 1.69.0. Lee exclusivamente el README público de
`manu-alvarez/suite-soporte` fijado por commit y SHA-256, y entrega una revisión enfocada a
reclutadores. No revisa el código ni comprueba en vivo las demos. Solo tiene la herramienta
`read_public_readme` (sin parámetros de ruta) y `finish`. No usa shell, Git, navegador,
MCP, credenciales de usuario, sockets del host ni contexto privado.

- `runner.py`: trabajador aislado con la imagen existente `openhands-private-tool-canary:1.69.0`.
- `relay.py`: pasarela interna con tarea y documento fijos, sin forwarding genérico. Exige
  precio cero y comprobación del coste real, no permite alternativas de pago.
- `contract.py`: referencia y hash del README e instrucciones. Liquid solicita la lectura; la redacción rota entre dos modelos gratuitos fijados.
- `editorial_report.py`: notas editoriales sobre esa revisión exacta, usadas si falla la redacción gratuita o se selecciona modo local. Un controlador fijo solicita la lectura cuando el modelo de lectura tampoco está disponible. El SDK sigue ejecutando y verificando la herramienta real; el informe identifica la redacción local.
- `test_relay.py`: contrato fijo, reconstrucción de mensajes y rechazo de cobro.
- `run-on-vps.sh`: ejecución puntual y reversible sin reiniciar servicios ni publicar puertos.

Solo el README público de la revisión fijada sale a OpenRouter. No copiar aquí claves ni
documentos privados. La clave existente debe estar limitada a cero gasto. Este comando
entrega una revisión puntual; no habilita todavía una entrada en el panel.

Para repetir, copia este directorio a un directorio dedicado del VPS, crea `data/`
y descarga únicamente el README del commit de `contract.py`:

```sh
rev=bd3e789614741d795bdf5e3ed8387ea84f3d8190
mkdir -p data
curl --fail --silent --show-error --proto '=https' \
  "https://raw.githubusercontent.com/manu-alvarez/suite-soporte/$rev/README.md" \
  -o data/README.md
sh ./run-on-vps.sh "$(pwd -P)"
```

El directorio y sus dos carpetas deben ser transitables por UID 10001, y el
código y el README deben tener permiso de lectura para este UID. No pongas
otros archivos, configuraciones ni secretos en el directorio montado.

Para ejecutar sin ningún proveedor ni credencial, usa `OPENHANDS_DOCS_LOCAL_ONLY=1 sh ./run-on-vps.sh "$(pwd -P)"`. No conecta la pasarela a la red de salida.

## Último informe en el panel

Importa `panel_report.py` como función de tipo Pipe con ID
`openhands_suite_soporte_informe`, activa solo esta función y déjala no global.
Solo la cuenta administradora puede consultar su contenido. Devuelve el informe de
la última ejecución verificada; no dispara otro trabajo ni recibe archivos.
Para revertir, desactiva únicamente esa función; el trabajo aislado no depende del panel.
