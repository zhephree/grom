import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('gitlab glabMrList includes merged MRs', () => {
  let binDir;
  let origPath;
  let seenArgs = null;

  before(() => {
    binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-glab-'));
    // fake glab that records args and returns one open + one merged MR
    const script = `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync(process.env.FAKE_GLAB_ARGS_FILE, JSON.stringify(process.argv.slice(2)));
const mrs = [
  { iid: 1, title: 'open fix', source_branch: 'fix/bug_open', state: 'opened', web_url: 'https://gitlab.com/o/r/-/merge_requests/1', description: '' },
  { iid: 2, title: 'merged fix', source_branch: 'fix/bug_merged', state: 'merged', web_url: 'https://gitlab.com/o/r/-/merge_requests/2', description: '' },
];
process.stdout.write(JSON.stringify(mrs));
`;
    const argsFile = path.join(binDir, 'args.json');
    process.env.FAKE_GLAB_ARGS_FILE = argsFile;
    fs.writeFileSync(path.join(binDir, 'glab'), script, { mode: 0o755 });
    origPath = process.env.PATH;
    process.env.PATH = `${binDir}${path.delimiter}${origPath}`;
  });

  after(() => {
    process.env.PATH = origPath;
    delete process.env.FAKE_GLAB_ARGS_FILE;
    try { fs.rmSync(binDir, { recursive: true, force: true }); } catch {}
  });

  it('passes --all and surfaces merged MRs', async () => {
    const { glabMrList } = await import('../lib/scm/gitlab.mjs');
    const mrs = await glabMrList('owner/repo');
    const args = JSON.parse(fs.readFileSync(process.env.FAKE_GLAB_ARGS_FILE, 'utf8'));
    seenArgs = args;
    assert.ok(args.includes('--all'), `expected --all in glab args, got: ${args.join(' ')}`);
    const states = mrs.map(m => m.state);
    assert.ok(states.includes('MERGED'), `expected a MERGED mr, got: ${states.join(',')}`);
  });
});
