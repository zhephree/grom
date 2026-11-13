import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { detectAutoCloses, buildPrGenPrompt, parsePrGenOutput, getPrGenerateModel, getIssueGenerateModel, runPrGen, runIssueGen, buildIssueGenPrompt } from '../lib/pr-generate.mjs';

describe('detectAutoCloses', () => {
  it('head bug_ id wins', () => {
    assert.equal(detectAutoCloses('fix/bug_abc12345', ''), 'Closes bug_abc12345');
  });

  it('head gh-N maps to Closes #N', () => {
    assert.equal(detectAutoCloses('feat/gh-42', ''), 'Closes #42');
    assert.equal(detectAutoCloses('fix/gh_99', ''), 'Closes #99');
  });

  it('head scan- id returns Closes scan id', () => {
    assert.equal(detectAutoCloses('fix/scan-doc-drift-a1b2', ''), 'Closes scan-doc-drift-a1b2');
  });

  it('log Closes # wins when head has nothing', () => {
    assert.equal(detectAutoCloses('feat/thing', 'fix: thing (Closes #123)'), 'Closes #123');
  });

  it('head beats log', () => {
    assert.equal(detectAutoCloses('fix/bug_deadbeef', 'Closes #7'), 'Closes bug_deadbeef');
  });

  it('log bug_ fallback when no Closes #', () => {
    assert.equal(detectAutoCloses('feat/x', 'refs bug_cafe1234'), 'Closes bug_cafe1234');
  });

  it('head grom-N maps to Closes grom-N', () => {
    assert.equal(detectAutoCloses('fix/grom-21-thing', ''), 'Closes grom-21');
    assert.equal(detectAutoCloses('fix/GROM_22-thing', ''), 'Closes grom-22');
  });

  it('log Closes grom-N wins when head has nothing', () => {
    assert.equal(detectAutoCloses('feat/thing', 'fix: thing (Closes grom-21)'), 'Closes grom-21');
  });

  it('log bare grom-N fallback like bare gh-N', () => {
    assert.equal(detectAutoCloses('feat/x', 'refs grom-21'), 'Closes grom-21');
  });

  it('returns null when nothing found', () => {
    assert.equal(detectAutoCloses('feat/x', 'some commit'), null);
    assert.equal(detectAutoCloses('', ''), null);
  });
});

describe('buildPrGenPrompt', () => {
  it('embeds context and ends with JSON-only instruction', () => {
    const p = buildPrGenPrompt({ repo: 'o/r', head: 'feat-a', base: 'main', log: 'abc feat', stat: 'a.txt | 2 +', diff: 'diff...', snippet: 'follow AGENTS', autoCloses: 'Closes #1', truncated: false });
    assert.match(p, /o\/r/);
    assert.match(p, /feat-a/);
    assert.match(p, /Closes #1/);
    assert.match(p, /Return ONLY JSON/);
    assert.match(p, /Title.*72/);
  });

  it('notes truncation and missing closes', () => {
    const p = buildPrGenPrompt({ repo: 'o/r', head: 'h', base: 'b', log: '', stat: '', diff: '', snippet: '', autoCloses: null, truncated: true });
    assert.match(p, /truncated/i);
    assert.match(p, /do not invent one/);
  });

  it('default sections tell the agent to determine Closes from branch/commits', () => {
    const p = buildPrGenPrompt({ repo: 'o/r', head: 'fix/grom-21-x', base: 'b', log: '', stat: '', diff: '', snippet: '', autoCloses: null, truncated: false });
    assert.match(p, /determine whether this PR closes any bugs/);
    assert.match(p, /never invent bug ids/);
  });
});

describe('parsePrGenOutput', () => {
  it('parses plain JSON', () => {
    const out = parsePrGenOutput(JSON.stringify({ title: 'feat: x', body: 'hello' }));
    assert.equal(out.title, 'feat: x');
    assert.equal(out.body, 'hello');
  });

  it('strips fences and leading prose', () => {
    const raw = 'sure thing\n```json\n{"title":"fix: y","body":"b"}\n```';
    assert.equal(parsePrGenOutput(raw).title, 'fix: y');
  });

  it('falls back to first body line when title missing', () => {
    const out = parsePrGenOutput(JSON.stringify({ body: 'my title here\nrest' }));
    assert.equal(out.title, 'my title here');
  });

  it('throws on empty, non-JSON, and bad title', () => {
    assert.throws(() => parsePrGenOutput(''), /empty/);
    assert.throws(() => parsePrGenOutput('no json here'), /non-JSON/);
    assert.throws(() => parsePrGenOutput(JSON.stringify({ title: '', body: '' })), /unusable title/);
    assert.throws(() => parsePrGenOutput(JSON.stringify({ title: 'x'.repeat(121), body: '' })), /unusable title/);
  });
});

describe('getPrGenerateModel / getIssueGenerateModel', () => {
  it('prefers own key, falls back to autofix', () => {
    const cfg = { defaults: { prGenerateModel: 'p', issueGenerateModel: 'i', autofixModel: 'a' }, repos: { 'o/r': { prGenerateModel: 'rp' } } };
    assert.equal(getPrGenerateModel('o/r', cfg), 'rp');
    assert.equal(getPrGenerateModel('o/other', cfg), 'p');
    assert.equal(getIssueGenerateModel('o/other', cfg), 'i');
    assert.equal(getIssueGenerateModel('o/r', cfg), 'i');
  });
  it('own per-repo key wins over defaults, autofix is last resort', () => {
    const cfg = { defaults: { autofixModel: 'a' }, repos: { 'o/r': { issueGenerateModel: 'ri' } } };
    assert.equal(getIssueGenerateModel('o/r', cfg), 'ri');
    assert.equal(getPrGenerateModel('o/r', cfg), 'a');
    assert.equal(getPrGenerateModel('o/x', { defaults: {} }), null);
  });
  it('skips empty and whitespace', () => {
    const cfg = { defaults: { prGenerateModel: '  ', autofixModel: '' }, repos: {} };
    assert.equal(getPrGenerateModel('o/r', cfg), null);
  });
  it('no cross-fallback between pr and issue keys', () => {
    const cfg = { defaults: { prGenerateModel: 'p' }, repos: {} };
    assert.equal(getIssueGenerateModel('o/r', cfg), null);
  });
});

describe('template-aware prompts', () => {
  it('buildPrGenPrompt embeds template instead of default sections', () => {
    const p = buildPrGenPrompt({ repo: 'o/r', head: 'h', base: 'b', log: '', stat: '', diff: '', snippet: '', autoCloses: null, truncated: false, template: '## My Template\n{{stuff}}' });
    assert.match(p, /My Template/);
    assert.doesNotMatch(p, /Body sections: Summary/);
  });
  it('buildIssueGenPrompt embeds template instead of default sections', () => {
    const p = buildIssueGenPrompt({ repo: 'o/r', title: 't', snippet: '', template: '## Bug Report' });
    assert.match(p, /Bug Report/);
    assert.doesNotMatch(p, /Body sections: Description/);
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

  it('skips cleanup for non-opencode agents', async () => {
    let deleteCalled = false;
    const res = await runPrGen(
      { repo: 'o/r', head: 'h', base: 'b', repoPath: '', config: { defaults: { agent: 'claude' }, repos: {} } },
      {
        spawnFn: async () => JSON.stringify({ title: 't', body: '' }),
        deleteSessionFn: async () => { deleteCalled = true; return { ok: true }; },
        collectFn: async () => ({ log: '', stat: '', diff: '', truncated: false, snippet: '', autoCloses: null, collectMs: 0 }),
      },
    );
    assert.equal(res.title, 't');
    assert.equal(deleteCalled, false);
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
