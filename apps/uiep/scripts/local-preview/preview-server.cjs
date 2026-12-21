'use strict';
// Standalone preview adapter. It does not change the production entrypoint.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const dist = path.resolve(root, '../../www/app/uiep');
if (!fs.existsSync(path.join(dist, 'index.html'))) throw new Error('Missing built Control Center: run pnpm --filter @uiep/web build.');
const portText = process.argv[2] || '41730';
if (!/^\d+$/.test(portText) || Number(portText) > 65535) throw new Error('Port must be 0–65535');
const port = Number(portText);
const staging = process.argv[3] === '--private-staging';
if (process.argv.length > 4 || (process.argv[3] && !staging)) throw new Error('Unknown preview option');
process.umask(0o077);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uiep-preview-'));
fs.chmodSync(dataDir, 0o700);
// Only the freshly created, synthetic session is eligible for cleanup.
const cleanup = () => { if (staging) fs.rmSync(dataDir, {recursive:true, force:true}); };
// Do not inherit caller provider credentials, connector policies or data paths.
for (const name of Object.keys(process.env)) {
  if (/^(UIEP_|OLLAMA_|SANDBOX_|OPENAI_|ANTHROPIC_|GEMINI_|GOOGLE_|GROQ_|NVIDIA_|MISTRAL_|COHERE_|DEEPSEEK_|OPENROUTER_|LANGCHAIN_|LANGSMITH_)/.test(name) || name === 'DATA_DIR') delete process.env[name];
}
const password = crypto.randomBytes(18).toString('base64url');
process.env.DATA_DIR = dataDir;
process.env.UIEP_CONSOLE_PASSWORD = password;
process.env.UIEP_RUNTIME_TOKEN = crypto.randomBytes(32).toString('hex');
process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:1';
// Preview does not support external integrations, models, or remote ingestion.
// This blocks application fetch, not a general OS network sandbox.
globalThis.fetch = async () => { throw new Error('preview_outbound_fetch_disabled'); };
const express = require(path.join(root, 'backend/node_modules/express'));
const { createApp } = require(path.join(root,'backend/dist/app.js'));
const { requireStagingAdmin } = require(path.join(root,'backend/dist/routes/console.js'));
const { seedDefaultModelProfile } = require(path.join(root,'backend/dist/services/model-gateway.service.js'));
const { seedDefaultToolSpecs } = require(path.join(root,'backend/dist/services/tool-registry.service.js'));
(async () => {
  await seedDefaultModelProfile(); await seedDefaultToolSpecs();
  const backend = createApp({trustProxy: false});
  const app = express(); app.disable('x-powered-by');
  let actualPort;
  app.use((req,res,next)=>{
    const host = `127.0.0.1:${actualPort}`;
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== `http://${host}`)) return res.status(403).json({error:'preview_loopback_only'});
    res.setHeader('Cache-Control','no-store'); return next();
  });
  if (staging) app.use('/_uiep', (req,res,next) => {
    // Explicit, owner-only laboratory routes. Standard synthetic staging
    // strips every UIEP_WASM_LAB_* setting, so POST remains disabled (503).
    if (/^\/api\/console\/engineering\/wasm-lab(?:\/|$)/.test(req.path)) {
      const allowed = (req.method === 'GET' && req.path === '/api/console/engineering/wasm-lab/status') || (req.method === 'POST' && req.path === '/api/console/engineering/wasm-lab/run');
      if (!allowed) return res.status(404).json({error:'private_staging_route_disabled'});
      if (requireStagingAdmin(req,res)) return next();
      return;
    }
    if (req.path === '/api/health' || req.path.startsWith('/api/console/')) return next();
    // Legacy spec/profile endpoints are still used by the real UI. They have
    // no tenant-aware contract; expose only to this session's platform admin.
    if (/^\/api\/(specs|profiles)(?:\/|$)/.test(req.path)) {
      if (requireStagingAdmin(req,res)) return next();
      return;
    }
    return res.status(404).json({error:'private_staging_route_disabled'});
  });
  app.use('/_uiep', backend);
  app.use(express.static(dist, { index:'index.html', dotfiles:'deny', fallthrough: true }));
  app.use((_req,res)=>res.status(404).send('Not found'));
  const server = app.listen(port,'127.0.0.1',()=>{
    const address = server.address();
    if (!address || address.address !== '127.0.0.1' || (port !== 0 && address.port !== port)) {
      server.close(() => cleanup()); process.exitCode = 1; return;
    }
    actualPort = address.port;
    const info = {url:`http://127.0.0.1:${actualPort}/`,password,dataDir,mode:staging?'synthetic-private-staging':'synthetic-preview',outboundFetchDisabled:true,cleanupOnStop:staging};
    // Structured one-time startup record for the local demo/test. Not logged to production.
    console.log('UIEP_PREVIEW_READY '+JSON.stringify(info));
    console.log('Preview temporal. Ctrl+C para terminar. No hay proveedor real, Docker, cookies personales ni credenciales reales.');
  });
  server.on('error', error => { console.error(error.message); cleanup(); process.exitCode = 1; });
  const shutdown = () => { server.close(()=>{ cleanup(); console.log(staging?'Staging detenido; sesión sintética eliminada.':'Preview detenido; datos sintéticos en '+dataDir); }); server.closeAllConnections(); };
  process.once('SIGINT',shutdown); process.once('SIGTERM',shutdown);
})().catch(err=>{ console.error(err.message); process.exitCode=1; });
