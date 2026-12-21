import { validateEngineeringArtifact } from '@uiep/agent-spec';
import { type ZipEntry } from './zip.service';
import { PROMPT_RENDERER_SOURCE } from './prompt-renderer-template';

export function buildPromptRendererFiles(raw: unknown): ZipEntry[] {
  const validated = validateEngineeringArtifact(raw);
  if (!validated.ok || validated.spec.kind !== 'PromptSystem') throw new Error('Invalid PromptSystem export');
  const doc = validated.spec;
  const prefix = 'prompts/' + doc.metadata.id + '@' + doc.metadata.version;
  const readme = [
    '# Portable Prompt System · deterministic rendering & fixtures',
    '',
    'Node.js >=20, no dependencies, network, credentials or model calls.',
    '',
    'node prompt.mjs render --id <prompt-id> --vars-file variables.json',
    'node prompt.mjs compose --id <composition-id> --vars-file variables.json',
    'node prompt.mjs test',
    '',
    'Direct prompt variables are typed string/number/boolean; defaults must match type.',
    'Missing optional variables render as empty text. Required/unknown variables fail closed.',
    'Composition step inputs are literals or {{name}} references to external vars. Exact',
    'references preserve primitive type; numeric/boolean literals are parsed explicitly.',
    '{{prev}} is the previous step’s **rendered text**, never a model-generated response.',
    'Interpolation is single-pass: substituted variable contents are never reinterpreted.',
    '',
    'Optional renderPolicy checks final text length and exact required/forbidden literal',
    'substring lists. These are deterministic contract checks, NOT a security filter,',
    'semantic evaluation, prompt-injection detector or guarantee of model behaviour.',
    'A 64,000-character hard budget also bounds composite rendering.',
    '',
    'Fixtures are embedded in manifest.json; test produces per-case checks, total,',
    'passed/failed and a nonzero exit code when any case fails or none are defined.',
    'Fixtures can check exact output, contains/excludes, or an expected error code.',
    'The test report does not include variable values, expected text, or rendered text.',
    'Rendering itself outputs the resulting private text; review before sharing.',
    'Do not put API keys or personal data in fixtures. Files are explicit local input.',
    '',
    'This package does not call an LLM, execute agents, or replace UIEP native Harness.',
    'It supports offline prompt/meta-prompt text construction, not cognitive reasoning.',
    '',
  ].join('\n');
  return [
    { path: prefix + '/manifest.json', content: JSON.stringify(doc, null, 2) + '\n' },
    { path: prefix + '/prompt.mjs', content: PROMPT_RENDERER_SOURCE },
    { path: prefix + '/README.md', content: readme },
  ];
}
