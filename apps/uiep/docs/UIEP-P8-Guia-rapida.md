# UIEP · Guía rápida de ingeniería de IA

**Candidato local P8 · commit `1559e4175dbe7a1203daec69c13b4633a423bc72` · 21/12/2026**
No es la versión pública 2.0 ni sustituye aún el despliegue existente.

## 1. Arranca y empieza a crear

En el Mac, utiliza la copia de desarrollo o el paquete candidato, no la instalación histórica. Requisitos: Node.js 22+ y pnpm 9.15.0. Desde la raíz extraída que contiene `apps/uiep`:

```sh
export PATH="$HOME/.local/node22/bin:$PATH" # si está disponible en este Mac
cd apps/uiep
./scripts/local-preview/prepare-private-staging.sh
./scripts/local-preview/start-private-staging.sh
```

Abre la URL de loopback y usa la contraseña temporal impresas por `UIEP_PREVIEW_READY`. Mantén abierta la terminal; Ctrl+C detiene la sesión y elimina exclusivamente sus datos sintéticos temporales. Usa ejemplos sintéticos: esta vista no dispone de proveedores reales, Docker sandbox, efectos ni documentos privados. Si falta caché, la instalación offline fallará; no descargues dependencias sin revisar el entorno. Consulta `apps/uiep/docs/PRIVATE-STAGING-P9.md` para el candidato P9.

En **Inicio → Crear artefacto de IA → Catálogo**, las etiquetas indican si cada tipo puede generarse, ejecutarse y/o validarse. Elige «Crear», carga una receta real, modifica su JSON si lo necesitas y pulsa **Validar (dry-run) → Generar**. Cada edición invalida la validación y el resultado anterior. El asistente no inventa referencias: para los tipos que las necesitan, selecciona las existentes o crea primero el artefacto requerido.

### Recorrido A · Skill reutilizable y versionada

1. Crea `skill-pack` y carga la receta de revisión de texto. En la raíz del JSON fija `"id": "mi-revision-texto"` y `"version": "1.0.0"`. Personaliza las instrucciones conservando su estructura; valida y genera.
2. Descarga el ZIP. Incluye `skills/mi-revision-texto@1.0.0/revision-texto/SKILL.md` y `references/contract.json`.
3. Modifica las instrucciones, fija la misma identidad y `"version": "1.1.0"`. Valida y genera de nuevo. Conserva los dos ZIP; en **Registro** elige la versión exacta y desde **Calidad** comprueba el documento sin ejecución de comportamiento. El Compositor acepta las referencias actuales; no cambia automáticamente una versión histórica por latest.
4. La carpeta de la skill puede incorporarse a un cliente compatible con Agent Skills siguiendo su procedimiento. Exportar no instala herramientas ni concede permisos.

**Demostrado:** Chromium P8 creó dos versiones, descargó y comprobó los ZIP, recuperó v1 tras recargar, evaluó v1 documentalmente y compuso un proyecto con v2 elegida explícitamente.

### Recorrido B · API → proyecto fuente ejecutable

1. Crea `api-platform`, carga el preset `/api/ping`, asigna identidad/version y valida/genera.
2. Crea `source-project`, elige **API Contract Lab** y selecciona la versión registrada de esa API. Carga la receta (fija `apiVersion`), valida y genera. Descarga el ZIP.
3. Extrae y entra en `codigo/<id-del-source>@<version>/`. Ejecuta `npm run build`, `npm test` y `npm start`; abre la dirección local indicada en el README (predeterminada `http://127.0.0.1:3000`).

**Demostrado:** P8 seleccionó API v1 y verificó contrato/ZIP exactos; fixture P4 ejecutó y probó la aplicación Node HTTP sin dependencias. El lab valida solicitudes/respuestas de contrato y ofrece previsualización, no implementa lógica de negocio. Un endpoint vinculado a agentes sin runtime responde 501. Alternativa P7: tablero MV3 local desde `Application`, probado desempaquetado en Chromium, sin red ni acceso a sitios.

### Recorrido C · Harness de outputs capturados (sin IA)

1. Genera un `agent` con la receta básica. Crea `harness`, selecciona el agente registrado y carga el preset de resultados capturados. El plan `offlineChecks` comprueba que la salida `salida-json` sea JSON válido, tenga `/ok` booleano y no contenga `/secret`.
2. Valida, genera y descarga ZIP. Extrae; abre en Terminal la carpeta que contiene `harness.mjs`, `manifest.json` y README. Ejecuta `node harness.mjs list`.
3. Guarda como `actual.json` la salida de una prueba **realmente capturada**. Para comprobar el mecanismo sin IA puedes usar esta muestra sintética (no una respuesta atribuida a un modelo):

```json
{"version":"uiep-output-results-v1","results":[{"caseId":"salida-json","output":"{\"ok\":true}"}]}
```

Ejecuta `node harness.mjs evaluate --results actual.json`. Salida 0: todas las pruebas pasan; 1: falla o falta una salida; 2: entrada inválida. El reporte conserva hashes/longitudes, no los outputs. No evalúa significado, seguridad semántica ni invoca agentes. El **Harness nativo** es otra función que requiere sandbox configurado, agente objetivo y casos reales.

**Demostrado:** P7 extrajo el ZIP y ejecutó la CLI con casos positivos, negativos, referencias faltantes y JSON inválido; cobertura HTTP de exportación. No se repitió como recorrido visual P8.

## 2. Qué permite realmente el candidato

| 20 tipos UES | Resultado actual |
|---|---|
| Agent, Workflow, MultiAgentSystem, KnowledgeBase, ToolCollection | Generación + rutas/runtime nativos; equipo supervisado opt-in de hasta 4 hijos text-only, no delegación dinámica. |
| Evaluation, Harness, ApiPlatform, AgenticApp | Generación + ejecución declarativa aislada si el sandbox está configurado. No despliegue de código arbitrario ni publicación pública. |
| SkillPack, MCP, RAG, PromptSystem, SourceProject | ZIP portable: habilidad, puente MCP, retrieval léxico local, render/tests de texto, API lab/extensión MV3. No son ejecución nativa; MCP exige endpoint/token autorizado. |
| Framework, Application, SaaS | Composición declarativa; no motor SaaS ni provisioning, facturación o aplicación arbitraria. |
| Enterprise, Infrastructure, Deployment architectures | Solo esquemas: 3 tipos aún sin generador/runtime. |

**17 generadores · 9 familias con runtimes/rutas nativas · 6 familias con ZIP portable (Harness incluido; SourceProject tiene dos targets).** OpenAI Agents SDK y LangGraph ejecutados con SDK real sin modelos; n8n ejecutó su fixture local; CrewAI solo preparación y contrato contrastado, Flowise sigue scaffold. Dives es observador local consentido, no OpenAI SkyDive ni agente que actúe sobre la pantalla.

## 3. Estado de release y siguiente decisión

**Evidencia P8:** 357/357 pruebas (303 backend, 43 web, 11 CLI), build 14/14, Chromium con datos sintéticos, cinco ZIP comprobados por hash/contenido, seis pantallas móviles 390 px, cero petición externa/errores JS/ejecuciones runtime. No se usaron claves, modelos, datos privados, Docker real ni producción.

**Ubicación y distribución:** el proyecto original está en `SERVER-DEV/apps/uiep`, con frontend histórico en `SERVER-DEV/www/app/uiep` y despliegue integrado en `SERVER-DEV/infrastructure/docker-compose.yml`. El dominio histórico `uiep.manuelalvarez.dev` figura en proxy/documentación; no se ha consultado ni verificado su estado actual. No confundir el paquete de código candidato con una aplicación pública desplegada. El compose local `apps/uiep/docker-compose.yml` no incluye el sandbox y el compose de infraestructura todavía no inyecta las variables nuevas de políticas/credenciales cloud, conectores ni equipo supervisado; mantenerlos apagados hasta disponer de configuración de staging revisada. Las instrucciones de README para VPS son históricas, no un procedimiento de publicación P8 validado.

**Pendientes técnicos antes de publicar:**
- [ ] Construir imágenes reproducibles y desplegar candidato en staging aislado; probar CORS/proxy, auth/CSRF/rate-limit, permisos y sandbox Docker real (red interna, límites, volumen, ausencia de socket, cancelación). Auditoría completa de tenancy y autorización en todos los endpoints/almacenes, no solo los gates P8.
- [ ] Restaurar backup de datos sintéticos/históricos autorizados en staging, migrar políticas de conectores, verificar rollback con copia y pruebas de recuperación. No usar `git reset --hard` ni tocar producción sin preflight.
- [ ] Validar perfiles reales de modelos y herramienta por modelo bajo presupuesto cero verificable, token/secretos en entorno privado, HTTPS y cuotas. Plus de ChatGPT/Gemini no acredita API gratuita. Mantener proveedores cloud desactivados hasta entonces; no fallback facturable.
- [ ] No llamar 2.0 «universal completa» aún: faltan generación arbitraria de código/aplicaciones y tres familias schema-only; extensiones más allá del tablero, Dives con IA/voz/acciones, REA por concretar, delegación dinámica, efectos externos autorizados, RAG/IA reales y distribución/instalación integrales. Export por versión exacta sí; grafo y composición histórica están limitados a latest.

**Decisiones de Manu:**
1. ¿Mac privado, VPS privado o ambos? ¿Qué, si algo, se mostrará en el portfolio público (recomiendo una demo estática explicativa sin runtime, secretos ni cuentas privadas)?
2. ¿Autorizar una prueba real controlada de proveedor gratuito, únicamente tras verificar cuota/coste cero? ¿Qué modelos específicos, conectores y acciones se permiten?
3. ¿Lanzar P8/P9 como versión preliminar privada una vez superado staging, o reservar “2.0” hasta completar capacidades históricas priorizadas? Definir REA y alcance Dives antes de prometer implementación.

**Fuentes locales verificadas:** `apps/uiep/README.md`, `docs/UIEP-PLATAFORMA.md`, `apps/uiep/docs/VERSIONED-ENGINEERING-UX-P8.md`, `HARNESS-OUTPUT-CHECKS-P7.md`, `MODEL-GATEWAY-FREE-POLICY.md`, `scripts/local-preview/smoke-p8-preview.py`, `backend/src/tests/{export-quality,harness-output-export,source-project-lab}.test.ts`. La evidencia de staging/producción no existe todavía para P8.
