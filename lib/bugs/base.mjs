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
