// Detail registry failures shouldn't look like a configuration error: classify
// transient API outages and reuse the last known overview while Detail is
// unreachable, instead of flipping the cache to hybrid discovery.
export function classifyDetailFailure(err) {
  const msg = String(err?.stderr || err?.message || err || '');
  if (err?.code === 'ENOENT' || err?.code === 'PROVIDER_MISSING' || /detail CLI not found|spawn detail ENOENT/i.test(msg)) {
    return { kind: 'missing-cli', summary: 'Detail CLI not installed' };
  }
  const status = msg.match(/error code:\s*(\d{3})\b/i);
  if (status) {
    const code = Number(status[1]);
    if (code === 526) return { kind: 'api', summary: 'Detail API TLS certificate error (Cloudflare 526)' };
    if (code >= 500) return { kind: 'api', summary: `Detail API error (${code})` };
  }
  if (/invalid response payload|api error:/i.test(msg)) return { kind: 'api', summary: 'Detail API returned an invalid response' };
  if (err?.timedOut === true || err?.killed === true || /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|timed out|socket hang up|fetch failed/i.test(msg)) {
    return { kind: 'api', summary: 'Detail API unreachable' };
  }
  const line = msg.split('\n').map((s) => s.trim()).filter(Boolean).pop() || 'Detail request failed';
  return { kind: 'error', summary: line.replace(/^Error:\s*/i, '').slice(0, 160) };
}

export function cachedFallbackOverview(cached) {
  if (!cached || !Array.isArray(cached.repos) || !cached.repos.length) return null;
  return cached;
}
