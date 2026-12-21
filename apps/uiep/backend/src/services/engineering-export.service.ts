import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { getLatestSpec, listSpecVersions } from './spec-registry.service';
import {
  getLatestArtifact,
  getArtifactVersion,
  getArtifactLifecycle,
  getLatestProject,
  listProjectVersions,
  getLifecycle,
  isEngineeringArtifactKind,
} from './engineering-registry.service';
import { getGenerationRecord, sha256Hex } from './engineering-generator.service';
import { buildZip } from './zip.service';
import { buildAgentSkillFiles } from './agent-skill-export.service';
import { buildMcpServerFiles } from './mcp-server-export.service';
import { buildLocalRagFiles } from './rag-local-export.service';
import { buildPromptRendererFiles } from './prompt-renderer-export.service';
import { buildHarnessOutputFiles } from './harness-output-export.service';

/**
 * engineering-export (Misión 12 §5) — exportación ESTRUCTURADA.
 *
 * Formato 'uiep-export-v1': bundle JSON (equivalente estructurado a un ZIP
 * sin añadir dependencias) con un MAPA de documentos reinstalables:
 *
 *   specs/<id>@<version>.json            → Agent/Workflow/etc. (data/specs)
 *   artifacts/<Kind>/<id>@<version>.json → documento de ingeniería
 *   projects/<id>@<version>.json         → proyecto UES completo
 *   generation.json                      → registro de generación (procedencia)
 *
 * Los bundles NO contienen secretos ni contenido de entrada del usuario:
 * solo documentos validados, procedencia (hashes/referencias) y un README
 * de re-instalación. Sin ejecución: instalar = registrar los documentos.
 */

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
const EXPORTS_DIR = path.join(DATA_DIR, 'engineering', 'exports');

const EXPORT_FORMAT = 'uiep-export-v1';

export interface ExportResult {
  ok: true;
  format: typeof EXPORT_FORMAT;
  filename: string;
  documents: string[];
  sizeBytes: number;
  sha256: string;
  bundle: ExportBundle;
}

export type ExportError = { ok: false; status: 404; reason: string };

export interface ExportBundle {
  export: {
    format: typeof EXPORT_FORMAT;
    createdAt: string;
    generator: { id: string; version: string };
    subject: { project?: string; kind?: string; id?: string; version?: string; generationId?: string };
  };
  documents: Record<string, unknown>;
  readme: string;
}

function readmeFor(subject: string, docs: string[]): string {
  return [
    `# Exportación UIEP — ${subject}`,
    '',
    `Formato: ${EXPORT_FORMAT} — bundle JSON estructurado y ZIP descargable.`,
    '',
    '## Contenido',
    ...docs.map((d) => `- ${d}`),
    '',
    '## Re-instalación',
    '1. Los documentos de `specs/` van a `data/specs/` reutilizando `POST /api/console/specs` (o blueprint install: `validate-all-then-write`, idempotente por id@version).',
    '2. Los documentos de `artifacts/` conservan la definición y procedencia. No hay un importador universal de estos envelopes: para regenerar, utiliza el tipo y el contrato de entrada de su generador.',
    '3. Los documentos de `projects/` viajan a través de `POST /api/console/engineering/projects` (validación UES completa previa a la escritura).',
    '4. Los upserts son idempotentes por id@version y contenido; un contenido distinto exige otra versión.',
    '',
    '## Agent Skills (ZIP)',
    'Si el bundle incluye SkillPack, el ZIP contiene directorios portables en `skills/<pack-id>@<version>/<skill-name>/` con SKILL.md y referencia JSON de contratos.',
    'Copia cada directorio completo a la ruta de skills de tu cliente compatible con https://agentskills.io/specification, revisa las instrucciones y activa las dependencias necesarias. UIEP no las instala ni les concede permisos ni ejecuta código.',
    '',
    '## MCP stdio (ZIP)',
    'Si existe un McpServerManifest, el ZIP incluye un adaptador Node sin dependencias externas en mcp-servers/<id>@<version>/. Consulta su README; requiere endpoint y token de UIEP, no incluidos.',
    '',
    '## RAG local (ZIP)',
    'Si existe un RagSystem, el ZIP incluye un recuperador léxico offline con citas en rag/<id>@<version>/. Los documentos se seleccionan explícitamente al ejecutar; no se incluyen fuentes privadas automáticamente.',
    '',
    '## SourceProject (ZIP)',
    'Los proyectos fuente se extraen a codigo/<id>@<version>/ (un único Node/Express histórico conserva codigo/); consulta su README y ejecuta localmente fuera de UIEP. Los MV3 contienen chromium/ y firefox/ para carga manual.',
    '',
    '## Prompt System (ZIP)',
    'Los PromptSystem incluyen renderizador tipado y pruebas literales offline en prompts/<id>@<version>/. No invoca modelos ni evalúa semántica.',
    '',
    '## Harness de outputs capturados (ZIP)',
    'Los Harness incluyen verificador literal/estructural offline en harness/<id>@<version>/. Sólo evalúa resultados explícitos por offlineChecks, no invoca agentes ni sustituye al sandbox nativo.',
    '',
    '## Seguridad',
    '- Sin ejecución de código; los bundles son documentos declarativos.',
    '- No se añaden credenciales de plataforma. Revisa antes de compartir: los documentos definidos por el usuario pueden contener datos privados.',
    '',
  ].join('\n');
}

function sanitizeFilename(raw: string): string {
  const slug = raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9@._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 120);
  return slug.length >= 3 ? slug : 'export';
}

/** Anota el documento exportado en el mapa del bundle. */
function putDoc(docs: Record<string, unknown>, keyPath: string, doc: unknown): void {
  if (doc && typeof doc === 'object') {
    docs[keyPath] = doc;
  }
}

async function specVersionDoc(id: string, version: string | undefined): Promise<unknown | null> {
  if (version) {
    const all = await listSpecVersions(id);
    return all.find((d) => d.metadata?.version === version) ?? null;
  }
  return getLatestSpec(id);
}

export async function buildArtifactExport(kind: string, id: string, version?: string): Promise<ExportResult | ExportError> {
  if (!isEngineeringArtifactKind(kind)) {
    return { ok: false, status: 404, reason: "el kind no es un artefacto de ingeniería (los specs de runtime se exportan vía exportProject)" };
  }
  let doc: Record<string, unknown> | null = version ? await getArtifactVersion(kind, id, version) : await getLatestArtifact(kind, id);
  if (!doc) {
    return { ok: false, status: 404, reason: version ? `artefacto '${id}@${version}' inexistente` : `artefacto '${id}' inexistente` };
  }
  const meta = (doc as { metadata?: { version?: string } }).metadata;
  const realVersion = meta?.version ?? version ?? '';
  const lifecycle = await getArtifactLifecycle(kind, id);
  const docs: Record<string, unknown> = {};
  putDoc(docs, `artifacts/${kind}/${id}@${realVersion}.json`, doc);
  const bundle: ExportBundle = {
    export: {
      format: EXPORT_FORMAT,
      createdAt: new Date().toISOString(),
      generator: { id: 'uiep-export-service', version: '1.0.0' },
      subject: { kind, id, version: realVersion },
    },
    documents: docs,
    readme: readmeFor(`artefacto ${kind} '${id}@${realVersion}'` + (lifecycle ? ` (estado de vida: ${lifecycle.state})` : ''), Object.keys(docs)),
  };
  return finalize(bundle, `${kind}-${id}@${realVersion}.export.json`);
}

export async function buildGenerationExport(generationId: string): Promise<ExportResult | ExportError> {
  const record = await getGenerationRecord(generationId);
  if (!record) {
    return { ok: false, status: 404, reason: 'generation_not_found' };
  }
  const docs: Record<string, unknown> = {};
  putDoc(docs, 'generation.json', record);
  const outcomes = [
    ...(record.outcome ? [record.outcome] : []),
    ...(record.extraOutcomes ?? []),
  ];
  for (const oc of outcomes) {
    if (oc.store === 'engineering') {
      const doc = await getArtifactVersion(oc.artifactKind, oc.id, oc.version);
      putDoc(docs, `artifacts/${oc.artifactKind}/${oc.id}@${oc.version}.json`, doc);
    } else {
      const spec = (await listSpecVersions(oc.id)).find((d) => d.metadata?.version === oc.version) ?? (await getLatestSpec(oc.id));
      putDoc(docs, `specs/${oc.id}@${(spec as { metadata?: { version?: string } } | null)?.metadata?.version ?? oc.version}.json`, spec);
    }
  }
  const bundle: ExportBundle = {
    export: {
      format: EXPORT_FORMAT,
      createdAt: new Date().toISOString(),
      generator: { id: 'uiep-export-service', version: '1.0.0' },
      subject: { generationId },
    },
    documents: docs,
    readme: readmeFor('generación ' + generationId, Object.keys(docs)),
  };
  return finalize(bundle, `generacion-${generationId}.export.json`);
}

export async function buildProjectExport(projectId: string, version?: string): Promise<ExportResult | ExportError> {
  const versions = await listProjectVersions(projectId);
  const doc = version ? (versions.find((d) => d.metadata.version === version) ?? null) : await getLatestProject(projectId);
  if (!doc) {
    return { ok: false, status: 404, reason: version ? `proyecto '${projectId}@${version}' inexistente` : `proyecto '${projectId}' inexistente` };
  }
  const realVersion = doc.metadata.version;
  const lifecycle = await getLifecycle(projectId);
  const docs: Record<string, unknown> = {};
  putDoc(docs, `projects/${projectId}@${realVersion}.json`, doc);
  for (const a of doc.artifacts) {
    if (!a.specRef) {
      continue;
    }
    if (isEngineeringArtifactKind(a.specRef.kind)) {
      const artifact = a.specRef.version ? await getArtifactVersion(a.specRef.kind, a.specRef.id, a.specRef.version) : await getLatestArtifact(a.specRef.kind, a.specRef.id);
      const v = (artifact as { metadata?: { version?: string } } | null)?.metadata?.version ?? a.specRef.version ?? '';
      putDoc(docs, `artifacts/${a.specRef.kind}/${a.specRef.id}@${v || 'desconocida'}.json`, artifact);
    } else {
      const spec = await specVersionDoc(a.specRef.id, a.specRef.version);
      const v = (spec as { metadata?: { version?: string } } | null)?.metadata?.version ?? a.specRef.version ?? '';
      putDoc(docs, `specs/${a.specRef.id}@${v || 'desconocida'}.json`, spec);
    }
  }
  const bundle: ExportBundle = {
    export: {
      format: EXPORT_FORMAT,
      createdAt: new Date().toISOString(),
      generator: { id: 'uiep-export-service', version: '1.0.0' },
      subject: { project: projectId, version: realVersion },
    },
    documents: docs,
    readme: readmeFor(`proyecto '${projectId}@${realVersion}'` + (lifecycle ? ` (estado de vida: ${lifecycle.state})` : ''), Object.keys(docs)),
  };
  return finalize(bundle, `proyecto-${projectId}@${realVersion}.export.json`);
}

function finalize(bundle: ExportBundle, filenameRaw: string): ExportResult {
  const json = JSON.stringify(bundle, null, 2);
  const digest = sha256Hex(json);
  // Preserve the exact bytes for each download, even if the same version
  // is exported again. Keep the required suffix after truncation.
  const stem = sanitizeFilename(filenameRaw.replace(/\.export\.json$/, '')).slice(0, 100);
  const filename = stem + '-' + digest.slice(0, 16) + '.export.json';
  return {
    ok: true,
    format: EXPORT_FORMAT,
    filename,
    documents: Object.keys(bundle.documents),
    sizeBytes: Buffer.byteLength(json, 'utf8'),
    sha256: digest,
    bundle,
  };
}

/** Genera el ZIP del bundle (STORED sin compresión, sin dependencias): los
 *  documentos + README + manifest con hashes. Determinista. Los SourceProject
 *  se EXPANDEN: sus files van como ficheros planos (proyecto listo para build). */
export function bundleToZip(result: ExportResult): Buffer {
  const entries: Array<{ path: string; content: string }> = [];
  const sourceCount = Object.values(result.bundle.documents).filter(doc => (doc as { kind?: string }).kind === 'SourceProject').length;
  for (const [p, doc] of Object.entries(result.bundle.documents)) {
    entries.push({ path: p, content: JSON.stringify(doc, null, 2) });
    if ((doc as { kind?: string }).kind === 'SkillPack') {
      entries.push(...buildAgentSkillFiles(doc));
    }
    if ((doc as { kind?: string }).kind === 'McpServerManifest') {
      entries.push(...buildMcpServerFiles(doc));
    }
    if ((doc as { kind?: string }).kind === 'RagSystem') {
      entries.push(...buildLocalRagFiles(doc));
    }
    if ((doc as { kind?: string }).kind === 'PromptSystem') {
      entries.push(...buildPromptRendererFiles(doc));
    }
    if ((doc as { kind?: string }).kind === 'Harness') {
      entries.push(...buildHarnessOutputFiles(doc));
    }
    const project = doc as { kind?: string; metadata?: { id: string; version: string }; spec?: { files?: Record<string, string>; runtime?: string } };
    if (project.kind === 'SourceProject' && project.spec?.files && project.metadata && ['node-express', 'node-http', 'browser-extension-mv3'].includes(project.spec.runtime ?? '')) {
      const prefix = project.spec.runtime === 'node-express' && sourceCount === 1 ? 'codigo' : 'codigo/' + project.metadata.id + '@' + project.metadata.version;
      if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(project.metadata.id) || !/^\d+\.\d+\.\d+$/.test(project.metadata.version)) throw Error('Invalid SourceProject export prefix');
      for (const [fp, content] of Object.entries(project.spec.files)) {
        if (!/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(fp) || fp.split('/').some(part => part === '.' || part === '..')) throw Error('Unsafe SourceProject export path');
        entries.push({ path: prefix + '/' + fp, content });
      }
    }
  }
  entries.push({ path: 'README.md', content: result.bundle.readme });
  entries.push({
    path: 'manifest.json',
    content: JSON.stringify({ format: result.format, subject: result.bundle.export.subject, sha256: result.sha256, files: entries.map((e) => e.path) }, null, 2),
  });
  return buildZip(entries);
}

/** Escribe el bundle a data/engineering/exports/ (atómico; el contenido del
 *  fichero es el MISMO que se devuelve, con hashes sobre el JSON canónico). */
function validExportName(filename: string): boolean {
  return /^[a-z0-9@._-]{3,140}$/.test(filename) && (filename.endsWith('.export.json') || filename.endsWith('.zip'));
}

async function writeAtomic(file: string, content: string | Buffer): Promise<void> {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(tmp, content, { flag: 'wx' });
    await fs.rename(tmp, file);
  } finally { await fs.rm(tmp, { force: true }); }
}

export async function writeExportFile(result: ExportResult): Promise<void> {
  if (!validExportName(result.filename) || !result.filename.endsWith('.export.json')) throw Error('Invalid export filename');
  await fs.mkdir(EXPORTS_DIR, { recursive: true });
  await writeAtomic(path.join(EXPORTS_DIR, result.filename), JSON.stringify(result.bundle, null, 2));
}

/** Read the persisted artifact bytes, not a reconstructed JSON representation. */
export async function readExportFile(filename: string): Promise<{ ok: true; bundle: unknown; zip?: Buffer; rawJson?: string } | { ok: false; status: 404; reason: string }> {
  if (!validExportName(filename)) return { ok: false, status: 404, reason: 'filename_invalido' };
  try {
    const file = path.join(EXPORTS_DIR, filename);
    if (!(await fs.lstat(file)).isFile()) throw Error('Not a regular export file');
    if (filename.endsWith('.zip')) {
      const buf = await fs.readFile(file);
      if (buf.length < 26 || buf.readUInt32LE(0) !== 0x04034b50 || buf.readUInt32LE(buf.length - 22) !== 0x06054b50) throw Error('Invalid ZIP');
      return { ok: true, bundle: { zipBytes: buf.length }, zip: buf };
    }
    const raw = await fs.readFile(file, 'utf8');
    return { ok: true, bundle: JSON.parse(raw), rawJson: raw };
  } catch {
    return { ok: false, status: 404, reason: 'export_no_encontrado' };
  }
}

/** Writes the ZIP alongside the JSON, atomically. */
export async function writeZipFile(result: ExportResult): Promise<string> {
  if (!validExportName(result.filename) || !result.filename.endsWith('.export.json')) throw Error('Invalid export filename');
  const zipName = result.filename.replace(/\.export\.json$/, '.zip');
  await fs.mkdir(EXPORTS_DIR, { recursive: true });
  await writeAtomic(path.join(EXPORTS_DIR, zipName), bundleToZip(result));
  return zipName;
}

/** History contains both formats; ZIPs are binary and are not JSON parsed. */
export async function listExportFiles(): Promise<Array<{ filename: string; sizeBytes: number; createdAt: string }>> {
  let names: string[];
  try { names = (await fs.readdir(EXPORTS_DIR)).filter(validExportName); } catch { return []; }
  const out: Array<{ filename: string; sizeBytes: number; createdAt: string }> = [];
  for (const filename of names) {
    try {
      const file = path.join(EXPORTS_DIR, filename);
      const stat = await fs.lstat(file);
      if (!stat.isFile()) continue;
      if (filename.endsWith('.zip')) {
        // Check the header and end-of-directory signature without reading the full binary into RAM.
        if (stat.size < 26) continue;
        const handle = await fs.open(file, 'r');
        try {
          const head = Buffer.alloc(4), tail = Buffer.alloc(4);
          if ((await handle.read(head, 0, 4, 0)).bytesRead !== 4 ||
              (await handle.read(tail, 0, 4, stat.size - 22)).bytesRead !== 4 ||
              head.readUInt32LE(0) !== 0x04034b50 || tail.readUInt32LE(0) !== 0x06054b50) continue;
          out.push({ filename, sizeBytes: stat.size, createdAt: stat.mtime.toISOString() });
        } finally { await handle.close(); }
      } else {
        const bundle = JSON.parse(await fs.readFile(file, 'utf8')) as { export?: { createdAt?: string } };
        out.push({ filename, sizeBytes: stat.size, createdAt: bundle.export?.createdAt ?? stat.mtime.toISOString() });
      }
    } catch { /* malformed or concurrently removed export */ }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.filename.localeCompare(b.filename));
}
