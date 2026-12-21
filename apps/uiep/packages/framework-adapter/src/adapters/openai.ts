import type { Framework } from '@uiep/entity-schema';
import { FrameworkAdapter, type AdapterContext, type AdapterOutput } from '../base';

const SDK_VERSION = '0.24.0';

/** npm-safe even for punctuation, Unicode, or an empty sluggable title. */
function packageName(title: string): string {
  const slug = title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 100).replace(/-+$/g, '');
  return `uiep-${slug || 'agent'}`;
}

/** Stable numeric identifiers never collide even if role display names do. */
const roleId = (index: number): string => `role${index + 1}`;

export class OpenAIAdapter extends FrameworkAdapter {
  readonly framework = 'openai-agents' as Framework;
  readonly name = 'OpenAI Agents SDK';
  readonly description = 'Adapter for OpenAI Agents SDK';

  adapt(ctx: AdapterContext): AdapterOutput {
    const { intent, architecture, factory } = ctx.pipelineResult;
    const roles = factory.roles.length ? factory.roles : [{ name: 'Main Agent', systemPrompt: 'Assist with the goal.' }];
    const mainIndex = Math.max(0, roles.findIndex(role => role.name === 'Main Agent'));
    const specialists = roles.map((role, index) => ({ role, index })).filter(({ index }) => index !== mainIndex);
    const supported = ctx.entityType === 'agent' || ctx.entityType === 'multi-agent-system';
    const recommended = [...new Set(architecture.toolRecommendations)];
    // Do not export the name of a recommended tool as though it implemented a capability.
    const instructions = (role: typeof roles[number]) => JSON.stringify([
      `Goal: ${intent.goal}`,
      role.systemPrompt || 'Assist with this goal.',
      'Only use tools that actually exist in this agent configuration. Clearly state capability limits.',
      ...(intent.constraints.length ? [`Constraints:\n${intent.constraints.join('\n')}`] : []),
    ].join('\n\n'));
    const definition = (role: typeof roles[number], index: number, handoffs: string[] = []) => `const ${roleId(index)} = new Agent({
  name: ${JSON.stringify(role.name || `Role ${index + 1}`)},
  instructions: ${instructions(role)},
${handoffs.length ? `  handoffs: [${handoffs.join(', ')}],\n` : ''}});`;
    const agentCode = `import { Agent, run as runAgent } from '@openai/agents';

${specialists.map(({ role, index }) => definition(role, index)).join('\n\n')}

${definition(roles[mainIndex], mainIndex, specialists.map(({ index }) => roleId(index)))}

export const mainAgent = ${roleId(mainIndex)};
export const specialistCount = ${specialists.length};

export async function run(input: string) {
  return runAgent(mainAgent, input);
}
`;
    const entryCode = `import { mainAgent, specialistCount, run } from './agent.js';

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.length === 0) {
    console.log('Usage: npm start -- "your request" | --check | --help');
    return;
  }
  if (args.includes('--check')) {
    if (mainAgent.handoffs.length !== specialistCount || mainAgent.tools.length !== 0) {
      throw new Error('SDK agent configuration does not match the generated manifest.');
    }
    console.log(JSON.stringify({ agent: mainAgent.name, specialistCount, ready: true, modelCalled: false }));
    return;
  }
  if (!process.env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY is required to send a real model request. No request was made.');
  }
  const result = await run(args.join(' '));
  console.log(result.finalOutput);
}
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
`;
    const name = packageName(intent.refinedGoal);
    const dependencies = { '@openai/agents': SDK_VERSION, zod: '^4.0.0' };
    const packageJson = JSON.stringify({
      name, version: '0.1.0', private: true, type: 'module', engines: { node: '>=22' },
      scripts: { dev: 'tsx src/index.ts', build: 'tsc', start: 'node dist/index.js', check: 'node dist/index.js --check' },
      dependencies, devDependencies: { typescript: '^5.7.0', tsx: '^4.0.0', '@types/node': '^22.0.0' },
    }, null, 2);
    const tsConfig = JSON.stringify({ compilerOptions: {
      target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext',
      outDir: './dist', rootDir: './src', strict: true, esModuleInterop: true, skipLibCheck: true,
    }, include: ['src/**/*'] }, null, 2);
    const scope = supported ? 'Text agents and specialist handoffs are implemented.' : `Scaffold only: the requested entity type (${ctx.entityType}) requires additional runtime integration.`;
    const readme = `# ${name}\n\n${intent.goal}\n\n${scope}\n\n## Install and validate\n\nRun these commands from this generated directory with Node.js 22+:\n\n\`\`\`sh\nnpm install\nnpm run build\nnpm run check\n\`\`\`\n\nThe check instantiates the SDK agents without making a model request. For a live request set OPENAI_API_KEY locally, then run \`npm start -- "your request"\`. Live requests can incur API fees.\n\n## Capability boundaries\n\nNo external tools are enabled by this scaffold. Recommended tools requiring separate implementation and authorization: ${recommended.length ? recommended.join(', ') : 'none'}. Do not assume a recommendation is a connected capability.\n\nSDK contract: https://openai.github.io/openai-agents-js/guides/quickstart/\n`;
    return {
      framework: this.framework,
      projectName: name,
      files: [
        this.createFile('src/agent.ts', agentCode, 'code'),
        this.createFile('src/index.ts', entryCode, 'code'),
        this.createFile('package.json', `${packageJson}\n`, 'config'),
        this.createFile('tsconfig.json', `${tsConfig}\n`, 'config'),
        this.createFile('README.md', readme, 'documentation'),
      ],
      instructions: `${scope}\nFrom the generated output directory: npm install && npm run build && npm run check. A live model call requires an API key and may incur fees.`,
      dependencies,
    };
  }
}
