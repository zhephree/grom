import { execFileLogged as execFileAsync } from '../exec.mjs';

export const MERGE_BASE_TIMEOUT_MS = 20000;

// Resolve merge-base from origin/<ref> first; only fall back to bare refs when
// the remote-tracking ref is missing, not when a slow git was killed by timeout.
export async function mergeBaseWithFallback(repoPath, base, head) {
  try {
    const r = await execFileAsync('git', ['-C', repoPath, 'merge-base', `origin/${base}`, `origin/${head}`], { timeout: MERGE_BASE_TIMEOUT_MS });
    return r.stdout.trim();
  } catch (e) {
    if (e?.killed || e?.signal === 'SIGTERM') throw e;
    const r = await execFileAsync('git', ['-C', repoPath, 'merge-base', base, head], { timeout: MERGE_BASE_TIMEOUT_MS });
    return r.stdout.trim();
  }
}
