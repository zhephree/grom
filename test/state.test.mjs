import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const stateModulePath = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'lib', 'state.mjs');

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-state-test-'));
}

function statePathFor(home) {
  return path.join(home, '.cache/devflow/state.json');
}
function overviewPathFor(home) {
  return path.join(home, '.cache/devflow/overview.json');
}
function lockPathFor(home) {
  return path.join(home, '.cache/devflow/state.json.lock');
}

function runChild(home, code) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '', err = '';
    child.stdout.on('data', d => out += d);
    child.stderr.on('data', d => err += d);
    child.on('close', code => code === 0 ? resolve({ out, err }) : reject(new Error(`child exit ${code}: ${err} ${out}`)));
    child.on('error', reject);
  });
}

describe('state atomic + overview split', () => {
  it('mutateState uses tmp+rename — no partial file, valid json after write', async () => {
    const home = tmpHome();
    const statePath = statePathFor(home);
    // ensure clean
    try { fs.rmSync(path.join(home, '.cache'), { recursive: true, force: true }); } catch {}
    const code = `
      import { mutateState } from '${stateModulePath}';
      mutateState(d => { d.prCi = d.prCi || {}; d.prCi['a#1'] = 'pass'; });
      mutateState(d => { d.prCi['b#2'] = 'fail'; });
    `;
    await runChild(home, code);
    assert.ok(fs.existsSync(statePath), 'state.json exists');
    const raw = fs.readFileSync(statePath, 'utf8');
    const parsed = JSON.parse(raw);
    assert.equal(parsed.prCi['a#1'], 'pass');
    assert.equal(parsed.prCi['b#2'], 'fail');
    // no .tmp left
    const dir = path.dirname(statePath);
    const files = fs.readdirSync(dir);
    assert.ok(!files.some(f => f.includes('.tmp')), `no tmp files left: ${files.join(',')}`);
    // no lock left
    assert.ok(!fs.existsSync(lockPathFor(home)), 'lock released');
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('concurrent mutateState from two processes both persist (no lost write)', async () => {
    const home = tmpHome();
    const statePath = statePathFor(home);
    try { fs.rmSync(path.join(home, '.cache'), { recursive: true, force: true }); } catch {}
    // seed state with initial empty
    const seed = `
      import { mutateState } from '${stateModulePath}';
      mutateState(d => { d.prCi = {}; d.lastRun = {}; d.worktrees = {}; });
    `;
    await runChild(home, seed);

    const codeA = `
      import { mutateState } from '${stateModulePath}';
      mutateState(d => { d.prCi['repoA#1'] = 'pass'; });
    `;
    const codeB = `
      import { mutateState } from '${stateModulePath}';
      mutateState(d => { d.lastRun['my/repo'] = { at: new Date().toISOString(), deployType: 'test' }; });
    `;
    // run concurrently — both load, mutate different keys, write
    await Promise.all([runChild(home, codeA), runChild(home, codeB)]);
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.equal(parsed.prCi['repoA#1'], 'pass', 'prCi from A persisted');
    assert.ok(parsed.lastRun['my/repo'], 'lastRun from B persisted');
    // if old saveState(load→spread→overwrite) were used, one would clobber the other
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('watcher-style prCi write does not touch overview.json', async () => {
    const home = tmpHome();
    const ovPath = overviewPathFor(home);
    const statePath = statePathFor(home);
    try { fs.rmSync(path.join(home, '.cache'), { recursive: true, force: true }); } catch {}
    // seed overview
    const seedOv = `
      import { saveOverview } from '${stateModulePath}';
      saveOverview({ repos: [{repo:'x'}], queue: [], generatedAt: new Date().toISOString() });
    `;
    await runChild(home, seedOv);
    assert.ok(fs.existsSync(ovPath), 'overview seeded');
    const beforeMtime = fs.statSync(ovPath).mtimeMs;
    const beforeContent = fs.readFileSync(ovPath, 'utf8');
    // small delay to ensure mtime would change if touched
    await new Promise(r => setTimeout(r, 50));
    const watcherWrite = `
      import { mutateState } from '${stateModulePath}';
      mutateState(d => { d.prCi['watch#99'] = 'pending'; });
    `;
    await runChild(home, watcherWrite);
    const afterMtime = fs.statSync(ovPath).mtimeMs;
    const afterContent = fs.readFileSync(ovPath, 'utf8');
    assert.equal(afterContent, beforeContent, 'overview content unchanged');
    assert.equal(afterMtime, beforeMtime, 'overview mtime unchanged');
    // state should have prCi
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.equal(state.prCi['watch#99'], 'pending');
    assert.ok(!('overview' in state), 'overview not in state.json');
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('saveState with overview patch migrates to overview.json', async () => {
    const home = tmpHome();
    const ovPath = overviewPathFor(home);
    const statePath = statePathFor(home);
    try { fs.rmSync(path.join(home, '.cache'), { recursive: true, force: true }); } catch {}
    const code = `
      import { saveState } from '${stateModulePath}';
      saveState({ overview: { repos: [], queue: [], generatedAt: '2026-01-01T00:00:00.000Z' } });
    `;
    await runChild(home, code);
    assert.ok(fs.existsSync(ovPath), 'overview.json created from saveState patch');
    const ov = JSON.parse(fs.readFileSync(ovPath, 'utf8'));
    assert.equal(ov.generatedAt, '2026-01-01T00:00:00.000Z');
    if (fs.existsSync(statePath)) {
      const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      assert.ok(!('overview' in state), 'overview not stored in state.json');
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('loadState recovers from corrupt json', async () => {
    const home = tmpHome();
    const statePath = statePathFor(home);
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, '{ not json');
    const code = `
      import { loadState } from '${stateModulePath}';
      const s = loadState();
      if (!s.prCi || !s.lastRun) throw new Error('defaults missing');
      console.log('ok');
    `;
    const { out } = await runChild(home, code);
    assert.match(out, /ok/);
    fs.rmSync(home, { recursive: true, force: true });
  });
});
