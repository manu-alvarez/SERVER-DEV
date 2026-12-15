# OpenHands SDK · prueba reproducible
El piloto de Contabo verificado usa OpenHands SDK 1.69.0 y un contenedor
sin publicación de puertos, socket Docker, shell del host o archivos del host.
El único workspace se crea en /tmp con un fichero sintético. Se admite una
lectura con `read_fixture` (sin parámetros/rutas) y la salida con `finish`.
El resultado correcto exige la observación exitosa, el valor aleatorio
exacto en `finish`, una única lectura y que el fichero quede intacto.

## Preparación
En Linux amd64 con Python 3.12 y Docker, descargar los wheels por separado.
Ese paso tiene red; la instalación en Docker no la usa. No versionar `wheels/`.

```sh
python3.12 -m pip download --only-binary=:all: --require-hashes --no-deps \
  -r requirements-linux-amd64.lock -d wheels
docker build --network none --target canary -f Dockerfile.canary \
  -t openhands-private-tool-canary:1.69.0 .
```

Ejecutar `sh run-canary.sh /ruta/privada/agent.env` solo si existe la red
Docker **interna** dedicada y la pasarela privada `ai-suite-openhands-provider`.
El env de cliente requiere permiso 600 y solo suministra el token dedicado
del puente como `OPENAI_API_KEY`; nunca debe contener la clave del proveedor.
La ruta se fija en `liquid/lfm-3-1.7b:free`. No usar datos de clientes ni
información privada con esta ruta gratuita. No hay reintentos del SDK.

Para repetir la prueba con modelo simulado: construir target `fixture`,
asignarle la etiqueta `openhands-offline-fixture:1.69.0` y ejecutarlo con
`--network none --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m
--cap-drop ALL --security-opt no-new-privileges --pids-limit 96 --memory 512m
--cpus 1 --rm --pull=never`. No requiere credenciales. Esta segunda prueba
solo verifica el protocolo, no un modelo real.
