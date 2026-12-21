# UIEP P9 · private, local, reproducible staging

This is a non-production candidate for testing the actual Control Center and
artifact pipeline with synthetic data. Install Node.js 22+ and pnpm 9.15.0.
Extract the source archive in a **new private directory**, keeping the
apps/uiep path intact. Do not copy real data or a live .env. The build outputs
to www/app/uiep inside this extracted root. The current backend is atomic
JSON/JSONL under DATA_DIR; it does not depend on PostgreSQL or Redis. Startup
seeds model/tool metadata in a fresh temporary directory. Historical-data
migration and multi-process concurrency are not validated by this installer;
do not import production backups.

```sh
cd apps/uiep
./scripts/local-preview/prepare-private-staging.sh
./scripts/local-preview/start-private-staging.sh
```

Offline package cache must contain the frozen lockfile dependencies. An absent
cache fails the installation; no automatic registry download. Node and pnpm
are prerequisites, not bundled. The foreground process prints a loopback URL
and temporary synthetic password; open that URL, enter the password, create
and download an artifact. Do not store passwords in shell history or screenshots.
Port 0 chooses an ephemeral port; optionally pass a numeric port. Host and
Origin must match the bound 127.0.0.1 address, verified after listen. Backend routes outside health/console and the legacy specs/profiles are blocked in staging. Legacy specs/profiles are protected by the staging platform-admin session and CSRF, never by ordinary IAM users because these old routes lack tenant filtering. Console auth uses signed HttpOnly SameSite=Lax cookies, root
password and temporary token in memory; no production credential reuse.
IAM roles admin/operator/viewer and logical tenant separation are present;
platform resources remain shared by design, not multi-tenant OS isolation.
HTTP is local only, not a TLS-certified public service.

Ctrl+C / SIGTERM stop the foreground process and remove exclusively its fresh
0700 synthetic DATA_DIR, leaving downloaded artifacts and source intact.
A crash or SIGKILL may leave a temporary directory; remove only the explicitly
printed path after confirming that the process is stopped and that it is the
synthetic session. Do not use any existing data path. No daemon is installed.

Application fetch is disabled, no provider secrets inherited or sandbox
configuration. This is not an operating-system network or code sandbox.
The Docker sandbox must be reviewed and deployed separately before executing
real generated code; Docker was absent on the test Mac. No remote effect,
actual model, TLS, production authentication or migration is certified.
The historical server binds 0.0.0.0 and is NOT the local staging launcher.

## Acceptance on the Intel Mac

Fresh extraction, 327 cached packages reused, zero downloads; build backend and web passed. A first smoke identified legacy spec reads being blocked, repaired with staging-only admin/CSRF gate. Final Chromium smoke passed: real login, generated SkillPack, exact ZIP fingerprint and documents, no external browser requests or page errors, inactive sandbox, wrong Host and Origin HTTP 403, unauthenticated specs HTTP 401, legacy API HTTP 404. Process exit 0, port closed, only synthetic session removed.


**Aceptación integrada P9:** 361/361 pruebas (307 backend, 43 web, 11 CLI), build 14/14 y TypeScript frontend. Chromium staging final con gateway P9: ZIP exacto, límites de acceso, salida 0, puerto cerrado y DATA_DIR sintético eliminado. Sin proveedor real, Docker, datos privados ni publicación.
