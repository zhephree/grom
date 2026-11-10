import { githubProvider } from './github.mjs';
import { gitlabProvider } from './gitlab.mjs';
import { bitbucketProvider } from './bitbucket.mjs';
import { forgejoProvider } from './forgejo.mjs';

// Registry is lazy (see providers()) — github.mjs imports base.mjs
// (swallowBranchDeleteError), so an eager map would read the
// half-initialized cycle and throw at import time.
let _providers = null;
function providers() {
  if (!_providers) {
    _providers = {
      github: githubProvider,
      gitlab: gitlabProvider,
      bitbucket: bitbucketProvider,
      forgejo: forgejoProvider,
    };
  }
  return _providers;
}

const hostToScm = {
  'github.com': 'github',
  'gitlab.com': 'gitlab',
  'bitbucket.org': 'bitbucket',
  // forgejo hosts are configured via `hosts` map, not hardcoded
};

function normalizeScm(v) {
  const lower = String(v).toLowerCase();
  if (lower === 'gitea') return 'forgejo';
  return lower;
}

export function getScmForHost(host, config) {
  if (!host) return normalizeScm(config?.defaults?.scm || 'github');
  const h = String(host).toLowerCase();
  if (config?.hosts && typeof config.hosts === 'object') {
    for (const [k, v] of Object.entries(config.hosts)) {
      if (String(k).toLowerCase() === h) {
        const mapped = normalizeScm(v);
        if (['github','gitlab','bitbucket','forgejo'].includes(mapped)) return mapped;
      }
    }
  }
  if (hostToScm[h]) return hostToScm[h];
  if (h) console.warn(`getScmForHost: unknown host "${host}", falling back to "${config?.defaults?.scm || 'github'}"`);
  return normalizeScm(config?.defaults?.scm || 'github');
}

export function getScmForRemote(url, config) {
  if (!url) return config?.defaults?.scm || 'github';
  const trimmed = url.trim();
  // git@host:owner/repo
  if (trimmed.startsWith('git@')) {
    const host = trimmed.slice(4, trimmed.indexOf(':'));
    return getScmForHost(host, config);
  }
  if (trimmed.startsWith('ssh://')) {
    try {
      const u = new URL(trimmed);
      return getScmForHost(u.hostname, config);
    } catch { return config?.defaults?.scm || 'github'; }
  }
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    try {
      const u = new URL(trimmed);
      return getScmForHost(u.hostname, config);
    } catch { return config?.defaults?.scm || 'github'; }
  }
  return config?.defaults?.scm || 'github';
}

export function getScmProvider(name) {
  const key = normalizeScm(name || 'github');
  const p = providers()[key];
  if (!p) throw new Error(`unknown scm provider "${name}" (expected ${Object.keys(providers()).join('|')})`);
  return p;
}

// Shared branch-delete error swallow: 403/404/422 + protected-branch responses
// mean "PR action succeeded, branch untouched" -> {deletedBranch:false, warning}.
// Anything else returns null — the caller rethrows so real failures stay loud.
// Bitbucket keeps its own flow (bb-missing hint + Cloud API fallback) and
// Forgejo is response-code based, so only github/gitlab route through this.
export function swallowBranchDeleteError(e) {
  const msg = ((e.stderr || e.message) || '').toString();
  if (/403|404|422|protected|not found|already gone/i.test(msg)) {
    return { deletedBranch: false, warning: `branch delete skipped: ${msg.slice(0, 200)}` };
  }
  return null;
}

// Transient GitHub failures worth a retry (auto once in ghPrMerge, retryable
// flag in attemptSingleMerge so the dashboard offers "Retry merge"): 504
// Unicorn/Gateway Timeout plus GraphQL's generic internal error, which gh
// surfaces as `GraphQL: Something went wrong while executing your query ...`
// with a tracking id. Pure string test so the merge handler, the CLI paths,
// and the dashboard share one definition.
export function isTransientMergeError(text) {
  return /504|Unicorn|Gateway Timeout|Something went wrong while executing your query/i.test(String(text || ''));
}

// PR lifecycle contract (4-forge parity). Every provider implements:
//   listPRs(repo, opts) -> PR[]  (opts.openOnly skips github's second recent-list call — picker annotation only needs open heads)
//   getPR(repo, num) -> PR (raw view; state normalized by normalizePrState)
//   mergePR(repo, num, strategy, opts) -> {...}
//   closePR(repo, num, { comment?, deleteBranch?, dryRun? }) -> { closed:true, alreadyClosed?, deletedBranch?, warning? }
//   reopenPR(repo, num, { comment?, dryRun? }) -> { reopened:true, alreadyOpen? }
//   reviewPR(repo, num, { event: 'REQUEST_CHANGES'|'APPROVE'|'COMMENT', body, dryRun? }) -> { reviewed:true, reviewDecision? }
//   listComments(repo, num, opts) -> normalized comment[] (read-only timeline; missing -> server returns [])
//   deleteBranch(repo, branch, opts) -> { deletedBranch, warning? } (branch cleanup after a bug/PR close; 403/404/422 + protected-branch swallow to warning, never throw for those)
//   createPR(repo, { head, base, title, body?, draft?, config? }) -> { number, url, title, headRefName, baseRefName, isDraft, warning?, existingUrl?, existingNumber?, _raw? } (ALREADY_EXISTS when the branch already has an open PR; PROVIDER_MISSING when the CLI is absent)
//   listBranches?(repo, opts?) -> Branch[]  // API branch list for no-checkout repos ({name, displayName, lastCommitAt, commitSha, isRemote, source:'api'}; missing dates -> lastCommitAt=0)
// PR normalization: state -> OPEN|CLOSED|MERGED (Bitbucket DECLINED maps to CLOSED,
// original kept in _raw.state for debug). Non-GitHub reviewPR synthesizes
// reviewDecision='CHANGES_REQUESTED' for the UI badge; v1 does not gate merges on it.
// Linked issues: every provider parses closing keywords (Closes/Fixes/Resolves #n)
// from the PR body into PR.linkedIssueIds (string[] without '#'). The effective
// linked bug is detailBugId first, else the first closes id mapped to a bug id
// (github/bitbucket/gitlab -> gh-N, forgejo -> forgejo-N) — see prLinkedBugId.
// Close flows (attemptPrAction, CLI, ship) and the dashboard rail/modal/header
// all resolve through prLinkedBugId so a bare "Closes #123" closes gh-123.
export function normalizePrState(raw) {
  const s = String(raw || 'OPEN').toUpperCase();
  if (s === 'DECLINED') return 'CLOSED';
  if (s === 'MERGED') return 'MERGED';
  if (s === 'CLOSED' || s === 'CLOSE') return 'CLOSED';
  if (s === 'OPEN') return 'OPEN';
  return s;
}

export function listScmProviders() {
  return Object.keys(providers());
}

// Closing-keyword ids from a PR body ("Closes #123", "Fixes #1, Resolves #2").
// Providers expose this as extractLinkedIssueIds; this shared fallback keeps
// ad-hoc callers (server PR view, CLI) consistent without importing a provider.
export function extractLinkedIssueIdsFromBody(body) {
  if (!body) return [];
  return [...String(body).matchAll(/\b(?:closes?|closed|closing|fix(?:es|ed)?|fixing|resolv(?:e|es|ed|ing))\s*:?\s*#(\d+)/gi)].map(m => m[1]);
}

// Raw closes ids on a PR object (providers attach linkedIssueIds at list time;
// getPR views may predate it, so fall back to parsing body/description).
export function prLinkedIssueIds(pr, provider) {
  if (Array.isArray(pr?.linkedIssueIds) && pr.linkedIssueIds.length) return pr.linkedIssueIds.map(String);
  if (Array.isArray(pr?.closesIssues) && pr.closesIssues.length) return pr.closesIssues.map(String);
  const body = pr?.body ?? pr?.description ?? '';
  if (provider && typeof provider.extractLinkedIssueIds === 'function') {
    try { return (provider.extractLinkedIssueIds(body) || []).map(String); } catch { return []; }
  }
  return extractLinkedIssueIdsFromBody(body);
}

// Effective linked bug for close flows: explicit detail/scan/gh bug id first,
// else first closes id mapped to a bug id (forgejo -> forgejo-N, else gh-N).
// GitLab/Bitbucket have no bug-source provider, so their closes map to gh-N
// (the default bugs source) — closeBugAndIssues resolves the source from the
// repo hint anyway.
export function prLinkedBugId(pr, provider) {
  const v = Array.isArray(pr) ? pr[0] : pr;
  if (!v) return null;
  if (v.detailBugId) return v.detailBugId;
  let fromBody = null;
  try {
    const body = v.body ?? v.description ?? '';
    if (provider && typeof provider.extractBugId === 'function') fromBody = provider.extractBugId(body);
  } catch { fromBody = null; }
  if (fromBody) return fromBody;
  const ids = prLinkedIssueIds(v, provider);
  if (!ids.length) return null;
  const scm = String(provider?.name || '').toLowerCase();
  return scm === 'forgejo' ? `forgejo-${ids[0]}` : `gh-${ids[0]}`;
}

// Map closes ids to bug ids without a PR object (ship/clean worktree paths).
export function closesToBugId(ids, scmName) {
  const arr = (Array.isArray(ids) ? ids : []).map(String).filter(Boolean);
  if (!arr.length) return null;
  return String(scmName || '').toLowerCase() === 'forgejo' ? `forgejo-${arr[0]}` : `gh-${arr[0]}`;
}

// Pure opt-in gate shared by CLI greenGate (lib/cmd/gate.mjs) and the
// dashboard merge path (lib/server.mjs attemptSingleMerge). Only blocks when
// the flag is on, the decision is CHANGES_REQUESTED (case-insensitive),
// and force isn't set.
export function reviewGateBlocked(reviewDecision, { blockOnChangesRequested = false, force = false } = {}) {
  return !!blockOnChangesRequested && !force && String(reviewDecision || '').toUpperCase() === 'CHANGES_REQUESTED';
}
