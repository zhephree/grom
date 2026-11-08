import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkTransitions, parseTimeout, getWatchDir, getWatchJobPath } from '../lib/watch.mjs';
import { deriveCi } from '../lib/github.mjs';
import path from 'node:path';
import os from 'node:os';

describe('checkTransitions', () => {
  it('pending→pass fires', () => {
    assert.equal(checkTransitions('pending', 'pass'), true);
  });
  it('pass→pass does not fire', () => {
    assert.equal(checkTransitions('pass', 'pass'), false);
  });
  it('restart with persisted prCi does not re-fire when same ci', () => {
    // simulate restart: prev is persisted 'pass', next poll is 'pass'
    assert.equal(checkTransitions('pass', 'pass'), false);
  });
  it('null prev does not fire (first observation)', () => {
    assert.equal(checkTransitions(null, 'pass'), false);
    assert.equal(checkTransitions(undefined, 'fail'), false);
  });
  it('fail→pass fires', () => {
    assert.equal(checkTransitions('fail', 'pass'), true);
  });
});

describe('parseTimeout', () => {
  it('parses 30m', () => assert.equal(parseTimeout('30m'), 30*60*1000));
  it('parses 60m default', () => assert.equal(parseTimeout('60m'), 60*60*1000));
  it('parses 1h', () => assert.equal(parseTimeout('1h'), 60*60*1000));
  it('parses 10s', () => assert.equal(parseTimeout('10s'), 10*1000));
  it('defaults on empty', () => assert.equal(parseTimeout(null), 60*60*1000));
});

describe('watch dir encoding', () => {
  it('three-part encoding owner__repo__pr avoids collisions', () => {
    const dir1 = getWatchDir('zhephree/wait-what', '42');
    const dir2 = getWatchDir('zhephree/wait-what-clone', '42');
    assert.notEqual(dir1, dir2);
    assert.ok(dir1.endsWith('zhephree__wait-what__42'));
    assert.ok(dir2.endsWith('zhephree__wait-what-clone__42'));
  });
  it('different owner same repo number does not collide', () => {
    const a = getWatchDir('alice/repo', '1');
    const b = getWatchDir('bob/repo', '1');
    assert.notEqual(a, b);
  });
});

describe('deriveCi export parity', () => {
  it('matches expected for server copy fixtures', () => {
    // server copy previously missed ACTION_REQUIRED; exported version includes it
    // ensure exported version handles all states
    assert.equal(deriveCi([{state:'PENDING'}]), 'pending');
    assert.equal(deriveCi([{conclusion:'ACTION_REQUIRED'}]), 'pending');
    assert.equal(deriveCi([{conclusion:'SUCCESS'}, {conclusion:'SKIPPED'}]), 'pass');
    assert.equal(deriveCi([{conclusion:'FAILURE'}]), 'fail');
    assert.equal(deriveCi([{conclusion:'TIMED_OUT'}]), 'fail');
    assert.equal(deriveCi([{conclusion:'STARTUP_FAILURE'}]), 'fail');
    assert.equal(deriveCi([{conclusion:'STALE'}]), 'fail');
    assert.equal(deriveCi([{conclusion:'CANCELLED'}]), 'fail');
    assert.equal(deriveCi([{conclusion:'SUCCESS'}, {conclusion:'TIMED_OUT'}]), 'fail');
    assert.equal(deriveCi([]), 'unknown');
    assert.equal(deriveCi(null), 'unknown');
  });
});

describe('cmdWatch already-running guard', () => {
  it('refuses to spawn when a live watcher exists and keeps job.json', async () => {
    const fs = await import('node:fs');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-watch-'));
    const prevCache = process.env.XDG_CACHE_HOME;
    process.env.XDG_CACHE_HOME = tmp;
    try {
      const { cmdWatch } = await import('../lib/cmd/watch.mjs');
      const dir = path.join(tmp, 'devflow/watch', 'acme__repo__7');
      fs.mkdirSync(dir, { recursive: true });
      const jobPath = path.join(dir, 'job.json');
      const seeded = {
        type: 'watch', repo: 'acme/repo', pr: '7', pid: process.pid,
        status: 'running', startedAt: new Date().toISOString(),
        timeoutAt: new Date(Date.now() + 3600000).toISOString(),
        lastCi: 'pending', notified: [], logPath: path.join(dir, 'log.txt'),
      };
      fs.writeFileSync(jobPath, JSON.stringify(seeded, null, 2));
      const lines = [];
      const origLog = console.log;
      console.log = (...a) => { lines.push(a.join(' ')); };
      try {
        await cmdWatch('acme/repo', '7', {}, '60m');
      } finally {
        console.log = origLog;
      }
      assert.ok(lines.some(l => l.includes('already running')), 'should report already running');
      const after = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
      assert.equal(after.pid, process.pid, 'job.json pid must be unchanged');
    } finally {
      if (prevCache === undefined) delete process.env.XDG_CACHE_HOME;
      else process.env.XDG_CACHE_HOME = prevCache;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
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
