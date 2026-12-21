# ADR · UIEP pública con IA de coste cero (21-12-2026)

**Decisión propuesta, no desplegada.** El generador determinista y la ejecución numérica WASM del navegador siguen funcionando para cualquier visitante aunque no haya IA, sin cuenta o gasto. No reutilizar OpenBot, OpenClaw, VPS ni proveedores/token privado del propietario. No publicar un terminal ni un runtime privado. Solamente un endpoint público de sugerencias de texto, seguido por validación local explícita de los contratos reales UIEP, sin herramientas ni ejecución automática.

## Proveedor y control de coste

Cloudflare Workers AI tiene 10.000 Neurons/cuota diaria en **Workers Free**, reinicio UTC y fallo de cuota al agotarse. Workers Paid permite cargos por exceso y los modelos pagados pueden usar créditos unificados de AI Gateway: no usar ninguno. **La garantía operativa de coste cero requiere verificar en el panel antes de producción que la cuenta está en Workers Free, sin plan pagado, créditos o fallback con facturación.** Preferir cuenta/proyecto Cloudflare Free independiente de la Suite Soporte, porque la cuota AI es de cuenta y una demo pública puede agotar recursos de otra app. Si no puede confirmarse una cuenta aislada gratuita, no habilitar la IA automática. No confundir la cuota de 10k Neurons con 10k tokens ni 10k solicitudes.

Modelo inicial sugerido `@cf/ibm-granite/granite-4.0-h-micro`: está actualmente en el catálogo, API oficial declara `messages`, `max_tokens`, `response`, sin herramientas por defecto; precio publicado 1542 Neurons/M entrada y 10158/M salida. El modelo antiguo `@cf/meta/llama-3.1-8b-instruct-fp8-fast` aparece todavía en la tabla de pricing, pero su ficha redirige a «Model not available»: no configurarlo por asumir que el precio implica disponibilidad. Granite es una opción económica y apta para probar borradores, no verificamos calidad/runtime real en esta investigación. Un modelo superior solo tras verificar disponibilidad gratis, capacidad y coste. No se debe ejecutar `wrangler dev` contra AI real sin autorización: la documentación advierte que consume cuota aun en desarrollo.

Topes iniciales: 200 reservas/día globales, 3 solicitudes/minuto por origen IP en RateLimit binding (aproximado), 2500 bytes de texto de visitante, mensaje de sistema fijo, salida `max_tokens:512`. Ejemplo aproximado si 3000 tokens de entrada + 512 de salida: 9,8 Neurons/turno → ~1966 Neurons/día en 200 turnos. No es una cota de facturación: los tokens reales, plantilla, modelos y uso de cuenta varían. El límite duro es Workers Free sin capacidad pagada, y el endpoint cierra si falta cuota. No hay reintento automático, multicálculo, cadenas ni modelo elegible por usuario. El presupuesto diario reserva antes de invocar y no se devuelve aunque falle, limitando abusos.

## Diagrama

Visitante anónimo → UIEP estática `manuelalvarez.dev/MSB/apps/uiep/` → opción «Pedir borrador a IA» (consentimiento, texto no sensible, Turnstile solo en esa acción) → Worker dedicado HTTPS, CORS allowlist, body JSON acotado y schema estricto → RateLimit aprox. → Turnstile Siteverify obligatorio (`action=uiep-draft`, hostname exacto, token único, 300s) → Durable Object SQLite (contador global atómico UTC) → Workers AI binding dedicado (sin token del propietario) → texto JSON acotado e inerte → UIEP local presenta borrador no ejecutado → usuario valida con contrato real, registra, exporta y ejecuta solo capacidades permitidas. No usar `innerHTML`, `eval`, `Function`, shell, ejecuciones o tool_calls desde respuesta generada. Rechazar cualquier tool call del proveedor o esquema inesperado. Fallo/quota → «IA no disponible; puedes seguir con el generador local», no texto inventado.

El binding de rate limit no es contador global estricto (por ubicación, aproximado). DO SQLite singleton con transacción (disponible Free) reserva todas las invocaciones; si almacenamiento falla, falla cerrado. Contador contiene solo día+cantidad, no prompts, outputs, IPs, cookies o identificadores personales. Turnstile requiere nuevo sitekey público y secret exclusivo server-side en Worker; sin ambos, no hay llamadas a modelo. El token del visitante se valida con Siteverify y se comprueba action/hostname. Origin/CORS solos no autentican (clientes no navegador pueden falsearlos). No se incluyen cookies, APIs privadas, cabeceras de autorización ni sesión del propietario. Logs deshabilitados/evitar contenido sensible. RateLimit puede usar una clave de IP de la infraestructura Cloudflare sin persistirla en DO; revisar privacidad/legal antes de público. Permitir solo los dos origins públicos reales; no permitir `*`, no `credentials`, y no rutas arbitrarias del runtime.

## Interfaz pública y gates de aceptación

- Modo IA estrictamente opcional, etiqueta modelo real/tiempo real solo tras respuesta; nunca sustituir asistencia local determinista ni fingir inferencia. Mostrar «el texto podría enviarse al servicio Cloudflare; no pegues secretos ni datos personales» y su política de privacidad antes del botón. Cloudflare documenta no utilización de contenido para entrenamiento, pero no prometer ausencia universal de retención.
- No modificar CSP `connect-src 'none'` de demo hasta disponer de endpoint verificado. Tras ello habilitar exclusivamente origen Worker dedicado y dominios oficiales Turnstile para script/frame; mantener WASM/Worker local. No abrir el resto de URLs.
- Gate 0: plan Free billing verificado, no créditos ni modelos paid, revisión privacidad, cuenta/servicio separados. Gate 1: tests locales con bindings mock y transporte de Siteverify fake (nunca AI real). Gate 2: pruebas del endpoint en configuración disabled/no secreto (503), origen incorrecto, exceso body, schema inválido, token duplicado, captcha fallido, rate limit, quota exacta global, provider timeout/429, respuesta tool_calls, sin fugas de headers/secretos ni logs. Gate 3: una sola petición de texto sintético autorizado con modelo Free, verificar cuota dashboard y latencia real, entonces desplegar frontend. No habilitar a producción antes de gates.

## Fuentes oficiales consultadas 21-12-2026

- https://developers.cloudflare.com/workers-ai/platform/pricing/ — Free 10k/día, paid excedentes, precios por modelo.
- https://developers.cloudflare.com/workers-ai/platform/errors/ — 3036/429 cuota agotada y 5035 modelo exige paid.
- https://developers.cloudflare.com/workers-ai/models/granite-4.0-h-micro/ — modelo presente y esquema.
- https://developers.cloudflare.com/workers-ai/models/llama-3.1-8b-instruct-fp8-fast/ — ficha redirige a no disponible.
- https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/ — límites locales aproximados.
- https://developers.cloudflare.com/durable-objects/platform/pricing/ — Free SQLite, cuotas y fallo al exceder.
- https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/ — transacciones SQL síncronas.
- https://developers.cloudflare.com/turnstile/get-started/server-side-validation/ — validación server-side, token de vida corta y uso único.
- https://developers.cloudflare.com/workers-ai/platform/data-usage/ — procesamiento y no entrenamiento de contenido.
- https://developers.cloudflare.com/workers/wrangler/configuration/ — AI real consume quota aun en local; usar mocks para QA.

## Implementación candidata entregada

`worker.mjs`, `wrangler.toml.example`, `worker.test.mjs`, `UI-CONTRACT.md`. El Worker está desactivado sin attestación de plan Free `FREE_PLAN_ATTESTED=1` y fecha UTC `FREE_PLAN_VERIFIED_UNTIL` válida a no más de 7 días; no sustituye la verificación de facturación y no se configura aún. Pruebas con bindings fake/SQLite storage mock, no runtime Cloudflare remoto. El presupuesto se reserva antes de inferencia; el timeout HTTP no garantiza cancelar una inferencia remota ya iniciada. No se monta una API pública hasta cerrar gates.
