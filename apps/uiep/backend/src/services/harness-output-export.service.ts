import { validateEngineeringArtifact } from '@uiep/agent-spec';
import { type ZipEntry } from './zip.service';
import { HARNESS_OUTPUT_SOURCE } from './harness-output-template';

export function buildHarnessOutputFiles(raw: unknown): ZipEntry[] {
  const validated = validateEngineeringArtifact(raw);
  if (!validated.ok || validated.spec.kind !== 'Harness') throw new Error('Invalid Harness export');
  const doc = validated.spec;
  const prefix = 'harness/' + doc.metadata.id + '@' + doc.metadata.version;
  const readme = [
    '# Portable Harness · captured output contract checks',
    '',
    'Node.js >=20. No dependencies, network, model calls, credentials or automatic agent execution.',
    '',
    'node harness.mjs list',
    'node harness.mjs evaluate --results actual.json',
    '',
    'The local JSON file must use the following structure (example shape only):',
    '{ "version": "uiep-output-results-v1", "results": [{ "caseId": "your-case-id", "output": "actual captured output" }] }',
    'Provide one output recorded by your own authorized process per offline case. No outputs',
    'are generated or guessed by this tool. Native fixtures, targets, tools and dataset refs remain',
    'in the manifest for provenance and are not automatically evaluated here.',
    '',
    'offlineChecks cases declare literal equality/contains/excludes, UTF-16 length bounds,',
    'JSON validity, RFC 6901 JSON Pointer existence/absence/type/equality to primitive scalars.',
    'Every check for every case must pass. Missing outputs fail, duplicate/unknown case IDs and',
    'malformed input are errors, invalid JSON never passes a JSON absence assertion.',
    'Prototype/inherited properties are not traversed. An empty pointer denotes the JSON root.',
    '',
    'Exit 0 = every configured case passed; exit 1 = at least one check or case failed;',
    'exit 2 = invalid input/manifest or no offline cases. The report lists results per check',
    'and contains hashes and lengths, not actual output or expected values. A hash is not',
    'anonymization or evidence that a claimed output came from a particular model.',
    '',
    'Limits: 100 cases, 32 checks each, 64,000 UTF-16 chars per output, 8 MiB results file.',
    'Only explicit regular local files are read. The program writes no persistent files.',
    '',
    'These are deterministic tests of captured data, NOT semantic checks, safety/authorization',
    'guardrails, proof of model quality or native sandbox Harness execution.',
    '',
  ].join('\n');
  return [
    { path: prefix + '/manifest.json', content: JSON.stringify(doc, null, 2) + '\n' },
    { path: prefix + '/harness.mjs', content: HARNESS_OUTPUT_SOURCE },
    { path: prefix + '/README.md', content: readme },
  ];
}
