import { describe, it } from 'node:test'; import assert from 'node:assert/strict';
import { classifyDetailFailure, cachedFallbackOverview } from '../lib/detail-fallback.mjs';
describe('detail fallback', () => {
  it('classifies API outages and reuses any non-empty cached overview', () => {
    const cf = classifyDetailFailure(new Error('Failed: API error: Invalid Response Payload (b"error code: 526\\n")'));
    assert.deepEqual(cf, { kind: 'api', summary: 'Detail API TLS certificate error (Cloudflare 526)' });
    assert.equal(classifyDetailFailure(Object.assign(new Error('spawn detail ENOENT'), { code: 'ENOENT' })).kind, 'missing-cli');
    assert.equal(classifyDetailFailure(new Error('fetch failed')).kind, 'api');
    assert.equal(cachedFallbackOverview({ repos: [{ repo: 'o/r' }], baseline: { detailMode: false } }).repos.length, 1);
    assert.equal(cachedFallbackOverview({ repos: [], baseline: { detailMode: true } }), null);
  });
});
