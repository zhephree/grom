import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { initRepo, cleanup } from './helpers/repo.mjs';
import { parseApproverVerdict, runApprover, approverReviewAuth } from '../lib/approver.mjs';
describe('approver agent', () => {
  it('parses verdict JSON and respects shadow/enforce without mixing sessions', async () => {
    const parsed = parseApproverVerdict('```json\n{"verdict":"approve","summary":"looks good","findings":[]}\n```'); assert.equal(parsed.verdict, 'approve'); assert.throws(() => parseApproverVerdict('nope'));
    assert.equal(approverReviewAuth('github', { GROM_APPROVER_TOKEN: 't' }).env.GH_TOKEN, 't'); assert.equal(approverReviewAuth('forgejo', { GROM_APPROVER_TOKEN: 't' }).token, 't'); assert.equal(approverReviewAuth('github', {}), null);
    const { tmpDir, repoPath } = initRepo({ branches: ['main', 'feat'] }); const prevCache = process.env.XDG_CACHE_HOME; process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
    const prevTok = process.env.GROM_APPROVER_TOKEN; process.env.GROM_APPROVER_TOKEN = 'tok'; try {
      const policyPath = path.join(repoPath, '.grom/approvals.json'); fs.mkdirSync(path.dirname(policyPath), { recursive: true });
      const writePolicy = (mode) => {
        fs.writeFileSync(policyPath, JSON.stringify({ mode, minSeats: 1, rules: [{ name: 'all', paths: ['**'], action: 'approve', seats: 2 }] }));
        execFileSync('git', ['-C', repoPath, 'add', '.']); execFileSync('git', ['-C', repoPath, 'commit', '-qm', mode]); execFileSync('git', ['-C', repoPath, 'push', '--quiet', 'origin', 'main']);
      };
      let writes = 0; let spawned = 0; let seenSessionArgs = null; let seenReview = null;
      const provider = { name: 'github', getPR: async () => ({ state: 'OPEN', author: { login: 'amy' }, headRefName: 'feat', baseRefName: 'main', updatedAt: 't1' }), listChangedFiles: async () => [{ path: 'docs/a.md' }], listReviews: async () => [], diffPR: async () => 'diff', reviewPR: async (r, p, o) => { writes++; seenReview = o; return { reviewed: true }; } };
      const deps = { spawnFn: async (inv) => { spawned++; seenSessionArgs = inv; return '{"verdict":"approve","summary":"lgtm","findings":[]}'; }, deleteSessionFn: async () => ({ ok: true }) };
      const baseOpts = { repo: 'o/r', pr: 1, provider, config: { repos: {} }, repoPath, deps };
      writePolicy('shadow');
      const shadow = await runApprover(baseOpts);
      assert.equal(shadow.shadow, true); assert.equal(spawned, 1); assert.equal(writes, 0); assert.equal(shadow.verdict.verdict, 'approve');
      writePolicy('enforce');
      const enforced = await runApprover(baseOpts);
      assert.equal(enforced.approved, true); assert.equal(writes, 1); assert.equal(seenReview.env.GH_TOKEN, 'tok'); assert.ok(seenSessionArgs?.args?.some((a) => String(a).includes('--title')));
      const applePrompts = [];
      const apple = await runApprover({ ...baseOpts, config: { repos: {}, defaults: { approverModel: 'apple-fm' } }, deps: { ...deps, runAppleFm: async (p) => { applePrompts.push(p); return '{"verdict":"comment","summary":"ok","findings":[]}'; } } });
      assert.equal(apple.verdict.verdict, 'comment'); assert.equal(applePrompts.length, 1); assert.equal(spawned, 2); assert.match(applePrompts[0], /independent code reviewer/);
    } finally {
      if (prevCache === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = prevCache;
      if (prevTok === undefined) delete process.env.GROM_APPROVER_TOKEN; else process.env.GROM_APPROVER_TOKEN = prevTok;
      cleanup(tmpDir);
    }
  });
});
