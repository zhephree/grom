import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function getSkillSourcePath() {
	return path.join(__dirname, '..', '.opencode', 'skills', 'grom', 'SKILL.md');
}

// user-level skill dirs per agent. opencode path confirmed in-repo
// (~/.config/opencode/skills/grom); claude/codex/gemini follow their
// documented user skill locations. aider + cursor don't consume SKILL.md
// the same way, so they report NOT_SUPPORTED instead of guessing.
function homeDir(dirName, ...rest) {
	return path.join(os.homedir(), dirName, ...rest);
}

export const SKILL_TARGETS = {
	opencode: () => homeDir('.config', 'opencode', 'skills', 'grom'),
	claude: () => homeDir('.claude', 'skills', 'grom'),
	codex: () => homeDir('.codex', 'skills', 'grom'),
	gemini: () => homeDir('.gemini', 'skills', 'grom'),
};

export function normalizeSkillAgent(agent) {
	const raw = String(agent || 'opencode').trim().toLowerCase();
	if (SKILL_TARGETS[raw]) return raw;
	// accept bare commands that map to presets (claude, codex, gemini share names)
	if (raw === 'cursor-agent') return 'cursor';
	return raw;
}

export function resolveSkillTarget(agent) {
	const key = normalizeSkillAgent(agent);
	const builder = SKILL_TARGETS[key];
	if (!builder) {
		const e = new Error(`skill install not supported for "${agent}" (supported: ${Object.keys(SKILL_TARGETS).join(', ')})`);
		e.code = 'NOT_SUPPORTED';
		throw e;
	}
	const dir = builder();
	return { agent: key, dir, file: path.join(dir, 'SKILL.md') };
}

export function installSkillForAgent(agent) {
	const { agent: key, dir, file } = resolveSkillTarget(agent);
	const src = getSkillSourcePath();
	if (!fs.existsSync(src)) {
		const e = new Error(`skill source not found at ${src}`);
		e.code = 'NO_SOURCE';
		throw e;
	}
	fs.mkdirSync(dir, { recursive: true });
	fs.copyFileSync(src, file);
	return { ok: true, agent: key, path: file };
}
