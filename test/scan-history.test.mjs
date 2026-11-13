import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { parseArgs } from '../lib/cmd/shared.mjs';
import { cmdScan } from '../lib/cmd/scan.mjs';

describe('scan history --repo wiring', () => {
  let tmpCache;
  let savedXdg;
  let savedLog;

  before(() => {
    savedXdg = process.env.XDG_CACHE_HOME;
    tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-scan-history-test-'));
    process.env.XDG_CACHE_HOME = tmpCache;
    savedLog = console.log;
    console.log = () => {};
  });

  after(() => {
    console.log = savedLog;
    if (savedXdg === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = savedXdg;
    try { fs.rmSync(tmpCache, { recursive: true, force: true }); } catch {}
  });

  it('parseArgs captures --repo as top-level repoFilter', () => {
    const { flags, positionals, repoFilter } = parseArgs(['node', 'grom', 'scan', 'history', '--repo', 'owner/repo']);
    assert.equal(repoFilter, 'owner/repo');
    assert.equal(flags.repoFilter, undefined);
    assert.deepEqual(positionals, ['scan', 'history']);
  });

  it('history uses the repoFilter third arg (dispatch path)', async () => {
    const out = await cmdScan({ json: true }, ['scan', 'history'], 'owner/repo');
    assert.equal(out.repo, 'owner/repo');
    assert.ok(Array.isArray(out.findings));
    assert.ok(out.history && out.history.cursor);
  });

  it('history still honors flags.repoFilter for direct callers', async () => {
    const out = await cmdScan({ json: true, repoFilter: 'owner/other' }, ['scan', 'history'], null);
    assert.equal(out.repo, 'owner/other');
  });

  it('history throws usage when no repo given and CWD is not a repo', async () => {
    const cwd = process.cwd();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-norepo-'));
    const savedErr = console.error;
    console.error = () => {};
    try {
      process.chdir(tmp);
      await assert.rejects(
        () => cmdScan({ json: true }, ['scan', 'history'], null),
        /Usage: grom scan history --repo/
      );
    } finally {
      process.chdir(cwd);
      console.error = savedErr;
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    }
  });
});
