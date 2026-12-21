# UIEP · matriz de capacidad P9 y puerta de calidad P5

Base auditada P8: aa53672 (P7). Esta revisión no equivale a «plataforma universal terminada» ni acredita un despliegue. La fuente de verdad es el catálogo del backend, sus rutas y las pruebas efectivamente ejecutadas.

## Cobertura comprobable

- 20 tipos UES; 17 generadores de documentos/artefactos; 9 familias tienen una ruta de ejecución o uso mediante un runtime de UIEP; 3 son entradas de schema sin generador.
- Seis familias portables externas (siete targets con SourceProject dual) diferenciadas en el catálogo; la capacidad nativa de Harness es independiente de su comprobador portable.
- Los perfiles de modelos implementan Ollama y un adaptador compatible con OpenAI para OpenAI, OpenRouter, Groq, NVIDIA, Mistral y Gemini. Las pruebas mock no certifican credenciales, cuotas, acceso ni rendimiento de proveedores reales.

| Familia | Evidencia actual | Límite / próximo criterio |
|---|---|---|
| Agent | agent-runtime + ToolRegistry; spec/generator | Un perfil/modelo configurado y tools autorizadas; cancelación async cooperativa local, no autonomía ilimitada ni cancelación remota garantizada |
| Multi-agent / subagent | Workflow con ramas paralelas estáticas y equipo supervisado AgentSpec opt-in (depth=1, hasta cuatro hijos text-only) | Handoffs predefinidos, política server-only off por defecto y operador P5; no delegación dinámica, recursiva, paralela dinámica, memoria ni tools de hijos |
| Workflow | runtime DAG, reintentos y estructura validada | Cancelación persistente y deadlines cooperativos; triggers/cron externos no constituyen una capacidad universal |
| KnowledgeBase | ingesta y retrieval con fuentes autorizadas | Formatos nativos text/url; no ingesta indiscriminada |
| ToolCollection | reutiliza tools registradas, deny-by-default | No crea adaptadores arbitrarios de terminal/filesystem |
| RagSystem | bindings del runtime nativo; ZIP lexical-cli con citas | Recuperación externa léxica, no embeddings/LLM; no extrae fuentes privadas. El umbral semántico nativo no es comparable |
| SkillPack | ZIP Agent Skills, SKILL.md y JSON de E/S | Requiere cliente compatible, no instalación ni permisos por defecto |
| MCP | clientes MCP y endpoint existente; ZIP stdio (2026-07-28 + legacy) | Puente a herramientas autorizadas de UIEP; requiere token/endpoint; recursos sin lector, no despliegue automático |
| PromptSystem | variables tipadas y composición versionadas; ZIP render/compose/test offline con fixtures y contratos literales | No ejecuta ni optimiza automáticamente metaprompts/cognitivos; no evaluación semántica ni llamada a modelo |
| Framework | módulos y referencias verificadas | Composición declarativa, no runtime propio |
| Evaluation | sandbox dataset, métricas/Quality Engine | Requiere agente objetivo y sandbox configurado |
| Harness | sandbox fixtures, límites y veredictos; ZIP portable para outputs capturados con texto/JSON Pointer/escalares | No ejecuta código arbitrario, no invoca agente desde checker, no seguridad semántica |
| Application | módulos y entrypoint declarados | No genera cualquier aplicación de negocio |
| AgenticApp | sandbox runner y Deployment Engine con health/rollback | Despliegue interno, no publicación arbitraria |
| ApiPlatform | contratos, validation, sandbox de endpoints | Declarativo; no servidor arbitrario desplegado en producción |
| SourceProject | API Contract Lab Node + interfaz + tests; segundo target ZIP tablero MV3 local | API validador real externo y Chromium desempaquetado probado; Firefox estático, Safari no soportado. No negocio arbitrario ni agentes exportados |
| SaaS | declaración de módulos/roles; IAM de plataforma | No provisioning, pagos ni runtime SaaS autónomo |
| Enterprise / Infrastructure / Deployment architectures | tipos UES declarados | Sólo schema; falta generación, ejecución y validación específica |

### Elementos del plan original no acreditados como funcionalidad universal

- Ingeniería de extensiones arbitrarias y proyectos multilenguaje con requisitos generales siguen pendientes; P7 genera un tablero MV3 local concreto y probado.
- Arnés de código arbitrario aislado mediante microVM, dependencias, CI y publicación segura.
- Guardarraíles y políticas reutilizables como artefacto independiente versionado; P6 aporta comprobaciones literales de salidas de prompt, no seguridad semántica ni autorización. Integración OAuth genérica con conectores pendiente.
- Dives ya tiene un observador local consentido de pantalla, con anotaciones, cinco minutos, pausa/cierre y sin envío de datos (véase DIVES-LOCAL-MVP.md). No incorpora voz, comprensión IA, acciones en la pantalla ni integración con OpenAI SkyDive; esas capacidades quedan pendientes.
- REA: alcance y expansión de la sigla aún requieren especificación concreta antes de afirmar implementación.

## Quality gate P5

Regresión observada antes de la corrección: el historial de exportaciones intentaba JSON.parse sobre ZIP binarios, los ocultaba tras la recarga; aun si aparecían, el historial frontend los trataba como JSON. Las descargas de JSON vía BFF reserializaban el documento, por lo que su SHA-256 no correspondía a los bytes recibidos. Reexportar una versión podía sobrescribir un bundle anterior.

Correcciones: persistencia atómica, nombres con hash para mantener versiones descargables, listado binario validado por firmas ZIP, respuesta JSON con bytes persistidos y descarga blob común. Se permite descargar el ZIP directamente desde Generator y Composer; Composer fija la versión recién registrada. La UI distingue exportación portable de runtime nativo.

Fixture backend/src/tests/export-quality.test.ts: validación, generación y descarga autenticada/CSRF vía HTTP de seis familias portables (cuatro en P5, cinco en P6), reexport sin pérdida, proyecto compuesto con sus artefactos, historia tras recarga, exclusión ZIP corrupto, MIME, bytes, SHA-256 exacto y descarga no autorizada bloqueada. Pruebas independientes P1–P4, P6 y P7 ejecutan los paquetes extraídos fuera de UIEP; este smoke comprueba el embudo de consola, no prueba autónomamente un navegador visual ni disponibilidad de Internet.

## Cancelación P6

La solicitud async de turno activo solo se admite en su worker; el workflow dispone de marcador persistente. El gateway/transportes propagan señal a trabajo cancelable; retrieval/embedding y escrituras de memoria ya iniciadas deben finalizar. Una desconexión remota no acredita cancelación, rollback, ausencia de efectos ni coste cero.

## UX y gates P8

La creación y navegación usan referencias registradas con versión exacta. La composición y el grafo latest-only no sustituyen una referencia histórica. Quality estática no acredita comportamiento; dataset/harness requieren evidencia completa no vacía. Deployment health/invoke conserva el alcance de tenant definido, sin certificar todos los almacenes o endpoints.

## Exportadores CLI externos (P6)

- OpenAI Agents SDK y LangGraph: pruebas con SDK oficial real sin modelos.
- n8n: importación/ejecución del fixture real P4, no certificación de automatización arbitraria; P5/P6 no reinstalan el runtime.
- CrewAI P6: preparación Python ejecutada y constructor contrastado estáticamente con wheel oficial 1.15.54. No instalado/ejecutado el SDK completo, ni modelo. Solo agent/multi-agent/workflow permiten construcción SDK con BaseLLM explícito; otros tipos ofrecen preparación.
- Flowise: continúa scaffold no aceptado; repositorio oficial archivado, no instalado.

Antes de publicar una versión comercial: validación conjunta de build/backend/web, smoke de navegador real en entorno de ensayo, test de restauración y verificación de cuotas y permisos. No anunciar producción hasta verificar despliegue y acceso.

## Readiness P9

El staging privado documenta instalación offline, autenticación temporal y limitación loopback. Los endpoints legacy specs/profiles no son tenant-aware, por eso se protegen exclusivamente con admin y CSRF en este adaptador; no certifica producción. Las políticas de gratuidad de proveedor son atestaciones del operador, no verificación remota de la cuenta, ni disponibilidad o facturación. Ledger diario global por proveedor; no auto-fallback; proveedores y Docker sin activar en staging.
