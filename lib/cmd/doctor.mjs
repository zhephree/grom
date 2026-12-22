import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { execFileLogged as execFileAsync } from '../exec.mjs';
import { loadConfig, validateConfig, getConfigPath, getXdgConfigHomeExported, getXdgCacheHomeExported } from '../config.mjs';
import { getMondayConfig } from '../bugs/monday-config.mjs';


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

  // approvals policies (.grom/approvals.json from each repo's default branch)
  if (config) {
    try {
      const { readApprovalsPolicy, APPROVALS_FILE } = await import('../approvals.mjs');
      const repoPaths = [];
      for (const [name, rc] of Object.entries(config.repos || {})) {
        if (!rc?.path) continue;
        const p = String(rc.path).replace(/^~(?=$|\/)/, os.homedir());
        try {
          if (fs.existsSync(p)) repoPaths.push([name, p]);
        } catch {}
      }
      for (const [name, repoPath] of repoPaths) {
        const loaded = await readApprovalsPolicy(repoPath);
        if (!loaded.exists && !loaded.errors?.length) continue;
        if (loaded.errors?.length) {
          fail('approvals', `${name}: ${APPROVALS_FILE} invalid in ${loaded.ref || 'default branch'} — ${loaded.errors.join('; ')}`, { path: repoPath });
          continue;
        }
        const p = loaded.policy;
        const rules = Array.isArray(p?.rules) ? p.rules.length : 0;
        const details = { path: repoPath, ref: loaded.ref, mode: p?.mode || 'shadow', minSeats: p?.minSeats ?? 1, rules };
        if ((p?.minSeats ?? 1) === 0) {
          warn('approvals', `${name}: ${p?.mode || 'shadow'}, minSeats 0 — auto-merge could land with no sign-off`, details);
        } else {
          ok('approvals', `${name}: ${p?.mode || 'shadow'}, minSeats ${p?.minSeats ?? 1}, ${rules} rule${rules === 1 ? '' : 's'}`, details);
        }
      }
    } catch (e) {
      warn('approvals', `policy probe failed: ${e.message || e}`);
    }
  }

  // hosts/notify validation already covered via config validate

  // git
  if (await commandExists('git')) ok('git', 'found on PATH');
  else fail('git', 'not found on PATH — required for worktrees');

  // ssh
  if (await commandExists('ssh')) ok('ssh', 'found on PATH');
  else warn('ssh', 'not found on PATH — needed for ssh-pull deploy');

  // gh / glab / bkt
  const hasGh = await commandExists('gh');
  const hasGlab = await commandExists('glab');
  const hasBkt = await commandExists('bkt');
  if (hasGh) ok('gh', 'found (github CLI)');
  else warn('gh', 'not found — needed if bugs/scm=github');
  if (hasGlab) ok('glab', 'found (gitlab CLI)');
  else {
    const glabNeeded = config?.defaults?.scm === 'gitlab' || config?.defaults?.bugs === 'gitlab'
      || Object.values(config?.hosts || {}).includes('gitlab')
      || Object.values(config?.repos || {}).some(v => v?.scm === 'gitlab' || v?.bugs === 'gitlab');
    if (glabNeeded) warn('glab', 'not found — needed if bugs/scm=gitlab or hosts maps to gitlab');
  }
  if (hasBkt) ok('bkt', 'found (bitbucket CLI)');
  else if (config?.defaults?.scm === 'bitbucket') warn('bkt', 'not found — brew install bitbucket-cli (https://github.com/avivsinai/bitbucket-cli)');

  // configured agent CLI(s) — Fix/autofix, chaperone and scan
  if (config) {
    try {
      const { getAgentConfig, AGENT_PRESETS } = await import('../agent/index.mjs');
      const { getScanConfig } = await import('../config.mjs');
      const wanted = new Map();
      const add = (cmd, source) => {
        const c = String(cmd || '').trim();
        if (!c) return;
        if (!wanted.has(c)) wanted.set(c, new Set());
        wanted.get(c).add(source);
      };
      const cmdFromRaw = (raw) => {
        if (typeof raw === 'string') {
          const preset = AGENT_PRESETS[raw];
          return preset ? preset.command : raw;
        }
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) return String(raw.command || 'opencode');
        return null;
      };
      try { add(getAgentConfig(null, config).command, 'defaults.agent'); } catch (e) { warn('agent', `invalid defaults.agent: ${e.message}`); }
      for (const repo of Object.keys(config.repos || {})) {
        try { add(getAgentConfig(repo, config).command, `${repo}.agent`); } catch (e) { warn('agent', `${repo}: invalid agent: ${e.message}`); }
        try {
          const sc = getScanConfig(repo, config);
          if (sc.enabled) add(cmdFromRaw(sc.agent), `${repo}.scan.agent`);
        } catch {}
      }
      try {
        const gs = getScanConfig(null, config);
        if (gs.enabled) add(cmdFromRaw(gs.agent), 'scan.agent');
      } catch {}
      for (const [cmd, sources] of wanted) {
        const src = [...sources].join(', ');
        if (await commandExists(cmd)) ok('agent', `${cmd} found (${src})`);
        else warn('agent', `${cmd} not found — needed for Fix/autofix/chaperone/scan (${src}); install it or set the agent to one you use`);
      }
    } catch (e) {
      warn('agent', `probe failed: ${e.message}`);
    }
  }

  // detail CLI if bugs=detail
  const needsDetail = config?.defaults?.bugs === 'detail' || Object.values(config?.repos || {}).some(v => v.bugs === 'detail');
  if (needsDetail) {
    if (await commandExists('detail')) ok('detail', 'found (detail CLI)');
    else fail('detail', 'detail CLI not found — install detail or set defaults.bugs=github');
  } else {
    if (await commandExists('detail')) ok('detail', 'found (optional, not required for github)');
    else ok('detail', 'not required (bugs=github)');
  }

  // monday.com is API-only — configured repos need a board id and an API token in env
  const mondayRepos = Object.entries(config?.repos || {})
    .filter(([repo, v]) => String(v?.bugs || config?.defaults?.bugs || '').toLowerCase() === 'monday' || v?.monday != null)
    .map(([repo]) => repo);
  if (mondayRepos.length) {
    const missingBoard = mondayRepos.filter((repo) => !getMondayConfig(repo, config)?.boardId);
    if (missingBoard.length) fail('monday', `missing monday.boardId for ${missingBoard.join(', ')}`);
    else ok('monday', `configured for ${mondayRepos.join(', ')}`);
    if (process.env.MONDAY_API_TOKEN || process.env.MONDAY_TOKEN) ok('monday-token', 'MONDAY_API_TOKEN is set');
    else fail('monday-token', 'MONDAY_API_TOKEN not set — required for bugs=monday');
  }

  // local Apple Foundation Models (optional model alias apple-fm)
  try {
    const { probeAppleFoundationModel, configUsesAppleFm } = await import('../apple-fm/index.mjs');
    const status = await probeAppleFoundationModel();
    const configured = configUsesAppleFm(config);
    if (status.available) {
      const bits = [status.osVersion, status.variant, Number(status.contextSize) > 0 ? `${status.contextSize} tokens` : null].filter(Boolean);
      ok('apple-fm', `available${bits.length ? ` (${bits.join(' · ')})` : ''} — model fields can use apple-fm`);
    } else {
      const detail = `${status.reason}${status.error ? ` — ${status.error}` : ''}`;
      if (configured) warn('apple-fm', `configured but unavailable (${detail})`);
      else ok('apple-fm', `unavailable (${detail}) — optional local model for text/scan/verifier on macOS 26+ with Apple Intelligence`);
    }
  } catch (e) {
    warn('apple-fm', `probe failed: ${e.message}`);
  }

  // notify probe
  try {
    const { resolveNotifier } = await import('../notify.mjs');
    const notifier = resolveNotifier(config, null);
    if (notifier === 'off' || notifier === null) ok('notify', 'disabled (notify: off)');
    else if (notifier === 'auto') {
      const hasOsa = await commandExists('osascript');
      const hasNotifySend = await commandExists('notify-send');
      if (hasOsa) ok('notify', `auto → osascript${(await commandExists('terminal-notifier')) ? ' + terminal-notifier (click-through)' : ''}`);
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
