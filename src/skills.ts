import { readFile, realpath, stat } from 'node:fs/promises';
import { resolve, join, relative, sep } from 'node:path';
import { AGENTS, type AgentId } from './types.js';

const names: Record<AgentId, string> = {
  architecture: 'architecture-review', security: 'security-audit',
  quality: 'code-quality', testing: 'testing-review'
};
export interface Skill { agent: AgentId; name: string; content: string; path: string; }
export async function loadSkills(agentsRoot: string): Promise<Record<AgentId, Skill>> {
  const base = await realpath(resolve(agentsRoot));
  const skills = {} as Record<AgentId, Skill>;
  for (const agent of AGENTS) {
    const requested = join(base, agent, 'SKILL.md');
    const file = await realpath(requested);
    const rel = relative(base, file);
    if (rel.startsWith('..' + sep) || rel === '..') throw new Error(`Skill points outside agents root: ${agent}`);
    if ((await stat(file)).size > 50_000) throw new Error(`SKILL.md too large: ${agent}`);
    const content = await readFile(file, 'utf8');
    if (!content.includes(`name: ${names[agent]}`)) throw new Error(`Incorrect skill frontmatter for ${agent}: expected ${names[agent]}`);
    if (!content.includes('#')) throw new Error(`Skill lacks instructions: ${agent}`);
    skills[agent] = { agent, name: names[agent], content, path: file };
  }
  return skills;
}
