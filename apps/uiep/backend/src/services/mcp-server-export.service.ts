import { validateEngineeringArtifact } from '@uiep/agent-spec';
import { type ZipEntry } from './zip.service';
import { MCP_STDIO_SOURCE } from './mcp-stdio-template';

export function buildMcpServerFiles(raw: unknown): ZipEntry[] {
  const validated = validateEngineeringArtifact(raw);
  if (!validated.ok || validated.spec.kind !== 'McpServerManifest') {
    throw new Error('Invalid MCP manifest export');
  }
  const doc = validated.spec;
  if (new Set(doc.spec.prompts.map((prompt) => prompt.name)).size !== doc.spec.prompts.length) {
    throw new Error('Duplicate MCP prompt names');
  }
  const prefix = 'mcp-servers/' + doc.metadata.id + '@' + doc.metadata.version;
  const readme = [
    '# UIEP MCP stdio adapter',
    '',
    'Generated from the registered declarative manifest. Run with Node.js >= 20.3 (no npm dependencies).',
    '',
    'The adapter implements MCP stdio, modern revision 2026-07-28 and legacy initialization',
    'for 2025-11-25, 2025-06-18, and 2024-11-05. It bridges tool calls to the existing',
    'authenticated UIEP HTTP JSON-RPC endpoint instead of reimplementing tools.',
    '',
    '1. Configure UIEP_MCP_URL as the complete trusted endpoint ending /api/mcp-server.',
    '   HTTPS required except loopback HTTP. Redirects and inline credentials are rejected.',
    '2. Provide UIEP_RUNTIME_TOKEN securely in the subprocess environment. This is a',
    '   privileged runtime service credential: never share it or include it in exported files.',
    '3. Launch with the MCP client using command node and args [absolute path to server.mjs].',
    '4. The UIEP server must expose the required tool IDs in UIEP_MCP_EXPOSED_TOOLS;',
    '   available tools are the intersection of that live list and this manifest.',
    '',
    'Static prompts are available only when declared. Resource entries are metadata only;',
    'there is no resource reader, subscription, or arbitrary URI fetch. Tool policies and',
    'validation remain on UIEP. Cancellation stops bridge waiting; it cannot guarantee',
    'rollback of an upstream tool already in progress. This is not an autonomous deploy.',
    '',
    'References: https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning',
    'https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio',
    'https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle',
    '',
  ].join('\n');
  return [
    { path: prefix + '/manifest.json', content: JSON.stringify(doc, null, 2) + '\n' },
    { path: prefix + '/server.mjs', content: MCP_STDIO_SOURCE },
    { path: prefix + '/README.md', content: readme },
  ];
}
