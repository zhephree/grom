import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

function getXdgConfigHome() {
  return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
}
function getXdgCacheHome() {
  return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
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
  repos: {},
  defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: true, maxAutoDiscovered: 50 }
};

export function getConfigPath() {
  return path.join(getXdgConfigHome(), 'devflow/config.json');
}

export function loadConfig() {
  const p = getConfigPath();
  if (!fs.existsSync(p)) return { scanRoots: [...DEFAULTS.scanRoots], repos: {}, defaults: { ...DEFAULTS.defaults } };
  try {
    const raw = fs.readFileSync(p, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      scanRoots: parsed.scanRoots || [...DEFAULTS.scanRoots],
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
const VALID_BUGS = new Set(['detail', 'github']);
const VALID_SCM = new Set(['github', 'gitlab', 'bitbucket']);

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

export function validateConfig(config) {
  const errors = [];
  if (!Array.isArray(config.scanRoots)) errors.push('scanRoots must be an array');
  if (config.defaults) {
    if (config.defaults.bugs && !VALID_BUGS.has(config.defaults.bugs)) errors.push(`defaults.bugs must be one of ${[...VALID_BUGS].join('|')}`);
    if (config.defaults.scm && !VALID_SCM.has(config.defaults.scm)) errors.push(`defaults.scm must be one of ${[...VALID_SCM].join('|')}`);
    validateAgent(config.defaults.agent, 'defaults', errors);
    if (config.defaults.autoDiscover != null && typeof config.defaults.autoDiscover !== 'boolean') errors.push('defaults.autoDiscover must be a boolean');
    if (config.defaults.maxAutoDiscovered != null && (typeof config.defaults.maxAutoDiscovered !== 'number' || config.defaults.maxAutoDiscovered < 0)) errors.push('defaults.maxAutoDiscovered must be a non-negative number');
  }
  if (config.repos && typeof config.repos === 'object') {
    for (const [repo, v] of Object.entries(config.repos)) {
      if (v.enabled != null && typeof v.enabled !== 'boolean') errors.push(`${repo}: enabled must be a boolean`);
      if (v.bugs && !VALID_BUGS.has(v.bugs)) errors.push(`${repo}: unknown bugs "${v.bugs}" (expected ${[...VALID_BUGS].join('|')})`);
      if (v.scm && !VALID_SCM.has(v.scm)) errors.push(`${repo}: unknown scm "${v.scm}" (expected ${[...VALID_SCM].join('|')})`);
      validateAgent(v.agent, repo, errors);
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
      repos: {},
      defaults: { ...DEFAULTS.defaults }
    };
    saveConfig(cfg);
    return cfg;
  }
  const cfg = loadConfig();
  // migrate: ensure defaults block exists for old configs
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
  if (changed) saveConfig(cfg);
  return loadConfig();
}
