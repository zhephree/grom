import { githubProvider } from './github.mjs';
import { gitlabProvider } from './gitlab.mjs';
import { bitbucketProvider } from './bitbucket.mjs';

const providers = {
  github: githubProvider,
  gitlab: gitlabProvider,
  bitbucket: bitbucketProvider,
};

const hostToScm = {
  'github.com': 'github',
  'gitlab.com': 'gitlab',
  'bitbucket.org': 'bitbucket',
};

export function getScmForHost(host) {
  if (!host) return 'github';
  const h = String(host).toLowerCase();
  return hostToScm[h] || 'github';
}

export function getScmForRemote(url) {
  if (!url) return 'github';
  const trimmed = url.trim();
  // git@host:owner/repo
  if (trimmed.startsWith('git@')) {
    const host = trimmed.slice(4, trimmed.indexOf(':'));
    return getScmForHost(host);
  }
  if (trimmed.startsWith('ssh://')) {
    try {
      const u = new URL(trimmed);
      return getScmForHost(u.hostname);
    } catch { return 'github'; }
  }
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    try {
      const u = new URL(trimmed);
      return getScmForHost(u.hostname);
    } catch { return 'github'; }
  }
  return 'github';
}

export function getScmProvider(name) {
  const key = String(name || 'github').toLowerCase();
  const p = providers[key];
  if (!p) throw new Error(`unknown scm provider "${name}" (expected ${Object.keys(providers).join('|')}) — gitlab/bitbucket landing in next slice`);
  return p;
}

export function listScmProviders() {
  return Object.keys(providers);
}

// For testing / future registration (not yet used by config, but keeps seam open)
export function registerScmProvider(name, provider) {
  providers[name] = provider;
}
