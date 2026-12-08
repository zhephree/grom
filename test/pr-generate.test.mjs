import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { detectAutoCloses, buildPrGenPrompt, parsePrGenOutput, getPrGenerateModel, getIssueGenerateModel, runPrGen, runIssueGen, buildIssueGenPrompt } from '../lib/pr-generate.mjs';

describe('detectAutoCloses', () => {
	it('head wins, log fills gaps, null when empty', () => {
		assert.equal(detectAutoCloses('fix/bug_abc12345', ''), 'Closes bug_abc12345');
		assert.equal(detectAutoCloses('feat/gh-42', ''), 'Closes #42');
		assert.equal(detectAutoCloses('fix/scan-doc-drift-a1b2', ''), 'Closes scan-doc-drift-a1b2');
		assert.equal(detectAutoCloses('fix/grom-21-thing', ''), 'Closes grom-21');
		assert.equal(detectAutoCloses('fix/bug_deadbeef', 'Closes #7'), 'Closes bug_deadbeef');
		assert.equal(detectAutoCloses('feat/thing', 'fix: thing (Closes #123)'), 'Closes #123');
		assert.equal(detectAutoCloses('feat/x', 'refs bug_cafe1234'), 'Closes bug_cafe1234');
		assert.equal(detectAutoCloses('feat/x', 'refs grom-21'), 'Closes grom-21');
		assert.equal(detectAutoCloses('feat/x', 'some commit'), null);
	});
});

describe('buildPrGenPrompt', () => {
  it('embeds context, truncation, closes and JSON-only instruction', () => {
    const p = buildPrGenPrompt({ repo: 'o/r', head: 'feat-a', base: 'main', log: 'abc feat', stat: 'a.txt | 2 +', diff: 'diff...', snippet: 'follow AGENTS', autoCloses: 'Closes #1', truncated: false });
    assert.match(p, /o\/r/);
    assert.match(p, /Closes #1/);
    assert.match(p, /Return ONLY JSON/);
    const t = buildPrGenPrompt({ repo: 'o/r', head: 'fix/grom-21-x', base: 'b', log: '', stat: '', diff: '', snippet: '', autoCloses: null, truncated: true });
    assert.match(t, /truncated/i);
    assert.match(t, /determine whether this PR closes any bugs/);
    assert.match(t, /never invent bug ids/);
  });
});

describe('parsePrGenOutput', () => {
  it('parses plain, fenced and title-less JSON, throws on garbage', () => {
    assert.equal(parsePrGenOutput(JSON.stringify({ title: 'feat: x', body: 'hello' })).title, 'feat: x');
    assert.equal(parsePrGenOutput('sure thing\n```json\n{"title":"fix: y","body":"b"}\n```').title, 'fix: y');
    assert.equal(parsePrGenOutput(JSON.stringify({ body: 'my title here\nrest' })).title, 'my title here');
    assert.throws(() => parsePrGenOutput(''), /empty/);
    assert.throws(() => parsePrGenOutput('no json here'), /non-JSON/);
    assert.throws(() => parsePrGenOutput(JSON.stringify({ title: '', body: '' })), /unusable title/);
  });
});

describe('getPrGenerateModel / getIssueGenerateModel', () => {
  it('per-repo wins, then own key, then autofix, never cross or blank', () => {
    const cfg = { defaults: { prGenerateModel: 'p', issueGenerateModel: 'i', autofixModel: 'a' }, repos: { 'o/r': { prGenerateModel: 'rp' } } };
    assert.equal(getPrGenerateModel('o/r', cfg), 'rp');
    assert.equal(getPrGenerateModel('o/other', cfg), 'p');
    assert.equal(getPrGenerateModel('o/x', { defaults: {} }), null);
    assert.equal(getPrGenerateModel('o/r', { defaults: { prGenerateModel: '  ', autofixModel: '' }, repos: {} }), null);
    const cfg2 = { defaults: { autofixModel: 'a' }, repos: { 'o/r': { issueGenerateModel: 'ri' } } };
    assert.equal(getIssueGenerateModel('o/r', cfg2), 'ri');
    assert.equal(getPrGenerateModel('o/r', cfg2), 'a');
    assert.equal(getIssueGenerateModel('o/r', { defaults: { prGenerateModel: 'p' }, repos: {} }), null);
  });
});

describe('template-aware prompts', () => {
  it('both builders embed templates instead of default sections', () => {
    const p = buildPrGenPrompt({ repo: 'o/r', head: 'h', base: 'b', log: '', stat: '', diff: '', snippet: '', autoCloses: null, truncated: false, template: '## My Template\n{{stuff}}' });
    assert.match(p, /My Template/);
    assert.doesNotMatch(p, /Body sections: Summary/);
    const i = buildIssueGenPrompt({ repo: 'o/r', title: 't', snippet: '', template: '## Bug Report' });
    assert.match(i, /Bug Report/);
    assert.doesNotMatch(i, /Body sections: Description/);
  });
});

describe('runPrGen orchestration', () => {
  const cfg = { defaults: { agent: 'opencode' }, repos: {} };

  it('builds prompt from context and parses agent JSON', async () => {
    let seenInv = null;
    const res = await runPrGen(
      { repo: 'o/r', head: 'feat-a', base: 'main', repoPath: '', config: cfg },
      {
        spawnFn: async (inv) => { seenInv = inv; return JSON.stringify({ title: 'feat: a', body: 'b' }); },
        deleteSessionFn: async () => ({ ok: true }),
        collectFn: async () => ({ log: 'abc', stat: 's', diff: 'd', truncated: false, snippet: '', autoCloses: 'Closes #1', collectMs: 5 }),
      },
    );
    assert.equal(res.title, 'feat: a');
    assert.equal(res.autoCloses, 'Closes #1');
    assert.ok(seenInv.args.join(' ').includes('--session'), 'ephemeral session flag present');
    assert.equal(typeof res.timings.totalMs, 'number');
  });

  it('deletes the session even when spawn fails', async () => {
    let deleted = null;
    await assert.rejects(() => runPrGen(
      { repo: 'o/r', head: 'h', base: 'b', repoPath: '', config: cfg },
      {
        spawnFn: async () => { throw new Error('boom'); },
        deleteSessionFn: async (id) => { deleted = id; return { ok: true }; },
        collectFn: async () => ({ log: '', stat: '', diff: '', truncated: false, snippet: '', autoCloses: null, collectMs: 0 }),
      },
    ), /boom/);
    assert.match(deleted, /^ses_[0-9a-f]{24}$/);
  });

  it('skips cleanup for agents without a set-id flag', async () => {
    let deleteCalled = false;
    const res = await runPrGen(
      { repo: 'o/r', head: 'h', base: 'b', repoPath: '', config: { defaults: { agent: 'aider' }, repos: {} } },
      {
        spawnFn: async () => JSON.stringify({ title: 't', body: '' }),
        deleteSessionFn: async () => { deleteCalled = true; return { ok: true }; },
        collectFn: async () => ({ log: '', stat: '', diff: '', truncated: false, snippet: '', autoCloses: null, collectMs: 0 }),
      },
    );
    assert.equal(res.title, 't');
    assert.equal(deleteCalled, false);
  });

  it('claude runs get a session id and cleanup', async () => {
    let deleted = null;
    const res = await runPrGen(
      { repo: 'o/r', head: 'h', base: 'b', repoPath: '', config: { defaults: { agent: 'claude' }, repos: {} } },
      {
        spawnFn: async () => JSON.stringify({ title: 't', body: '' }),
        deleteSessionFn: async (id) => { deleted = id; return { ok: true }; },
        collectFn: async () => ({ log: '', stat: '', diff: '', truncated: false, snippet: '', autoCloses: null, collectMs: 0 }),
      },
    );
    assert.equal(res.title, 't');
    assert.match(deleted, /^[0-9a-f-]{36}$/);
  });

  it('maps spawn timeout code through', async () => {
    const err = await runPrGen(
      { repo: 'o/r', head: 'h', base: 'b', repoPath: '', config: cfg },
      {
        spawnFn: async () => { const e = new Error('agent timeout (100ms)'); e.code = 'PR_GEN_TIMEOUT'; throw e; },
        deleteSessionFn: async () => ({ ok: true }),
        collectFn: async () => ({ log: '', stat: '', diff: '', truncated: false, snippet: '', autoCloses: null, collectMs: 0 }),
      },
    ).then(() => null, (e) => e);
    assert.equal(err.code, 'PR_GEN_TIMEOUT');
  });
});
