import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileLogged as execFileAsync } from './exec.mjs';
import { loadConfig, saveConfig, validateConfig, getConfigPath, defaultConfig, getIssueSync } from './config.mjs';
import { findLocalRepos, parseRemote, getScmForHost } from './discover.mjs';
import { getAgentConfig } from './agent/index.mjs';

const CANDIDATE_ROOTS = [
  '~/code', '~/src', '~/projects', '~/dev', '~/work', '~/repos', '~/git', '~/github',
  '~/Developer', '~/Documents/GitHub', '~/Documents/projects', '~/Documents/code',
];
const VALID_STORAGE = new Set(['local', 'in-repo', 'sidecar']);

function expandHome(p) {
  return String(p || '').replace(/^~(?=$|\/)/, os.homedir());
}

export function detectCandidateScanRoots() {
  const found = [];
  for (const root of CANDIDATE_ROOTS) {
    try {
      if (fs.existsSync(expandHome(root)) && fs.statSync(expandHome(root)).isDirectory()) found.push(root);
    } catch {}
  }
  return found;
}

async function commandExists(cmd) {
  try {
    if (process.platform === 'win32') await execFileAsync('where', [cmd], { timeout: 1200 });
    else await execFileAsync('which', [cmd], { timeout: 1200 });
    return true;
  } catch { return false; }
}

async function ghAuthStatus() {
  try {
    await execFileAsync('gh', ['auth', 'status'], { timeout: 3000 });
    return { ok: true, detail: 'signed in' };
  } catch (e) {
    return { ok: false, detail: 'not signed in' };
  }
}

async function glabAuthStatus() {
  try {
    await execFileAsync('glab', ['auth', 'status'], { timeout: 4000 });
    return { ok: true, detail: 'signed in' };
  } catch {
    return { ok: false, detail: 'not signed in' };
  }
}

async function bktAuthStatus() {
  try {
    const r = await execFileAsync('bkt', ['auth', 'status', '--json'], { timeout: 4000 });
    let data = null;
    try { data = JSON.parse(String(r.stdout || '{}')); } catch { data = null; }
    const hosts = Array.isArray(data?.hosts) ? data.hosts.length : 0;
    const contexts = Array.isArray(data?.contexts) ? data.contexts.length : 0;
    return { ok: hosts > 0 || contexts > 0, detail: hosts > 0 || contexts > 0 ? 'host configured' : 'no Bitbucket hosts configured' };
  } catch {
    return { ok: false, detail: 'not signed in' };
  }
}

async function detailAuthStatus() {
  try {
    await execFileAsync('detail', ['auth', 'status'], { timeout: 4000 });
    return { ok: true, detail: 'authenticated' };
  } catch {
    return { ok: false, detail: 'not signed in' };
  }
}

async function commandVersion(cmd, args = ['--version']) {
  try {
    const r = await execFileAsync(cmd, args, { timeout: 1500 });
    return String(r.stdout || '').trim().split(/\r?\n/)[0] || null;
  } catch { return null; }
}

function readPreview(file, max = 1600) {
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    return text.length > max ? `${text.slice(0, max)}\n…` : text;
  } catch { return ''; }
}

function providerSet(config, opts = {}) {
  const defaults = config?.defaults || {};
  if (opts?.providers && typeof opts.providers === 'object') {
    return {
      bugs: new Set(Array.from(opts.providers.bugs || []).map(String).filter(Boolean)),
      scm: new Set(Array.from(opts.providers.scm || []).map(String).filter(Boolean)),
    };
  }
  const list = Array.isArray(opts?.repos) ? opts.repos : Object.values(config?.repos || {});
  const bugs = new Set();
  const scm = new Set();
  if (!list.length) {
    bugs.add(defaults.bugs || 'github');
    scm.add(defaults.scm || 'github');
    return { bugs, scm };
  }
  for (const r of list) {
    const b = r?.bugs || defaults.bugs || 'github';
    const s = r?.scm || defaults.scm || 'github';
    if (b) bugs.add(b);
    if (s) scm.add(s);
  }
  return { bugs, scm };
}

export async function probeTools(config, opts = {}) {
  const checks = [];
  const add = (check) => checks.push({ blocking: false, ...check });
  const { bugs, scm } = providerSet(config, opts);
  const needed = (p) => bugs.has(p) || scm.has(p);

  if (await commandExists('git')) {
    const raw = await commandVersion('git');
    const version = raw ? raw.replace(/^git version\s+/i, '').split(/\s+/)[0] : null;
    add({ id: 'git', label: 'Git', status: 'ready', detail: 'found on PATH', version, requiredFor: 'local repos and worktrees' });
  }
  else add({ id: 'git', label: 'Git', status: 'missing', detail: 'not found on PATH — required for local repos and worktrees', command: 'brew install git', requiredFor: 'local repos and worktrees' });

  if (needed('github')) {
    if (!(await commandExists('gh'))) {
      add({ id: 'gh', label: 'GitHub CLI', status: 'missing', detail: 'not found — needed for GitHub issues and pull requests', command: 'brew install gh', requiredFor: 'GitHub' });
    } else {
      add({ id: 'gh', label: 'GitHub CLI', status: 'ready', detail: 'found on PATH', requiredFor: 'GitHub' });
      const auth = await ghAuthStatus();
      if (auth.ok) add({ id: 'gh-auth', label: 'GitHub sign-in', status: 'ready', detail: auth.detail, requiredFor: 'GitHub' });
      else add({ id: 'gh-auth', label: 'GitHub sign-in', status: 'needs-auth', detail: 'not signed in — run gh auth login', command: 'gh auth login', requiredFor: 'GitHub' });
    }
  }
  if (needed('gitlab')) {
    if (await commandExists('glab')) {
      add({ id: 'glab', label: 'GitLab CLI', status: 'ready', detail: 'found on PATH', requiredFor: 'GitLab' });
      const auth = await glabAuthStatus();
      if (auth.ok) add({ id: 'glab-auth', label: 'GitLab sign-in', status: 'ready', detail: auth.detail, requiredFor: 'GitLab' });
      else add({ id: 'glab-auth', label: 'GitLab sign-in', status: 'needs-auth', detail: 'not signed in — run glab auth login', command: 'glab auth login', requiredFor: 'GitLab' });
    } else {
      add({ id: 'glab', label: 'GitLab CLI', status: 'missing', detail: 'not found — needed for GitLab issues and merge requests', command: 'brew install glab', requiredFor: 'GitLab' });
    }
  }
  if (needed('bitbucket')) {
    if (await commandExists('bkt')) {
      add({ id: 'bkt', label: 'Bitbucket CLI', status: 'ready', detail: 'found on PATH', requiredFor: 'Bitbucket' });
      const auth = await bktAuthStatus();
      if (auth.ok) add({ id: 'bkt-auth', label: 'Bitbucket sign-in', status: 'ready', detail: auth.detail, requiredFor: 'Bitbucket' });
      else add({ id: 'bkt-auth', label: 'Bitbucket sign-in', status: 'needs-auth', detail: 'no Bitbucket host configured — run bkt auth login', command: 'bkt auth login https://bitbucket.org --kind cloud --web', requiredFor: 'Bitbucket' });
    } else {
      add({ id: 'bkt', label: 'Bitbucket CLI', status: 'missing', detail: 'not found — needed for Bitbucket repositories', command: 'brew install bitbucket-cli', requiredFor: 'Bitbucket' });
    }
  }
  if (needed('detail')) {
    if (await commandExists('detail')) {
      add({ id: 'detail', label: 'Detail CLI', status: 'ready', detail: 'found on PATH', requiredFor: 'Detail issues' });
      const auth = await detailAuthStatus();
      if (auth.ok) add({ id: 'detail-auth', label: 'Detail sign-in', status: 'ready', detail: auth.detail, requiredFor: 'Detail issues' });
      else add({ id: 'detail-auth', label: 'Detail sign-in', status: 'needs-auth', detail: 'not signed in — run detail auth login', command: 'detail auth login', requiredFor: 'Detail issues' });
    } else {
      add({ id: 'detail', label: 'Detail CLI', status: 'missing', detail: 'not found — install detail or choose another issue source', requiredFor: 'Detail issues' });
    }
  }
  if (needed('forgejo')) {
    const token = process.env.FORGEJO_TOKEN || process.env.GITEA_TOKEN || process.env.FORGE_TOKEN;
    if (token) add({ id: 'forgejo-token', label: 'Forgejo token', status: 'ready', detail: 'FORGEJO_TOKEN is set', requiredFor: 'Forgejo' });
    else add({ id: 'forgejo-token', label: 'Forgejo token', status: 'needs-auth', detail: 'FORGEJO_TOKEN / GITEA_TOKEN not set — API calls will be unauthenticated', command: 'export FORGEJO_TOKEN=...', requiredFor: 'Forgejo' });
  }
  if (needed('monday')) {
    const token = process.env.MONDAY_API_TOKEN || process.env.MONDAY_TOKEN;
    if (token) add({ id: 'monday-token', label: 'Monday.com token', status: 'ready', detail: 'MONDAY_API_TOKEN is set', requiredFor: 'Monday.com' });
    else add({ id: 'monday-token', label: 'Monday.com token', status: 'needs-auth', detail: 'MONDAY_API_TOKEN / MONDAY_TOKEN not set — required for Monday.com boards', command: 'export MONDAY_API_TOKEN=...', requiredFor: 'Monday.com' });
  }

  try {
    const agent = getAgentConfig(null, config);
    const cmd = String(agent?.command || 'opencode');
    if (await commandExists(cmd)) add({ id: 'agent', label: 'Agent CLI', status: 'ready', detail: `configured agent: ${cmd}`, requiredFor: 'autofix and PR follow-ups' });
    else add({ id: 'agent', label: 'Agent CLI', status: 'missing', detail: `configured agent ${cmd} not found — needed for autofix and PR follow-ups`, command: `install ${cmd}`, requiredFor: 'autofix and PR follow-ups' });
  } catch (e) {
    add({ id: 'agent', label: 'Agent CLI', status: 'missing', detail: `could not resolve configured agent: ${e.message}`, requiredFor: 'autofix and PR follow-ups' });
  }
  return checks;
}

export function detectTeamConventions(repoPath) {
  const files = [];
  const root = repoPath ? expandHome(repoPath) : null;
  if (!root || !fs.existsSync(root)) return { found: false, files };
  const gromDir = path.join(root, '.grom');
  if (!fs.existsSync(gromDir)) return { found: false, files };

  const approvals = path.join(gromDir, 'approvals.json');
  if (fs.existsSync(approvals)) {
    let summary = 'Approvals policy';
    try {
      const p = JSON.parse(fs.readFileSync(approvals, 'utf8'));
      const mode = p?.mode || 'shadow';
      const rules = Array.isArray(p?.rules) ? p.rules.length : 0;
      summary = `Approvals policy · ${mode} mode · ${rules} rule${rules === 1 ? '' : 's'}`;
    } catch { summary = 'Approvals policy · invalid JSON'; }
    files.push({ path: '.grom/approvals.json', kind: 'approvals', summary, preview: readPreview(approvals) });
  }
  const ship = path.join(gromDir, 'ship.md');
  if (fs.existsSync(ship)) {
    try {
      const lines = fs.readFileSync(ship, 'utf8').split(/\r?\n/).filter(Boolean).length;
      files.push({ path: '.grom/ship.md', kind: 'ship', summary: `Ship conventions · ${lines} line${lines === 1 ? '' : 's'}`, preview: readPreview(ship) });
    } catch { files.push({ path: '.grom/ship.md', kind: 'ship', summary: 'Ship conventions' }); }
  }
  const instructions = path.join(gromDir, 'instructions');
  if (fs.existsSync(instructions) && fs.statSync(instructions).isDirectory()) {
    let names = [];
    try { names = fs.readdirSync(instructions).filter(f => !f.startsWith('.')); } catch {}
    const count = names.length;
    files.push({ path: '.grom/instructions/', kind: 'instructions', summary: `Issue & PR instructions · ${count} file${count === 1 ? '' : 's'}`, preview: names.map(n => `.grom/instructions/${n}`).join('\n') });
  }
  return { found: files.length > 0, files };
}

async function cwdCheckout(config, cwd = process.cwd()) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { timeout: 2000 });
    const top = stdout.trim();
    if (!top) return null;
    let fullName = null;
    let host = null;
    try {
      const { stdout: origin } = await execFileAsync('git', ['-C', top, 'remote', 'get-url', 'origin'], { timeout: 2000 });
      const parsed = parseRemote(origin, config);
      if (parsed) { fullName = parsed.fullName; host = parsed.host; }
    } catch {}
    return { path: top, fullName, host };
  } catch { return null; }
}

export async function discoverOnboardingRepos(config, { cwd = null } = {}) {
  const existingRoots = Array.isArray(config?.scanRoots) ? config.scanRoots : [];
  const roots = existingRoots.length ? existingRoots : detectCandidateScanRoots();
  const byPath = new Map();
  let findings = [];
  try { findings = await findLocalRepos(roots, 4, config); } catch {}
  const cur = cwd ? await cwdCheckout(config, cwd) : null;
  if (cur?.path && !findings.some(f => f.path === cur.path)) findings.push({ ...cur, origin: null, scm: null });
  for (const f of findings) {
    if (!f?.path || !f?.fullName) continue;
    byPath.set(f.path, f);
  }
  const repos = new Map();
  for (const [p, f] of byPath) {
    const existing = config?.repos?.[f.fullName];
    const conventions = detectTeamConventions(p);
    const host = f.host || existing?.host || null;
    const inferredScm = f.scm || (host ? getScmForHost(host, config) : null);
    repos.set(f.fullName, {
      fullName: f.fullName,
      path: p,
      host,
      bugs: existing?.bugs || config?.defaults?.bugs || 'github',
      scm: existing?.scm || inferredScm || config?.defaults?.scm || 'github',
      tracked: !!existing,
      discovered: true,
      teamConfigured: conventions.found,
      conventions,
      issueSync: getIssueSync(f.fullName, config),
    });
  }
  for (const [fullName, rc] of Object.entries(config?.repos || {})) {
    if (repos.has(fullName)) continue;
    const p = rc?.path ? expandHome(rc.path) : null;
    const conventions = p ? detectTeamConventions(p) : { found: false, files: [] };
    repos.set(fullName, {
      fullName, path: p, host: null,
      bugs: rc.bugs || config.defaults?.bugs || 'github',
      scm: rc.scm || config.defaults?.scm || 'github',
      tracked: true, discovered: false,
      teamConfigured: conventions.found, conventions,
      issueSync: getIssueSync(fullName, config),
    });
  }
  const list = [...repos.values()].sort((a, b) => Number(b.tracked) - Number(a.tracked) || a.fullName.localeCompare(b.fullName));
  return {
    repos: list,
    scanRoots: existingRoots,
    suggestedScanRoots: existingRoots.length ? existingRoots : roots,
    cwd,
  };
}

function safeConfigSummary(config) {
  const d = config?.defaults || {};
  return {
    scanRoots: Array.isArray(config?.scanRoots) ? [...config.scanRoots] : [],
    defaults: {
      bugs: d.bugs || 'github',
      scm: d.scm || 'github',
      agent: typeof d.agent === 'string' ? d.agent : (d.agent?.command || 'opencode'),
      issueSync: { ...(d.issueSync || { mode: 'local', repo: null, intervalMinutes: 15 }) },
    },
    trackedRepos: Object.keys(config?.repos || {}),
    issueSync: Object.fromEntries(Object.keys(config?.repos || {}).map(r => [r, getIssueSync(r, config)])),
  };
}

export async function buildOnboardingState({ config, cwd = null, scanRoots = null } = {}) {
  const configPath = getConfigPath();
  const exists = fs.existsSync(configPath);
  let cfg = config;
  if (!cfg) {
    try { cfg = exists ? loadConfig() : defaultConfig(); } catch { cfg = defaultConfig(); }
  }
  if (Array.isArray(scanRoots)) {
    const roots = scanRoots.map(r => String(r || '').trim()).filter(Boolean);
    if (roots.length) cfg = { ...cfg, scanRoots: roots };
  }
  const discovered = await discoverOnboardingRepos(cfg, { cwd });
  const inUse = discovered.repos.filter(r => r.tracked);
  const checks = await probeTools(cfg, { repos: inUse.length ? inUse : discovered.repos });
  const cur = cwd ? await cwdCheckout(cfg, cwd) : null;
  const cwdRepo = cur?.fullName ? discovered.repos.find(r => r.fullName === cur.fullName) || null : null;
  const teamRepos = discovered.repos.filter(r => r.teamConfigured);
  return {
    configPath,
    configExists: exists,
    config: safeConfigSummary(cfg),
    scanRoots: discovered.scanRoots,
    suggestedScanRoots: discovered.suggestedScanRoots,
    repos: discovered.repos,
    checks,
    cwdRepo,
    teamRepos: teamRepos.map(r => r.fullName),
    suggestedTrack: (cwdRepo?.teamConfigured || teamRepos.length) ? 'team' : 'machine',
    storageOptions: [
      { mode: 'local', label: 'This machine', description: 'Private local store; nothing added to the checkout or shared with the team.' },
      { mode: 'in-repo', label: 'Per repo', description: 'grom issues are stored in each repo monitored by grom.' },
      { mode: 'sidecar', label: 'Dedicated issue repo', description: 'One private repo holds local issues for all your tracked repos.' },
    ],
  };
}

export function redactConfigForOnboarding(config) {
  const next = JSON.parse(JSON.stringify(config || {}));
  if (next.serve && typeof next.serve === 'object') {
    if (next.serve.token) next.serve.token = '***';
  }
  return next;
}

function normalizeSelectedRepos(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (typeof item === 'string') {
      if (item.trim()) out.push({ fullName: item.trim(), path: null });
    } else if (item && typeof item === 'object' && typeof item.fullName === 'string') {
      out.push({ fullName: item.fullName.trim(), path: item.path ? String(item.path) : null });
    }
  }
  return out;
}

function diffDefaults(before = {}, after = {}) {
  const changes = [];
  for (const key of ['bugs', 'scm', 'agent']) {
    const a = typeof before[key] === 'string' ? before[key] : (before[key]?.command || '');
    const b = typeof after[key] === 'string' ? after[key] : (after[key]?.command || '');
    if (a !== b) changes.push({ key, from: a || null, to: b || null });
  }
  return changes;
}

export function previewOnboardingPlan(plan = {}, opts = {}) {
  let current = opts.config;
  if (!current) {
    try { current = fs.existsSync(getConfigPath()) ? loadConfig() : defaultConfig(); } catch { current = defaultConfig(); }
  }
  const next = JSON.parse(JSON.stringify(current));
  const errors = [];
  const warnings = [];
  const track = plan.track === 'team' ? 'team' : plan.track === 'machine' ? 'machine' : null;
  if (plan.track && !track) errors.push('track must be machine or team');

  if (Array.isArray(plan.scanRoots)) {
    next.scanRoots = plan.scanRoots.map(s => String(s || '').trim()).filter(Boolean);
  } else if (!Array.isArray(next.scanRoots)) {
    next.scanRoots = [];
  }

  const selected = normalizeSelectedRepos(plan.repos);
  const selectedNames = [];
  const seen = new Set();
  for (const repo of selected) {
    if (!repo.fullName || !/^[^/\s]+\/[^/\s]+$/.test(repo.fullName)) {
      errors.push(`invalid repo "${repo.fullName}" (expected owner/repo)`);
      continue;
    }
    if (seen.has(repo.fullName)) continue;
    seen.add(repo.fullName);
    selectedNames.push(repo.fullName);
    const existing = next.repos?.[repo.fullName];
    if (!next.repos || typeof next.repos !== 'object') next.repos = {};
    const merged = { ...(existing || {}) };
    if (repo.path) merged.path = repo.path;
    if (plan.issueStorage && typeof plan.issueStorage === 'object' && plan.issueStorage.mode) {
      const mode = String(plan.issueStorage.mode);
      const syncRepo = plan.issueStorage.repo ? String(plan.issueStorage.repo).trim() : null;
      if (!VALID_STORAGE.has(mode)) errors.push(`issueSync.mode must be one of local|in-repo|sidecar (got "${mode}")`);
      else if (mode === 'sidecar' && !/^[^/\s]+\/[^/\s]+$/.test(syncRepo || '')) errors.push('issue repo (owner/repo) is required for dedicated issue repo storage');
      else {
        merged.issueSync = {
          ...(existing?.issueSync || {}),
          mode,
          repo: mode === 'sidecar' ? syncRepo : null,
          intervalMinutes: existing?.issueSync?.intervalMinutes ?? next.defaults?.issueSync?.intervalMinutes ?? 15,
        };
      }
    }
    next.repos[repo.fullName] = merged;
    if (merged.path && !fs.existsSync(expandHome(merged.path))) warnings.push(`no local checkout found for ${repo.fullName} at ${merged.path}`);
  }

  const defaultsIn = plan.defaults && typeof plan.defaults === 'object' ? plan.defaults : {};
  if (!next.defaults || typeof next.defaults !== 'object') next.defaults = {};
  for (const key of ['bugs', 'scm', 'agent']) {
    if (defaultsIn[key] != null && String(defaultsIn[key]).trim()) next.defaults[key] = String(defaultsIn[key]).trim();
  }

  const validation = validateConfig(next);
  for (const e of validation) if (!errors.includes(e)) errors.push(e);

  const beforeRepos = Object.keys(current.repos || {});
  const summary = {
    track,
    scanRoots: { before: Array.isArray(current.scanRoots) ? current.scanRoots : [], after: next.scanRoots || [] },
    selectedRepos: selectedNames,
    addedRepos: selectedNames.filter(n => !beforeRepos.includes(n)),
    updatedRepos: selectedNames.filter(n => beforeRepos.includes(n) && JSON.stringify(current.repos?.[n]) !== JSON.stringify(next.repos?.[n])),
    preservedRepos: beforeRepos.filter(n => !selectedNames.includes(n)),
    issueStorage: plan.issueStorage && plan.issueStorage.mode ? {
      mode: plan.issueStorage.mode,
      repo: plan.issueStorage.mode === 'sidecar' ? (plan.issueStorage.repo ? String(plan.issueStorage.repo).trim() : null) : null,
      appliedTo: selectedNames,
    } : null,
    defaults: diffDefaults(current.defaults || {}, next.defaults || {}),
    configPath: getConfigPath(),
  };
  return { ok: errors.length === 0, errors, warnings, summary, nextConfig: next };
}

export function saveOnboardingPlan(plan = {}, opts = {}) {
  const preview = previewOnboardingPlan(plan, opts);
  if (!preview.ok) return preview;
  saveConfig(preview.nextConfig);
  return {
    ok: true,
    errors: [],
    warnings: preview.warnings,
    summary: preview.summary,
    path: getConfigPath(),
    config: preview.nextConfig,
  };
}
