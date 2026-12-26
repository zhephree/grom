import { GithubScm, githubProvider } from './github.mjs';
import { GitlabScm, gitlabProvider } from './gitlab.mjs';
import { BitbucketScm, bitbucketProvider } from './bitbucket.mjs';
import { ForgejoScm, forgejoProvider } from './forgejo.mjs';
import { ScmProvider, stripMarkdownCode, bugIdFromClosesId, keyedBugIdFromBody } from './provider.mjs';
import { normalizeAgentName, formatAgentComment } from '../issues/author.mjs';

export { ScmProvider, bugIdFromClosesId, keyedBugIdFromBody };

const registry = {
	github: GithubScm,
	gitlab: GitlabScm,
	bitbucket: BitbucketScm,
	forgejo: ForgejoScm,
};

const singletons = {
	github: githubProvider,
	gitlab: gitlabProvider,
	bitbucket: bitbucketProvider,
	forgejo: forgejoProvider,
};

function providers() {
	return registry;
}

const hostToScm = {
	'github.com': 'github',
	'gitlab.com': 'gitlab',
	'bitbucket.org': 'bitbucket',
};

function normalizeScm(v) {
	const lower = String(v).toLowerCase();
	if (lower === 'gitea') return 'forgejo';
	return lower;
}

export { normalizeScm };

export function getScmForHost(host, config) {
	if (!host) return normalizeScm(config?.defaults?.scm || 'github');
	const h = String(host).toLowerCase();
	if (config?.hosts && typeof config.hosts === 'object') {
		for (const [k, v] of Object.entries(config.hosts)) {
			if (String(k).toLowerCase() === h) {
				const mapped = normalizeScm(v);
				if (listScmProviders().includes(mapped)) return mapped;
			}
		}
	}
	if (hostToScm[h]) return hostToScm[h];
	if (h) console.warn(`getScmForHost: unknown host "${host}", falling back to "${config?.defaults?.scm || 'github'}"`);
	return normalizeScm(config?.defaults?.scm || 'github');
}

function isEmptyCtx(ctx) {
	if (!ctx || typeof ctx !== 'object') return true;
	return ctx.config == null && ctx.repo == null && ctx.host == null && ctx.path == null;
}

export function getScmProvider(name, ctx = {}) {
	const key = normalizeScm(name || 'github');
	const Ctor = providers()[key];
	if (!Ctor) throw new Error(`unknown scm provider "${name}" (expected ${listScmProviders().join('|')})`);
	const sing = singletons[key];
	if (isEmptyCtx(ctx) && sing) return sing;
	const inst = new Ctor(ctx);
	if (sing) {
		try { Object.setPrototypeOf(inst, sing); } catch {}
	}
	return inst;
}

export function getScmForRepo(repo, config, extra = {}) {
	const perRepo = config?.repos?.[repo]?.scm;
	const host = extra.host || null;
	if (perRepo) return getScmProvider(perRepo, { config, repo, host, path: extra.path });
	if (host) return getScmProvider(getScmForHost(host, config), { config, repo, host, path: extra.path });
	const def = config?.defaults?.scm || 'github';
	return getScmProvider(def, { config, repo, host, path: extra.path });
}

export function swallowBranchDeleteError(e) {
	return ScmProvider.swallowBranchDeleteError(e);
}

export function isTransientMergeError(text) {
	return ScmProvider.isTransientMergeError(text);
}

// PR lifecycle contract (4-forge parity). Every provider implements:
//   listPRs(repo, opts) -> PR[]  (opts.openOnly narrows to open PRs — github
//     skips its second recent-list call, gitlab drops --all, forgejo queries
//     state=open, bitbucket asks only --state OPEN (bkt has no --all). Unset
//     (overview, daemon, MCP state:'all') returns open + closed/merged on all
//     four; callers filter
//     state themselves — MCP list_prs interleaves so the closed tail survives
//     the limit)
//   getPR(repo, num) -> PR (raw view; state normalized by normalizePrState)
//   mergePR(repo, num, strategy, opts) -> {...} (opts.auto queues when-green
//     on github/gitlab/forgejo; bitbucket throws AUTO_MERGE_UNSUPPORTED)
//   disableAutoMerge(repo, num, opts?) -> { cancelled, note? } (github:
//     --disable-auto; gitlab: cancel_auto_merge API w/ legacy fallback;
//     forgejo: DELETE .../pulls/:n/merge; bitbucket: AUTO_MERGE_UNSUPPORTED)
//   closePR(repo, num, { comment?, deleteBranch?, dryRun? }) -> { closed:true, alreadyClosed?, deletedBranch?, warning? }
//   reopenPR(repo, num, { comment?, dryRun? }) -> { reopened:true, alreadyOpen? }
//   reviewPR(repo, num, { event: 'REQUEST_CHANGES'|'APPROVE'|'COMMENT', body, dryRun? }) -> { reviewed:true, reviewDecision? }
//   listComments(repo, num, opts) -> normalized comment[] (read-only timeline; missing -> server returns [])
//   listReviews(repo, num, opts) -> normalized review[] ({ id, author, state: APPROVED|CHANGES_REQUESTED|COMMENTED|DISMISSED|PENDING, body, submittedAt, url }) — gitlab/bitbucket expose approvals only
//   listChangedFiles(repo, num, opts) -> normalized file[] ({ path, additions, deletions })
//   commentPR(repo, num, body, opts) -> { commented: true, url? } (write side of the timeline; provider names go through the commentOnPr seam in base.mjs so the agent footer is applied once)
//   addPrLabels(repo, num, labels, opts) -> { applied, labels, note? } (best-effort PR labels; github/gitlab/forgejo apply, bitbucket returns { applied:false, note } — no native labels)
//   deleteBranch(repo, branch, opts) -> { deletedBranch, warning? } (branch cleanup after a bug/PR close; 403/404/422 + protected-branch swallow to warning, never throw for those)
//   createPR(repo, { head, base, title, body?, draft?, config? }) -> { number, url, title, headRefName, baseRefName, isDraft, warning?, existingUrl?, existingNumber?, _raw? } (ALREADY_EXISTS when the branch already has an open PR; PROVIDER_MISSING when the CLI is absent)
//   listBranches?(repo, opts?) -> Branch[]  // API branch list for no-checkout repos ({name, displayName, lastCommitAt, commitSha, isRemote, source:'api'}; missing dates -> lastCommitAt=0)
//   getDefaultBranch(repo, opts?) -> { name, source } // probed via provider API/CLI (server used to switch on scmName)
// PR normalization: state -> OPEN|CLOSED|MERGED (Bitbucket DECLINED maps to CLOSED,
// original kept in _raw.state for debug). Non-GitHub reviewPR synthesizes
// reviewDecision='CHANGES_REQUESTED' for the UI badge; v1 does not gate merges on it.
// Every provider maps `mergeSha` (the commit the PR landed as: github mergeCommit,
// gitlab squash_commit_sha|merge_commit_sha, forgejo merged_commit_id, bitbucket
// merge_commit.hash; null when unmerged or unavailable) — the dashboard's deploy
// step compares it to the probed live sha and only says "this PR is live" on an
// exact match.
// Linked issues: every provider parses closing keywords (Closes/Fixes/Resolves #n
// or grom-N) from the PR body into PR.linkedIssueIds (string[] without '#', or
// `grom-N` verbatim). The effective linked bug is detailBugId first, else the
// first closes id mapped to a bug id (github/bitbucket -> gh-N, gitlab -> gl-N,
// forgejo -> forgejo-N; grom-N passes through on every SCM) — see
// bugIdFromClosesId / prLinkedBugId.
// Close flows (attemptPrAction, CLI, ship) and the dashboard rail/modal/header
// all resolve through prLinkedBugId so a bare "Closes #123" closes gh-123.
// Author/labels: every provider normalizes PR author to { login, name, isBot }
// (or null) and labels to string[] (bitbucket [] — no native PR labels). Grom's
// automated PRs (autofix/scan) end their body with
// `*Created automatically by grom autofix*` / `*Created automatically by grom scan*`,
// which the dashboard uses alongside bot authors/labels to fold generated PRs.
export function normalizePrState(raw) {
	const s = String(raw || 'OPEN').toUpperCase();
	if (s === 'DECLINED') return 'CLOSED';
	if (s === 'MERGED') return 'MERGED';
	if (s === 'CLOSED' || s === 'CLOSE') return 'CLOSED';
	if (s === 'OPEN' || s === 'OPENED') return 'OPEN';
	return s;
}

export function listScmProviders() {
	return Object.keys(providers());
}

export function extractLinkedIssueIdsFromBody(body) {
	if (!body) return [];
	const text = stripMarkdownCode(body);
	const ids = [...String(text).matchAll(/\b(?:closes?|closed|closing|fix(?:es|ed)?|fixing|resolv(?:e|es|ed|ing))\s*:?\s*#(\d+)/gi)].map(m => m[1]);
	// GROM-21: `Closes grom-21` is a close-linked grom issue, same as `Closes #N`.
	for (const m of String(text).matchAll(/\b(?:closes?|closed|closing|fix(?:es|ed)?|fixing|resolv(?:e|es|ed|ing))\s*:?\s*grom-(\d+)\b/gi))
		ids.push(`grom-${m[1].toLowerCase()}`);
	return ids;
}

export function prLinkedIssueIds(pr, provider) {
	if (Array.isArray(pr?.linkedIssueIds) && pr.linkedIssueIds.length) return pr.linkedIssueIds.map(String);
	if (Array.isArray(pr?.closesIssues) && pr.closesIssues.length) return pr.closesIssues.map(String);
	const body = pr?.body ?? pr?.description ?? '';
	if (provider && typeof provider.extractLinkedIssueIds === 'function') {
		try { return (provider.extractLinkedIssueIds(body) || []).map(String); } catch { return []; }
	}
	return extractLinkedIssueIdsFromBody(body);
}

export function prLinkedBugId(pr, provider, opts = {}) {
	if (provider && typeof provider.prLinkedBugId === 'function') {
		try {
			const r = provider.prLinkedBugId(pr, opts);
			if (r) return r;
		} catch {}
	}
	const v = Array.isArray(pr) ? pr[0] : pr;
	if (!v) return null;
	if (v.detailBugId) return v.detailBugId;
	let fromBody = null;
	try {
		const body = v.body ?? v.description ?? '';
		if (provider && typeof provider.extractBugId === 'function') fromBody = provider.extractBugId(body);
	} catch { fromBody = null; }
	if (fromBody) {
		// GROM-21: a grom id is terminal — it is not a gh/gl/forgejo issue number.
		if (/^grom-\d+$/i.test(fromBody)) return fromBody.toLowerCase();
		return fromBody;
	}
	const ids = prLinkedIssueIds(v, provider);
	if (!ids.length) return null;
	// GROM-21: `Closes grom-21` resolves to grom-21 on every SCM.
	return bugIdFromClosesId(ids[0], provider?.name);
}

export function closesToBugId(ids, scmName) {
	const arr = (Array.isArray(ids) ? ids : []).map(String).filter(Boolean);
	if (!arr.length) return null;
	// GROM-21: a grom id is not a gh/gl/forgejo issue number — return it verbatim.
	return bugIdFromClosesId(arr[0], scmName);
}

export function reviewGateBlocked(reviewDecision, { blockOnChangesRequested = false, force = false } = {}) {
	return !!blockOnChangesRequested && !force && String(reviewDecision || '').toUpperCase() === 'CHANGES_REQUESTED';
}

export const MAX_COMMENT_CHARS = 65536;

// PR compose seam: resolves the repo's provider once, validates the body, and
// applies the agent footer for agent posts (hosted SCMs attribute the logged-in
// account, so the footer is the only way to tell a bot comment from a human's).
export async function commentOnPr({ repo, prNum, body, agent, config }) {
	const text = String(body ?? '').trim();
	if (!text) throw Object.assign(new Error('comment body required'), { code: 'BAD_ARGS' });
	if (text.length > MAX_COMMENT_CHARS) {
		throw Object.assign(new Error(`comment body too long (max ${MAX_COMMENT_CHARS} chars)`), { code: 'BAD_ARGS' });
	}
	const num = Number(prNum);
	if (!Number.isInteger(num) || num <= 0) {
		throw Object.assign(new Error('pr number must be a positive integer'), { code: 'BAD_ARGS' });
	}
	const provider = getScmForRepo(repo, config);
	const agentName = normalizeAgentName(agent);
	const posted = formatAgentComment(text, agentName);
	const res = await provider.commentPR(repo, num, posted, { config, agent: agentName || undefined });
	return {
		source: provider.name,
		scm: provider.name,
		pr: num,
		agent: agentName,
		body: posted,
		url: res?.url || null,
	};
}
