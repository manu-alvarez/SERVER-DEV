# UIEP — Universal Intelligence Engineering Platform

Código fuente del candidato de restauración P9. Parte de la línea UIEP 1.8.0; no es una versión 2.0 ni un despliegue de producción. Esta copia contiene código, pruebas y ejemplos sintéticos, no datos ni configuración de una instalación.

## Arranque local de evaluación

Requisitos: Node.js 22+ y pnpm 9.15.0. Mantén la ruta `apps/uiep` en la copia.

```sh
cd apps/uiep
pnpm install --frozen-lockfile
./scripts/local-preview/prepare-private-staging.sh
./scripts/local-preview/start-private-staging.sh
```

El primer paso de pnpm descarga dependencias públicas si no están en caché; el script posterior exige caché ya preparada. El entorno de evaluación usa loopback, contraseña temporal y datos sintéticos. No expongas el puerto ni reutilices credenciales o datos reales. Lee la [guía del staging local](docs/PRIVATE-STAGING-P9.md).

## Capacidades y límites

| Área | Implementación | Límite |
|---|---|---|
| Studio y catálogo | 20 tipos declarativos, 17 generadores; navegación y validación por referencia/versiones | Generar o validar no implica ejecutar ni desplegar. |
| Runtime | API y consola, ejecución de agente y workflows, observabilidad, memoria, RAG, cancelación cooperativa y registro de efectos | Requiere configuración y revisión local; no garantiza exactamente una ejecución de efectos externos. |
| Equipos | Modo supervisado opcional, handoffs de texto acotados, deshabilitado por defecto | Sin delegación recursiva ni A2A; no certifica aislamiento multiusuario de producción. |
| Modelos | Interfaz Ollama y adaptadores cloud opcionales; preflight de contrato y reglas de cuota | El staging no conecta proveedores ni verifica saldo, gratuidad o modelos reales. No cambia automáticamente a pago. |
| Exportación | Contratos y proyectos para SDK OpenAI, LangGraph, CrewAI y n8n; ZIP de Skills, MCP stdio, RAG local, PromptSystem, Harness y SourceProject | La compatibilidad y las pruebas dependen del formato; no activa conectores ni despliega terceros. |
| MV3 y Dives | Plantilla MV3 local de tareas/notas; vista local de captura de pantalla con permiso | No incluye control remoto ni captura de pantalla automática. No certifica Firefox o Safari. |
| IAM P10 | Credencial de firma dedicada para sesiones IAM, bloqueo de rutas compartidas a cuentas IAM y controles de propiedad | No certifica un servicio público multiusuario; revisar [límite IAM](docs/PRIVATE-IAM-BOUNDARY-P10.md). |
| Codex CLI local | Diagnóstico sintético de operador, explícito y deshabilitado por defecto; no endpoint HTTP | No es un proveedor API ni se ha verificado inferencia en vivo. Ver [contrato](docs/LOCAL-CODEX-TASK.md). |
| WASI experimental | Runner acotado y laboratorio de propietario opcional en consola, para un módulo local sometido a límites | Desactivado sin configuración; no reemplaza Docker ni es ejecución general. Wasmtime se obtiene aparte. Ver [guía del laboratorio](docs/WASM-OWNER-LAB.md). |
| Cloudflare Workers AI P12 | Adaptador de texto y Worker de referencia, desactivados sin configuración y verificación explícitas | Sin endpoint publicado, inferencia real ni cuota gratuita verificada. Ver [contrato y pruebas](experiments/cloudflare-workers-ai/README.md). |
| IA pública experimental | Worker independiente, contrato del frontend y pruebas sintéticas; borradores de texto opcionales con Turnstile, límites y presupuesto global | Sin despliegue, sin claves privadas ni IA real probada; activación condicionada a plan Free separado y verificado. Ver [ADR](experiments/public-ai-worker/ADR-PUBLIC-AI-FREE.md) y [contrato UI](experiments/public-ai-worker/UI-CONTRACT.md). |
| Producción | Las fuentes y pruebas quedan versionadas independientemente del despliegue | No es una aprobación de exposición pública del backend, migración de datos reales o ejecución Docker aislada. |

Ver [matriz de cobertura](docs/UIEP-COVERAGE-P5.md) y [contrato UX](docs/VERSIONED-ENGINEERING-UX-P8.md). Los resultados P9 citados por la guía corresponden al candidato original; no son una certificación de producción.

## Acceso al código y licencia

No se ha incorporado una licencia específica a UIEP. La disponibilidad pública del código no constituye autorización de reutilización, modificación o redistribución.
