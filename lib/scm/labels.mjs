import { execFileLogged as execFileAsync } from '../exec.mjs';

// Create missing repo labels before applying them. Best-effort by design: an
// existing label, a read-only token, or a provider that auto-creates labels
// (gitlab) must never fail the caller. Shared by scan promotion and the SCM
// addPrLabels write seam.
export async function ensureLabels(providerName, repo, labels, opts = {}) {
  if (!labels?.length) return;
  if (providerName === 'github') {
    const execFn = opts.execFn || ((args) => execFileAsync('gh', args, { timeout: 5000 }));
    for (const name of labels) {
      try {
        await execFn(['label', 'create', name, '--repo', repo, '--description', `grom ${name}`, '--color', '111111']);
      } catch (e) {
        const msg = `${e?.stderr ? String(e.stderr) : ''} ${e?.message || ''}`;
        if (/already exists/i.test(msg)) continue;
      }
    }
    return;
  }
  if (providerName === 'forgejo') {
    const { resolveForgejoBase, authHeaders } = await import('../forgejo-base.mjs');
    const base = await resolveForgejoBase(repo, opts);
    const fetchFn = opts.fetchFn || fetch;
    for (const name of labels) {
      try {
        await fetchFn(`${base.replace(/\/$/, '')}/api/v1/repos/${repo}/labels`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders(opts.token) },
          body: JSON.stringify({ name, color: '#111111' }),
        });
      } catch {}
    }
  }
  // gitlab auto-creates labels on first use; grom's store keeps any string.
}
