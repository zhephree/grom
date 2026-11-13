import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { loadConfig, getConfigPath } from '../config.mjs';
const execFileAsync = promisify(execFile);

function cacheHome() { return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'); }
function logPath() { return path.join(cacheHome(), 'grom/serve.log'); }
function pidFilePath() { return path.join(cacheHome(), 'grom/serve.pid'); }

function readPidFile() {
  try {
    const raw = fs.readFileSync(pidFilePath(), 'utf8').trim();
    const pid = parseInt(raw, 10);
    return Number.isFinite(pid) ? pid : null;
  } catch { return null; }
}
function writePidFile(pid) {
  fs.mkdirSync(path.dirname(pidFilePath()), { recursive: true });
  fs.writeFileSync(pidFilePath(), String(pid) + '\n');
}
function removePidFile() {
  try { fs.unlinkSync(pidFilePath()); } catch {}
}
function isPidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}
function tailLog(lines = 30) {
  try {
    const raw = fs.readFileSync(logPath(), 'utf8');
    const all = raw.trimEnd().split('\n');
    return all.slice(-lines).join('\n');
  } catch { return ''; }
}
async function isPortInUse(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', (err) => {
      if (err.code === 'EADDRINUSE') resolve(true);
      else resolve(false);
    });
    srv.once('listening', () => {
      srv.close(() => resolve(false));
    });
    srv.listen(port, host);
  });
}
async function portBusy(port, host) {
  const pid = readPidFile();
  if (pid && isPidAlive(pid)) return true;
  return isPortInUse(port, host);
}

async function killPid(pid) {
  if (!pid) return false;
  try { process.kill(pid, 'SIGTERM'); } catch { return false; }
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 100));
    try { process.kill(pid, 0); } catch { return true; }
  }
  try { process.kill(pid, 'SIGKILL'); } catch {}
  return true;
}
async function findPidByPort(port) {
  try {
    const { stdout } = await execFileAsync('lsof', ['-ti', `:${port}`], { timeout: 2000 });
    const pids = stdout.trim().split(/\s+/).map(s => parseInt(s, 10)).filter(Boolean);
    return pids[0] || null;
  } catch { return null; }
}

function resolveHostPort(portArg, hostArg) {
  let cfg = null;
  try { cfg = loadConfig(); } catch { cfg = { serve: { host: '127.0.0.1', port: 4747 } }; }
  const envPort = process.env.GROM_PORT ? parseInt(process.env.GROM_PORT, 10) : null;
  const envHost = process.env.GROM_HOST || null;
  const port = (Number.isFinite(portArg) ? portArg : null) ?? (Number.isFinite(envPort) ? envPort : null) ?? cfg.serve?.port ?? 4747;
  const host = hostArg ?? envHost ?? cfg.serve?.host ?? '127.0.0.1';
  return { port, host };
}

export async function cmdServe(port, opts = {}) {
  const sub = opts.sub || null;
  const hostOpt = opts.host ?? null;
  const { port: effPort, host: effHost } = resolveHostPort(port, hostOpt);

  if (sub === 'restart') {
    let pid = readPidFile();
    if (pid && isPidAlive(pid)) {
      process.stdout.write(`stopping old server on ${effHost}:${effPort} (pid ${pid})… `);
      await killPid(pid);
      removePidFile();
      const still = await portBusy(effPort, effHost);
      if (still) console.log(`old server stopped but port still busy — will verify before starting`);
      else console.log('stopped');
    } else {
      if (pid) removePidFile();
      let busy = await portBusy(effPort, effHost);
      if (busy) {
        const lsofPid = await findPidByPort(effPort);
        if (lsofPid) {
          process.stdout.write(`port ${effPort} busy (pid ${lsofPid} via lsof) — stopping… `);
          await killPid(lsofPid);
          // wait a bit for port to free
          for (let i = 0; i < 10; i++) {
            if (!(await isPortInUse(effPort, effHost))) break;
            await new Promise(r => setTimeout(r, 100));
          }
          busy = await portBusy(effPort, effHost);
          if (!busy) console.log('stopped');
          else console.log(`still busy after kill`);
        } else {
          console.log(`port ${effPort} busy but no pidfile — attempting restart (port may still be busy)`);
        }
      } else {
        console.log(`no server on ${effHost}:${effPort} — starting fresh`);
      }
    }
    const binPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../bin/grom');
    // the old server may have ignored the kill (or the pid was wrong) — never
    // spawn a second server onto a busy port, it just dies with EADDRINUSE
    if (await portBusy(effPort, effHost)) {
      const tail = tailLog(20);
      const hint = tail ? `\n--- ${logPath()} tail ---\n${tail}` : '';
      throw new Error(`port ${effPort} still busy after kill — not starting a second server (free it with: kill $(lsof -ti :${effPort}))${hint}`);
    }
    fs.mkdirSync(path.dirname(logPath()), { recursive: true });
    const logFd = fs.openSync(logPath(), 'a');
    const args = [binPath, 'serve', '--port', String(effPort), '--host', effHost];
    const child = spawn(process.execPath, args, { detached: true, stdio: ['ignore', logFd, logFd] });
    // keep the child object alive briefly so we can detect an early crash —
    // the previous version called unref() immediately and lost the exit signal,
    // so a child that died with EADDRINUSE/JSON parse error only showed as
    // "check log if not listening" with no hint what failed.
    let childExit = null;
    child.on('error', (e) => { childExit = e; });
    child.on('exit', (code, sig) => { childExit = { code, sig }; });
    // don't unref until we know it survived the startup window
    console.log(`restarted on ${effHost}:${effPort} (pid ${child.pid}, log ${logPath()})`);
    for (let i = 0; i < 25; i++) {
      await new Promise(r => setTimeout(r, 100));
      // child crashed before it could write a pidfile / bind — surface the log immediately
      if (childExit) {
        const tail = tailLog(30);
        const why = childExit.code != null ? `exit code ${childExit.code}` : childExit.sig ? `signal ${childExit.sig}` : childExit.message || 'spawn error';
        try { fs.closeSync(logFd); } catch {}
        throw new Error(`server pid ${child.pid} died on startup (${why}) — check ${logPath()}\n${tail ? `--- tail ---\n${tail}` : '(log empty)'}`);
      }
      const npid = readPidFile();
      if (npid && isPidAlive(npid)) {
        child.unref();
        try { fs.closeSync(logFd); } catch {}
        console.log(`listening on http://${effHost}:${effPort} (pid ${npid})`);
        return;
      }
      if (await isPortInUse(effPort, effHost)) {
        child.unref();
        try { fs.closeSync(logFd); } catch {}
        console.log(`listening on http://${effHost}:${effPort}`);
        return;
      }
    }
    // still not listening — child may still be spinning up (slow host probe) or hung
    if (childExit) {
      const tail = tailLog(30);
      try { fs.closeSync(logFd); } catch {}
      throw new Error(`server pid ${child.pid} died after spawn — check ${logPath()}\n${tail ? `--- tail ---\n${tail}` : '(log empty)'}`);
    }
    if (!isPidAlive(child.pid)) {
      const tail = tailLog(30);
      try { fs.closeSync(logFd); } catch {}
      throw new Error(`server pid ${child.pid} is no longer running and never wrote a pidfile — check ${logPath()}\n${tail ? `--- tail ---\n${tail}` : '(log empty)'}`);
    }
    child.unref();
    try { fs.closeSync(logFd); } catch {}
    const tail = tailLog(10);
    console.log(`spawned pid ${child.pid} — not yet listening after 2.5s (still starting?)\n${tail ? `--- ${logPath()} tail ---\n${tail}` : ''}check ${logPath()} if it never appears`);
    return;
  }

  if (sub === 'stop') {
    let pid = readPidFile();
    if (pid && isPidAlive(pid)) {
      console.log(`stopping server on ${effHost}:${effPort} (pid ${pid})…`);
      await killPid(pid);
      removePidFile();
      console.log('stopped');
      return;
    }
    if (pid) removePidFile();
    let busy = await portBusy(effPort, effHost);
    if (!busy) { console.log(`no server on ${effHost}:${effPort}`); return; }
    const lsofPid = await findPidByPort(effPort);
    if (lsofPid) {
      console.log(`no pidfile but port ${effPort} is busy (pid ${lsofPid} via lsof) — stopping…`);
      await killPid(lsofPid);
      removePidFile();
      console.log('stopped');
      return;
    }
    console.log(`no pidfile but port ${effPort} is busy — cannot stop without pid`);
    return;
  }

  if (sub === 'status') {
    const pid = readPidFile();
    if (pid && isPidAlive(pid)) {
      const busy = await isPortInUse(effPort, effHost);
      console.log(`server on ${effHost}:${effPort} pid ${pid} — http://${effHost}:${effPort}${busy ? '' : ' (pid alive but port not listening?)'}`);
    } else {
      if (pid) removePidFile();
      const busy = await isPortInUse(effPort, effHost);
      if (busy) console.log(`port ${effHost}:${effPort} is busy (no pidfile)`);
      else console.log(`no server on ${effHost}:${effPort}`);
    }
    return;
  }

  // normal serve
  // auth: determine token source for logging (env wins, file warned)
  let authInfo = 'disabled (no token)';
  try {
    const cfg = loadConfig();
    const envTok = process.env.GROM_TOKEN;
    const fileTok = cfg?.serve?.token;
    if (envTok && envTok.trim()) {
      authInfo = 'enabled (token from env)';
      if (fileTok && String(fileTok).trim()) {
        console.warn('warning: serve.token in config file ignored — GROM_TOKEN env takes precedence (prefer env)');
      }
    } else if (fileTok && String(fileTok).trim()) {
      authInfo = 'enabled (token from config file — prefer GROM_TOKEN env for security)';
      console.warn('warning: serve.token is stored in config file (less secure) — prefer GROM_TOKEN env var');
    }
  } catch (e) {
    console.error(`Failed to load config at startup: ${e.message} — starting with defaults (fix ${getConfigPath()} and restart)`);
  }
  let server;
  try {
    const { createServer } = await import('../server.mjs');
    server = createServer({ port: effPort, host: effHost });
  } catch (e) {
    console.error(`Failed to create server: ${e.message}`);
    if (e.stack) console.error(e.stack);
    process.exit(1);
  }
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`port ${effPort} already in use on ${effHost} — is another grom running? (try grom serve stop)`);
      process.exit(1);
    } else {
      console.error(err);
      process.exit(1);
    }
  });
  // handle pidfile write on listen
  server.listen(effPort, effHost, async () => {
    writePidFile(process.pid);
    console.log(`grom dashboard at http://${effHost}:${effPort} — auth: ${authInfo}`);
    // scan daemon (serve-only): periodic tick if any repo has scan.enabled
    try {
      const cfg0 = loadConfig();
      const anyScan = cfg0.scan?.enabled || Object.values(cfg0.repos || {}).some(r => r.scan?.enabled);
      if (anyScan) {
        import('../scan/daemon.mjs').then(m => {
          let ticking = false;
          const run = () => {
            // skip if the previous tick is still running (a scan cycle
            // takes minutes, ticks fire every 30s)
            if (ticking) return;
            ticking = true;
            m.tick().catch(()=>{}).finally(() => { ticking = false; });
          };
          // initial delay 30s
          setTimeout(run, 30000);
          setInterval(run, 30000);
          console.log('scan daemon scheduled (30s interval, respects scan.daemon.intervalMinutes)');
        }).catch(()=>{});
      }
      // issues sync daemon (serve-only): retry sidecar push on interval
      try {
        const { getIssueSync } = await import('../config.mjs');
        const repos = Object.keys(cfg0.repos || {});
        const anySidecar = repos.some(r => getIssueSync(r, cfg0).mode === 'sidecar');
        if (anySidecar) {
          import('../issues/sync.mjs').then(m => {
            let ticking = false;
            const run = async () => {
              if (ticking) return;
              ticking = true;
              try {
                const cfg = loadConfig();
                for (const r of Object.keys(cfg.repos || {})) {
                  try {
                    const s = (await import('../config.mjs')).getIssueSync(r, cfg);
                    if (s.mode === 'sidecar') await m.syncSidecar(r, cfg).catch(() => null);
                  } catch {}
                }
              } finally { ticking = false; }
            };
            setTimeout(run, 45000);
            setInterval(run, 60000);
            console.log('issues sync scheduled (60s interval, push retry only)');
          }).catch(() => {});
        }
      } catch {}
    } catch {}
  });
  const cleanup = () => { removePidFile(); process.exit(0); };
  server.on('close', () => { removePidFile(); });
  process.on('SIGTERM', cleanup);
  process.on('SIGINT', cleanup);
  // ensure pidfile removed on exit
  process.on('exit', () => { try { removePidFile(); } catch {} });
}
