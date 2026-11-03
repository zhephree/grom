import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

function getXdgConfigHome() {
  if (process.env.XDG_CONFIG_HOME) return process.env.XDG_CONFIG_HOME;
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA;
    if (appData) return path.join(appData, 'devflow');
  }
  return path.join(os.homedir(), '.config');
}
function getXdgCacheHome() {
  if (process.env.XDG_CACHE_HOME) return process.env.XDG_CACHE_HOME;
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) return path.join(localAppData, 'devflow');
    const appData = process.env.APPDATA;
    if (appData) return path.join(appData, 'devflow');
  }
  return path.join(os.homedir(), '.cache');
}

export function getXdgConfigHomeExported() { return getXdgConfigHome(); }
export function getXdgCacheHomeExported() { return getXdgCacheHome(); }

function configPath() {
  return path.join(getXdgConfigHome(), 'devflow/config.json');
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
  defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: true, maxAutoDiscovered: 50 }
};

export function getConfigPath() {
  return path.join(getXdgConfigHome(), 'devflow/config.json');
}

function normalizeScmValue(v) {
  const lower = String(v).toLowerCase();
  if (lower === 'gitea') return 'forgejo';
  return lower;
}

export function getAuthToken(config) {
  const envToken = process.env.DEVFLOW_TOKEN;
  if (envToken && envToken.trim()) return envToken.trim();
  if (config?.serve?.token && typeof config.serve.token === 'string' && config.serve.token.trim()) return config.serve.token.trim();
  return null;
}

export function loadConfig() {
  const p = getConfigPath();
  if (!fs.existsSync(p)) return { scanRoots: [...DEFAULTS.scanRoots], hosts: { ...DEFAULTS.hosts }, serve: { ...DEFAULTS.serve }, auth: { ...DEFAULTS.auth }, notify: DEFAULTS.notify, repos: {}, defaults: { ...DEFAULTS.defaults } };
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
    return {
      scanRoots: parsed.scanRoots || [...DEFAULTS.scanRoots],
      hosts: parsed.hosts && typeof parsed.hosts === 'object' && !Array.isArray(parsed.hosts) ? parsed.hosts : { ...DEFAULTS.hosts },
      serve: parsed.serve && typeof parsed.serve === 'object' && !Array.isArray(parsed.serve) ? { ...DEFAULTS.serve, ...parsed.serve } : { ...DEFAULTS.serve },
      auth: parsed.auth && typeof parsed.auth === 'object' && !Array.isArray(parsed.auth) ? { ...DEFAULTS.auth, ...parsed.auth } : { ...DEFAULTS.auth },
      notify: parsed.notify !== undefined ? parsed.notify : DEFAULTS.notify,
      repos: parsed.repos || {},
      defaults: { ...DEFAULTS.defaults, ...(parsed.defaults || {}) }
    };
  } catch (err) {
    throw new Error(`Failed to load config at ${p}: ${err.message}`);
  }
}

export function saveConfig(config) {
  const p = getConfigPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(config, null, 2) + '\n');
}

const VALID_DEPLOY_TYPES = new Set(['ssh-pull', 'docker', 'script', 'none']);
const VALID_MERGE = new Set(['squash', 'merge', 'rebase']);
const VALID_BUGS = new Set(['detail', 'github', 'forgejo']);
const VALID_SCM = new Set(['github', 'gitlab', 'bitbucket', 'forgejo']);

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
  if (config.defaults) {
    if (config.defaults.bugs && !VALID_BUGS.has(normalizeScmValue(config.defaults.bugs))) errors.push(`defaults.bugs must be one of ${[...VALID_BUGS].join('|')}`);
    if (config.defaults.scm && !VALID_SCM.has(normalizeScmValue(config.defaults.scm))) errors.push(`defaults.scm must be one of ${[...VALID_SCM].join('|')}`);
    validateAgent(config.defaults.agent, 'defaults', errors);
    if (config.defaults.autoDiscover != null && typeof config.defaults.autoDiscover !== 'boolean') errors.push('defaults.autoDiscover must be a boolean');
    if (config.defaults.maxAutoDiscovered != null && (typeof config.defaults.maxAutoDiscovered !== 'number' || config.defaults.maxAutoDiscovered < 0)) errors.push('defaults.maxAutoDiscovered must be a non-negative number');
  }
  if (config.repos && typeof config.repos === 'object') {
    for (const [repo, v] of Object.entries(config.repos)) {
      if (v.enabled != null && typeof v.enabled !== 'boolean') errors.push(`${repo}: enabled must be a boolean`);
      if (v.bugs && !VALID_BUGS.has(normalizeScmValue(v.bugs))) errors.push(`${repo}: unknown bugs "${v.bugs}" (expected ${[...VALID_BUGS].join('|')})`);
      if (v.scm && !VALID_SCM.has(normalizeScmValue(v.scm))) errors.push(`${repo}: unknown scm "${v.scm}" (expected ${[...VALID_SCM].join('|')})`);
      validateAgent(v.agent, repo, errors);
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
        if (!VALID_DEPLOY_TYPES.has(v.deploy.type)) {
          errors.push(`${repo}: unknown deploy.type "${v.deploy.type}" (expected ssh-pull|docker|script|none)`);
        } else {
          if (v.deploy.type === 'ssh-pull' || v.deploy.type === 'docker') {
            if (!v.deploy.host) errors.push(`${repo}: deploy.host required for ${v.deploy.type}`);
            if (!v.deploy.dir) errors.push(`${repo}: deploy.dir required for ${v.deploy.type}`);
          }
          if (v.deploy.type === 'script' && !v.deploy.cmd) {
            errors.push(`${repo}: deploy.cmd required for script`);
          }
        }
      }
      if (v.merge && !VALID_MERGE.has(v.merge)) {
        errors.push(`${repo}: unknown merge "${v.merge}" (expected squash|merge|rebase)`);
      }
    }
  }
  return errors;
}

export function ensureDefaultConfig() {
  const p = getConfigPath();
  if (!fs.existsSync(p)) {
    const cfg = {
      scanRoots: [...DEFAULTS.scanRoots],
      hosts: { ...DEFAULTS.hosts },
      serve: { ...DEFAULTS.serve },
      auth: { ...DEFAULTS.auth },
      notify: DEFAULTS.notify,
      repos: {},
      defaults: { ...DEFAULTS.defaults }
    };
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
  } else {
    for (const [k, v] of Object.entries(DEFAULTS.defaults)) {
      if (cfg.defaults[k] == null) { cfg.defaults[k] = v; changed = true; }
    }
  }
  if (!Array.isArray(cfg.scanRoots)) { cfg.scanRoots = [...DEFAULTS.scanRoots]; changed = true; }
  if (!cfg.repos || typeof cfg.repos !== 'object') { cfg.repos = {}; changed = true; }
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
  if (changed) saveConfig(cfg);
  return loadConfig();
}
