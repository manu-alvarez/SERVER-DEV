# UIEP P7 · Harness portable de outputs capturados

## Separación de responsabilidades

El Harness nativo existente sigue usando el sandbox de UIEP, agente objetivo y sus fixtures y evaluaciones de ejecución. P7 no cambia su scoreCase, runAgent, approval ledger, permisos ni conectores. Un resultado literal no se equipara a evaluación de IA.

El sexto formato portable del ZIP añade manifest.json, harness.mjs y README.md. Ejecuta exclusivamente comprobaciones deterministas sobre resultados explícitos capturados por el operador. No genera resultados, invoca modelos/agentes ni ejecuta código de terceros.

## Declarar y evaluar

El generador Harness admite opcionalmente offlineChecks, version uiep-output-checks-v1, con cases identificados y una lista de checks. Su esquema valida IDs únicos, checks no vacíos y JSON Pointer RFC 6901. No modifica los fixtures nativos.

- text-equals, text-contains, text-excludes: comparaciones literales y sensibles a mayúsculas.
- min-chars, max-chars: longitud de texto en unidades UTF-16.
- json-valid: parseo JSON.
- json-exists, json-absent: acceso a propiedades propias, sin herencia; JSON inválido nunca pasa una comprobación de ausencia.
- json-type y json-equals: tipo JSON o igualdad escalar exacta en un puntero. No se admiten expresiones arbitrarias, regex, evaluación semántica ni comparación de estructuras profundas.

Node >=20, cero dependencias:

1. node harness.mjs list — enumera los IDs y tipos de comprobación.
2. Crea un archivo local con version uiep-output-results-v1 y results: cada fila contiene caseId y output (texto real capturado). No existe un resultado por defecto ni se rellenan respuestas ficticias.
3. node harness.mjs evaluate --results actual.json — JSON report version uiep-output-report-v1, checks por caso, total/passed/failed/missing. Exit 0 sólo si todas las comprobaciones pasan; exit 1 fallo o salida ausente; exit 2 entrada/manifest inválido, ID duplicado/desconocido o Harness nativo sin plan offline.

El informe no incluye outputs ni valores esperados; incluye SHA-256 y longitud para contrastar bytes capturados. Una huella no anonimiza información ni demuestra que proviene de un modelo determinado. Los límites (100 casos, 32 checks por caso, 64.000 chars de salida, archivo 8 MiB) mantienen la evaluación acotada. Los archivos se seleccionan explícitamente y no se escanean otros directorios.

## Aceptación

El fixture harness-output-export.test.ts genera un Harness real, extrae el ZIP, comprueba CRC y manifest, ejecuta la CLI sin variables de proveedores y valida casos textuales/estructurados, escape RFC 6901, propiedad propia __proto__, ausencia de constructor/length heredados, JSON inválido, resultado faltante, duplicado/desconocido, tamaño excesivo y manifest nativo vacío. Las pruebas dry-run rechazan checks vacíos, casos duplicados, ID/puntero malformados.

La prueba HTTP export-quality.test.ts incluye seis formatos portables. El catálogo conserva execution:true para Harness nativo, informa de salida portable independiente y no marca estas comprobaciones como ejecución de agente.

El control de acciones, red, terminal, privacidad y permisos requiere las políticas/autorizaciones de runtime correspondientes; ninguna prueba literal constituye un guardarraíl de autorización.
