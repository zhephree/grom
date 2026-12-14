import os from 'node:os';
import { execFileLogged } from '../exec.mjs';

// Agent-posted comments must be distinguishable from human ones. grom issues
// carry a structured `agent` field; hosted trackers/trackers only ever see the
// account grom is logged in as, so they get a footer instead
// (formatAgentComment) — same voice as the scan/autofix PR footers.
const AGENT_NAME_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;

export function normalizeAgentName(v) {
	if (v == null) return null;
	const s = String(v).trim().toLowerCase();
	if (!s) return null;
	return AGENT_NAME_RE.test(s) ? s : null;
}

// Human author for local grom comments: the identity that signs commits in the
// checkout, else the OS user, else 'local'. The client never supplies this.
export async function resolveCommentAuthor(repo, { agent, config } = {}) {
	const agentName = normalizeAgentName(agent);
	if (agentName) return { author: 'Agent', agent: agentName };
	const checkout = repo ? config?.repos?.[repo]?.path : null;
	if (checkout) {
		try {
			const { stdout } = await execFileLogged('git', ['config', 'user.name'], {
				cwd: checkout,
				timeout: 3000,
				maxBuffer: 64 * 1024,
			});
			const name = String(stdout || '').trim().slice(0, 80);
			if (name) return { author: name, agent: null };
		} catch {}
	}
	try {
		const name = String(os.userInfo().username || '').trim().slice(0, 80);
		if (name) return { author: name, agent: null };
	} catch {}
	return { author: 'local', agent: null };
}

export function formatAgentComment(body, agent) {
	const agentName = normalizeAgentName(agent);
	const text = String(body ?? '');
	if (!agentName) return text;
	return `${text}\n\n---\n*Posted automatically by grom ${agentName}*`;
}
