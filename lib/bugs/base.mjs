import { detailProvider } from './detail.mjs';
import { githubProvider } from './github.mjs';
import { forgejoProvider } from './forgejo.mjs';

const providers = {
  detail: detailProvider,
  github: githubProvider,
  forgejo: forgejoProvider,
};

function normalizeBugs(v) {
  const lower = String(v).toLowerCase();
  if (lower === 'gitea') return 'forgejo';
  return lower;
}

export function getBugSource(name) {
  const key = normalizeBugs(name || 'github');
  const p = providers[key];
  if (!p) throw new Error(`unknown bug source "${name}" (expected ${Object.keys(providers).join('|')})`);
  return p;
}

export function listBugSources() {
  return Object.keys(providers);
}

export function registerBugSource(name, provider) {
  providers[name] = provider;
}

// Helper to get provider with per-repo config (priorityLabels etc)
export function getBugSourceForRepo(repo, config) {
  const perRepo = config?.repos?.[repo];
  const defaults = config?.defaults || {};
  const sourceName = normalizeBugs(perRepo?.bugs || defaults.bugs || 'github');
  const provider = getBugSource(sourceName);
  // attach per-repo opts for listBugs
  const opts = {};
  if (perRepo?.priorityLabels) opts.priorityLabels = perRepo.priorityLabels;
  if (perRepo?.issueLabelFilter) opts.labelFilter = perRepo.issueLabelFilter;
  return { provider, sourceName, opts };
}

export function inferSourceFromBugId(bugId, fallback) {
  if (String(bugId).startsWith('gh-')) return 'github';
  if (String(bugId).startsWith('forgejo-')) return 'forgejo';
  if (String(bugId).startsWith('scan-')) return 'scan';
  if (String(bugId).startsWith('bug_')) return 'detail';
  return fallback;
}

// Read-only conversation dispatch for GET /api/bugs/:id/comments.
// Scan findings have no conversation — callers return [] + scan note.
export async function listBugComments({ repo, bugId, config }) {
  const bId = String(bugId);
  if (bId.startsWith('scan-')) return { source: 'scan', comments: [] };
  let sourceName = null;
  let provider = null;
  if (repo) {
    try {
      const r = getBugSourceForRepo(repo, config);
      sourceName = r.sourceName;
      provider = r.provider;
    } catch {}
  }
  if (!provider) {
    sourceName = inferSourceFromBugId(bId, config?.defaults?.bugs || 'github');
    try { provider = getBugSource(sourceName); } catch {}
  }
  if (!provider || typeof provider.listComments !== 'function') {
    return { source: sourceName || 'unknown', comments: [] };
  }
  // detail provider's listComments takes (bugId); github/forgejo take (repo, bugId)
  const comments = sourceName === 'detail'
    ? await provider.listComments(bId, { config })
    : await provider.listComments(repo, bId, { config });
  return { source: sourceName, comments: Array.isArray(comments) ? comments : [] };
}
