import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const CONFIG_PATH = path.join(os.homedir(), '.config/devflow/config.json');

const DEFAULTS = {
  scanRoots: ['~/Documents/projects', '~/Documents/webpages'],
  repos: {}
};

export function getConfigPath() {
  return CONFIG_PATH;
}

export function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) return { ...DEFAULTS, repos: {} };
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      scanRoots: parsed.scanRoots || DEFAULTS.scanRoots,
      repos: parsed.repos || {}
    };
  } catch (err) {
    throw new Error(`Failed to load config at ${CONFIG_PATH}: ${err.message}`);
  }
}

export function saveConfig(config) {
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2) + '\n');
}

const VALID_DEPLOY_TYPES = new Set(['ssh-pull', 'docker', 'script', 'none']);
const VALID_MERGE = new Set(['squash', 'merge', 'rebase']);

export function validateConfig(config) {
  const errors = [];
  if (!Array.isArray(config.scanRoots)) errors.push('scanRoots must be an array');
  if (config.repos && typeof config.repos === 'object') {
    for (const [repo, v] of Object.entries(config.repos)) {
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
  if (!fs.existsSync(CONFIG_PATH)) {
    const cfg = {
      scanRoots: DEFAULTS.scanRoots,
      repos: {
        'zhephree/wait-what': { path: '/Users/geoffreygauchet/Documents/webpages/wait_what/green' },
        'zhephree/weather-station': { path: '/Users/geoffreygauchet/Documents/webpages/weather-station/dashboard' }
      }
    };
    saveConfig(cfg);
    return cfg;
  }
  // ensure wait-what overrides exist even if config already exists
  const cfg = loadConfig();
  let changed = false;
  if (!cfg.repos['zhephree/wait-what']?.path) {
    cfg.repos['zhephree/wait-what'] = { path: '/Users/geoffreygauchet/Documents/webpages/wait_what/green' };
    changed = true;
  }
  if (!cfg.repos['zhephree/weather-station']?.path) {
    cfg.repos['zhephree/weather-station'] = { path: '/Users/geoffreygauchet/Documents/webpages/weather-station/dashboard' };
    changed = true;
  }
  if (changed) saveConfig(cfg);
  return loadConfig();
}
