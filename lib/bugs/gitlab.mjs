import { execFileLogged as execFileAsync } from '../exec.mjs';
import { BugProvider } from './provider.mjs';
import {
	normalizeStatus,
	coerceStatus,
	isTerminalStatus,
	parseStatusFromLabels,
	statusLabelFor,
	otherStatusLabels,
	AGENT_LABEL,
} from '../issues/status.mjs';
import { writeOverlay, clearOverlay, resolveScmStatus } from '../issues/overlay.mjs';

const DEFAULT_PRIORITY_LABELS = {
	p0: 'P1',
	critical: 'P1',
	'priority:high': 'P1',
	high: 'P1',
	p1: 'P2',
	'priority:medium': 'P2',
	medium: 'P2',
	p2: 'P3',
	'priority:low': 'P3',
	low: 'P3',
};

const PRIORITY_RANK = { P1: 0, P2: 1, P3: 2, none: 3 };

const GLAB_MISSING =
	'gitlab provider requires glab CLI (https://gitlab.com/gitlab-org/cli) — not found on PATH; install glab or set scm to github for this repo';

function glabFailure(e) {
	const msg = (e.stderr?.toString() || e.message || '').toString();
	if (e.code === 'ENOENT' || (/not found/i.test(msg) && /glab/i.test(msg))) {
		return Object.assign(new Error(GLAB_MISSING), { code: 'PROVIDER_MISSING' });
	}
	return e;
}

async function glab(args, opts = {}) {
	const run =
		opts.execFn ||
		((argv) =>
			execFileAsync('glab', argv, {
				maxBuffer: 10 * 1024 * 1024,
				timeout: opts.timeout ?? 20000,
			}));
	try {
		return await run(args);
	} catch (e) {
		throw glabFailure(e);
	}
}

function labelNames(labels) {
	return (Array.isArray(labels) ? labels : [])
		.map((l) => String(typeof l === 'string' ? l : l?.name || ''))
		.filter(Boolean);
}

function derivePriorityFromLabels(labels, priorityLabels) {
	const names = labelNames(labels).map((l) => l.toLowerCase());
	if (!names.length) return 'none';
	const mapping = priorityLabels || DEFAULT_PRIORITY_LABELS;
	let best = 'none';
	let bestRank = PRIORITY_RANK.none;
	for (const lbl of names) {
		const prio = mapping[lbl];
		if (prio && PRIORITY_RANK[prio] != null && PRIORITY_RANK[prio] < bestRank) {
			best = prio;
			bestRank = PRIORITY_RANK[prio];
		}
	}
	return best;
}

function isSecurityFromLabels(labels) {
	return labelNames(labels).some((l) => {
		const n = l.toLowerCase();
		return n === 'security' || n === 'sec' || n === 'vulnerability';
	});
}

function deriveStatus(issue) {
	const state = String(issue.state || 'opened').toLowerCase();
	if (state === 'closed') return 'resolved';
	return parseStatusFromLabels(issue.labels);
}

function mapIssueToBug(issue, repo, priorityLabels) {
	const labels = issue.labels || [];
	const num = issue.iid ?? issue.number ?? null;
	return {
		id: `gl-${num}`,
		number: num,
		repo,
		status: deriveStatus(issue),
		title: issue.title || '',
		body: issue.description || issue.body || '',
		priority: derivePriorityFromLabels(labels, priorityLabels),
		isSecurityVulnerability: isSecurityFromLabels(labels),
		createdAt: issue.created_at ? new Date(issue.created_at).getTime() : Date.now(),
		created_at: issue.created_at || null,
		url: issue.web_url || issue.url || '',
		filePath: '',
		summary: issue.description || issue.body || '',
		labels,
		linkedIssues: [],
		source: 'gitlab',
		raw: issue,
	};
}

// Same overlay rule as github/forgejo: status labels win when present, else a
// remembered overlay (dismissed, or a failed label write) wins.
function withOverlay(repo, bug, opts) {
	try {
		const { status, overlay, claimedByAgent } = resolveScmStatus(repo, bug.id, {
			status: bug.status,
			labels: bug.labels,
			dataHome: opts?.dataHome,
		});
		const out = { ...bug, status, claimedByAgent: claimedByAgent === true };
		if (overlay) out._overlay = overlay;
		return out;
	} catch {
		return bug;
	}
}

function fullId(bugId) {
	const s = String(bugId);
	return s.startsWith('gl-') ? s : `gl-${s}`;
}

function iidOf(bugId) {
	return String(bugId).replace(/^gl-/, '');
}

export async function gitlabBugsList(repoFullName, opts = {}) {
	const priorityLabels = opts.priorityLabels || null;
	const labelFilter = opts.labelFilter || null;
	const withLabel = (args) => (labelFilter ? [...args, '--label', labelFilter] : args);
	const baseArgs = ['issue', 'list', '--repo', repoFullName, '--output', 'json'];
	let stdout;
	try {
		({ stdout } = await glab(withLabel([...baseArgs, '--per-page', '100']), { ...opts, timeout: 15000 }));
	} catch (e) {
		if (e.code === 'PROVIDER_MISSING') throw e;
		const msg = (e.stderr?.toString() || e.message || '').toString();
		if (!/unknown flag|per-page/i.test(msg)) throw e;
		({ stdout } = await glab(withLabel(baseArgs), { ...opts, timeout: 15000 }));
	}
	const parsed = JSON.parse(stdout);
	const issues = Array.isArray(parsed) ? parsed : parsed?.data || [];
	return issues.map((issue) =>
		withOverlay(repoFullName, mapIssueToBug(issue, repoFullName, priorityLabels), opts),
	);
}

export async function gitlabBugShow(repoFullName, iid, opts = {}) {
	const { stdout } = await glab(['issue', 'view', iidOf(iid), '--repo', repoFullName, '--output', 'json'], opts);
	const parsed = JSON.parse(stdout);
	const issue = Array.isArray(parsed) ? parsed[0] : parsed;
	return withOverlay(repoFullName, mapIssueToBug(issue || {}, repoFullName, null), opts);
}

export async function gitlabBugsClose(repoFullName, iid, opts = {}) {
	const args = ['issue', 'close', iidOf(iid), '--repo', repoFullName];
	if (opts.dryRun) return { dryRun: true, cmd: `glab ${args.join(' ')}` };
	const { stdout } = await glab(args, opts);
	return { stdout, closed: true };
}

export async function gitlabIssueReopen(repoFullName, iid, opts = {}) {
	const num = iidOf(iid);
	const args = ['issue', 'reopen', num, '--repo', repoFullName];
	if (opts.dryRun) return { dryRun: true, cmd: `glab ${args.join(' ')}` };
	try {
		const { stdout } = await glab(args, opts);
		return { stdout, reopened: true };
	} catch (e) {
		if (e.code === 'PROVIDER_MISSING') throw e;
		const msg = (e.stderr?.toString() || e.message || '').toString();
		if (/already open/i.test(msg)) return { reopened: true, alreadyOpen: true };
		throw e;
	}
}

export async function gitlabIssueComment(repoFullName, iid, body, opts = {}) {
	const args = ['issue', 'note', iidOf(iid), '--repo', repoFullName, '--message', body];
	if (opts.dryRun) {
		return {
			dryRun: true,
			cmd: `glab ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`,
		};
	}
	const { stdout } = await glab(args, opts);
	return { stdout, commented: true };
}

// GitLab notes include system notes (label changes, closures). The other
// trackers' timelines are human comments only, so drop these for parity.
export function normalizeGitlabNotes(notes) {
	const arr = Array.isArray(notes) ? notes : [];
	return arr
		.filter((n) => n && !n.system)
		.map((n) => ({
			id: n.id ?? null,
			author: n.author?.username || n.author?.name || 'unknown',
			body: n.body || '',
			createdAt: n.created_at || n.createdAt || null,
			url: n.web_url || null,
			_raw: n,
		}));
}

export async function gitlabIssueComments(repoFullName, iid, opts = {}) {
	const args = [
		'api',
		`projects/${encodeURIComponent(repoFullName)}/issues/${iidOf(iid)}/notes`,
		'--paginate',
	];
	if (opts.dryRun) return { dryRun: true, cmd: `glab ${args.join(' ')}` };
	const { stdout } = await glab(args, opts);
	return normalizeGitlabNotes(JSON.parse(stdout));
}

// Swap the single status:* label. GitLab creates labels on first use, so no
// separate label-create step (unlike forgejo). Throws on failure so the
// caller can fall back to the local overlay.
async function gitlabSetStatusLabels(repoFullName, iid, status, labels, opts = {}) {
	const have = new Set(labelNames(labels).map((l) => l.toLowerCase()));
	const target = statusLabelFor(status);
	const add = target && !have.has(target.toLowerCase()) ? [target] : [];
	const remove = otherStatusLabels(status).filter((l) => have.has(l.toLowerCase()));
	if (!add.length && !remove.length) return true;
	const args = ['issue', 'update', iidOf(iid), '--repo', repoFullName];
	if (add.length) args.push('--label', add.join(','));
	if (remove.length) args.push('--unlabel', remove.join(','));
	await glab(args, opts);
	return true;
}

export function parseBugIdFromBody(body) {
	if (!body) return null;
	const m =
		body.match(/gl-\d+/i) ||
		body.match(/forgejo-\d+/i) ||
		body.match(/gh-\d+/i) ||
		body.match(/grom-\d+/i) ||
		body.match(/bug_[0-9a-f-]{8,}/i);
	return m ? m[0] : null;
}

function shellCmd(args) {
	return `glab ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`;
}

export class GitlabBugs extends BugProvider {
	get name() {
		return 'gitlab';
	}

	async listRepos() {
		return null;
	}

	async listBugs(a, b) {
		const { repo, opts } = this._forRepoList(a, b);
		return gitlabBugsList(repo, opts);
	}

	async getBug(a, b, c) {
		const { repo, bugId, opts } = this._forRepoBug(a, b, c);
		return gitlabBugShow(repo, iidOf(bugId), opts);
	}

	async closeBug(a, b, c) {
		const { repo, bugId, opts } = this._forRepoBug(a, b, c);
		const out = await gitlabBugsClose(repo, iidOf(bugId), opts);
		const st = coerceStatus(opts.state || opts.closeState || 'resolved');
		// Closing drops the agent claim.
		if (!opts.dryRun) {
			try { await glab(['issue', 'update', iidOf(bugId), '--repo', repo, '--unlabel', AGENT_LABEL], opts); } catch {}
		}
		try {
			if (st === 'dismissed') writeOverlay(repo, fullId(bugId), st, { dataHome: opts.dataHome });
			else clearOverlay(repo, fullId(bugId), { dataHome: opts.dataHome });
		} catch {}
		return out;
	}

	async reopenBug(a, b, c) {
		const { repo, bugId, opts } = this._forRepoBug(a, b, c);
		try {
			clearOverlay(repo, fullId(bugId), { dataHome: opts.dataHome });
		} catch {}
		const out = await gitlabIssueReopen(repo, iidOf(bugId), opts);
		// Reopening clears the agent claim — a human took it back.
		if (!opts.dryRun) {
			try { await glab(['issue', 'update', iidOf(bugId), '--repo', repo, '--unlabel', AGENT_LABEL], opts); } catch {}
		}
		return out;
	}

	async commentBug(a, b, c, d) {
		const { repo, bugId, body, opts } = this._forRepoComment(a, b, c, d);
		return gitlabIssueComment(repo, iidOf(bugId), body, opts);
	}

	async listComments(a, b, c) {
		const { repo, bugId, opts } = this._forRepoBug(a, b, c);
		return gitlabIssueComments(repo, iidOf(bugId), opts);
	}

	parseBugId(body) {
		return parseBugIdFromBody(body);
	}

	parseLinkedIssueIds() {
		return [];
	}

	async createBug(repo, data, opts = {}) {
		if (typeof repo === 'object') {
			opts = data || {};
			data = repo;
			repo = this.repo;
		}
		const r = repo || this.repo;
		const title = String(data.title || '').trim();
		if (!title) throw Object.assign(new Error('title required'), { code: 'BAD_ARGS' });
		let body = data.body || '';
		if (data.prompt) body += `\n\nAgent prompt:\n${data.prompt}`;
		if (data.contextBundle) {
			body += `\n\nContext: ${typeof data.contextBundle === 'string' ? data.contextBundle : JSON.stringify(data.contextBundle)}`;
		}
		const createLabels = labelNames(data.labels);
		let createStatus = null;
		if (data.status !== undefined) {
			createStatus = normalizeStatus(data.status);
			const l = statusLabelFor(createStatus);
			if (l && !createLabels.some((x) => x.toLowerCase() === l.toLowerCase())) createLabels.push(l);
		}
		const args = [
			'issue',
			'create',
			'--repo',
			r,
			'--title',
			title,
			'--description',
			body || title,
			'--no-editor',
			'--yes',
		];
		if (createLabels.length) args.push('--label', createLabels.join(','));
		if (opts.dryRun) return { dryRun: true, cmd: shellCmd(args) };
		const { stdout } = await glab(args, opts);
		const out = String(stdout || '');
		const urlM = out.match(/https?:\/\/\S+/);
		const url = urlM ? urlM[0].replace(/[),.]*$/, '') : '';
		let number = null;
		const numM = url.match(/\/(?:-\/)?issues\/(\d+)/) || out.match(/#(\d+)/);
		if (numM) number = Number(numM[1]);
		if (!number) {
			// older glab prints little — match the new issue by title
			try {
				const listed = await gitlabBugsList(r, { ...opts, priorityLabels: opts.priorityLabels || this.priorityLabels });
				const hit = listed.find((b) => b.title === title);
				if (hit) number = hit.number;
			} catch {}
		}
		const created = {
			id: `gl-${number ?? Date.now()}`,
			number,
			repo: r,
			title,
			body,
			url,
			source: 'gitlab',
			status: createStatus && !isTerminalStatus(createStatus) ? createStatus : 'open',
			labels: createLabels,
			raw: { stdout: out },
		};
		if (createStatus && isTerminalStatus(createStatus) && number) {
			try {
				await gitlabBugsClose(r, number, opts);
			} catch {}
			try {
				if (createStatus === 'dismissed') writeOverlay(r, created.id, createStatus, { dataHome: opts.dataHome });
				else clearOverlay(r, created.id, { dataHome: opts.dataHome });
			} catch {}
			created.status = createStatus;
		}
		return created;
	}

	async updateBug(repo, bugId, patch, opts = {}) {
		if (typeof repo !== 'string' || !repo.includes('/')) {
			opts = patch || {};
			patch = bugId;
			bugId = repo;
			repo = this.repo;
		}
		const r = repo || this.repo;
		const id = fullId(bugId);
		const num = iidOf(id);
		patch = patch || {};
		const rest = Object.keys(patch).filter(
			(k) => !['status', 'title', 'body', 'claimedByAgent'].includes(k) && patch[k] !== undefined,
		);
		if (rest.length) {
			throw Object.assign(new Error(`gitlab updateBug does not support: ${rest.join(', ')}`), {
				code: 'NOT_IMPLEMENTED',
			});
		}
		if (patch.status !== undefined && isTerminalStatus(normalizeStatus(patch.status))) {
			const st = normalizeStatus(patch.status);
			const args = ['issue', 'close', num, '--repo', r];
			if (opts.dryRun) return { dryRun: true, cmd: shellCmd(args), status: st, claimedByAgent: false };
			await glab(args, opts);
			// Closing drops the agent claim.
			try { await glab(['issue', 'update', num, '--repo', r, '--unlabel', AGENT_LABEL], opts); } catch {}
			try {
				if (st === 'dismissed') writeOverlay(r, id, st, { dataHome: opts.dataHome });
				else clearOverlay(r, id, { dataHome: opts.dataHome });
			} catch {}
			const bug = await this.getBug(r, id, opts).catch(() => null);
			return { ...(bug || { id, repo: r, source: 'gitlab' }), status: st, claimedByAgent: false };
		}
		const st = patch.status !== undefined ? normalizeStatus(patch.status) : 'open';
		const editArgs = ['issue', 'update', num, '--repo', r];
		if (patch.title !== undefined) editArgs.push('--title', String(patch.title));
		if (patch.body !== undefined) editArgs.push('--description', String(patch.body));
		if (opts.dryRun) {
			const labelArgs = [...editArgs];
			const target = statusLabelFor(st);
			if (target) labelArgs.push('--label', target);
			for (const l of otherStatusLabels(st)) labelArgs.push('--unlabel', l);
			if (patch.claimedByAgent === true) labelArgs.push('--label', AGENT_LABEL);
			else if (patch.claimedByAgent === false || patch.status !== undefined) labelArgs.push('--unlabel', AGENT_LABEL);
			return { dryRun: true, status: st, cmd: shellCmd(labelArgs) };
		}
		let cur = null;
		try {
			cur = await this.getBug(r, id, opts);
		} catch {}
		// Agent claim rides as the `agent` label. Explicit
		// patch.claimedByAgent wins; a status transition without one clears a
		// stale claim; an untouched status preserves whatever is there.
		let agentOp = null;
		if (patch.claimedByAgent === true) agentOp = 'add';
		else if (patch.claimedByAgent === false) agentOp = 'remove';
		else if (patch.status !== undefined) agentOp = 'remove';
		const haveAgent = labelNames(cur?.labels).some((l) => l.toLowerCase() === AGENT_LABEL);
		const wantAgent = agentOp === 'add' || (agentOp === null && haveAgent);
		const needReopen = cur && isTerminalStatus(cur.status);
		try {
			if (patch.title !== undefined || patch.body !== undefined) await glab(editArgs, opts);
			if (needReopen) await gitlabIssueReopen(r, num, opts);
			if (patch.status !== undefined) await gitlabSetStatusLabels(r, num, st, cur?.labels, opts);
			if (wantAgent !== haveAgent) {
				await glab(['issue', 'update', num, '--repo', r, ...(wantAgent ? ['--label', AGENT_LABEL] : ['--unlabel', AGENT_LABEL])], opts);
			}
			try {
				clearOverlay(r, id, { dataHome: opts.dataHome });
			} catch {}
			return this.getBug(r, id, opts);
		} catch (e) {
			try {
				if (patch.status !== undefined || agentOp !== null) writeOverlay(r, id, st, { dataHome: opts.dataHome, claimedByAgent: wantAgent });
			} catch {}
			return {
				...(cur || { id, repo: r, source: 'gitlab' }),
				status: patch.status !== undefined ? st : coerceStatus(cur?.status),
				_overlayFallback: patch.status !== undefined,
				warning: String(e.message || e).slice(0, 300),
			};
		}
	}
}

export const gitlabProvider = new GitlabBugs();
