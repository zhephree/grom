import { detailProvider } from './detail.mjs';
import { githubProvider } from './github.mjs';

const providers = {
  detail: detailProvider,
  github: githubProvider,
};

export function getBugSource(name) {
  const key = String(name || 'github').toLowerCase();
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
  const sourceName = perRepo?.bugs || defaults.bugs || 'github';
  const provider = getBugSource(sourceName);
  // attach per-repo opts for listBugs
  const opts = {};
  if (perRepo?.priorityLabels) opts.priorityLabels = perRepo.priorityLabels;
  if (perRepo?.issueLabelFilter) opts.labelFilter = perRepo.issueLabelFilter;
  return { provider, sourceName, opts };
}
