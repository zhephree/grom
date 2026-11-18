import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { validateConfig, loadConfig, saveConfig, ensureDefaultConfig } from '../lib/config.mjs';

function withTmpConfig() {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-theme-'));
  const prevConfig = process.env.XDG_CONFIG_HOME;
  const prevCache = process.env.XDG_CACHE_HOME;
  process.env.XDG_CONFIG_HOME = path.join(tmpBase, 'config');
  process.env.XDG_CACHE_HOME = path.join(tmpBase, 'cache');
  return {
    tmpBase,
    restore() {
      if (prevConfig === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prevConfig;
      if (prevCache === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = prevCache;
      fs.rmSync(tmpBase, { recursive: true, force: true });
    },
  };
}

describe('ui.theme', () => {
  it('defaults to system on fresh config', () => {
    const t = withTmpConfig();
    try {
      ensureDefaultConfig();
      assert.equal(loadConfig().ui.theme, 'system');
    } finally { t.restore(); }
  });

  it('validates the enum', () => {
    assert.deepEqual(validateConfig({ scanRoots: [], ui: { theme: 'dark' } }), []);
    assert.deepEqual(validateConfig({ scanRoots: [], ui: { theme: 'system' } }), []);
    assert.ok(validateConfig({ scanRoots: [], ui: { theme: 'bogus' } }).some(e => e.includes('ui.theme')));
    assert.ok(validateConfig({ scanRoots: [], ui: 'dark' }).length > 0);
  });

  it('clamps empty string to system on load', () => {
    const t = withTmpConfig();
    try {
      ensureDefaultConfig();
      const cfg = loadConfig();
      cfg.ui.theme = '';
      saveConfig(cfg);
      assert.equal(loadConfig().ui.theme, 'system');
    } finally { t.restore(); }
  });

  it('migrates old configs missing ui', () => {
    const t = withTmpConfig();
    try {
      ensureDefaultConfig();
      const cfg = loadConfig();
      delete cfg.ui;
      saveConfig(cfg);
      const migrated = ensureDefaultConfig();
      assert.equal(migrated.ui.theme, 'system');
      assert.equal(JSON.parse(fs.readFileSync(path.join(process.env.XDG_CONFIG_HOME, 'grom/config.json'), 'utf8')).ui.theme, 'system');
    } finally { t.restore(); }
  });

  it('persists an explicit theme through save/load', () => {
    const t = withTmpConfig();
    try {
      ensureDefaultConfig();
      const cfg = loadConfig();
      cfg.ui.theme = 'dark';
      assert.deepEqual(validateConfig(cfg), []);
      saveConfig(cfg);
      assert.equal(loadConfig().ui.theme, 'dark');
    } finally { t.restore(); }
  });
});

describe('ui.showNavStats', () => {
  it('defaults to true on fresh config', () => {
    const t = withTmpConfig();
    try {
      ensureDefaultConfig();
      assert.equal(loadConfig().ui.showNavStats, true);
    } finally { t.restore(); }
  });

  it('validates boolean', () => {
    assert.deepEqual(validateConfig({ scanRoots: [], ui: { showNavStats: true } }), []);
    assert.deepEqual(validateConfig({ scanRoots: [], ui: { showNavStats: false } }), []);
    assert.ok(validateConfig({ scanRoots: [], ui: { showNavStats: 'yes' } }).some(e => e.includes('ui.showNavStats')));
  });

  it('migrates old configs missing the key', () => {
    const t = withTmpConfig();
    try {
      ensureDefaultConfig();
      const cfg = loadConfig();
      delete cfg.ui.showNavStats;
      saveConfig(cfg);
      const migrated = ensureDefaultConfig();
      assert.equal(migrated.ui.showNavStats, true);
      assert.equal(JSON.parse(fs.readFileSync(path.join(process.env.XDG_CONFIG_HOME, 'grom/config.json'), 'utf8')).ui.showNavStats, true);
    } finally { t.restore(); }
  });

  it('persists false through save/load', () => {
    const t = withTmpConfig();
    try {
      ensureDefaultConfig();
      const cfg = loadConfig();
      cfg.ui.showNavStats = false;
      assert.deepEqual(validateConfig(cfg), []);
      saveConfig(cfg);
      assert.equal(loadConfig().ui.showNavStats, false);
    } finally { t.restore(); }
  });
});
