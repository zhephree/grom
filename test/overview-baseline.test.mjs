import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const stateModulePath = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'lib', 'state.mjs');

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-baseline-test-'));
}

function overviewPathFor(home) {
  return path.join(home, '.cache/devflow/overview.json');
}

function runChild(home, code) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
      env: { ...process.env, HOME: home, USERPROFILE: home, XDG_CACHE_HOME: path.join(home, '.cache') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '', err = '';
    child.stdout.on('data', d => out += d);
    child.stderr.on('data', d => err += d);
    child.on('close', c => c === 0 ? resolve({ out, err }) : reject(new Error(`child exit ${c}: ${err} ${out}`)));
    child.on('error', reject);
  });
}

function repos(n, prefix = 'org/repo') {
  return Array.from({ length: n }, (_, i) => ({ repo: `${prefix}${i}`, path: `/tmp/${prefix}${i}` }));
}

describe('overview baseline + detail scope', () => {
  it('mode switch hybrid -> detail accepts the new smaller set', async () => {
    const home = tmpHome();
    const seed = `
      import { saveOverview } from '${stateModulePath}';
      saveOverview({ repos: ${JSON.stringify(repos(10, 'org/cached'))}, queue: [], generatedAt: new Date().toISOString(), baseline: { detailMode: false } });
    `;
    await runChild(home, seed);
    const next = `
      import { saveOverview, loadOverview } from '${stateModulePath}';
      const ov = { repos: ${JSON.stringify(repos(4, 'org/live'))}, queue: [], generatedAt: new Date().toISOString() };
      saveOverview(ov, { baseline: { detailMode: true }, detailRepos: ${JSON.stringify(repos(4, 'org/live').map(r => r.repo))} });
      const saved = loadOverview();
      console.log(JSON.stringify({ count: saved.repos.length, mode: saved.baseline?.detailMode }));
    `;
    const { out } = await runChild(home, next);
    const parsed = JSON.parse(out.trim().split('\n').pop());
    assert.equal(parsed.count, 4, 'mode switch must not re-merge stale hybrid repos');
    assert.equal(parsed.mode, true);
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('detail scope filter drops stale hybrid repos from old cache without baseline', async () => {
    const home = tmpHome();
    const cached = [
      { repo: 'zhephree/keep', path: '/tmp/keep' },
      { repo: 'someone/stale1', path: '/tmp/stale1' },
      { repo: 'someone/stale2', path: '/tmp/stale2' },
      { repo: 'someone/stale3', path: '/tmp/stale3' },
      { repo: 'someone/stale4', path: '/tmp/stale4' },
      { repo: 'someone/stale5', path: '/tmp/stale5' },
      { repo: 'someone/stale6', path: '/tmp/stale6' },
      { repo: 'someone/stale7', path: '/tmp/stale7' },
      { repo: 'someone/stale8', path: '/tmp/stale8' },
      { repo: 'someone/stale9', path: '/tmp/stale9' },
    ];
    const seed = `
      import { saveOverview } from '${stateModulePath}';
      saveOverview({ repos: ${JSON.stringify(cached)}, queue: [], generatedAt: new Date().toISOString() });
    `;
    await runChild(home, seed);
    const next = `
      import { saveOverview, loadOverview } from '${stateModulePath}';
      const ov = { repos: [{ repo: 'zhephree/keep', path: '/tmp/keep' }, { repo: 'zhephree/new', path: '/tmp/new' }], queue: [], generatedAt: new Date().toISOString() };
      saveOverview(ov, { baseline: { detailMode: true }, detailRepos: ['zhephree/keep', 'zhephree/new'] });
      const saved = loadOverview();
      console.log(JSON.stringify({ repos: saved.repos.map(r => r.repo).sort() }));
    `;
    const { out } = await runChild(home, next);
    const parsed = JSON.parse(out.trim().split('\n').pop());
    assert.deepEqual(parsed.repos, ['zhephree/keep', 'zhephree/new']);
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('same-mode transient drop still preserves cached repos', async () => {
    const home = tmpHome();
    const seed = `
      import { saveOverview } from '${stateModulePath}';
      saveOverview({ repos: ${JSON.stringify(repos(10, 'org/cached'))}, queue: [], generatedAt: new Date().toISOString(), baseline: { detailMode: false } });
    `;
    await runChild(home, seed);
    const next = `
      import { saveOverview, loadOverview } from '${stateModulePath}';
      const ov = { repos: ${JSON.stringify(repos(4, 'org/cached').slice(0, 4))}, queue: [], generatedAt: new Date().toISOString() };
      saveOverview(ov, { baseline: { detailMode: false } });
      const saved = loadOverview();
      console.log(JSON.stringify({ count: saved.repos.length }));
    `;
    const { out } = await runChild(home, next);
    const parsed = JSON.parse(out.trim().split('\n').pop());
    assert.equal(parsed.count, 10, 'genuine transient in the same mode must still merge');
    fs.rmSync(home, { recursive: true, force: true });
  });
});
