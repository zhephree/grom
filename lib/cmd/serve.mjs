import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
const execFileAsync = promisify(execFile);

function cacheHome() { return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'); }
function logPath() { return path.join(cacheHome(), 'devflow/serve.log'); }

async function pidOnPort(port) {
  try {
    const { stdout } = await execFileAsync('lsof', ['-ti', `:${port}`], { timeout: 2000 });
    const pids = stdout.trim().split(/\s+/).map(s => parseInt(s, 10)).filter(Boolean);
    return pids[0] || null;
  } catch { return null; }
}

async function killPid(pid) {
  if (!pid) return false;
  try { process.kill(pid, 'SIGTERM'); } catch { return false; }
  // wait up to 3s for exit
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 100));
    try { process.kill(pid, 0); } catch { return true; }
  }
  try { process.kill(pid, 'SIGKILL'); } catch {}
  return true;
}

export async function cmdServe(port, opts = {}) {
  const sub = opts.sub || null;
  if (sub === 'restart') {
    const pid = await pidOnPort(port);
    if (pid) {
      process.stdout.write(`stopping old server on :${port} (pid ${pid})… `);
      await killPid(pid);
      // verify gone
      const still = await pidOnPort(port);
      if (still) console.log(`still listening (pid ${still}) — forcing`);
      else console.log('stopped');
    } else {
      console.log(`no server on :${port} — starting fresh`);
    }
    // spawn new detached
    const binPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../bin/devflow');
    fs.mkdirSync(path.dirname(logPath()), { recursive: true });
    const logFd = fs.openSync(logPath(), 'a');
    const args = [binPath, 'serve', '--port', String(port)];
    const child = spawn(process.execPath, args, { detached: true, stdio: ['ignore', logFd, logFd] });
    child.unref();
    try { fs.closeSync(logFd); } catch {}
    console.log(`restarted on :${port} (pid ${child.pid}, log ${logPath()})`);
    // wait briefly and verify listening
    for (let i = 0; i < 20; i++) {
      await new Promise(r => setTimeout(r, 100));
      const npid = await pidOnPort(port);
      if (npid) {
        console.log(`listening on http://127.0.0.1:${port} (pid ${npid})`);
        return;
      }
    }
    console.log(`spawned pid ${child.pid} — check ${logPath()} if not listening`);
    return;
  }

  if (sub === 'stop') {
    const pid = await pidOnPort(port);
    if (!pid) { console.log(`no server on :${port}`); return; }
    console.log(`stopping server on :${port} (pid ${pid})…`);
    await killPid(pid);
    console.log('stopped');
    return;
  }

  if (sub === 'status') {
    const pid = await pidOnPort(port);
    if (pid) console.log(`server on :${port} pid ${pid} — http://127.0.0.1:${port}`);
    else console.log(`no server on :${port}`);
    return;
  }

  const { createServer } = await import('../server.mjs');
  const server = createServer({ port });
  server.listen(port, '127.0.0.1', () => {
    console.log(`devflow dashboard at http://127.0.0.1:${port}`);
  });
}
