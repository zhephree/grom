import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkTransitions, parseTimeout, getWatchDir, getWatchJobPath, pollOnce } from '../lib/watch.mjs';
import { deriveCi } from '../lib/github.mjs';
import path from 'node:path';
import os from 'node:os';

describe('checkTransitions', () => {
  it('fires on transitions to pass/fail, silent otherwise', () => {
    assert.equal(checkTransitions('pending', 'pass'), true);
    assert.equal(checkTransitions('fail', 'pass'), true);
    assert.equal(checkTransitions('pass', 'pass'), false);
    assert.equal(checkTransitions(null, 'pass'), false);
    assert.equal(checkTransitions(undefined, 'fail'), false);
  });
});

describe('parseTimeout', () => {
  it('parses units and defaults on empty', () => {
    assert.equal(parseTimeout('30m'), 30*60*1000);
    assert.equal(parseTimeout('1h'), 60*60*1000);
    assert.equal(parseTimeout('10s'), 10*1000);
    assert.equal(parseTimeout(null), 60*60*1000);
    assert.equal(parseTimeout('60m'), 60*60*1000);
  });
});

describe('watch dir encoding', () => {
  it('owner__repo__pr encoding avoids collisions', () => {
    const dir1 = getWatchDir('zhephree/wait-what', '42');
    const dir2 = getWatchDir('zhephree/wait-what-clone', '42');
    assert.notEqual(dir1, dir2);
    assert.ok(dir1.endsWith('zhephree__wait-what__42'));
    assert.notEqual(getWatchDir('alice/repo', '1'), getWatchDir('bob/repo', '1'));
  });
});

describe('deriveCi export parity', () => {
  it('handles all states plus blank-conclusion running checks (GH #164)', () => {
    // server copy previously missed ACTION_REQUIRED; exported version includes it
    assert.equal(deriveCi([{state:'PENDING'}]), 'pending');
    assert.equal(deriveCi([{conclusion:'ACTION_REQUIRED'}]), 'pending');
    assert.equal(deriveCi([{ conclusion: '', status: 'IN_PROGRESS', name: 'ci' }]), 'pending');
    assert.equal(deriveCi([{ conclusion: '', status: 'QUEUED', name: 'ci' }]), 'pending');
    assert.equal(deriveCi([{conclusion:'SUCCESS'}, {conclusion:'SKIPPED'}]), 'pass');
    assert.equal(deriveCi([{conclusion:'FAILURE'}]), 'fail');
    assert.equal(deriveCi([{conclusion:'TIMED_OUT'}]), 'fail');
    assert.equal(deriveCi([{conclusion:'CANCELLED'}]), 'fail');
    assert.equal(deriveCi([{conclusion:'SUCCESS'}, {conclusion:'TIMED_OUT'}]), 'fail');
    assert.equal(deriveCi([]), 'unknown');
    assert.equal(deriveCi(null), 'unknown');
  });
});

describe('watch exit paths notify', () => {
  it('timeout and gh-failure paths await notifySync before exit', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync(new URL('../lib/watch.mjs', import.meta.url), 'utf8');
    assert.ok(src.includes('notifySync'), 'watch.mjs should use notifySync');
    // timeout path: writeJob reason timeout -> await notifySync -> exit
    const timeoutIdx = src.indexOf("reason: 'timeout'");
    assert.ok(timeoutIdx !== -1);
    const timeoutSlice = src.slice(timeoutIdx, timeoutIdx + 500);
    assert.ok(timeoutSlice.includes('await notifySync'), 'timeout path must await notifySync');
    // gh-failures path: same
    const ghIdx = src.indexOf("reason: 'gh-failures'");
    assert.ok(ghIdx !== -1);
    const ghSlice = src.slice(ghIdx, ghIdx + 500);
    assert.ok(ghSlice.includes('await notifySync'), 'gh-failures path must await notifySync');
  });
});

describe('pollOnce provider seam', () => {
  it('reads state/ci from the provider view, not gh directly', async () => {
    const p = { getPR: async () => ({ state: 'opened', statusCheckRollup: [{ conclusion: 'SUCCESS' }] }), deriveCi: () => 'pass' };
    const r = await pollOnce('o/r', 5, { provider: p });
    assert.deepEqual([r.state, r.ci], ['OPEN', 'pass']);
  });
});
