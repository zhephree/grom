import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('autofix killed status survives pid-dead normalization', () => {
  it('monitor killed wins over done/pid-dead', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-af-'));
    process.env.XDG_CACHE_HOME = tmp;
    const { getAutofixJobDir } = await import('../lib/autofix.mjs');
    const dir = getAutofixJobDir('test-killed-1');
    fs.mkdirSync(dir, { recursive: true });
    // job still running with dead pid
    fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify({ bugId: 'test-killed-1', status: 'running', pid: 99999999, startedAt: new Date().toISOString(), logPath: path.join(dir, 'log.txt') }));
    fs.writeFileSync(path.join(dir, 'log.txt'), 'x');
    // monitor says killed/timeout
    fs.writeFileSync(path.join(dir, 'monitor.json'), JSON.stringify({ bugId: 'test-killed-1', status: 'killed', reason: 'timeout', pid: 99999998, endedAt: new Date().toISOString() }));
    const { getJob } = await import('../lib/autofix.mjs');
    const job = getJob('test-killed-1');
    assert.equal(job.status, 'killed');
    assert.equal(job.reason, 'timeout');
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
