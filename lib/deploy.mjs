import { execFileLogged as execFileAsync, spawnLogged as spawn } from './exec.mjs';
import os from 'node:os';
import { getDeployConfigForEnv, getEnvironments } from './config.mjs';

function expandHome(p) { return p.replace(/^~/, os.homedir()); }

export { getEnvironments, getDeployConfigForEnv };

export function listDeployEnvs(repo, config) {
  return getEnvironments(repo, config);
}

export function resolveDeployTargets(repo, config, requestedEnvs) {
  const configured = getEnvironments(repo, config);
  const wants = requestedEnvs && requestedEnvs.length ? requestedEnvs : (configured || [null]);
  const list = wants.map(env => ({ env: env || null, deploy: getDeployConfigForEnv(repo, config, env || null) }));
  return { configured, targets: list };
}

// merge one env result into draft.lastRun[repo], preserving other envs.
// legacy readers keep working: top-level ok/at/deployType reflect all envs.
export function mergeDeployResultIntoLastRun(draft, repo, env, { ok, deployType, error }) {
  if (!draft.lastRun) draft.lastRun = {};
  const prev = draft.lastRun[repo] && typeof draft.lastRun[repo] === 'object' ? draft.lastRun[repo] : {};
  const prevByEnv = prev.byEnv && typeof prev.byEnv === 'object' ? { ...prev.byEnv } : {};
  const at = new Date().toISOString();
  if (env == null) {
    draft.lastRun[repo] = { at, deployType, ok, ...(error ? { error } : {}), ...(Object.keys(prevByEnv).length ? { byEnv: prevByEnv } : {}) };
    return draft.lastRun[repo];
  }
  prevByEnv[env] = { at, deployType, ok, ...(error ? { error } : {}) };
  const vals = Object.values(prevByEnv);
  draft.lastRun[repo] = { at, deployType, ok: vals.length ? vals.every(v => v.ok) : !!ok, byEnv: prevByEnv };
  return draft.lastRun[repo];
}

export function buildDeployCommands(repo, config, env = null) {
  const d = getDeployConfigForEnv(repo, config, env || null);
  if (!d || d.type === 'none') return null;
  if (d.type === 'ssh-pull') {
    const cmd = `git -C ${d.dir} pull --ff-only` + (d.post ? ` && ${d.post}` : '');
    return { type: 'ssh-pull', host: d.host, dir: d.dir, post: d.post, sshCmd: `ssh ${d.host} '${cmd.replace(/'/g, `'\\''`)}'`, raw: cmd };
  }
  if (d.type === 'docker') {
    const cmd = `cd ${d.dir} && docker compose pull && docker compose up -d`;
    return { type: 'docker', host: d.host, dir: d.dir, sshCmd: `ssh ${d.host} '${cmd.replace(/'/g, `'\\''`)}'`, raw: cmd };
  }
  if (d.type === 'script') {
    return { type: 'script', cmd: expandHome(d.cmd), raw: expandHome(d.cmd) };
  }
  return null;
}

export async function runDeploy(repo, config, opts = {}) {
  const env = opts.env != null && opts.env !== '' ? String(opts.env) : null;
  const info = buildDeployCommands(repo, config, env);
  if (!info) {
    const { getConfigPath } = await import('./config.mjs');
    const where = env ? ` for environment "${env}"` : '';
    throw new Error(`No deploy configured for ${repo}${where} (set repos["${repo}"].deploy in ${getConfigPath()})`);
  }
  if (opts.dryRun) return { dryRun: true, info, env, cmd: info.sshCmd || info.cmd };

  if (opts.onData) {
    return runDeployStreaming(repo, config, opts);
  }

  if (info.type === 'script') {
    // run locally, stream
    return new Promise((resolve, reject) => {
      const proc = spawn('bash', ['-c', info.cmd], { stdio: opts.stream ? 'inherit' : 'pipe' });
      let stdout = '', stderr = '';
      if (!opts.stream) {
        proc.stdout?.on('data', d => stdout += d);
        proc.stderr?.on('data', d => stderr += d);
      }
      const timer = setTimeout(() => {
        proc.kill('SIGTERM');
        reject(Object.assign(new Error('deploy timed out after 120s'), { stdout, stderr, info }));
      }, 120000);
      proc.on('close', code => {
        clearTimeout(timer);
        if (code === 0) resolve({ stdout, stderr, code, info });
        else reject(Object.assign(new Error(`deploy script failed with code ${code}\n${stderr || stdout}`), { stdout, stderr, code, info }));
      });
      proc.on('error', err => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }
  // ssh types
  const sshTarget = info.host;
  const remoteCmd = info.raw;
  try {
    const { stdout, stderr } = await execFileAsync('ssh', [sshTarget, remoteCmd], { maxBuffer: 10 * 1024 * 1024, timeout: 120000 });
    return { stdout, stderr, info };
  } catch (e) {
    throw Object.assign(new Error(`deploy failed: ${e.message}\n${e.stderr || ''}`), { cause: e, info });
  }
}

export function runDeployStreaming(repo, config, { onData, dryRun, env } = {}) {
  const envName = env != null && env !== '' ? String(env) : null;
  const info = buildDeployCommands(repo, config, envName);
  if (!info) {
    return Promise.reject(new Error(`No deploy configured for ${repo}`));
  }
  if (dryRun) {
    const cmd = info.sshCmd || info.cmd;
    if (onData) onData(cmd + '\n', 'stdout');
    return Promise.resolve({ dryRun: true, info, env: envName, cmd });
  }
  return new Promise((resolve, reject) => {
    const isScript = info.type === 'script';
    const proc = isScript
      ? spawn('bash', ['-c', info.cmd], { stdio: 'pipe' })
      : spawn('ssh', [info.host, info.raw], { stdio: 'pipe' });
    let stdout = '', stderr = '';
    proc.stdout?.on('data', d => {
      const s = d.toString();
      stdout += s;
      if (onData) onData(s, 'stdout');
    });
    proc.stderr?.on('data', d => {
      const s = d.toString();
      stderr += s;
      if (onData) onData(s, 'stderr');
    });
    const timer = setTimeout(() => {
      proc.kill('SIGTERM');
      reject(Object.assign(new Error('deploy timed out after 120s'), { stdout, stderr, info }));
    }, 120000);
    proc.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr, code, info });
      else reject(Object.assign(new Error(`deploy ${isScript ? 'script' : 'ssh'} failed with code ${code}\n${stderr || stdout}`), { stdout, stderr, code, info }));
    });
    proc.on('error', err => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

// local checkout for a repo — opts.path (from discovery) then the configured
// repos[repo].path. Probes run here so a plain `git rev-parse` sees the repo
// the deploy actually pulls into, not whatever cwd grom was started from.
function checkoutFor(repo, config, path) {
  const p = path || config?.repos?.[repo]?.path || null;
  return p ? expandHome(p) : null;
}

export async function probeDeployedSha(repo, config, env = null, opts = {}) {
  const envName = env != null && env !== '' ? String(env) : null;
  const d = getDeployConfigForEnv(repo, config, envName);
  if (!d) return null;
  if (d.type === 'ssh-pull' || d.type === 'docker') {
    try {
      const { stdout } = await execFileAsync('ssh', [d.host, `git -C ${d.dir} rev-parse --short HEAD`], { timeout: 10000 });
      return stdout.trim() || null;
    } catch { return null; }
  }
  const cwd = checkoutFor(repo, config, opts.path);
  if (d.statusProbeGit) {
    if (!cwd) return null;
    try {
      const { stdout } = await execFileAsync('git', ['-C', cwd, 'rev-parse', '--short', 'HEAD'], { timeout: 10000 });
      return stdout.trim() || null;
    } catch { return null; }
  }
  if (d.statusProbe) {
    try {
      const { stdout } = await execFileAsync('bash', ['-c', expandHome(d.statusProbe)], { timeout: 10000, ...(cwd ? { cwd } : {}) });
      return stdout.trim() || null;
    } catch { return null; }
  }
  return null;
}

export async function probeDeployedShas(repo, config, envs, opts = {}) {
  const list = envs && envs.length ? envs : (getEnvironments(repo, config) || [null]);
  const out = {};
  // Script probes read the shared local checkout, not the env target: envs
  // with an identical script probe always report the same SHA, so presenting
  // it per-env claims an env is deployed when only its sibling was. Null
  // those and let the card fall back to lastRun.byEnv, which records what
  // actually ran. ssh/docker probes read the target itself, so sharing there
  // is truthful and still probes.
  const seen = new Map();
  const shared = new Set();
  for (const env of list) {
    const d = getDeployConfigForEnv(repo, config, env || null);
    if (!d || d.type !== 'script') continue;
    const k = `script|git:${d.statusProbeGit ? 1 : 0}|probe:${d.statusProbe || ''}|cwd:${checkoutFor(repo, config, opts.path) || ''}`;
    if (seen.has(k)) { shared.add(env); shared.add(seen.get(k)); }
    else seen.set(k, env);
  }
  await Promise.all(list.map(async env => {
    const key = env || null;
    if (shared.has(env)) { out[env || 'default'] = null; return; }
    try { out[env || 'default'] = await probeDeployedSha(repo, config, key, opts); }
    catch { out[env || 'default'] = null; }
  }));
  return out;
}
