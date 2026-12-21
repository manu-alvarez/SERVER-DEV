import { validateEngineeringArtifact } from '@uiep/agent-spec';
import { type ZipEntry } from './zip.service';

/**
 * Agent Skills interchange format: https://agentskills.io/specification
 * A SkillPack is declarative. Export produces actual portable SKILL.md files,
 * not runnable scripts, and never grants tool permissions automatically.
 */

function baseSkillName(id: string): string {
  return id.replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/g, '');
}

/** Use double-quoted YAML-compatible scalars: protect colons, line breaks,
 * frontmatter delimiters and YAML directives in user-supplied strings. */
function yamlString(value: string): string {
  return JSON.stringify(value.replace(/[\uD800-\uDFFF]/gu, '\uFFFD')).replace(/[\u007F-\u009F\u2028\u2029]/g, (char) =>
    '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

/**
 * Legacy UES ids may contain consecutive/trailing hyphens, unlike Agent
 * Skills names. Normalize and disambiguate within each pack, deterministically,
 * without changing registered specs. Keep original IDs in contract references.
 */
export function buildAgentSkillFiles(raw: unknown): ZipEntry[] {
  const validated = validateEngineeringArtifact(raw);
  if (!validated.ok || validated.spec.kind !== 'SkillPack') {
    throw new Error('invalid SkillPack for Agent Skills export');
  }
  const doc = validated.spec;
  const names = new Map<string, string>();
  const occupied = new Set<string>();
  for (const skill of doc.spec.skills) {
    const base = baseSkillName(skill.id);
    let name = base;
    let suffix = 2;
    while (occupied.has(name)) {
      const ending = '-' + suffix++;
      name = base.slice(0, 64 - ending.length).replace(/-+$/g, '') + ending;
    }
    names.set(skill.id, name);
    occupied.add(name);
  }
  const prefix = 'skills/' + doc.metadata.id + '@' + doc.metadata.version;
  const entries: ZipEntry[] = [];
  for (const skill of doc.spec.skills) {
    const name = names.get(skill.id)!;
    const instructions = skill.instructions.trim();
    if (!instructions) throw new Error('Skill ' + skill.id + ' has no usable instructions');
    // Earlier SkillPack schema accepted a blank description. Recover its
    // own textual purpose, not invented functionality or an empty placeholder.
    const description = skill.description.trim() || Array.from(instructions).slice(0, 1024).join('');
    const frontmatter = [
      '---',
      'name: ' + yamlString(name),
      'description: ' + yamlString(description),
    ];
    const compatibility = doc.spec.compatibility?.notes?.trim();
    if (compatibility) frontmatter.push('compatibility: ' + yamlString(compatibility));
    frontmatter.push('metadata:', '  uiep-pack: ' + yamlString(doc.metadata.id), '  uiep-version: ' + yamlString(doc.metadata.version),
      '  uiep-skill-id: ' + yamlString(skill.id), '---', '');
    const contract = {
      id: skill.id,
      name,
      inputs: skill.inputs,
      outputs: skill.outputs,
      dependencies: skill.dependencies.map((id) => ({ id, skillName: names.get(id) })),
    };
    entries.push({
      path: prefix + '/' + name + '/SKILL.md',
      content: frontmatter.join('\n') + '\n' + instructions +
        '\n\n## UIEP contract\n\nSee [the input/output and dependency contract](references/contract.json).\n',
    }, {
      path: prefix + '/' + name + '/references/contract.json',
      content: JSON.stringify(contract, null, 2) + '\n',
    });
  }
  return entries;
}
