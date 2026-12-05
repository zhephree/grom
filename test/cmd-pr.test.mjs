import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// CLI dry-run paths only — dry-run never execs and never calls process.exit.
describe('cmd pr dry-run', () => {
  let tmpDir;
  let origConfig;
  let origCache;
  let logs;

  const realLog = console.log;
  const realErr = console.error;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-cmd-pr-test-'));
    origConfig = process.env.XDG_CONFIG_HOME;
    origCache = process.env.XDG_CACHE_HOME;
    const cfgDir = path.join(tmpDir, 'config');
    fs.mkdirSync(path.join(cfgDir, 'grom'), { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'grom/config.json'), JSON.stringify({
      scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0 }, auth: { mode: 'off' }, notify: 'auto',
      repos: { 'o/r': { scm: 'github' } },
      defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
    }, null, 2));
    process.env.XDG_CONFIG_HOME = cfgDir;
    process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
    logs = [];
    console.log = (...a) => logs.push(a.join(' '));
    console.error = (...a) => logs.push(a.join(' '));
  });

  after(() => {
    console.log = realLog;
    console.error = realErr;
    if (origConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = origConfig;
    if (origCache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = origCache;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('close dry-run prints gh command', async () => {
    logs.length = 0;
    const { cmdPr } = await import('../lib/cmd/pr.mjs');
    await cmdPr('close', 'o/r', '7', { dryRun: true, yes: false, body: 'nope', deleteBranch: true }, 'dismissed');
    assert.ok(logs.some(l => l.includes('gh pr close 7') && l.includes('o/r')), `got: ${logs.join('\n')}`);
  });

  it('close supports owner/repo:123 shorthand', async () => {
    logs.length = 0;
    const { cmdPr } = await import('../lib/cmd/pr.mjs');
    await cmdPr('close', 'o/r:123', undefined, { dryRun: true, yes: false, body: '' }, 'dismissed');
    assert.ok(logs.some(l => l.includes('gh pr close 123')), `got: ${logs.join('\n')}`);
  });

  it('close dry-run with --close-issue hints at linked close', async () => {
    logs.length = 0;
    const { cmdPr } = await import('../lib/cmd/pr.mjs');
    await cmdPr('close', 'o/r', '7', { dryRun: true, yes: false, body: '', closeIssue: true }, 'resolved');
    assert.ok(logs.some(l => l.includes('linked issue') && l.includes('resolved')), `got: ${logs.join('\n')}`);
  });

  it('reopen dry-run prints gh command', async () => {
    logs.length = 0;
    const { cmdPr } = await import('../lib/cmd/pr.mjs');
    await cmdPr('reopen', 'o/r', '7', { dryRun: true, yes: false, body: '' }, 'dismissed');
    assert.ok(logs.some(l => l.includes('gh pr reopen 7')), `got: ${logs.join('\n')}`);
  });

  it('review dry-run prints gh pr review flag', async () => {
    logs.length = 0;
    const { cmdPr } = await import('../lib/cmd/pr.mjs');
    await cmdPr('review', 'o/r', '5', { dryRun: true, yes: false, body: 'fix this', reviewEvent: 'REQUEST_CHANGES' }, 'dismissed');
    assert.ok(logs.some(l => l.includes('--request-changes') && l.includes('fix this')), `got: ${logs.join('\n')}`);
  });

  it('parseArgs accepts pr flags', async () => {
    const { parseArgs } = await import('../lib/cmd/shared.mjs');
    const { flags, positionals, closeState } = parseArgs(['node', 'grom', 'pr', 'review', 'o/r', '5', '--request-changes', '-m', 'fix this', '--dry-run']);
    assert.deepEqual(positionals.slice(0, 4), ['pr', 'review', 'o/r', '5']);
    assert.equal(flags.reviewEvent, 'REQUEST_CHANGES');
    assert.equal(flags.body, 'fix this');
    assert.equal(flags.dryRun, true);
    const c = parseArgs(['node', 'grom', 'pr', 'close', 'o/r', '7', '--close-issue', '--close-state', 'resolved']);
    assert.equal(c.flags.closeIssue, true);
    assert.equal(c.closeState, 'resolved');
  });

  it('parseArgs --delete-branch never swallows flags or positionals', async () => {
    const { parseArgs } = await import('../lib/cmd/shared.mjs');
    // pr close documents a boolean --delete-branch: -y/-m after it must survive
    let r = parseArgs(['node', 'grom', 'pr', 'close', 'o/r', '7', '--delete-branch', '-y']);
    assert.equal(r.flags.deleteBranch, true);
    assert.equal(r.flags.yes, true);
    assert.deepEqual(r.positionals, ['pr', 'close', 'o/r', '7']);
    r = parseArgs(['node', 'grom', 'pr', 'close', 'o/r', '7', '--dry-run', '--delete-branch', '-m', 'work done']);
    assert.equal(r.flags.deleteBranch, true);
    assert.equal(r.flags.body, 'work done');
    assert.deepEqual(r.positionals, ['pr', 'close', 'o/r', '7']);
    r = parseArgs(['node', 'grom', 'pr', 'close', '--delete-branch', 'o/r', '7']);
    assert.equal(r.flags.deleteBranch, true);
    assert.deepEqual(r.positionals, ['pr', 'close', 'o/r', '7']);
    // bug close keeps the documented optional branch value, but not flags
    r = parseArgs(['node', 'grom', 'bug', 'close', 'gh-1', '--delete-branch', '-y']);
    assert.equal(r.flags.deleteBranch, true);
    assert.equal(r.flags.yes, true);
    r = parseArgs(['node', 'grom', 'bug', 'close', 'gh-1', '--delete-branch', 'fix/foo-bar']);
    assert.equal(r.flags.deleteBranch, 'fix/foo-bar');
    assert.deepEqual(r.positionals, ['bug', 'close', 'gh-1']);
  });
});
