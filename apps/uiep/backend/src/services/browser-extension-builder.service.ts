import { validateEngineeringArtifact, type ApplicationV1 } from '@uiep/agent-spec';
import { EXT_BOARD, EXT_CSS, EXT_HTML, EXT_POPUP, EXT_TEST } from './browser-extension-template';

export function validateExtensionSource(raw: unknown, version: string):
  { ok: true; application: ApplicationV1 } | { ok: false; errors: Record<string, string[]> } {
  const parsed = validateEngineeringArtifact(raw);
  if (!parsed.ok || parsed.spec.kind !== 'Application') return { ok: false, errors: { applicationId: ['Application inválida'] } };
  const parts = version.split('.');
  if (parts.length !== 3 || parts.some(p => !/^(?:0|[1-9]\d{0,4})$/.test(p) || Number(p) > 65535) || parts.every(p => p === '0')) {
    return { ok: false, errors: { version: ['MV3 requiere tres enteros canónicos entre 0 y 65535, no todos cero'] } };
  }
  return { ok: true, application: parsed.spec };
}
export function buildBrowserExtensionFiles(application: ApplicationV1, version: string): Record<string, string> {
  const name = [...('UIEP · ' + application.metadata.name)].slice(0, 75).join('');
  const manifest = { manifest_version: 3, name, version, description: 'Tablero personal de tareas y notas. Solo almacenamiento local, sin acceso a páginas.', permissions: ['storage'], action: { default_popup: 'popup.html' }, content_security_policy: { extension_pages: "script-src 'self'; object-src 'none'; connect-src 'none'" } };
  const identity = 'globalThis.UIEP_IDENTITY=Object.freeze(' + JSON.stringify({ name: application.metadata.name, source: application.metadata.id + '@' + application.metadata.version }) + ');\n';
  const files: Record<string,string> = {
    'package.json': JSON.stringify({ name: 'uiep-extension-' + application.metadata.id, version, private: true, engines: { node: '>=20' }, scripts: { build: 'node --check chromium/board.js && node --check chromium/popup.js && node --check chromium/identity.js && node --check firefox/board.js && node --check firefox/popup.js && node --check firefox/identity.js', test: 'node --test test/extension.test.js' } }, null, 2) + '\n',
    'test/extension.test.js': EXT_TEST,
    'README.md': '# UIEP Browser Extension · tablero local\n\nGenerado desde ' + application.metadata.id + '@' + application.metadata.version + '. La Application aporta identidad y referencia; sus módulos, lógica, agentes y variables no se traducen. Este target genera un tablero fijo, funcional y acotado.\n\nNo requiere dependencias: Node >=20, npm run build; npm test. En Chromium (modo desarrollador, Cargar descomprimida) seleccionar chromium/. En Firefox usar about:debugging → Este Firefox → Cargar complemento temporal → firefox/manifest.json. No se publica ni firma, Firefox se valida estáticamente salvo prueba específica de runtime. Safari no está soportado.\n\nAbre el icono para crear, editar, completar, reabrir, borrar (confirmación), exportar JSON o importar por fusión. Conflictos de IDs rechazan el fichero entero; entradas idénticas se conservan. Límite de 80 tareas, 400 caracteres por tarea, 128000 bytes por importación. Los datos se guardan en storage.local del navegador; no se sincronizan ni salen del equipo. No hay acceso a webs, lectura de páginas, modelos, APIs, host permissions ni servicios externos. Solo permiso storage. Manejo de una sesión popup; edición simultánea desde múltiples ventanas no es transaccional.\n\nContrato oficial MV3: https://developer.chrome.com/docs/extensions/reference/manifest y https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/action.\n',
  };
  for (const browser of ['chromium','firefox']) {
    files[browser + '/manifest.json'] = JSON.stringify(browser === 'firefox' ? { ...manifest, browser_specific_settings: { gecko: { id: 'uiep-' + application.metadata.id + '@local.invalid', data_collection_permissions: { required: ['none'] } } } } : manifest, null, 2) + '\n';
    for (const [file, contents] of Object.entries({ 'popup.html': EXT_HTML, 'popup.css': EXT_CSS, 'board.js': EXT_BOARD, 'popup.js': EXT_POPUP, 'identity.js': identity })) files[browser + '/' + file] = contents;
  }
  return files;
}
