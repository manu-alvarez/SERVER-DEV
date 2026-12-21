import { validateEngineeringArtifact, type ApiPlatformV1 } from '@uiep/agent-spec';
import { SOURCE_VALIDATOR, SOURCE_SERVER, SOURCE_HTML, SOURCE_CSS, SOURCE_UI, SOURCE_TEST } from './source-project-template';

const reserved = new Set(['/', '/health', '/contract.json', '/assets/style.css', '/assets/app.js', '/__uiep/validate-response']);
/** Safe regex subset: one anchored character class (or \d/\w) and an optional
 * quantifier, or an anchored simple literal. No nesting, alternation or refs. */
const safePattern = /^\^(?:[A-Za-z0-9 _.-]+|(?:\[[A-Za-z0-9_ -]+\]|\\[dw])(?:[?+*]|\{\d{1,3}(?:,\d{1,3})?\})?)\$$/;

export function validateSourceContract(raw: unknown):
  { ok: true; contract: ApiPlatformV1 } | { ok: false; errors: Record<string, string[]> } {
  const parsed = validateEngineeringArtifact(raw);
  if (!parsed.ok || parsed.spec.kind !== 'ApiPlatform') return { ok: false, errors: { apiId: ['contrato ApiPlatform inválido'] } };
  const contract = parsed.spec, errors: string[] = [];
  for (const ep of contract.spec.endpoints) {
    if (!/^\/[A-Za-z0-9._~/-]*$/.test(ep.path) || ep.path.includes('//') ||
        ep.path.split('/').some(part => part === '.' || part === '..') || reserved.has(ep.path)) {
      errors.push(ep.id + ': se requieren rutas HTTP literales, no reservadas, sin parámetros ni traversal');
    }
    for (const fields of [ep.request, ep.response]) {
      if (new Set(fields.map(field => field.name)).size !== fields.length) errors.push(ep.id + ': campos duplicados');
      for (const field of fields) {
        for (const c of field.constraints) {
          const label = ep.id + '.' + field.name + ': ';
          if (c.kind === 'min' || c.kind === 'max') {
            if (field.type !== 'number' || typeof c.value !== 'number' || !Number.isFinite(c.value)) errors.push(label + 'min/max requieren un número');
          } else if (c.kind === 'maxLength') {
            if (field.type !== 'string' || typeof c.value !== 'number' || !Number.isInteger(c.value) || c.value < 0 || c.value > 65536) errors.push(label + 'maxLength requiere un entero de 0 a 65536 en texto');
          } else if (c.kind === 'enum') {
            if (field.type !== 'string' || typeof c.value !== 'string' || c.value.split('|').some(option => !option)) errors.push(label + 'enum requiere alternativas de texto no vacías separadas por |');
          } else {
            if (field.type !== 'string' || typeof c.value !== 'string' || !safePattern.test(c.value)) {
              errors.push(label + 'pattern fuera del subconjunto seguro: use literal anclado o una clase de caracteres anclada con cuantificador');
            } else {
              try { new RegExp(c.value, 'u'); } catch { errors.push(label + 'pattern inválido'); }
            }
          }
        }
      }
    }
  }
  return errors.length ? { ok: false, errors: { contract: errors } } : { ok: true, contract };
}

export function buildSourceProjectFiles(contract: ApiPlatformV1, version: string): Record<string, string> {
  const pkg = {
    name: 'uiep-generated-' + contract.metadata.id,
    version, private: true, engines: { node: '>=20' },
    scripts: { start: 'node server.js', build: 'node --check server.js && node --check validator.js && node --check public/app.js', test: 'node --test test/*.test.js' },
  };
  return {
    'package.json': JSON.stringify(pkg, null, 2) + '\n',
    'contract.json': JSON.stringify(contract, null, 2) + '\n',
    'server.js': SOURCE_SERVER,
    'validator.js': SOURCE_VALIDATOR,
    'public/index.html': SOURCE_HTML,
    'public/style.css': SOURCE_CSS,
    'public/app.js': SOURCE_UI,
    'test/contract.test.js': SOURCE_TEST,
    'README.md': [
      '# UIEP API Contract Lab',
      '',
      'Generated from ' + contract.metadata.id + '@' + contract.metadata.version + '. A runnable, dependency-free local HTTP API contract validation application.',
      '',
      'Run Node >=20: npm run build; npm test; npm start; browse http://127.0.0.1:3000.',
      'No npm install, paid APIs, storage, or internet required. PORT can be changed.',
      '',
      'For auth bearer or console-session contracts, set SOURCE_PROJECT_TOKEN (at least 16 characters)',
      'in the process environment and enter it in the local UI. This is a local preview barrier,',
      'not an implementation of UIEP console sessions. The server binds to loopback only.',
      '',
      'Routes validate input and return an explicitly labeled contract preview; test response',
      'examples in the explorer. An agent-bound endpoint returns 501 after valid input, because',
      'the external project does not deploy agents, create business data, or call an LLM.',
      'Patterns accept a deliberately restricted anchored regex subset to avoid unsafe patterns.',
      'Only literal HTTP paths, typed requests, simple constraints and declared rate limits are supported.',
      '',
      'UIEP never executes exported source on the UIEP host itself; this package must run externally.',
      '',
    ].join('\n'),
  };
}
