import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { validateMondayConfig, normalizeMondayConfig } from './bugs/monday-config.mjs';

function getXdgConfigHome() {
  if (process.env.XDG_CONFIG_HOME) return process.env.XDG_CONFIG_HOME;
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA;
    if (appData) return path.join(appData, 'grom');
  }
  return path.join(os.homedir(), '.config');
}
function getXdgCacheHome() {
  if (process.env.XDG_CACHE_HOME) return process.env.XDG_CACHE_HOME;
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) return path.join(localAppData, 'grom');
    const appData = process.env.APPDATA;
    if (appData) return path.join(appData, 'grom');
  }
  return path.join(os.homedir(), '.cache');
}

export function getXdgConfigHomeExported() { return getXdgConfigHome(); }
export function getXdgCacheHomeExported() { return getXdgCacheHome(); }

export function getXdgDataHome() {
	if (process.env.XDG_DATA_HOME) return process.env.XDG_DATA_HOME;
	if (process.platform === 'win32') {
		const lad = process.env.LOCALAPPDATA;
		if (lad) return path.join(lad, 'grom');
		const ad = process.env.APPDATA;
		if (ad) return path.join(ad, 'grom');
	}
	return path.join(os.homedir(), '.local/share');
}
function configPath() {
  return path.join(getXdgConfigHome(), 'grom/config.json');
}

// kept for backward compat — callers should use getConfigPath() each time
const CONFIG_PATH = configPath();

const DEFAULTS = {
  scanRoots: [],
  hosts: {},
  serve: { host: '127.0.0.1', port: 4747, token: null },
  auth: { mode: 'token' },
  notify: 'auto',
  repos: {},
  mcp: { enabled: false },
  ui: { theme: 'system', priorityScheme: 'classic', showNavStats: true, sounds: { enabled: false, volume: 0.5, pack: 'subtle', success: true, error: true, arrival: true, task: true } },
  defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: true, maxAutoDiscovered: 50, autofixModel: null, prGenerateModel: null, issueGenerateModel: null, autofixTimeout: '15m', includeScmIssues: false, includeGromIssues: true, issueSync: { mode: 'local', repo: null, intervalMinutes: 15 }, environments: null, autonomy: 'assist' },
  scan: {
    enabled: false,
    agent: 'opencode',
    model: null,
    verifierModel: null,
    verifierBatch: true,
    verifierEndpoint: null,
    verifierApiKeyEnv: null,
    maxFindingsPerScan: 5,
    limits: { maxPRsPerDay: 3, maxPRsPerTick: 2 },
    daemon: { intervalMinutes: 60, chunkSize: 50 },
    ignorePatterns: [],
    keepPromoted: false,
    categories: {
      'doc-drift': { enabled: true, schedule: 'diff-and-full', action: 'pr', minConfidence: 'medium', minSeverity: null, verifierModel: null, verifierBatch: true, verifierEndpoint: null, verifierApiKeyEnv: null },
      'dead-code': { enabled: true, schedule: 'full-only', action: 'pr', minConfidence: 'high', minSeverity: null, verifierModel: null, verifierBatch: true, verifierEndpoint: null, verifierApiKeyEnv: null },
      'security': { enabled: true, schedule: 'diff-and-full', action: 'issue', minConfidence: 'high', minSeverity: null, verifierModel: null, verifierBatch: true, verifierEndpoint: null, verifierApiKeyEnv: null },
      'a11y': { enabled: true, schedule: 'full-only', action: 'issue', minConfidence: 'medium', minSeverity: null, verifierModel: null, verifierBatch: true, verifierEndpoint: null, verifierApiKeyEnv: null },
      'defects': { enabled: false, schedule: 'off', action: 'issue', minConfidence: 'high', minSeverity: null, verifierModel: null, verifierBatch: true, verifierEndpoint: null, verifierApiKeyEnv: null },
    },
  },
};

export function defaultConfig() {
  return {
    scanRoots: [...DEFAULTS.scanRoots],
    hosts: { ...DEFAULTS.hosts },
    serve: { ...DEFAULTS.serve },
    auth: { ...DEFAULTS.auth },
    notify: DEFAULTS.notify,
    repos: {},
    mcp: { ...DEFAULTS.mcp },
    ui: { ...DEFAULTS.ui, sounds: { ...DEFAULTS.ui.sounds } },
    defaults: { ...DEFAULTS.defaults, issueSync: { ...DEFAULTS.defaults.issueSync } },
    scan: {
      ...DEFAULTS.scan,
      limits: { ...DEFAULTS.scan.limits },
      daemon: { ...DEFAULTS.scan.daemon },
      ignorePatterns: [...DEFAULTS.scan.ignorePatterns],
      categories: JSON.parse(JSON.stringify(DEFAULTS.scan.categories)),
    },
  };
}

export function getConfigPath() {
  return path.join(getXdgConfigHome(), 'grom/config.json');
}

function normalizeScmValue(v) {
  const lower = String(v).toLowerCase();
  if (lower === 'gitea') return 'forgejo';
  return lower;
}

export function getAuthToken(config) {
  const envToken = process.env.GROM_TOKEN;
  if (envToken && envToken.trim()) return envToken.trim();
  if (config?.serve?.token && typeof config.serve.token === 'string' && config.serve.token.trim()) return config.serve.token.trim();
  return null;
}

export function loadConfig() {
  const p = getConfigPath();
  if (!fs.existsSync(p)) return { scanRoots: [...DEFAULTS.scanRoots], hosts: { ...DEFAULTS.hosts }, serve: { ...DEFAULTS.serve }, auth: { ...DEFAULTS.auth }, notify: DEFAULTS.notify, repos: {}, mcp: { ...DEFAULTS.mcp }, ui: { ...DEFAULTS.ui }, defaults: { ...DEFAULTS.defaults }, scan: { enabled: DEFAULTS.scan.enabled, agent: DEFAULTS.scan.agent, model: DEFAULTS.scan.model, verifierModel: DEFAULTS.scan.verifierModel, verifierBatch: DEFAULTS.scan.verifierBatch, verifierEndpoint: DEFAULTS.scan.verifierEndpoint, verifierApiKeyEnv: DEFAULTS.scan.verifierApiKeyEnv, maxFindingsPerScan: DEFAULTS.scan.maxFindingsPerScan, daemon: { ...DEFAULTS.scan.daemon }, ignorePatterns: [...DEFAULTS.scan.ignorePatterns], keepPromoted: DEFAULTS.scan.keepPromoted, categories: JSON.parse(JSON.stringify(DEFAULTS.scan.categories)) } };
  try {
    const raw = fs.readFileSync(p, 'utf8');
    const parsed = JSON.parse(raw);
    // normalize gitea -> forgejo in hosts/defaults/repos for backwards compat
    if (parsed.hosts && typeof parsed.hosts === 'object') {
      for (const [k, v] of Object.entries(parsed.hosts)) {
        if (String(v).toLowerCase() === 'gitea') parsed.hosts[k] = 'forgejo';
      }
    }
    if (parsed.defaults?.scm && String(parsed.defaults.scm).toLowerCase() === 'gitea') parsed.defaults.scm = 'forgejo';
    if (parsed.defaults?.bugs && String(parsed.defaults.bugs).toLowerCase() === 'gitea') parsed.defaults.bugs = 'forgejo';
    if (parsed.repos && typeof parsed.repos === 'object') {
      for (const v of Object.values(parsed.repos)) {
        if (v.scm && String(v.scm).toLowerCase() === 'gitea') v.scm = 'forgejo';
        if (v.bugs && String(v.bugs).toLowerCase() === 'gitea') v.bugs = 'forgejo';
      }
    }
    // ui: merge with defaults, forgiving clamp at load (validation still errors on PUT)
    let ui = { ...DEFAULTS.ui };
    if (parsed.ui && typeof parsed.ui === 'object' && !Array.isArray(parsed.ui)) {
      const t = parsed.ui.theme;
      if (t === '' || t == null) ui.theme = 'system';
      else if (['light', 'dark', 'system'].includes(String(t))) ui.theme = String(t);
      else ui.theme = 'system';
      const ps = parsed.ui.priorityScheme;
      if (ps === '' || ps == null) ui.priorityScheme = 'classic';
      else if (VALID_PRIORITY_SCHEME.has(String(ps))) ui.priorityScheme = String(ps);
      else ui.priorityScheme = 'classic';
      const sns = parsed.ui.showNavStats;
      if (sns == null) ui.showNavStats = true;
      else if (typeof sns === 'boolean') ui.showNavStats = sns;
      else ui.showNavStats = true;
      ui.sounds = normalizeSounds(parsed.ui.sounds);
    }
    // mcp: merge with defaults, forgiving at load (validation errors on PUT)
    let mcp = { ...DEFAULTS.mcp };
    if (parsed.mcp && typeof parsed.mcp === 'object' && !Array.isArray(parsed.mcp)) {
      mcp = { enabled: parsed.mcp.enabled ?? DEFAULTS.mcp.enabled };
    }
    // scan: merge defaults with parsed, deep for categories/daemon/limits
    let scan = null;
    if (parsed.scan && typeof parsed.scan === 'object' && !Array.isArray(parsed.scan)) {
      scan = {
        enabled: parsed.scan.enabled ?? DEFAULTS.scan.enabled,
        agent: parsed.scan.agent !== undefined ? parsed.scan.agent : DEFAULTS.scan.agent,
        model: parsed.scan.model !== undefined ? (parsed.scan.model === '' ? null : parsed.scan.model) : DEFAULTS.scan.model,
        verifierModel: parsed.scan.verifierModel !== undefined ? (parsed.scan.verifierModel === '' ? null : parsed.scan.verifierModel) : DEFAULTS.scan.verifierModel,
        verifierBatch: parsed.scan.verifierBatch ?? DEFAULTS.scan.verifierBatch,
        verifierEndpoint: parsed.scan.verifierEndpoint !== undefined ? (parsed.scan.verifierEndpoint === '' ? null : parsed.scan.verifierEndpoint) : DEFAULTS.scan.verifierEndpoint,
        verifierApiKeyEnv: parsed.scan.verifierApiKeyEnv !== undefined ? (parsed.scan.verifierApiKeyEnv === '' ? null : parsed.scan.verifierApiKeyEnv) : DEFAULTS.scan.verifierApiKeyEnv,
        maxFindingsPerScan: parsed.scan.maxFindingsPerScan ?? DEFAULTS.scan.maxFindingsPerScan,
        limits: { ...DEFAULTS.scan.limits, ...(parsed.scan.limits || {}) },
        daemon: { ...DEFAULTS.scan.daemon, ...(parsed.scan.daemon || {}) },
        ignorePatterns: Array.isArray(parsed.scan.ignorePatterns) ? [...parsed.scan.ignorePatterns] : [...DEFAULTS.scan.ignorePatterns],
        keepPromoted: parsed.scan.keepPromoted ?? DEFAULTS.scan.keepPromoted,
        categories: {},
      };
      const defCats = DEFAULTS.scan.categories;
      const parsedCats = parsed.scan.categories || {};
      const allKeys = new Set([...Object.keys(defCats), ...Object.keys(parsedCats)]);
      for (const k of allKeys) {
        const def = defCats[k] || { enabled: true, schedule: 'off', action: 'issue', minConfidence: 'medium', verifierModel: null, verifierBatch: true, verifierEndpoint: null, verifierApiKeyEnv: null };
        const pv = parsedCats[k];
        if (pv && typeof pv === 'object' && !Array.isArray(pv)) {
          scan.categories[k] = { enabled: pv.enabled ?? def.enabled, schedule: pv.schedule ?? def.schedule, action: pv.action ?? def.action ?? 'issue', minConfidence: pv.minConfidence ?? def.minConfidence ?? 'medium', minSeverity: normalizeMinSeverity(pv.minSeverity, def.minSeverity ?? null), verifierModel: pv.verifierModel !== undefined ? (pv.verifierModel === '' ? null : pv.verifierModel) : (def.verifierModel ?? null), verifierBatch: pv.verifierBatch ?? def.verifierBatch ?? true, verifierEndpoint: pv.verifierEndpoint !== undefined ? (pv.verifierEndpoint === '' ? null : pv.verifierEndpoint) : (def.verifierEndpoint ?? null), verifierApiKeyEnv: pv.verifierApiKeyEnv !== undefined ? (pv.verifierApiKeyEnv === '' ? null : pv.verifierApiKeyEnv) : (def.verifierApiKeyEnv ?? null) };
        } else if (defCats[k]) {
          scan.categories[k] = { ...def };
        }
      }
    } else {
      scan = {
        enabled: DEFAULTS.scan.enabled,
        agent: DEFAULTS.scan.agent,
        model: DEFAULTS.scan.model,
        verifierModel: DEFAULTS.scan.verifierModel,
        verifierBatch: DEFAULTS.scan.verifierBatch,
        verifierEndpoint: DEFAULTS.scan.verifierEndpoint,
        verifierApiKeyEnv: DEFAULTS.scan.verifierApiKeyEnv,
        maxFindingsPerScan: DEFAULTS.scan.maxFindingsPerScan,
        limits: { ...DEFAULTS.scan.limits },
        daemon: { ...DEFAULTS.scan.daemon },
        ignorePatterns: [...DEFAULTS.scan.ignorePatterns],
        keepPromoted: DEFAULTS.scan.keepPromoted,
        categories: JSON.parse(JSON.stringify(DEFAULTS.scan.categories)),
      };
    }
    const defaultsMerged = { ...DEFAULTS.defaults, ...(parsed.defaults || {}) };
    if (defaultsMerged.autofixModel === '') defaultsMerged.autofixModel = null;
    if (defaultsMerged.prGenerateModel === '') defaultsMerged.prGenerateModel = null;
    if (defaultsMerged.issueGenerateModel === '') defaultsMerged.issueGenerateModel = null;
    if (defaultsMerged.autofixTimeout === '' || defaultsMerged.autofixTimeout == null) defaultsMerged.autofixTimeout = DEFAULTS.defaults.autofixTimeout;
    else if (typeof defaultsMerged.autofixTimeout === 'number') defaultsMerged.autofixTimeout = String(defaultsMerged.autofixTimeout);
    return {
      scanRoots: parsed.scanRoots || [...DEFAULTS.scanRoots],
      hosts: parsed.hosts && typeof parsed.hosts === 'object' && !Array.isArray(parsed.hosts) ? parsed.hosts : { ...DEFAULTS.hosts },
      serve: parsed.serve && typeof parsed.serve === 'object' && !Array.isArray(parsed.serve) ? { ...DEFAULTS.serve, ...parsed.serve } : { ...DEFAULTS.serve },
      auth: parsed.auth && typeof parsed.auth === 'object' && !Array.isArray(parsed.auth) ? { ...DEFAULTS.auth, ...parsed.auth } : { ...DEFAULTS.auth },
      notify: parsed.notify !== undefined ? parsed.notify : DEFAULTS.notify,
      repos: parsed.repos || {},
      defaults: defaultsMerged,
      ui,
      mcp,
      scan,
    };
  } catch (err) {
    throw new Error(`Failed to load config at ${p}: ${err.message}`);
  }
}

export function saveConfig(config) {
  const p = getConfigPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  // one rolling backup: if a save ever clobbers good data, config.json.bak
  // holds the previous version (same dir, never synced anywhere)
  try {
    if (fs.existsSync(p)) fs.copyFileSync(p, p + '.bak');
  } catch {}
  // atomic write: a concurrent reader (another grom process, a test) must
  // never see a half-written config and fail with "Unexpected end of JSON input"
  const tmp = `${p}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n');
    fs.renameSync(tmp, p);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
}

const VALID_PRIORITY_SCHEME = new Set(['classic', 'violet', 'ocean', 'ember']);
const VALID_SCAN_SCHEDULE = new Set(['diff-only', 'full-only', 'diff-and-full', 'off']);
const VALID_DEPLOY_TYPES = new Set(['ssh-pull', 'docker', 'script', 'none']);
const VALID_MERGE = new Set(['squash', 'merge', 'rebase']);
const VALID_BUGS = new Set(['detail', 'github', 'gitlab', 'forgejo', 'grom', 'monday']);
const VALID_SCM = new Set(['github', 'gitlab', 'bitbucket', 'forgejo']);
const VALID_ISSUE_SYNC = new Set(['local', 'sidecar', 'in-repo']);
const VALID_SOUND_PACK = new Set(['subtle', 'playful']);
const VALID_SOUND_KINDS = ['success', 'error', 'arrival', 'task'];

export const DEFAULT_SOUNDS = { enabled: false, volume: 0.5, pack: 'subtle', success: true, error: true, arrival: true, task: true };

export function normalizeSounds(v) {
	if (v == null || typeof v !== 'object' || Array.isArray(v)) return { ...DEFAULT_SOUNDS };
	const out = { ...DEFAULT_SOUNDS };
	if (typeof v.enabled === 'boolean') out.enabled = v.enabled;
	if (typeof v.volume === 'number' && Number.isFinite(v.volume)) out.volume = Math.min(1, Math.max(0, v.volume));
	if (typeof v.pack === 'string' && VALID_SOUND_PACK.has(v.pack)) out.pack = v.pack;
	for (const k of VALID_SOUND_KINDS) if (typeof v[k] === 'boolean') out[k] = v[k];
	return out;
}

function validateSounds(value, where, errors) {
	if (value == null) return;
	if (typeof value !== 'object' || Array.isArray(value)) {
		errors.push(`${where}: sounds must be an object like {"enabled":false,"volume":0.5}`);
		return;
	}
	if (value.enabled != null && typeof value.enabled !== 'boolean') errors.push(`${where}.enabled must be a boolean`);
	if (value.volume != null && (typeof value.volume !== 'number' || !Number.isFinite(value.volume) || value.volume < 0 || value.volume > 1)) errors.push(`${where}.volume must be a number 0-1`);
	if (value.pack != null && !VALID_SOUND_PACK.has(value.pack)) errors.push(`${where}.pack must be subtle|playful`);
	for (const k of VALID_SOUND_KINDS) if (value[k] != null && typeof value[k] !== 'boolean') errors.push(`${where}.${k} must be a boolean`);
}

// merge accepts a strategy string ("squash") or an object
// ({strategy, blockOnChangesRequested, autoMergeRisk}). Strings stay valid forever —
// normalize at read time, never rewrite the user's file. autoMergeRisk is the
// highest risk level allowed to auto-merge ('off' disables): low = low only,
// medium = low+medium, high = all.
const VALID_AUTO_MERGE_RISK = new Set(['off', 'low', 'medium', 'high']);
const VALID_AUTONOMY = new Set(['observe', 'assist', 'autopilot']);

// autonomy is a chain ceiling over the merge gate: observe holds merges
// entirely, assist stops at merge + close + clean, autopilot also batches
// deploys. Unknown values degrade to the default rather than throwing.
export function normalizeAutonomy(v) {
	if (v == null || v === '') return 'assist';
	const s = String(v).trim().toLowerCase();
	return VALID_AUTONOMY.has(s) ? s : 'assist';
}

// per-repo autonomy wins, then defaults.autonomy, then assist
export function getAutonomy(repoFullName, config) {
	const perRepo = config?.repos?.[repoFullName]?.autonomy;
	if (perRepo != null && perRepo !== '') return normalizeAutonomy(perRepo);
	return normalizeAutonomy(config?.defaults?.autonomy);
}

// PR chaperone opt-in (default off) + round cap (default 3, 1-10) +
// flakyChecks (check-name patterns to rerun once before spawning an agent).
export function normalizeChaperoneConfig(v) {
	const o = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
	const raw = Number(o.maxRounds);
	const maxRounds = Number.isInteger(raw) && raw >= 1 && raw <= 10 ? raw : 3;
	const flakyChecks = Array.isArray(o.flakyChecks)
		? [...new Set(o.flakyChecks.map((s) => String(s || '').trim()).filter(Boolean))]
		: [];
	return { enabled: o.enabled === true, maxRounds, flakyChecks };
}

export function getChaperoneConfig(repoFullName, config) {
	const base = config?.defaults?.chaperone && typeof config.defaults.chaperone === 'object' && !Array.isArray(config.defaults.chaperone) ? config.defaults.chaperone : {};
	const per = config?.repos?.[repoFullName]?.chaperone;
	const perObj = per && typeof per === 'object' && !Array.isArray(per) ? per : {};
	return normalizeChaperoneConfig({ ...base, ...perObj });
}

// per-env deploy auto opt-in: only targets with auto:true are included in
// autopilot batch deploys. legacy single deploy opts in with deploy.auto.
export function isDeployAutoEnabled(repoFullName, config, env = null) {
	const d = getDeployConfigForEnv(repoFullName, config, env);
	return d?.auto === true;
}
export function normalizeMergeConfig(v) {
  if (v == null || v === '') return { strategy: 'squash', blockOnChangesRequested: false, autoMergeRisk: 'off' };
  if (typeof v === 'string') {
    return { strategy: VALID_MERGE.has(v) ? v : 'squash', blockOnChangesRequested: false, autoMergeRisk: 'off' };
  }
  if (typeof v === 'object' && !Array.isArray(v)) {
    const strategy = typeof v.strategy === 'string' && VALID_MERGE.has(v.strategy) ? v.strategy : 'squash';
    const rawRisk = v.autoMergeRisk != null ? String(v.autoMergeRisk).trim().toLowerCase() : 'off';
    return { strategy, blockOnChangesRequested: !!v.blockOnChangesRequested, autoMergeRisk: VALID_AUTO_MERGE_RISK.has(rawRisk) ? rawRisk : 'off' };
  }
  return { strategy: 'squash', blockOnChangesRequested: false, autoMergeRisk: 'off' };
}

// per-repo includeGromIssues wins, then defaults.includeGromIssues, then true
export function getIncludeGromIssues(repoFullName, config) {
	const perRepo = config?.repos?.[repoFullName]?.includeGromIssues;
	if (perRepo != null) return !!perRepo;
	if (config?.defaults?.includeGromIssues != null) return !!config.defaults.includeGromIssues;
	return true;
}

export function getIssueSync(repoFullName, config) {
	const perRepo = config?.repos?.[repoFullName]?.issueSync;
	const def = config?.defaults?.issueSync || { mode: 'local', repo: null, intervalMinutes: 15 };
	if (perRepo && typeof perRepo === 'object') return { mode: perRepo.mode || def.mode || 'local', repo: perRepo.repo ?? def.repo ?? null, intervalMinutes: perRepo.intervalMinutes ?? def.intervalMinutes ?? 15 };
	return { mode: def.mode || 'local', repo: def.repo ?? null, intervalMinutes: def.intervalMinutes ?? 15 };
}

function validateIssueSync(value, where, errors) {
	if (value == null) return;
	if (typeof value !== 'object' || Array.isArray(value)) { errors.push(`${where}.issueSync must be an object`); return; }
	if (value.mode != null && !VALID_ISSUE_SYNC.has(value.mode)) errors.push(`${where}.issueSync.mode must be one of ${[...VALID_ISSUE_SYNC].join('|')}`);
	if (value.mode === 'sidecar' && !value.repo) errors.push(`${where}.issueSync.repo required when mode is sidecar`);
	if (value.intervalMinutes != null && (!Number.isInteger(value.intervalMinutes) || value.intervalMinutes < 5)) errors.push(`${where}.issueSync.intervalMinutes must be an integer >=5`);
}

// per-repo includeScmIssues wins, then defaults.includeScmIssues, then false
export function getIncludeScmIssues(repoFullName, config) {
	const perRepo = config?.repos?.[repoFullName]?.includeScmIssues;
	if (perRepo != null) return !!perRepo;
	return !!config?.defaults?.includeScmIssues;
}

// per-repo environments wins, then defaults.environments, then null (legacy single deploy)
export function normalizeEnvironments(value) {
  if (value == null) return null;
  if (!Array.isArray(value)) return null;
  const seen = new Set();
  const out = [];
  for (const v of value) {
    const s = String(v || '').trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out.length ? out : null;
}

export function getEnvironments(repoFullName, config) {
  const perRepo = normalizeEnvironments(config?.repos?.[repoFullName]?.environments);
  if (perRepo) return perRepo;
  return normalizeEnvironments(config?.defaults?.environments);
}

// per-env deploy target: repos[repo].deployByEnv[env] wins, then
// defaults.deployByEnv[env], then the legacy single repos[repo].deploy
// (or defaults.deploy). env == null always returns the legacy single.
export function getDeployConfigForEnv(repoFullName, config, env) {
  const repoCfg = config?.repos?.[repoFullName] || {};
  if (env == null || env === '') return repoCfg.deploy ?? config?.defaults?.deploy ?? null;
  const byEnv = repoCfg.deployByEnv && typeof repoCfg.deployByEnv === 'object' && !Array.isArray(repoCfg.deployByEnv)
    ? repoCfg.deployByEnv[env]
    : null;
  if (byEnv) return byEnv;
  const globalByEnv = config?.defaults?.deployByEnv && typeof config.defaults.deployByEnv === 'object' && !Array.isArray(config.defaults.deployByEnv)
    ? config.defaults.deployByEnv[env]
    : null;
  if (globalByEnv) return globalByEnv;
  return repoCfg.deploy ?? config?.defaults?.deploy ?? null;
}

// ordered [{env, deploy}] targets for a repo. env is null for legacy single.
// envs with no resolvable deploy keep deploy:null so callers can error clearly.
export function getDeployTargets(repoFullName, config) {
  const envs = getEnvironments(repoFullName, config);
  if (!envs) return [{ env: null, deploy: getDeployConfigForEnv(repoFullName, config, null) }];
  return envs.map(env => ({ env, deploy: getDeployConfigForEnv(repoFullName, config, env) }));
}

// per-repo merge overrides key-by-key on defaults.merge: a repo that only sets
// strategy (or the string shorthand) still inherits the default gate/risk, and
// an explicit autoMergeRisk:'off' opts out. Missing fields inherit.
export function getMergeConfig(repoFullName, config) {
  const out = normalizeMergeConfig(config?.defaults?.merge);
  const perRepo = config?.repos?.[repoFullName]?.merge;
  if (perRepo == null || perRepo === '') return out;
  if (typeof perRepo === 'string') {
    if (VALID_MERGE.has(perRepo)) out.strategy = perRepo;
    return out;
  }
  if (typeof perRepo === 'object' && !Array.isArray(perRepo)) {
    if (typeof perRepo.strategy === 'string' && VALID_MERGE.has(perRepo.strategy)) out.strategy = perRepo.strategy;
    if (typeof perRepo.blockOnChangesRequested === 'boolean') out.blockOnChangesRequested = perRepo.blockOnChangesRequested;
    if (perRepo.autoMergeRisk != null && perRepo.autoMergeRisk !== '') {
      const risk = String(perRepo.autoMergeRisk).trim().toLowerCase();
      if (VALID_AUTO_MERGE_RISK.has(risk)) out.autoMergeRisk = risk;
    }
  }
  return out;
}

function validateMergeConfig(value, where, errors) {
  if (value == null || value === '') return;
  if (typeof value === 'string') {
    if (!VALID_MERGE.has(value)) errors.push(`${where}: unknown merge "${value}" (expected squash|merge|rebase)`);
    return;
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${where}: merge must be a strategy string or {strategy, blockOnChangesRequested, autoMergeRisk}`);
    return;
  }
  if (value.strategy != null && value.strategy !== '' && !VALID_MERGE.has(value.strategy)) {
    errors.push(`${where}: unknown merge.strategy "${value.strategy}" (expected squash|merge|rebase)`);
  }
  if (value.blockOnChangesRequested != null && typeof value.blockOnChangesRequested !== 'boolean') {
    errors.push(`${where}: merge.blockOnChangesRequested must be a boolean`);
  }
  if (value.autoMergeRisk != null && value.autoMergeRisk !== '' && !VALID_AUTO_MERGE_RISK.has(String(value.autoMergeRisk).trim().toLowerCase())) {
    errors.push(`${where}: merge.autoMergeRisk must be one of off|low|medium|high`);
  }
}

function validateAgent(value, where, errors) {
  if (value == null) return;
  if (typeof value === 'string') {
    if (!value.trim()) errors.push(`${where}: agent must not be an empty string`);
    return;
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${where}: agent must be a preset name, a command string, or {command, args, cwd}`);
    return;
  }
  if (value.command != null && (typeof value.command !== 'string' || !value.command.trim())) {
    errors.push(`${where}: agent.command must be a non-empty string`);
  }
  if (value.args != null && (!Array.isArray(value.args) || value.args.some(a => typeof a !== 'string'))) {
    errors.push(`${where}: agent.args must be an array of strings`);
  }
  if (value.cwd != null && typeof value.cwd !== 'string') {
    errors.push(`${where}: agent.cwd must be a string`);
  }
}

const VALID_SCAN_ACTION = new Set(['pr', 'issue']);
const VALID_CONFIDENCE = new Set(['high', 'medium', 'low']);
const VALID_SEVERITY = new Set(['info', 'low', 'medium', 'high', 'critical']);

// '' and 'none' both mean "no floor" — the dashboard sends 'none' to clear an
// inherited global floor explicitly.
function normalizeMinSeverity(value, fallback = null) {
  if (value === undefined) return fallback;
  if (value === null || value === '' || value === 'none') return null;
  return value;
}

function validateModelId(value, where, errors) {
  if (typeof value !== 'string' || !value) return;
  if (/\s/.test(value)) errors.push(`${where} must not contain spaces`);
}

function validateVerifierConfig(value, where, errors) {
  if (!value || typeof value !== 'object') return;
  validateModelId(value.verifierModel, `${where}.verifierModel`, errors);
  if (typeof value.verifierEndpoint === 'string' && value.verifierEndpoint.trim()) {
    if (!/^https:\/\//.test(value.verifierEndpoint.trim())) errors.push(`${where}.verifierEndpoint must start with https://`);
  }
  if (typeof value.verifierApiKeyEnv === 'string' && value.verifierApiKeyEnv.trim()) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(value.verifierApiKeyEnv.trim())) errors.push(`${where}.verifierApiKeyEnv must be ENV_NAME (A-Z, 0-9, _)`);
  }
}

function validateScan(value, where, errors) {
  if (value == null) return;
  if (typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${where}: scan must be an object`);
    return;
  }
  if (value.enabled != null && typeof value.enabled !== 'boolean') errors.push(`${where}.enabled must be a boolean`);
  if (value.agent !== undefined) validateAgent(value.agent, `${where}.agent`, errors);
  if (value.model !== undefined && value.model !== null && typeof value.model !== 'string') errors.push(`${where}.model must be a string or null`);
  if (value.model === '') {} // empty string allowed, normalized to null elsewhere
  validateModelId(value.model, `${where}.model`, errors);
  if (value.verifierModel !== undefined && value.verifierModel !== null && typeof value.verifierModel !== 'string') errors.push(`${where}.verifierModel must be a string or null`);
  if (value.verifierModel === '') {} // empty string allowed, normalized to null elsewhere
  validateVerifierConfig(value, where, errors);
  if (value.verifierBatch !== undefined && typeof value.verifierBatch !== 'boolean') errors.push(`${where}.verifierBatch must be a boolean`);
  if (value.verifierEndpoint !== undefined && value.verifierEndpoint !== null && typeof value.verifierEndpoint !== 'string') errors.push(`${where}.verifierEndpoint must be a string or null`);
  if (value.verifierApiKeyEnv !== undefined && value.verifierApiKeyEnv !== null && typeof value.verifierApiKeyEnv !== 'string') errors.push(`${where}.verifierApiKeyEnv must be a string or null`);
  if (value.maxFindingsPerScan != null && (!Number.isInteger(value.maxFindingsPerScan) || value.maxFindingsPerScan < 1)) errors.push(`${where}.maxFindingsPerScan must be an integer >=1`);
  if (value.keepPromoted != null && typeof value.keepPromoted !== 'boolean') errors.push(`${where}.keepPromoted must be a boolean`);
  if (value.limits != null) {
    if (typeof value.limits !== 'object' || Array.isArray(value.limits)) errors.push(`${where}.limits must be an object`);
    else {
      if (value.limits.maxPRsPerDay != null && (!Number.isInteger(value.limits.maxPRsPerDay) || value.limits.maxPRsPerDay < 1)) errors.push(`${where}.limits.maxPRsPerDay must be an integer >=1`);
      if (value.limits.maxPRsPerTick != null && (!Number.isInteger(value.limits.maxPRsPerTick) || value.limits.maxPRsPerTick < 1)) errors.push(`${where}.limits.maxPRsPerTick must be an integer >=1`);
    }
  }
  if (value.daemon != null) {
    if (typeof value.daemon !== 'object' || Array.isArray(value.daemon)) errors.push(`${where}.daemon must be an object`);
    else {
      if (value.daemon.intervalMinutes != null && (!Number.isInteger(value.daemon.intervalMinutes) || value.daemon.intervalMinutes < 5)) errors.push(`${where}.daemon.intervalMinutes must be an integer >=5`);
      if (value.daemon.chunkSize != null && (!Number.isInteger(value.daemon.chunkSize) || value.daemon.chunkSize < 1)) errors.push(`${where}.daemon.chunkSize must be an integer >=1`);
    }
  }
  if (value.ignorePatterns != null) {
    if (!Array.isArray(value.ignorePatterns) || value.ignorePatterns.some(v => typeof v !== 'string')) errors.push(`${where}.ignorePatterns must be an array of strings`);
  }
  if (value.categories != null) {
    if (typeof value.categories !== 'object' || Array.isArray(value.categories)) errors.push(`${where}.categories must be an object`);
    else {
      for (const [k, v] of Object.entries(value.categories)) {
        if (typeof v !== 'object' || Array.isArray(v) || !v) { errors.push(`${where}.categories["${k}"] must be an object`); continue; }
        if (v.enabled != null && typeof v.enabled !== 'boolean') errors.push(`${where}.categories["${k}"].enabled must be a boolean`);
        if (v.schedule != null && !VALID_SCAN_SCHEDULE.has(v.schedule)) errors.push(`${where}.categories["${k}"].schedule must be one of ${[...VALID_SCAN_SCHEDULE].join('|')}`);
        if (v.action != null && !VALID_SCAN_ACTION.has(v.action)) errors.push(`${where}.categories["${k}"].action must be one of ${[...VALID_SCAN_ACTION].join('|')}`);
        if (v.minConfidence != null && !VALID_CONFIDENCE.has(v.minConfidence)) errors.push(`${where}.categories["${k}"].minConfidence must be one of ${[...VALID_CONFIDENCE].join('|')}`);
        if (v.minSeverity !== undefined && v.minSeverity !== null && v.minSeverity !== '' && v.minSeverity !== 'none' && !VALID_SEVERITY.has(v.minSeverity)) errors.push(`${where}.categories["${k}"].minSeverity must be one of ${[...VALID_SEVERITY].join('|')} or null`);
        if (v.verifierModel !== undefined && v.verifierModel !== null && typeof v.verifierModel !== 'string') errors.push(`${where}.categories["${k}"].verifierModel must be a string or null`);
        validateVerifierConfig(v, `${where}.categories["${k}"]`, errors);
        if (v.verifierBatch !== undefined && typeof v.verifierBatch !== 'boolean') errors.push(`${where}.categories["${k}"].verifierBatch must be a boolean`);
        if (v.verifierEndpoint !== undefined && v.verifierEndpoint !== null && typeof v.verifierEndpoint !== 'string') errors.push(`${where}.categories["${k}"].verifierEndpoint must be a string or null`);
        if (v.verifierApiKeyEnv !== undefined && v.verifierApiKeyEnv !== null && typeof v.verifierApiKeyEnv !== 'string') errors.push(`${where}.categories["${k}"].verifierApiKeyEnv must be a string or null`);
      }
    }
  }
}

function validateMcp(value, errors) {
  if (value == null) return;
  if (typeof value !== 'object' || Array.isArray(value)) {
    errors.push('mcp must be an object like {"enabled":false}');
    return;
  }
  if (value.enabled != null && typeof value.enabled !== 'boolean') errors.push('mcp.enabled must be a boolean');
}

function validateNotify(value, where, errors) {
  if (value == null) return;
  if (value === 'auto' || value === 'off') return;
  if (typeof value === 'string') {
    errors.push(`${where}: notify string must be "auto" or "off"`);
    return;
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${where}: notify must be "auto"|"off"|null or {type:"command"|"exec"|"webhook"|"script", ...}`);
    return;
  }
  const t = value.type;
  if (!t || typeof t !== 'string') {
    errors.push(`${where}: notify.type must be "command"|"exec"|"webhook"|"script"`);
    return;
  }
  if (t === 'command') {
    if (typeof value.cmd !== 'string' || !value.cmd.trim()) errors.push(`${where}: notify.cmd must be a non-empty string for type "command"`);
  } else if (t === 'exec') {
    if (typeof value.command !== 'string' || !value.command.trim()) errors.push(`${where}: notify.command must be a non-empty string for type "exec"`);
    if (value.args != null && (!Array.isArray(value.args) || value.args.some(a => typeof a !== 'string'))) errors.push(`${where}: notify.args must be an array of strings`);
  } else if (t === 'webhook') {
    if (typeof value.url !== 'string' || !value.url.trim()) errors.push(`${where}: notify.url must be a non-empty string for type "webhook"`);
    if (value.method != null && typeof value.method !== 'string') errors.push(`${where}: notify.method must be a string`);
    if (value.headers != null && (typeof value.headers !== 'object' || Array.isArray(value.headers))) errors.push(`${where}: notify.headers must be an object`);
    if (value.body != null && typeof value.body !== 'string') errors.push(`${where}: notify.body must be a string`);
  } else if (t === 'script') {
    if (typeof value.path !== 'string' || !value.path.trim()) errors.push(`${where}: notify.path must be a non-empty string for type "script"`);
  } else {
    errors.push(`${where}: unknown notify.type "${t}" (expected command|exec|webhook|script)`);
  }
}

function validateEnvironments(value, where, errors) {
  if (value == null) return;
  if (!Array.isArray(value)) { errors.push(`${where}: environments must be an array like ["staging","production"]`); return; }
  if (value.length > 10) errors.push(`${where}: environments must have at most 10 entries`);
  for (const v of value) {
    if (typeof v !== 'string' || !v.trim()) { errors.push(`${where}: environments entries must be non-empty strings`); break; }
    if (!/^[A-Za-z0-9][A-Za-z0-9-_]{0,31}$/.test(v.trim())) { errors.push(`${where}: environment "${v}" must match [A-Za-z0-9-_], 1-32 chars`); break; }
  }
  const seen = new Set(value.map(v => String(v).trim()));
  if (seen.size !== value.length) errors.push(`${where}: environments must not contain duplicates`);
}

function validateDeployValue(deploy, where, errors) {
  if (!VALID_DEPLOY_TYPES.has(deploy.type)) {
    errors.push(`${where}: unknown deploy.type "${deploy.type}" (expected ssh-pull|docker|script|none)`);
    return;
  }
  if (deploy.type === 'ssh-pull' || deploy.type === 'docker') {
    if (!deploy.host) errors.push(`${where}: deploy.host required for ${deploy.type}`);
    if (!deploy.dir) errors.push(`${where}: deploy.dir required for ${deploy.type}`);
  }
  if (deploy.type === 'script' && !deploy.cmd) {
    errors.push(`${where}: deploy.cmd required for script`);
  }
  if (deploy.statusProbeGit != null && typeof deploy.statusProbeGit !== 'boolean') {
    errors.push(`${where}: deploy.statusProbeGit must be true or false`);
  }
  if (deploy.auto != null && typeof deploy.auto !== 'boolean') {
    errors.push(`${where}: deploy.auto must be true or false`);
  }
}

function validateAutonomy(value, where, errors) {
  if (value == null || value === '') return;
  if (!VALID_AUTONOMY.has(String(value).trim().toLowerCase())) {
    errors.push(`${where}: autonomy must be one of observe|assist|autopilot`);
  }
}

function validateChaperoneConfig(value, where, errors) {
  if (value == null) return;
  if (typeof value !== 'object' || Array.isArray(value)) { errors.push(`${where}: chaperone must be an object like {"enabled":true,"maxRounds":3,"flakyChecks":["*flaky*"]}`); return; }
  if (value.enabled != null && typeof value.enabled !== 'boolean') errors.push(`${where}.enabled must be a boolean`);
  if (value.maxRounds != null && (!Number.isInteger(value.maxRounds) || value.maxRounds < 1 || value.maxRounds > 10)) errors.push(`${where}.maxRounds must be an integer 1-10`);
  if (value.flakyChecks != null && (!Array.isArray(value.flakyChecks) || value.flakyChecks.some((s) => typeof s !== 'string' || !s.trim()))) errors.push(`${where}.flakyChecks must be an array of non-empty strings`);
}

function validateDeployByEnv(value, where, errors) {
  if (value == null) return;
  if (typeof value !== 'object' || Array.isArray(value)) { errors.push(`${where}: deployByEnv must be an object like {"staging":{...}}`); return; }
  for (const [env, dep] of Object.entries(value)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9-_]{0,31}$/.test(env)) errors.push(`${where}: deployByEnv key "${env}" must match [A-Za-z0-9-_], 1-32 chars`);
    if (!dep || typeof dep !== 'object' || Array.isArray(dep)) { errors.push(`${where}.deployByEnv["${env}"] must be an object`); continue; }
    validateDeployValue(dep, `${where}.deployByEnv["${env}"]`, errors);
  }
}

export function validateConfig(config) {
  const errors = [];
  if (!Array.isArray(config.scanRoots)) errors.push('scanRoots must be an array');
  if (config.hosts != null) {
    if (typeof config.hosts !== 'object' || Array.isArray(config.hosts)) errors.push('hosts must be an object like {"gitlab.myco.com":"gitlab"}');
    else {
      for (const [h, scm] of Object.entries(config.hosts)) {
        const normalized = normalizeScmValue(scm);
        if (!VALID_SCM.has(normalized)) errors.push(`hosts["${h}"] must be one of ${[...VALID_SCM].join('|')} (got "${scm}")`);
      }
    }
  }
  if (config.serve != null) {
    if (typeof config.serve !== 'object' || Array.isArray(config.serve)) errors.push('serve must be an object like {"host":"127.0.0.1","port":4747}');
    else {
      if (config.serve.host != null && (typeof config.serve.host !== 'string' || !config.serve.host.trim())) errors.push('serve.host must be a non-empty string');
      if (config.serve.port != null && (typeof config.serve.port !== 'number' || !Number.isInteger(config.serve.port) || config.serve.port < 1 || config.serve.port > 65535)) errors.push('serve.port must be an integer 1-65535');
      if (config.serve.token != null && config.serve.token !== null) {
        if (typeof config.serve.token !== 'string') errors.push('serve.token must be a string or null');
        else if (config.serve.token.trim() && config.serve.token.trim().length < 16) errors.push('serve.token must be at least 16 characters (or null to disable auth)');
      }
    }
  }
  if (config.auth != null) {
    if (typeof config.auth !== 'object' || Array.isArray(config.auth)) errors.push('auth must be an object like {"mode":"token"}');
    else if (config.auth.mode != null && config.auth.mode !== 'token') errors.push('auth.mode must be "token"');
  }
  if (config.notify !== undefined) validateNotify(config.notify, 'notify', errors);
  if (config.mcp !== undefined) validateMcp(config.mcp, errors);
  if (config.scan !== undefined) validateScan(config.scan, 'scan', errors);
  if (config.ui != null) {
    if (typeof config.ui !== 'object' || Array.isArray(config.ui)) errors.push('ui must be an object like {"theme":"system"}');
    else {
      if (config.ui.theme != null && !['light', 'dark', 'system'].includes(config.ui.theme)) errors.push('ui.theme must be light|dark|system');
      if (config.ui.priorityScheme != null && !VALID_PRIORITY_SCHEME.has(config.ui.priorityScheme)) errors.push('ui.priorityScheme must be classic|violet|ocean|ember');
      if (config.ui.showNavStats != null && typeof config.ui.showNavStats !== 'boolean') errors.push('ui.showNavStats must be a boolean');
      if (config.ui.sounds !== undefined) validateSounds(config.ui.sounds, 'ui.sounds', errors);
    }
  }
  if (config.defaults) {
    if (config.defaults.bugs && !VALID_BUGS.has(normalizeScmValue(config.defaults.bugs))) errors.push(`defaults.bugs must be one of ${[...VALID_BUGS].join('|')}`);
    if (normalizeScmValue(config.defaults.bugs) === 'monday') errors.push('defaults.bugs cannot be monday — board id is per repo; set repos[repo].monday.boardId and repos[repo].bugs=monday');
    if (config.defaults.scm && !VALID_SCM.has(normalizeScmValue(config.defaults.scm))) errors.push(`defaults.scm must be one of ${[...VALID_SCM].join('|')}`);
    validateAgent(config.defaults.agent, 'defaults', errors);
    if (config.defaults.autoDiscover != null && typeof config.defaults.autoDiscover !== 'boolean') errors.push('defaults.autoDiscover must be a boolean');
    if (config.defaults.maxAutoDiscovered != null && (typeof config.defaults.maxAutoDiscovered !== 'number' || config.defaults.maxAutoDiscovered < 0)) errors.push('defaults.maxAutoDiscovered must be a non-negative number');
    if (config.defaults.autofixModel !== undefined && config.defaults.autofixModel !== null && typeof config.defaults.autofixModel !== 'string') errors.push('defaults.autofixModel must be a string or null');
    if (config.defaults.prGenerateModel !== undefined && config.defaults.prGenerateModel !== null && typeof config.defaults.prGenerateModel !== 'string') errors.push('defaults.prGenerateModel must be a string or null');
    if (config.defaults.issueGenerateModel !== undefined && config.defaults.issueGenerateModel !== null && typeof config.defaults.issueGenerateModel !== 'string') errors.push('defaults.issueGenerateModel must be a string or null');
    validateModelId(config.defaults.autofixModel, 'defaults.autofixModel', errors);
    validateModelId(config.defaults.prGenerateModel, 'defaults.prGenerateModel', errors);
    validateModelId(config.defaults.issueGenerateModel, 'defaults.issueGenerateModel', errors);
    if (config.defaults.autofixTimeout !== undefined && config.defaults.autofixTimeout !== null) {
      const v = String(config.defaults.autofixTimeout).trim();
      if (v !== '0' && !/^(\d+)(s|m|h)?$/i.test(v)) errors.push('defaults.autofixTimeout must be a duration like "15m", "1h", "300s" or "0" to disable');
    }
    validateMergeConfig(config.defaults.merge, 'defaults.merge', errors);
    validateAutonomy(config.defaults.autonomy, 'defaults.autonomy', errors);
    validateChaperoneConfig(config.defaults.chaperone, 'defaults.chaperone', errors);
    if (config.defaults.includeScmIssues != null && typeof config.defaults.includeScmIssues !== 'boolean') errors.push('defaults.includeScmIssues must be a boolean');
    if (config.defaults.includeGromIssues != null && typeof config.defaults.includeGromIssues !== 'boolean') errors.push('defaults.includeGromIssues must be a boolean');
    validateIssueSync(config.defaults.issueSync, 'defaults', errors);
    validateEnvironments(config.defaults.environments, 'defaults.environments', errors);
    if (config.defaults.deploy != null) {
      if (typeof config.defaults.deploy !== 'object' || Array.isArray(config.defaults.deploy)) errors.push('defaults.deploy must be an object');
      else validateDeployValue(config.defaults.deploy, 'defaults.deploy', errors);
    }
    validateDeployByEnv(config.defaults.deployByEnv, 'defaults', errors);
  }
  if (config.repos && typeof config.repos === 'object') {
    const seenKeys = new Map();
    for (const [repo, v] of Object.entries(config.repos)) {
      if (v.enabled != null && typeof v.enabled !== 'boolean') errors.push(`${repo}: enabled must be a boolean`);
      if (v.key != null) {
        // grom-54: per-repo reference key — 2-5 uppercase alphanumerics,
        // unique across repos, never a source tag (GH/GR/FJ/GL/SCAN)
        if (typeof v.key !== 'string') errors.push(`${repo}: key must be a string`);
        else {
          const k = v.key.trim().toUpperCase();
          if (!/^[A-Za-z0-9]{2,5}$/.test(k)) errors.push(`${repo}: key must be 2-5 alphanumeric characters (got "${v.key}")`);
          else if (['GH', 'G', 'GR', 'FJ', 'GL', 'MO', 'SCAN'].includes(k)) errors.push(`${repo}: key "${k}" collides with a source tag — pick another`);
          else if (seenKeys.has(k) && seenKeys.get(k) !== repo) errors.push(`${repo}: key "${k}" already used by ${seenKeys.get(k)}`);
          else seenKeys.set(k, repo);
        }
      }
      if (v.bugs && !VALID_BUGS.has(normalizeScmValue(v.bugs))) errors.push(`${repo}: unknown bugs "${v.bugs}" (expected ${[...VALID_BUGS].join('|')})`);
      if (v.scm && !VALID_SCM.has(normalizeScmValue(v.scm))) errors.push(`${repo}: unknown scm "${v.scm}" (expected ${[...VALID_SCM].join('|')})`);
      if (v.monday != null) validateMondayConfig(v.monday, repo, errors);
      if (normalizeScmValue(v.bugs) === 'monday' && !normalizeMondayConfig(v.monday)?.boardId) errors.push(`${repo}: bugs=monday requires monday.boardId`);
      validateAgent(v.agent, repo, errors);
      if (v.autofixModel !== undefined && v.autofixModel !== null && typeof v.autofixModel !== 'string') errors.push(`${repo}: autofixModel must be a string or null`);
      if (v.prGenerateModel !== undefined && v.prGenerateModel !== null && typeof v.prGenerateModel !== 'string') errors.push(`${repo}: prGenerateModel must be a string or null`);
      if (v.issueGenerateModel !== undefined && v.issueGenerateModel !== null && typeof v.issueGenerateModel !== 'string') errors.push(`${repo}: issueGenerateModel must be a string or null`);
      validateModelId(v.autofixModel, `${repo}: autofixModel`, errors);
      validateModelId(v.prGenerateModel, `${repo}: prGenerateModel`, errors);
      validateModelId(v.issueGenerateModel, `${repo}: issueGenerateModel`, errors);
      if (v.autofixTimeout !== undefined && v.autofixTimeout !== null) {
        const vv = String(v.autofixTimeout).trim();
        if (vv !== '0' && !/^(\d+)(s|m|h)?$/i.test(vv)) errors.push(`${repo}: autofixTimeout must be a duration like "15m", "1h", "300s" or "0" to disable`);
      }
      if (v.notify !== undefined) validateNotify(v.notify, `${repo}.notify`, errors);
      if (v.priorityLabels != null) {
        if (typeof v.priorityLabels !== 'object' || Array.isArray(v.priorityLabels)) errors.push(`${repo}: priorityLabels must be an object like {"p0":"P1"}`);
        else {
          for (const [k, pr] of Object.entries(v.priorityLabels)) {
            if (!['P1','P2','P3','none'].includes(pr)) errors.push(`${repo}: priorityLabels["${k}"] must be P1|P2|P3|none`);
          }
        }
      }
      if (v.deploy) {
        if (typeof v.deploy !== 'object' || Array.isArray(v.deploy)) errors.push(`${repo}: deploy must be an object`);
        else validateDeployValue(v.deploy, repo, errors);
      }
      validateEnvironments(v.environments, `${repo}.environments`, errors);
      validateDeployByEnv(v.deployByEnv, repo, errors);
      if (v.merge != null && v.merge !== '') validateMergeConfig(v.merge, `${repo}.merge`, errors);
      validateAutonomy(v.autonomy, `${repo}.autonomy`, errors);
      validateChaperoneConfig(v.chaperone, `${repo}.chaperone`, errors);
      if (v.includeScmIssues != null && typeof v.includeScmIssues !== 'boolean') errors.push(`${repo}: includeScmIssues must be a boolean`);
      if (v.includeGromIssues != null && typeof v.includeGromIssues !== 'boolean') errors.push(`${repo}: includeGromIssues must be a boolean`);
      validateIssueSync(v.issueSync, repo, errors);
      if (v.scan !== undefined) validateScan(v.scan, `${repo}.scan`, errors);
      if (v.sounds !== undefined) validateSounds(v.sounds, `${repo}.sounds`, errors);
    }
  }
  return errors;
}

export function getScanConfig(repoFullName, config) {
  const globalScan = config?.scan || DEFAULTS.scan;
  const perRepoRaw = config?.repos?.[repoFullName]?.scan;
  // start from global (already normalized) or defaults
  const base = {
    enabled: globalScan.enabled ?? DEFAULTS.scan.enabled,
    agent: globalScan.agent !== undefined ? globalScan.agent : DEFAULTS.scan.agent,
    model: globalScan.model !== undefined ? (globalScan.model === '' ? null : globalScan.model) : DEFAULTS.scan.model,
    verifierModel: globalScan.verifierModel !== undefined ? (globalScan.verifierModel === '' ? null : globalScan.verifierModel) : DEFAULTS.scan.verifierModel,
    verifierBatch: globalScan.verifierBatch ?? DEFAULTS.scan.verifierBatch,
    verifierEndpoint: globalScan.verifierEndpoint !== undefined ? (globalScan.verifierEndpoint === '' ? null : globalScan.verifierEndpoint) : DEFAULTS.scan.verifierEndpoint,
    verifierApiKeyEnv: globalScan.verifierApiKeyEnv !== undefined ? (globalScan.verifierApiKeyEnv === '' ? null : globalScan.verifierApiKeyEnv) : DEFAULTS.scan.verifierApiKeyEnv,
    maxFindingsPerScan: globalScan.maxFindingsPerScan ?? DEFAULTS.scan.maxFindingsPerScan,
    limits: { ...DEFAULTS.scan.limits, ...(globalScan.limits || {}) },
    daemon: { ...DEFAULTS.scan.daemon, ...(globalScan.daemon || {}) },
    ignorePatterns: Array.isArray(globalScan.ignorePatterns) ? [...globalScan.ignorePatterns] : [...DEFAULTS.scan.ignorePatterns],
    keepPromoted: globalScan.keepPromoted ?? DEFAULTS.scan.keepPromoted,
    categories: {},
  };
  const defCats = DEFAULTS.scan.categories;
  const globalCats = globalScan.categories || {};
  // fill base categories from global merged with defaults
  const allGlobalKeys = new Set([...Object.keys(defCats), ...Object.keys(globalCats)]);
  for (const k of allGlobalKeys) {
    const def = defCats[k] || { enabled: true, schedule: 'off', action: 'issue', minConfidence: 'medium', verifierModel: null, verifierBatch: true, verifierEndpoint: null, verifierApiKeyEnv: null };
    const gv = globalCats[k];
    if (gv && typeof gv === 'object' && !Array.isArray(gv)) {
      // verifierModel inheritance: if category has explicit non-empty value use it, else inherit global verifierModel
      const catVerifier = (gv.verifierModel !== undefined && gv.verifierModel !== null && gv.verifierModel !== '') ? gv.verifierModel : (gv.verifierModel === null ? null : (base.verifierModel ?? def.verifierModel ?? null));
      // If gv has explicit null, we treat as inherit unless gv was user-configured to off — for v1 we treat default null as inherit, explicit null per-repo handled later
      // To satisfy "global jev lights up both cats", default null should inherit global
      const effectiveVerifier = (gv.verifierModel === null && gv !== def && !Object.prototype.hasOwnProperty.call(gv, 'verifierModel')) ? (base.verifierModel ?? null) : catVerifier;
      // Simplify: if gv.verifierModel is null/undefined/'' then inherit base.verifierModel
      const finalVerifier = (gv.verifierModel !== undefined && gv.verifierModel !== null && gv.verifierModel !== '') ? gv.verifierModel : (base.verifierModel ?? null);
      const finalEndpoint = (gv.verifierEndpoint !== undefined && gv.verifierEndpoint !== null && gv.verifierEndpoint !== '') ? gv.verifierEndpoint : (base.verifierEndpoint ?? null);
      const finalApiKeyEnv = (gv.verifierApiKeyEnv !== undefined && gv.verifierApiKeyEnv !== null && gv.verifierApiKeyEnv !== '') ? gv.verifierApiKeyEnv : (base.verifierApiKeyEnv ?? null);
      base.categories[k] = { enabled: gv.enabled ?? def.enabled, schedule: gv.schedule ?? def.schedule, action: gv.action ?? def.action ?? 'issue', minConfidence: gv.minConfidence ?? def.minConfidence ?? 'medium', minSeverity: normalizeMinSeverity(gv.minSeverity, def.minSeverity ?? null), verifierModel: finalVerifier, verifierBatch: gv.verifierBatch ?? def.verifierBatch ?? true, verifierEndpoint: finalEndpoint, verifierApiKeyEnv: finalApiKeyEnv };
    } else if (defCats[k]) {
      // default category with no global override — inherit global verifierModel
      base.categories[k] = { ...def, verifierModel: base.verifierModel ?? def.verifierModel, verifierBatch: def.verifierBatch ?? true, verifierEndpoint: base.verifierEndpoint ?? def.verifierEndpoint, verifierApiKeyEnv: base.verifierApiKeyEnv ?? def.verifierApiKeyEnv };
    } else if (gv) {
      base.categories[k] = { enabled: gv.enabled ?? true, schedule: gv.schedule ?? 'off', action: gv.action ?? 'issue', minConfidence: gv.minConfidence ?? 'medium', minSeverity: normalizeMinSeverity(gv.minSeverity, null), verifierModel: (gv.verifierModel !== undefined && gv.verifierModel !== null && gv.verifierModel !== '') ? gv.verifierModel : (base.verifierModel ?? null), verifierBatch: gv.verifierBatch ?? true, verifierEndpoint: (gv.verifierEndpoint !== undefined && gv.verifierEndpoint !== null && gv.verifierEndpoint !== '') ? gv.verifierEndpoint : (base.verifierEndpoint ?? null), verifierApiKeyEnv: (gv.verifierApiKeyEnv !== undefined && gv.verifierApiKeyEnv !== null && gv.verifierApiKeyEnv !== '') ? gv.verifierApiKeyEnv : (base.verifierApiKeyEnv ?? null) };
    }
  }
  if (!perRepoRaw || typeof perRepoRaw !== 'object' || Array.isArray(perRepoRaw)) return base;
  // shallow merge top-level, deep merge categories
  const merged = {
    enabled: perRepoRaw.enabled ?? base.enabled,
    agent: perRepoRaw.agent !== undefined ? perRepoRaw.agent : base.agent,
    model: perRepoRaw.model !== undefined ? (perRepoRaw.model === '' ? null : perRepoRaw.model) : base.model,
    verifierModel: perRepoRaw.verifierModel !== undefined ? (perRepoRaw.verifierModel === '' ? null : perRepoRaw.verifierModel) : base.verifierModel,
    verifierBatch: perRepoRaw.verifierBatch ?? base.verifierBatch,
    verifierEndpoint: perRepoRaw.verifierEndpoint !== undefined ? (perRepoRaw.verifierEndpoint === '' ? null : perRepoRaw.verifierEndpoint) : base.verifierEndpoint,
    verifierApiKeyEnv: perRepoRaw.verifierApiKeyEnv !== undefined ? (perRepoRaw.verifierApiKeyEnv === '' ? null : perRepoRaw.verifierApiKeyEnv) : base.verifierApiKeyEnv,
    maxFindingsPerScan: perRepoRaw.maxFindingsPerScan ?? base.maxFindingsPerScan,
    limits: perRepoRaw.limits ? { ...base.limits, ...perRepoRaw.limits } : { ...base.limits },
    daemon: perRepoRaw.daemon ? { ...base.daemon, ...perRepoRaw.daemon } : { ...base.daemon },
    ignorePatterns: (() => {
      const g = base.ignorePatterns || [];
      if (!Array.isArray(perRepoRaw.ignorePatterns)) return [...g];
      const extra = perRepoRaw.ignorePatterns.map(s => String(s).trim()).filter(Boolean);
      const seen = new Set(g);
      const out = [...g];
      for (const p of extra) if (!seen.has(p)) { seen.add(p); out.push(p); }
      return out;
    })(),
    keepPromoted: perRepoRaw.keepPromoted ?? base.keepPromoted,
    categories: { ...base.categories },
  };
  if (perRepoRaw.categories && typeof perRepoRaw.categories === 'object' && !Array.isArray(perRepoRaw.categories)) {
    for (const [k, v] of Object.entries(perRepoRaw.categories)) {
      if (typeof v !== 'object' || Array.isArray(v) || !v) continue;
      const existing = merged.categories[k] || { enabled: true, schedule: 'off', action: 'issue', minConfidence: 'medium', verifierModel: null, verifierBatch: true, verifierEndpoint: null, verifierApiKeyEnv: null };
      merged.categories[k] = { enabled: v.enabled ?? existing.enabled, schedule: v.schedule ?? existing.schedule, action: v.action ?? existing.action, minConfidence: v.minConfidence ?? existing.minConfidence, minSeverity: normalizeMinSeverity(v.minSeverity, existing.minSeverity), verifierModel: v.verifierModel !== undefined ? (v.verifierModel === '' ? null : v.verifierModel) : existing.verifierModel, verifierBatch: v.verifierBatch ?? existing.verifierBatch, verifierEndpoint: v.verifierEndpoint !== undefined ? (v.verifierEndpoint === '' ? null : v.verifierEndpoint) : existing.verifierEndpoint, verifierApiKeyEnv: v.verifierApiKeyEnv !== undefined ? (v.verifierApiKeyEnv === '' ? null : v.verifierApiKeyEnv) : existing.verifierApiKeyEnv };
    }
  }
  return merged;
}

export function ensureDefaultConfig() {
  const p = getConfigPath();
  if (!fs.existsSync(p)) {
    const cfg = defaultConfig();
    saveConfig(cfg);
    return cfg;
  }
  const cfg = loadConfig();
  // migrate: ensure defaults block exists for old configs — check raw file so we persist missing keys
  let rawParsed = null;
  try { rawParsed = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { rawParsed = cfg; }
  let changed = false;
  if (!cfg.defaults) {
    cfg.defaults = { ...DEFAULTS.defaults };
    changed = true;
  } else {    for (const [k, v] of Object.entries(DEFAULTS.defaults)) {
      if (cfg.defaults[k] == null) { cfg.defaults[k] = v; changed = true; }
    }    if (cfg.defaults.autofixModel === '') { cfg.defaults.autofixModel = null; changed = true; }
    if (cfg.defaults.prGenerateModel === '') { cfg.defaults.prGenerateModel = null; changed = true; }
    if (cfg.defaults.issueGenerateModel === '') { cfg.defaults.issueGenerateModel = null; changed = true; }
    if (cfg.defaults.autofixTimeout == null || cfg.defaults.autofixTimeout === '') { cfg.defaults.autofixTimeout = DEFAULTS.defaults.autofixTimeout; changed = true; }
    else if (typeof cfg.defaults.autofixTimeout === 'number') { cfg.defaults.autofixTimeout = String(cfg.defaults.autofixTimeout); changed = true; }
    if (cfg.defaults.issueSync == null || typeof cfg.defaults.issueSync !== 'object') { cfg.defaults.issueSync = { ...DEFAULTS.defaults.issueSync }; changed = true; }
  }
  if (!Array.isArray(cfg.scanRoots)) { cfg.scanRoots = [...DEFAULTS.scanRoots]; changed = true; }
  if (!cfg.repos || typeof cfg.repos !== 'object') { cfg.repos = {}; changed = true; }
  // grom-54: uppercase existing repo keys once (mbed → MBED)
  for (const [repo, v] of Object.entries(cfg.repos)) {
    if (v && typeof v === 'object' && v.key != null && typeof v.key === 'string' && v.key !== v.key.trim().toUpperCase()) {
      v.key = v.key.trim().toUpperCase();
      changed = true;
    }
  }
  // check raw file for missing top-level keys so we actually write them
  const rawHasHosts = rawParsed && Object.prototype.hasOwnProperty.call(rawParsed, 'hosts');
  const rawHasServe = rawParsed && Object.prototype.hasOwnProperty.call(rawParsed, 'serve');
  const rawHasNotify = rawParsed && Object.prototype.hasOwnProperty.call(rawParsed, 'notify');
  if (!rawHasHosts || cfg.hosts == null || typeof cfg.hosts !== 'object' || Array.isArray(cfg.hosts)) {
    if (!rawHasHosts) cfg.hosts = { ...DEFAULTS.hosts };
    changed = !rawHasHosts || changed;
  }
  if (!rawHasServe || cfg.serve == null || typeof cfg.serve !== 'object' || Array.isArray(cfg.serve)) {
    if (!rawHasServe) cfg.serve = { ...DEFAULTS.serve };
    changed = !rawHasServe || changed;
  } else {
    if (cfg.serve.host == null) { cfg.serve.host = DEFAULTS.serve.host; changed = true; }
    if (cfg.serve.port == null) { cfg.serve.port = DEFAULTS.serve.port; changed = true; }
    if (cfg.serve.token === undefined) { cfg.serve.token = DEFAULTS.serve.token; changed = true; }
    // also if raw serve missing host/port subkeys, we already handled above but need to detect partial
    if (rawParsed.serve && !Object.prototype.hasOwnProperty.call(rawParsed.serve, 'host')) changed = true;
    if (rawParsed.serve && !Object.prototype.hasOwnProperty.call(rawParsed.serve, 'port')) changed = true;
    if (rawParsed.serve && !Object.prototype.hasOwnProperty.call(rawParsed.serve, 'token')) changed = true;
  }
  const rawHasAuth = rawParsed && Object.prototype.hasOwnProperty.call(rawParsed, 'auth');
  if (!rawHasAuth || cfg.auth == null || typeof cfg.auth !== 'object' || Array.isArray(cfg.auth)) {
    if (!rawHasAuth) cfg.auth = { ...DEFAULTS.auth };
    changed = !rawHasAuth || changed;
  } else if (cfg.auth.mode == null) {
    cfg.auth.mode = DEFAULTS.auth.mode;
    changed = true;
  }
  // normalize gitea -> forgejo in raw file if needed
  let needsNormalize = false;
  if (cfg.hosts && typeof cfg.hosts === 'object') {
    for (const [k, v] of Object.entries(cfg.hosts)) {
      if (String(v).toLowerCase() === 'gitea') { cfg.hosts[k] = 'forgejo'; needsNormalize = true; }
    }
  }
  if (cfg.defaults?.scm && String(cfg.defaults.scm).toLowerCase() === 'gitea') { cfg.defaults.scm = 'forgejo'; needsNormalize = true; }
  if (cfg.defaults?.bugs && String(cfg.defaults.bugs).toLowerCase() === 'gitea') { cfg.defaults.bugs = 'forgejo'; needsNormalize = true; }
  if (cfg.repos && typeof cfg.repos === 'object') {
    for (const v of Object.values(cfg.repos)) {
      if (v.scm && String(v.scm).toLowerCase() === 'gitea') { v.scm = 'forgejo'; needsNormalize = true; }
      if (v.bugs && String(v.bugs).toLowerCase() === 'gitea') { v.bugs = 'forgejo'; needsNormalize = true; }
    }
  }
  if (needsNormalize) changed = true;
  if (!rawHasNotify) {
    cfg.notify = DEFAULTS.notify;
    changed = true;
  } else if (cfg.notify === undefined) {
    cfg.notify = DEFAULTS.notify;
    changed = true;
  }
  // mcp migration: ensure mcp block exists (default disabled — opt-in; an explicit true is preserved)
  const rawHasMcp = rawParsed && Object.prototype.hasOwnProperty.call(rawParsed, 'mcp');
  if (!rawHasMcp || cfg.mcp == null || typeof cfg.mcp !== 'object' || Array.isArray(cfg.mcp)) {
    if (!rawHasMcp) cfg.mcp = { ...DEFAULTS.mcp };
    else cfg.mcp = { ...DEFAULTS.mcp };
    changed = true;
  } else {
    if (cfg.mcp.enabled == null) { cfg.mcp.enabled = DEFAULTS.mcp.enabled; changed = true; }
    else if (typeof cfg.mcp.enabled !== 'boolean') { cfg.mcp.enabled = DEFAULTS.mcp.enabled; changed = true; }
    else if (!Object.prototype.hasOwnProperty.call(rawParsed.mcp || {}, 'enabled')) changed = true;
  }
  // ui migration: ensure ui block exists, clamp empty to system
  const rawHasUi = rawParsed && Object.prototype.hasOwnProperty.call(rawParsed, 'ui');
  if (!rawHasUi || cfg.ui == null || typeof cfg.ui !== 'object' || Array.isArray(cfg.ui)) {
    if (!rawHasUi) cfg.ui = { ...DEFAULTS.ui, sounds: { ...DEFAULT_SOUNDS } };
    else cfg.ui = { ...DEFAULTS.ui, sounds: { ...DEFAULT_SOUNDS } };
    changed = true;
  } else {
    if (cfg.ui.theme === '' || cfg.ui.theme == null) { cfg.ui.theme = 'system'; changed = true; }
    else if (!['light', 'dark', 'system'].includes(cfg.ui.theme)) { cfg.ui.theme = 'system'; changed = true; }
    if (cfg.ui.priorityScheme === '' || cfg.ui.priorityScheme == null) { cfg.ui.priorityScheme = 'classic'; changed = true; }
    else if (!VALID_PRIORITY_SCHEME.has(cfg.ui.priorityScheme)) { cfg.ui.priorityScheme = 'classic'; changed = true; }
    else if (!Object.prototype.hasOwnProperty.call(rawParsed.ui || {}, 'priorityScheme')) changed = true;
    if (cfg.ui.showNavStats == null) { cfg.ui.showNavStats = true; changed = true; }
    else if (typeof cfg.ui.showNavStats !== 'boolean') { cfg.ui.showNavStats = true; changed = true; }
    else if (!Object.prototype.hasOwnProperty.call(rawParsed.ui || {}, 'showNavStats')) changed = true;
    if (cfg.ui.sounds == null || typeof cfg.ui.sounds !== 'object' || Array.isArray(cfg.ui.sounds)) { cfg.ui.sounds = { ...DEFAULT_SOUNDS }; changed = true; }
    else {
      const norm = normalizeSounds(cfg.ui.sounds);
      if (JSON.stringify(norm) !== JSON.stringify(cfg.ui.sounds)) changed = true;
      cfg.ui.sounds = norm;
    }
  }
  // scan migration: ensure scan block exists and fill missing keys
  const rawHasScan = rawParsed && Object.prototype.hasOwnProperty.call(rawParsed, 'scan');
  if (!rawHasScan || cfg.scan == null || typeof cfg.scan !== 'object' || Array.isArray(cfg.scan)) {
    if (!rawHasScan) {
      cfg.scan = {
        enabled: DEFAULTS.scan.enabled,
        agent: DEFAULTS.scan.agent,
        model: DEFAULTS.scan.model,
        verifierModel: DEFAULTS.scan.verifierModel,
        verifierBatch: DEFAULTS.scan.verifierBatch,
        verifierEndpoint: DEFAULTS.scan.verifierEndpoint,
        verifierApiKeyEnv: DEFAULTS.scan.verifierApiKeyEnv,
        maxFindingsPerScan: DEFAULTS.scan.maxFindingsPerScan,
        limits: { ...DEFAULTS.scan.limits },
        daemon: { ...DEFAULTS.scan.daemon },
        ignorePatterns: [...DEFAULTS.scan.ignorePatterns],
        keepPromoted: DEFAULTS.scan.keepPromoted,
        categories: JSON.parse(JSON.stringify(DEFAULTS.scan.categories)),
      };
    } else {
      // repair malformed scan: merge defaults
      const rawScan = (rawParsed && rawParsed.scan) || {};
      cfg.scan = {
        enabled: typeof rawScan.enabled === 'boolean' ? rawScan.enabled : DEFAULTS.scan.enabled,
        agent: rawScan.agent !== undefined ? rawScan.agent : DEFAULTS.scan.agent,
        model: rawScan.model !== undefined ? (rawScan.model === '' ? null : rawScan.model) : DEFAULTS.scan.model,
        verifierModel: rawScan.verifierModel !== undefined ? (rawScan.verifierModel === '' ? null : rawScan.verifierModel) : DEFAULTS.scan.verifierModel,
        verifierBatch: typeof rawScan.verifierBatch === 'boolean' ? rawScan.verifierBatch : DEFAULTS.scan.verifierBatch,
        verifierEndpoint: rawScan.verifierEndpoint !== undefined ? (rawScan.verifierEndpoint === '' ? null : rawScan.verifierEndpoint) : DEFAULTS.scan.verifierEndpoint,
        verifierApiKeyEnv: rawScan.verifierApiKeyEnv !== undefined ? (rawScan.verifierApiKeyEnv === '' ? null : rawScan.verifierApiKeyEnv) : DEFAULTS.scan.verifierApiKeyEnv,
        maxFindingsPerScan: Number.isInteger(rawScan.maxFindingsPerScan) ? rawScan.maxFindingsPerScan : DEFAULTS.scan.maxFindingsPerScan,
        limits: { ...DEFAULTS.scan.limits, ...(rawScan.limits || {}) },
        daemon: { ...DEFAULTS.scan.daemon, ...(rawScan.daemon || {}) },
        ignorePatterns: Array.isArray(rawScan.ignorePatterns) ? rawScan.ignorePatterns : [...DEFAULTS.scan.ignorePatterns],
        keepPromoted: typeof rawScan.keepPromoted === 'boolean' ? rawScan.keepPromoted : DEFAULTS.scan.keepPromoted,
        categories: {},
      };
      const defCats = DEFAULTS.scan.categories;
      const parsedCats = (rawScan.categories) || {};
      const allKeys = new Set([...Object.keys(defCats), ...Object.keys(parsedCats)]);
      for (const k of allKeys) {
        const def = defCats[k] || { enabled: true, schedule: 'off', action: 'issue', minConfidence: 'medium', verifierModel: null, verifierBatch: true, verifierEndpoint: null, verifierApiKeyEnv: null };
        const pv = parsedCats[k];
        if (pv && typeof pv === 'object' && !Array.isArray(pv)) {
          cfg.scan.categories[k] = { enabled: pv.enabled ?? def.enabled, schedule: pv.schedule ?? def.schedule, action: pv.action ?? def.action ?? 'issue', minConfidence: pv.minConfidence ?? def.minConfidence ?? 'medium', minSeverity: normalizeMinSeverity(pv.minSeverity, def.minSeverity ?? null), verifierModel: pv.verifierModel !== undefined ? (pv.verifierModel === '' ? null : pv.verifierModel) : (def.verifierModel ?? null), verifierBatch: pv.verifierBatch ?? def.verifierBatch ?? true, verifierEndpoint: pv.verifierEndpoint !== undefined ? (pv.verifierEndpoint === '' ? null : pv.verifierEndpoint) : (def.verifierEndpoint ?? null), verifierApiKeyEnv: pv.verifierApiKeyEnv !== undefined ? (pv.verifierApiKeyEnv === '' ? null : pv.verifierApiKeyEnv) : (def.verifierApiKeyEnv ?? null) };
        } else if (defCats[k]) {
          cfg.scan.categories[k] = { ...def };
        } else if (pv) {
          cfg.scan.categories[k] = { enabled: pv.enabled ?? true, schedule: pv.schedule ?? 'off', action: pv.action ?? 'issue', minConfidence: pv.minConfidence ?? 'medium', minSeverity: normalizeMinSeverity(pv.minSeverity, null), verifierModel: pv.verifierModel !== undefined ? (pv.verifierModel === '' ? null : pv.verifierModel) : null, verifierBatch: pv.verifierBatch ?? true, verifierEndpoint: pv.verifierEndpoint !== undefined ? (pv.verifierEndpoint === '' ? null : pv.verifierEndpoint) : null, verifierApiKeyEnv: pv.verifierApiKeyEnv !== undefined ? (pv.verifierApiKeyEnv === '' ? null : pv.verifierApiKeyEnv) : null };
        }
      }
    }
    changed = true;
  } else {
    // fill missing subkeys if scan exists but partial
    if (cfg.scan.enabled == null) { cfg.scan.enabled = DEFAULTS.scan.enabled; changed = true; }
    if (cfg.scan.agent === undefined) { cfg.scan.agent = DEFAULTS.scan.agent; changed = true; }
    if (cfg.scan.model === undefined) { cfg.scan.model = DEFAULTS.scan.model; changed = true; }
    if (cfg.scan.model === '') cfg.scan.model = null;
    if (cfg.scan.verifierModel === undefined) { cfg.scan.verifierModel = DEFAULTS.scan.verifierModel; changed = true; }
    if (cfg.scan.verifierModel === '') cfg.scan.verifierModel = null;
    if (cfg.scan.verifierBatch == null) { cfg.scan.verifierBatch = DEFAULTS.scan.verifierBatch; changed = true; }
    if (cfg.scan.verifierEndpoint === undefined) { cfg.scan.verifierEndpoint = DEFAULTS.scan.verifierEndpoint; changed = true; }
    if (cfg.scan.verifierEndpoint === '') cfg.scan.verifierEndpoint = null;
    if (cfg.scan.verifierApiKeyEnv === undefined) { cfg.scan.verifierApiKeyEnv = DEFAULTS.scan.verifierApiKeyEnv; changed = true; }
    if (cfg.scan.verifierApiKeyEnv === '') cfg.scan.verifierApiKeyEnv = null;
    if (cfg.scan.maxFindingsPerScan == null) { cfg.scan.maxFindingsPerScan = DEFAULTS.scan.maxFindingsPerScan; changed = true; }
    if (cfg.scan.keepPromoted == null) { cfg.scan.keepPromoted = DEFAULTS.scan.keepPromoted; changed = true; }
    if (!cfg.scan.limits || typeof cfg.scan.limits !== 'object' || Array.isArray(cfg.scan.limits)) { cfg.scan.limits = { ...DEFAULTS.scan.limits }; changed = true; }
    else {
      if (cfg.scan.limits.maxPRsPerDay == null) { cfg.scan.limits.maxPRsPerDay = DEFAULTS.scan.limits.maxPRsPerDay; changed = true; }
      if (cfg.scan.limits.maxPRsPerTick == null) { cfg.scan.limits.maxPRsPerTick = DEFAULTS.scan.limits.maxPRsPerTick; changed = true; }
    }
    if (!cfg.scan.daemon || typeof cfg.scan.daemon !== 'object') { cfg.scan.daemon = { ...DEFAULTS.scan.daemon }; changed = true; }
    else {
      if (cfg.scan.daemon.intervalMinutes == null) { cfg.scan.daemon.intervalMinutes = DEFAULTS.scan.daemon.intervalMinutes; changed = true; }
      if (cfg.scan.daemon.chunkSize == null) { cfg.scan.daemon.chunkSize = DEFAULTS.scan.daemon.chunkSize; changed = true; }
    }
    if (!Array.isArray(cfg.scan.ignorePatterns)) { cfg.scan.ignorePatterns = [...DEFAULTS.scan.ignorePatterns]; changed = true; }
    if (!cfg.scan.categories || typeof cfg.scan.categories !== 'object') { cfg.scan.categories = JSON.parse(JSON.stringify(DEFAULTS.scan.categories)); changed = true; }
    else {
      for (const [k, def] of Object.entries(DEFAULTS.scan.categories)) {
        if (!cfg.scan.categories[k]) { cfg.scan.categories[k] = { ...def }; changed = true; }
        else {
          if (cfg.scan.categories[k].enabled == null) { cfg.scan.categories[k].enabled = def.enabled; changed = true; }
          if (!cfg.scan.categories[k].schedule) { cfg.scan.categories[k].schedule = def.schedule; changed = true; }
          if (!cfg.scan.categories[k].action) { cfg.scan.categories[k].action = def.action; changed = true; }
          if (!cfg.scan.categories[k].minConfidence) { cfg.scan.categories[k].minConfidence = def.minConfidence; changed = true; }
          if (cfg.scan.categories[k].minSeverity === undefined) { cfg.scan.categories[k].minSeverity = def.minSeverity ?? null; changed = true; }
          else if (cfg.scan.categories[k].minSeverity === '') { cfg.scan.categories[k].minSeverity = null; changed = true; }
          if (cfg.scan.categories[k].verifierModel === undefined) { cfg.scan.categories[k].verifierModel = def.verifierModel; changed = true; }
          if (cfg.scan.categories[k].verifierModel === '') cfg.scan.categories[k].verifierModel = null;
          if (cfg.scan.categories[k].verifierBatch == null) { cfg.scan.categories[k].verifierBatch = def.verifierBatch; changed = true; }
          if (cfg.scan.categories[k].verifierEndpoint === undefined) { cfg.scan.categories[k].verifierEndpoint = def.verifierEndpoint; changed = true; }
          if (cfg.scan.categories[k].verifierEndpoint === '') cfg.scan.categories[k].verifierEndpoint = null;
          if (cfg.scan.categories[k].verifierApiKeyEnv === undefined) { cfg.scan.categories[k].verifierApiKeyEnv = def.verifierApiKeyEnv; changed = true; }
          if (cfg.scan.categories[k].verifierApiKeyEnv === '') cfg.scan.categories[k].verifierApiKeyEnv = null;
        }
      }
      // also catch custom categories missing action/minConfidence even if defaults loop already covered known keys
      for (const [k, v] of Object.entries(cfg.scan.categories)) {
        if (!DEFAULTS.scan.categories[k]) {
          if (!v.action) { v.action = 'issue'; changed = true; }
          if (!v.minConfidence) { v.minConfidence = 'medium'; changed = true; }
          if (v.minSeverity === undefined) { v.minSeverity = null; changed = true; }
          if (v.verifierModel === undefined) { v.verifierModel = null; changed = true; }
          if (v.verifierBatch == null) { v.verifierBatch = true; changed = true; }
          if (v.verifierEndpoint === undefined) { v.verifierEndpoint = null; changed = true; }
          if (v.verifierEndpoint === '') v.verifierEndpoint = null;
          if (v.verifierApiKeyEnv === undefined) { v.verifierApiKeyEnv = null; changed = true; }
          if (v.verifierApiKeyEnv === '') v.verifierApiKeyEnv = null;
        }
      }
    }
  }
  if (changed) saveConfig(cfg);
  return loadConfig();
}
