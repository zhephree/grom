import { DetailBugs, detailProvider } from './detail.mjs';
import { GithubBugs, githubProvider } from './github.mjs';
import { GitlabBugs, gitlabProvider } from './gitlab.mjs';
import { ForgejoBugs, forgejoProvider } from './forgejo.mjs';
import { GromBugs, gromProvider } from './grom.mjs';
import { MondayBugs, mondayProvider } from './monday.mjs';
import { BugProvider, DEFAULT_PRIORITY_LABELS, PRIORITY_RANK } from './provider.mjs';
import { getScmForHost } from '../scm/base.mjs';
import { getIncludeScmIssues, getIncludeGromIssues } from '../config.mjs';
import { normalizeAgentName, resolveCommentAuthor, formatAgentComment } from '../issues/author.mjs';

export { BugProvider, DEFAULT_PRIORITY_LABELS, PRIORITY_RANK, getIncludeGromIssues };

const registry = {
	detail: DetailBugs,
	github: GithubBugs,
	gitlab: GitlabBugs,
	forgejo: ForgejoBugs,
	grom: GromBugs,
	monday: MondayBugs,
};

const singletons = {
	detail: detailProvider,
	github: githubProvider,
	gitlab: gitlabProvider,
	forgejo: forgejoProvider,
	grom: gromProvider,
	monday: mondayProvider,
};

function normalizeBugs(v) {
	const lower = String(v).toLowerCase();
	if (lower === 'gitea') return 'forgejo';
	return lower;
}

export { normalizeBugs };

function isEmptyCtx(ctx) {
	if (!ctx || typeof ctx !== 'object') return true;
	return ctx.config == null && ctx.repo == null && ctx.priorityLabels == null && ctx.labelFilter == null;
}

export function getBugSource(name, ctx = {}) {
	const key = normalizeBugs(name || 'github');
	const Ctor = registry[key];
	if (!Ctor) throw new Error(`unknown bug source "${name}" (expected ${Object.keys(registry).join('|')})`);
	const sing = singletons[key];
	if (isEmptyCtx(ctx) && sing) return sing;
	const inst = new Ctor(ctx);
	if (sing) {
		try { Object.setPrototypeOf(inst, sing); } catch {}
	}
	return inst;
}

export function getBugSourceForRepo(repo, config, extra = {}) {
	const perRepo = config?.repos?.[repo];
	const defaults = config?.defaults || {};
	const sourceName = normalizeBugs(perRepo?.bugs || defaults.bugs || 'github');
	const ctx = {
		config,
		repo,
		priorityLabels: extra.priorityLabels || perRepo?.priorityLabels,
		labelFilter: extra.labelFilter || perRepo?.issueLabelFilter,
	};
	const provider = getBugSource(sourceName, ctx);
	const opts = {};
	if (ctx.priorityLabels) opts.priorityLabels = ctx.priorityLabels;
	if (ctx.labelFilter) opts.labelFilter = ctx.labelFilter;
	return { provider, sourceName, opts };
}

export function getIncludeScmIssuesForRepo(repo, config) {
	return getIncludeScmIssues(repo, config);
}

// Supplementary (SCM-host) issue source for GH #117. When includeScmIssues is
// on and the repo's SCM maps to an issue-capable host (github/gitlab/forgejo)
// that differs from the primary bugs source, return that secondary provider so
// overview can union orphan SCM issues. bitbucket returns [] (no BugProvider
// exists — documented neutral, not a throw).
export function getSupplementaryBugSourcesForRepo(repo, config, extra = {}) {
	if (!getIncludeScmIssuesForRepo(repo, config)) return [];
	let primary = null;
	try { primary = normalizeBugs(config?.repos?.[repo]?.bugs || config?.defaults?.bugs || 'github'); } catch { primary = 'github'; }
	let scmName = null;
	try {
		const perRepoScm = config?.repos?.[repo]?.scm;
		if (perRepoScm) {
			const lower = String(perRepoScm).toLowerCase();
			scmName = lower === 'gitea' ? 'forgejo' : lower;
		} else if (extra.host) {
			scmName = getScmForHost(extra.host, config);
		} else {
			const def = config?.defaults?.scm || 'github';
			const lower = String(def).toLowerCase();
			scmName = lower === 'gitea' ? 'forgejo' : lower;
		}
	} catch { return []; }
	if (scmName !== 'github' && scmName !== 'gitlab' && scmName !== 'forgejo') return [];
	if (normalizeBugs(scmName) === primary) return [];
	const perRepo = config?.repos?.[repo];
	const ctx = {
		config,
		repo,
		priorityLabels: extra.priorityLabels || perRepo?.priorityLabels,
		labelFilter: extra.labelFilter || perRepo?.issueLabelFilter,
	};
	try {
		const provider = getBugSource(scmName, ctx);
		const opts = {};
		if (ctx.priorityLabels) opts.priorityLabels = ctx.priorityLabels;
		if (ctx.labelFilter) opts.labelFilter = ctx.labelFilter;
		return [{ provider, sourceName: scmName, opts }];
	} catch { return []; }
}

function extractBugUnderscoreIds(text) {
	if (!text) return [];
	const m = String(text).match(/bug_[0-9a-f-]{8,}/gi);
	return m ? m.map(s => s.toLowerCase()) : [];
}

function secondaryNumberOf(bug) {
	if (bug?.number != null) return String(bug.number);
	const m = String(bug?.id || '').match(/^(?:gh|gl|forgejo)-(\d+)/i);
	return m ? m[1] : null;
}

// Dedupe secondary (SCM) issues against primary bugs. Suppress when the
// secondary number appears in detail linkedIssues, or its body embeds a
// detail bug_ id that is live in primary. Never fuzzy-matches titles.
// Returns { kept, suppressed } — pure, unit-testable.
export function filterSupplementaryBugs(primaryBugs = [], primarySource = 'detail', secondaryBugs = []) {
	const primaryIds = new Set((primaryBugs || []).map(b => String(b?.id || '').toLowerCase()).filter(Boolean));
	const linkedNums = new Set();
	if (String(primarySource).toLowerCase() === 'detail') {
		for (const b of primaryBugs || []) {
			const lis = Array.isArray(b?.linkedIssues) ? b.linkedIssues : [];
			for (const li of lis) {
				const n = String(li?.issueId ?? '').replace(/^#/, '').trim();
				if (n) linkedNums.add(n);
			}
		}
	}
	const kept = [];
	let suppressed = 0;
	for (const s of secondaryBugs || []) {
		if (!s || !s.id) continue;
		if (primaryIds.has(String(s.id).toLowerCase())) { suppressed++; continue; }
		const num = secondaryNumberOf(s);
		if (num && linkedNums.has(num)) { suppressed++; continue; }
		const bodyIds = extractBugUnderscoreIds(s.body || s.summary || '');
		if (bodyIds.length && bodyIds.some(id => primaryIds.has(id))) { suppressed++; continue; }
		kept.push(s);
	}
	return { kept, suppressed };
}

export function listBugSources() {
	return Object.keys(registry);
}

export function inferSourceFromBugId(bugId, fallback) {
	if (String(bugId).startsWith('gh-')) return 'github';
	if (String(bugId).startsWith('gl-')) return 'gitlab';
	if (String(bugId).startsWith('forgejo-')) return 'forgejo';
	if (String(bugId).startsWith('grom-')) return 'grom';
	if (String(bugId).startsWith('monday-')) return 'monday';
	if (String(bugId).startsWith('scan-')) return 'scan';
	if (String(bugId).startsWith('bug_')) return 'detail';
	return fallback;
}

// Resolve the provider that owns a bug's conversation. grom-local ids pin the
// grom source; everything else trusts the repo's configured source, then falls
// back to the id prefix.
export function resolveBugCommentTarget(repo, bugId, config) {
	const bId = String(bugId);
	if (bId.startsWith('grom-') && repo) {
		try {
			return { sourceName: 'grom', provider: getBugSource('grom', { config, repo }) };
		} catch {
			return { sourceName: 'grom', provider: null };
		}
	}
	if (repo) {
		try {
			const r = getBugSourceForRepo(repo, config);
			if (r.provider) return { sourceName: r.sourceName, provider: r.provider };
		} catch {}
	}
	const sourceName = inferSourceFromBugId(bId, config?.defaults?.bugs || 'github');
	try {
		return { sourceName, provider: getBugSource(sourceName, { config, repo }) };
	} catch {
		return { sourceName, provider: null };
	}
}

export const MAX_COMMENT_CHARS = 65536;

// Write side of the conversation seam. Human authors are resolved locally for
// grom issues (the client never supplies one); agent posts carry a structured
// `agent` field there and a footer everywhere else, since hosted trackers only
// ever attribute the logged-in account.
export async function commentOnBug({ repo, bugId, body, agent, config }) {
	const bId = String(bugId || '');
	const text = String(body ?? '').trim();
	if (!text) throw Object.assign(new Error('comment body required'), { code: 'BAD_ARGS' });
	if (text.length > MAX_COMMENT_CHARS) {
		throw Object.assign(new Error(`comment body too long (max ${MAX_COMMENT_CHARS} chars)`), { code: 'BAD_ARGS' });
	}
	if (bId.startsWith('scan-')) {
		throw Object.assign(new Error('scan findings have no conversation — promote the finding first'), { code: 'SCAN_NO_COMPOSE' });
	}
	const { sourceName, provider } = resolveBugCommentTarget(repo, bId, config);
	if (!provider) throw Object.assign(new Error(`no bug provider for ${bId}`), { code: 'NOT_IMPLEMENTED' });
	const agentName = normalizeAgentName(agent);
	if (sourceName === 'grom') {
		const { author } = await resolveCommentAuthor(repo, { agent: agentName, config });
		const bug = await provider.commentBug(repo, bId, text, { config, author, agent: agentName || undefined });
		return { source: 'grom', author, agent: agentName, body: text, bug };
	}
	const posted = formatAgentComment(text, agentName);
	const bug = sourceName === 'detail'
		? await provider.commentBug(bId, posted, { config })
		: await provider.commentBug(repo, bId, posted, { config });
	return { source: sourceName, author: null, agent: agentName, body: posted, bug };
}

export async function listBugComments({ repo, bugId, config }) {
	const bId = String(bugId);
	if (bId.startsWith('scan-')) return { source: 'scan', comments: [] };
	const { sourceName, provider } = resolveBugCommentTarget(repo, bId, config);
	if (!provider || typeof provider.listComments !== 'function') {
		return { source: sourceName || 'unknown', comments: [] };
	}
	let comments;
	if (sourceName === 'detail') {
		comments = await provider.listComments(bId, { config });
	} else {
		let firstErr = null;
		try {
			comments = await provider.listComments(repo, bId, { config });
		} catch (e) {
			firstErr = e;
			try {
				comments = await provider.listComments(bId, { config });
				firstErr = null;
			} catch (e2) {
				throw firstErr || e2;
			}
		}
		if (firstErr) throw firstErr;
	}
	return { source: sourceName, comments: Array.isArray(comments) ? comments : [] };
}
