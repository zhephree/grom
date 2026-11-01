import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
const execFileAsync = promisify(execFile);

function expandHome(p) { return p.replace(/^~/, os.homedir()); }

export function buildDeployCommands(repo, config) {
  const d = config?.repos?.[repo]?.deploy;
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
  const info = buildDeployCommands(repo, config);
  if (!info) {
    const { getConfigPath } = await import('./config.mjs');
    throw new Error(`No deploy configured for ${repo} (set repos["${repo}"].deploy in ${getConfigPath()})`);
  }
  if (opts.dryRun) return { dryRun: true, info, cmd: info.sshCmd || info.cmd };

  if (info.type === 'script') {
    // run locally, stream
    return new Promise((resolve, reject) => {
      const proc = spawn('bash', ['-c', info.cmd], { stdio: opts.stream ? 'inherit' : 'pipe' });
      let stdout = '', stderr = '';
      if (!opts.stream) {
        proc.stdout?.on('data', d => stdout += d);
        proc.stderr?.on('data', d => stderr += d);
      }
      proc.on('close', code => {
        if (code === 0) resolve({ stdout, stderr, code, info });
        else reject(Object.assign(new Error(`deploy script failed with code ${code}\n${stderr || stdout}`), { stdout, stderr, code, info }));
      });
      proc.on('error', reject);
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

export async function probeDeployedSha(repo, config) {
  const d = config?.repos?.[repo]?.deploy;
  if (!d) return null;
  if (d.type === 'ssh-pull' || d.type === 'docker') {
    try {
      const { stdout } = await execFileAsync('ssh', [d.host, `git -C ${d.dir} rev-parse --short HEAD`], { timeout: 10000 });
      return stdout.trim() || null;
    } catch { return null; }
  }
  if (d.statusProbe) {
    try {
      const { stdout } = await execFileAsync('bash', ['-c', expandHome(d.statusProbe)], { timeout: 10000 });
      return stdout.trim() || null;
    } catch { return null; }
  }
  return null;
}
