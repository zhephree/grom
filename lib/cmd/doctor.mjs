import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadConfig, validateConfig, getConfigPath, getXdgConfigHomeExported, getXdgCacheHomeExported } from '../config.mjs';

const execFileAsync = promisify(execFile);

async function commandExists(cmd) {
  // win32: which may not exist, use `where`
  if (process.platform === 'win32') {
    try {
      await execFileAsync('where', [cmd], { timeout: 1000 });
      return true;
    } catch {}
  } else {
    try {
      await execFileAsync('which', [cmd], { timeout: 1000 });
      return true;
    } catch {}
  }
  try {
    await execFileAsync('sh', ['-c', `command -v ${cmd} >/dev/null 2>&1`], { timeout: 1000 });
    return true;
  } catch { return false; }
}

async function isPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', (err) => {
      if (err.code === 'EADDRINUSE') resolve(false);
      else resolve(false);
    });
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, host);
  });
}

export async function cmdDoctor(flags = {}) {
  const checks = [];
  const ok = (name, msg, details) => checks.push({ name, ok: true, msg, details });
  const warn = (name, msg, details) => checks.push({ name, ok: false, warn: true, msg, details });
  const fail = (name, msg, details) => checks.push({ name, ok: false, msg, details });

  // legacy devflow dirs — clean-break rename, no auto-migration
  try {
  	const cfgBase = getXdgConfigHomeExported();
  	const cacheBase = getXdgCacheHomeExported();
  	const legacyCfg = path.join(cfgBase, 'devflow');
  	const legacyCache = path.join(cacheBase, 'devflow');
  	const newCfgDir = path.join(cfgBase, 'grom');
  	let newEmpty = true;
  	try {
  		if (fs.existsSync(newCfgDir)) newEmpty = fs.readdirSync(newCfgDir).length === 0;
  	} catch { newEmpty = true; }
  	if (newEmpty) {
  		if (fs.existsSync(legacyCfg)) warn('legacy', `legacy devflow config/cache detected at ${legacyCfg} — clean-break rename; run \`grom init\` to recreate or manually move files`);
  		else if (fs.existsSync(legacyCache)) warn('legacy', `legacy devflow config/cache detected at ${legacyCache} — clean-break rename; run \`grom init\` to recreate or manually move files`);
  	}
  } catch {}

  // config
  let config = null;
  let configPath = getConfigPath();
  try {
    config = loadConfig();
    const errors = validateConfig(config);
    if (errors.length) {
      for (const e of errors) fail('config', e);
    } else {
      ok('config', `valid (${configPath})`);
    }
  } catch (e) {
    fail('config', `failed to load: ${e.message}`, { path: configPath });
  }

  // scanRoots
  if (config) {
    const roots = config.scanRoots || [];
    if (!roots.length) warn('scanRoots', 'empty — set scanRoots to enable auto-discovery');
    else {
      for (const r of roots) {
        const expanded = r.replace(/^~/, os.homedir());
        if (fs.existsSync(expanded)) ok('scanRoots', `exists: ${r}`);
        else warn('scanRoots', `missing dir: ${r} → ${expanded} (skipped, not fatal)`);
      }
    }
  }

  // hosts/notify validation already covered via config validate

  // git
  if (await commandExists('git')) ok('git', 'found on PATH');
  else fail('git', 'not found on PATH — required for worktrees');

  // ssh
  if (await commandExists('ssh')) ok('ssh', 'found on PATH');
  else warn('ssh', 'not found on PATH — needed for ssh-pull deploy');

  // gh / glab / bb
  const hasGh = await commandExists('gh');
  const hasGlab = await commandExists('glab');
  const hasBb = await commandExists('bb');
  if (hasGh) ok('gh', 'found (github CLI)');
  else warn('gh', 'not found — needed if bugs/scm=github');
  if (hasGlab) ok('glab', 'found (gitlab CLI)');
  else if (config?.defaults?.scm === 'gitlab' || Object.values(config?.hosts || {}).includes('gitlab')) warn('glab', 'not found — needed if scm=gitlab or hosts maps to gitlab');
  if (hasBb) ok('bb', 'found (bitbucket CLI)');
  else if (config?.defaults?.scm === 'bitbucket') warn('bb', 'not found — needed if scm=bitbucket');

  // detail CLI if bugs=detail
  const needsDetail = config?.defaults?.bugs === 'detail' || Object.values(config?.repos || {}).some(v => v.bugs === 'detail');
  if (needsDetail) {
    if (await commandExists('detail')) ok('detail', 'found (detail CLI)');
    else fail('detail', 'detail CLI not found — install detail or set defaults.bugs=github');
  } else {
    if (await commandExists('detail')) ok('detail', 'found (optional, not required for github)');
    else ok('detail', 'not required (bugs=github)');
  }

  // notify probe
  try {
    const { resolveNotifier } = await import('../notify.mjs');
    const notifier = resolveNotifier(config, null);
    if (notifier === 'off' || notifier === null) ok('notify', 'disabled (notify: off)');
    else if (notifier === 'auto') {
      const hasOsa = await commandExists('osascript');
      const hasNotifySend = await commandExists('notify-send');
      if (hasOsa) ok('notify', 'auto → osascript');
      else if (hasNotifySend) ok('notify', 'auto → notify-send');
      else ok('notify', 'auto → noop (no osascript/notify-send, notifications disabled)');
    } else {
      ok('notify', `configured: ${typeof notifier === 'string' ? notifier : notifier.type}`);
    }
  } catch (e) {
    warn('notify', `probe failed: ${e.message}`);
  }

  // auth
  try {
    const envToken = process.env.GROM_TOKEN;
    const fileToken = config?.serve?.token;
    const hasEnv = !!(envToken && envToken.trim());
    const hasFile = !!(fileToken && String(fileToken).trim());
    if (!hasEnv && !hasFile) {
      ok('auth', 'disabled (no token — local only, add GROM_TOKEN for VPS)');
    } else {
      const activeToken = hasEnv ? envToken.trim() : String(fileToken).trim();
      if (hasEnv && hasFile) warn('auth', 'token in both env and config file — env wins (prefer env, remove file token)');
      else if (hasFile && !hasEnv) warn('auth', 'token from config file (less secure) — prefer GROM_TOKEN env var');
      else ok('auth', 'enabled (token from env)');
      if (activeToken.length < 16) fail('auth', `token too short (${activeToken.length} chars) — must be ≥16`);
      else ok('auth', `token length ok (${activeToken.length} chars)`);
      if (config?.serve?.token && String(config.serve.token).trim() && String(config.serve.token).trim().length < 16) {
        // already reported via validateConfig but surface again
      }
      // note about proxy bypass
      ok('auth', 'loopback bypass: direct 127.0.0.1/::1 without X-Forwarded-* bypasses auth; proxied requests require token');
    }
    if (config?.auth && config.auth.mode && config.auth.mode !== 'token') fail('auth', `auth.mode must be "token" (got "${config.auth.mode}")`);
    // also check forgejo hose
    const hasForgejo = Object.values(config?.hosts || {}).some(v => String(v).toLowerCase() === 'forgejo' || String(v).toLowerCase() === 'gitea');
    if (hasForgejo) {
      const hasForgejoToken = !!(process.env.FORGEJO_TOKEN || process.env.GITEA_TOKEN);
      if (hasForgejoToken) ok('auth', 'forgejo token present (FORGEJO_TOKEN/GITEA_TOKEN)');
      else warn('auth', 'hosts maps to forgejo but no FORGEJO_TOKEN/GITEA_TOKEN — will try unauthenticated');
    }
  } catch (e) {
    warn('auth', `probe failed: ${e.message}`);
  }

  // port availability
  const serveHost = config?.serve?.host || '127.0.0.1';
  const servePort = config?.serve?.port || 4747;
  const envPort = process.env.GROM_PORT ? parseInt(process.env.GROM_PORT, 10) : null;
  const envHost = process.env.GROM_HOST || null;
  const checkHost = envHost || serveHost;
  const checkPort = Number.isFinite(envPort) ? envPort : servePort;
  const free = await isPortFree(checkPort, checkHost);
  if (free) ok('port', `${checkHost}:${checkPort} available`);
  else warn('port', `${checkHost}:${checkPort} in use — grom serve may fail (try --port or stop existing)`);

  // scan verifier health — surfaces free-limit / fallback signal from scan.log
  // tails (read-only, warn-only; never fails doctor)
  try {
    const { readAllVerifierHealth } = await import('../scan/health.mjs');
    const health = readAllVerifierHealth(config, { windowMs: 24 * 60 * 60 * 1000 });
    if (!health.perRepo.length) {
      ok('scan-verifier', 'no recent verifier runs (scan idle or verifierModel unset)');
    } else {
      const bad = health.perRepo.filter(h => h.quotaHit || h.consecutiveFailures >= 3 || h.fallbackRate > 0.5);
      if (!bad.length) {
        ok('scan-verifier', `healthy — ${health.summary.totalAttempts} verifier call(s) in 24h across ${health.perRepo.length} repo(s), ${health.summary.totalFallbacks} fallback(s)`);
      } else {
        for (const h of bad) {
          const costNote = h.fallbackToPaid ? (h.fallbackIsGo ? ' (costing Go)' : ' (costing paid usage)') : '';
          if (h.quotaHit) {
            const noun = h.quotaCode === 'rate_limit' ? 'hit rate limit (429)' : 'hit free limit (429 quota)';
            warn('scan-verifier', `${h.repo}: verifier ${h.lastError?.model || 'verifier'} ${noun} — ${h.fallbackAttempts} fallback(s) to ${h.fallbackModel || 'scan.model'} in 24h${costNote}`, { endpoint: h.lastError?.endpoint, model: h.lastError?.model, lastAt: h.lastError?.at, hint: 'switch scan.verifierModel to a paid model or set it null to disable' });
          } else {
            const last = h.lastError
              ? `${(h.lastError?.code || 'error')}: ${(h.lastError?.message || '').slice(0, 80)}`
              : h.lastFallback?.reason
                ? `fallback reason: ${h.lastFallback.reason.slice(0, 80)}`
                : 'no error detail in window (failures aged out)';
            const details = {};
            const fAt = h.lastError?.at || h.lastFallback?.at;
            const fEndpoint = h.lastError?.endpoint;
            const fModel = h.lastError?.model || h.lastFallback?.model;
            if (fEndpoint) details.endpoint = fEndpoint;
            if (fModel) details.model = fModel;
            if (fAt) details.lastAt = fAt;
            warn('scan-verifier', `${h.repo}: verifier falling back (${Math.round(h.fallbackRate * 100)}% fallback, ${h.consecutiveFailures} consecutive failures${h.uncertainFallbacks ? `, ${h.uncertainFallbacks} uncertain` : ''}) — last: ${last}`, details);
          }
        }
      }
    }
  } catch (e) {
    warn('scan-verifier', `probe failed: ${e.message}`);
  }

  // summary
  const hasFail = checks.some(c => !c.ok && !c.warn);
  const hasWarn = checks.some(c => c.warn);

  if (flags.json) {
    console.log(JSON.stringify({ ok: !hasFail, checks }, null, 2));
  } else {
    for (const c of checks) {
      const icon = c.ok ? '✓' : c.warn ? '⚠' : '✗';
      const color = c.ok ? '\x1b[32m' : c.warn ? '\x1b[33m' : '\x1b[31m';
      const reset = '\x1b[0m';
      console.log(`${color}${icon}${reset} ${c.name}: ${c.msg}`);
      if (c.details && typeof c.details === 'object') {
        for (const [k,v] of Object.entries(c.details)) console.log(`    ${k}: ${v}`);
      }
    }
    console.log('');
    if (hasFail) console.log('doctor: FAIL — fix errors above');
    else if (hasWarn) console.log('doctor: OK with warnings');
    else console.log('doctor: OK — all checks passed');
  }
  if (hasFail) process.exitCode = 1;
}
