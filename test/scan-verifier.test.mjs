import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildJevQuestionsAndState, verifyCandidates } from '../lib/scan/verifier.mjs';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-verifier-'));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(repo, 'src/mod.js'),
    ['export function live() { return 1; }', 'export function dead() { return 2; }', 'export function alsoDead() { return 3; }'].join('\n'),
  );
  // sits one level above repoPath — must never be readable through a candidate file
  fs.writeFileSync(path.join(root, 'secret.txt'), 'OUTSIDE_MARKER_SHOULD_NOT_LEAK');
  return { root, repo };
}

const candidate = (over = {}) => ({
  file: 'src/mod.js',
  line: 2,
  summary: "Unused export 'dead' in src/mod.js",
  evidence: 'src/mod.js:2 export dead — no refs',
  ...over,
});

describe('buildJevQuestionsAndState', () => {
  it('puts real source in state instead of restating the claim', () => {
    const { repo } = fixture();
    const { state, questions } = buildJevQuestionsAndState([candidate()], { repoPath: repo, category: 'dead-code' });
    const records = JSON.parse(state);
    assert.equal(records.length, 1);
    // the old shape only carried {file, evidence}, i.e. the claim twice
    assert.match(records[0].source, /export function dead\(\)/);
    assert.equal(records[0].file, 'src/mod.js');
    assert.equal(records[0].line, 2);
    assert.equal(typeof questions.c0.instructions, 'string');
  });

  it('adds true/false criteria for known categories', () => {
    const { repo } = fixture();
    const { questions } = buildJevQuestionsAndState([candidate()], { repoPath: repo, category: 'dead-code' });
    assert.ok(questions.c0.criteria, 'criteria missing');
    assert.ok(questions.c0.criteria.true.length > 0);
    assert.ok(questions.c0.criteria.false.length > 0);
    assert.match(questions.c0.instructions, /safe to delete/);
  });

  it('uses doc-drift wording and criteria for that category', () => {
    const { repo } = fixture();
    const { questions } = buildJevQuestionsAndState([candidate({ summary: 'README documents a function that moved' })], {
      repoPath: repo,
      category: 'doc-drift',
    });
    assert.ok(questions.c0.criteria, 'criteria missing');
    assert.match(questions.c0.instructions, /documentation/);
  });

  it('omits criteria for an unknown category rather than guessing', () => {
    const { repo } = fixture();
    const { questions } = buildJevQuestionsAndState([candidate()], { repoPath: repo, category: 'something-new' });
    assert.equal(questions.c0.criteria, undefined);
  });

  it('keys questions c0..cN across the batch', () => {
    const { repo } = fixture();
    const { questions, state } = buildJevQuestionsAndState([candidate(), candidate({ line: 3 }), candidate({ line: 1 })], {
      repoPath: repo,
      category: 'dead-code',
    });
    assert.deepEqual(Object.keys(questions), ['c0', 'c1', 'c2']);
    assert.equal(JSON.parse(state).length, 3);
  });

  it('keeps state valid JSON and inside budget across a full batch', () => {
    const { repo } = fixture();
    const long = 'x'.repeat(4000);
    const batch = Array.from({ length: 5 }, (_, i) => candidate({ line: i + 1, evidence: `${long} ev${i}` }));
    const { state } = buildJevQuestionsAndState(batch, { repoPath: repo, category: 'dead-code' });
    // JSON.parse throws if the payload was ever cut mid-record
    const records = JSON.parse(state);
    assert.equal(records.length, 5);
    assert.ok(state.length <= 6000, `state ${state.length} exceeds 6000 budget`);
    assert.deepEqual(
      records.map(r => r.id),
      ['c0', 'c1', 'c2', 'c3', 'c4'],
    );
  });

  it('refuses to read outside repoPath', () => {
    const { repo } = fixture();
    const { state } = buildJevQuestionsAndState([candidate({ file: '../secret.txt' })], { repoPath: repo, category: 'dead-code' });
    assert.ok(!state.includes('OUTSIDE_MARKER_SHOULD_NOT_LEAK'), 'traversal read succeeded');
    // still answered from evidence rather than producing an empty record
    assert.equal(JSON.parse(state)[0].source, 'src/mod.js:2 export dead — no refs');
  });

  it('falls back to evidence when repoPath is absent', () => {
    const { state } = buildJevQuestionsAndState([candidate()], { category: 'dead-code' });
    assert.equal(JSON.parse(state)[0].source, 'src/mod.js:2 export dead — no refs');
  });

  it('falls back to evidence when the file is missing on disk', () => {
    const { repo } = fixture();
    const { state } = buildJevQuestionsAndState([candidate({ file: 'nope/missing.js', evidence: 'MISSING_EV' })], {
      repoPath: repo,
      category: 'dead-code',
    });
    assert.equal(JSON.parse(state)[0].source, 'MISSING_EV');
  });
});

describe('verifyCandidates apple-fm', () => {
  it('uses the local helper and falls back to scan.model on failure', async () => {
    const batch = [candidate({ category: 'dead-code' })];
    let prompt = '';
    const ok = await verifyCandidates(batch, { model: 'apple-fm' }, null, {
      repo: 'o/r', category: 'dead-code',
      runAppleFm: async (p) => { prompt = p; return JSON.stringify({ results: [{ id: 'c0', isReal: true, confidence: 'high' }] }); },
    });
    assert.equal(ok.yes.length, 1); assert.equal(ok.stats.appleCalls, 1); assert.match(prompt, /verifying scan findings/);
    const fb = await verifyCandidates(batch, { model: 'apple-fm' }, { model: 'haiku', agent: 'opencode' }, {
      repo: 'o/r', category: 'dead-code', deleteSessionFn: async () => ({ ok: true }),
      runAppleFm: async () => { const e = new Error('unavailable'); e.code = 'APPLE_FM_UNAVAILABLE'; throw e; },
      spawnFn: async () => JSON.stringify({ results: [{ id: 'c0', isReal: false, confidence: 'high' }] }),
    });
    assert.equal(fb.no.length, 1); assert.equal(fb.fallbackUsed, true);
  });
});
