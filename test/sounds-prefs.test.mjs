import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {
	validateConfig,
	loadConfig,
	saveConfig,
	ensureDefaultConfig,
	normalizeSounds,
	getSoundConfig,
	DEFAULT_SOUNDS,
} from '../lib/config.mjs';

function withTmpConfig() {
	const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-sounds-'));
	const prevConfig = process.env.XDG_CONFIG_HOME;
	const prevCache = process.env.XDG_CACHE_HOME;
	process.env.XDG_CONFIG_HOME = path.join(tmpBase, 'config');
	process.env.XDG_CACHE_HOME = path.join(tmpBase, 'cache');
	return {
		tmpBase,
		restore() {
			if (prevConfig === undefined) delete process.env.XDG_CONFIG_HOME;
			else process.env.XDG_CONFIG_HOME = prevConfig;
			if (prevCache === undefined) delete process.env.XDG_CACHE_HOME;
			else process.env.XDG_CACHE_HOME = prevCache;
			fs.rmSync(tmpBase, { recursive: true, force: true });
		},
	};
}

describe('ui.sounds', () => {
	it('defaults to off on fresh config', () => {
		const t = withTmpConfig();
		try {
			ensureDefaultConfig();
			const s = loadConfig().ui.sounds;
			assert.equal(s.enabled, false);
			assert.equal(s.volume, 0.5);
			assert.equal(s.pack, 'subtle');
			assert.equal(s.success, true);
		} finally {
			t.restore();
		}
	});

	it('validates shape', () => {
		assert.deepEqual(
			validateConfig({
				scanRoots: [],
				ui: { sounds: { enabled: true } },
			}),
			[],
		);
		assert.ok(
			validateConfig({
				scanRoots: [],
				ui: { sounds: { volume: 2 } },
			}).some((e) => e.includes('ui.sounds.volume')),
		);
		assert.ok(
			validateConfig({
				scanRoots: [],
				ui: { sounds: { pack: 'loud' } },
			}).some((e) => e.includes('ui.sounds.pack')),
		);
		assert.ok(
			validateConfig({ scanRoots: [], ui: { sounds: 'on' } }).length > 0,
		);
		assert.ok(
			validateConfig({
				scanRoots: [],
				repos: { 'a/b': { sounds: { enabled: 'yes' } } },
			}).some((e) => e.includes('sounds.enabled')),
		);
	});

	it('normalizeSounds clamps volume and pack', () => {
		assert.deepEqual(normalizeSounds(null), DEFAULT_SOUNDS);
		const n = normalizeSounds({
			enabled: true,
			volume: 5,
			pack: 'nope',
			success: false,
		});
		assert.equal(n.volume, 1);
		assert.equal(n.pack, 'subtle');
		assert.equal(n.success, false);
		assert.equal(n.error, true);
		const m = normalizeSounds({ volume: -1 });
		assert.equal(m.volume, 0);
	});

	it('getSoundConfig prefers repo over global', () => {
		const cfg = {
			ui: { sounds: { ...DEFAULT_SOUNDS, enabled: true } },
			repos: { 'a/b': { sounds: { enabled: false } } },
		};
		assert.equal(getSoundConfig('a/b', cfg).enabled, false);
		assert.equal(getSoundConfig('c/d', cfg).enabled, true);
		assert.equal(getSoundConfig('c/d', {}).enabled, false);
	});

	it('migrates old configs missing sounds', () => {
		const t = withTmpConfig();
		try {
			ensureDefaultConfig();
			const cfg = loadConfig();
			delete cfg.ui.sounds;
			saveConfig(cfg);
			const migrated = ensureDefaultConfig();
			assert.equal(migrated.ui.sounds.enabled, false);
			assert.equal(
				JSON.parse(
					fs.readFileSync(
						path.join(
							process.env.XDG_CONFIG_HOME,
							'grom/config.json',
						),
						'utf8',
					),
				).ui.sounds.pack,
				'subtle',
			);
		} finally {
			t.restore();
		}
	});

	it('persists explicit sounds through save/load', () => {
		const t = withTmpConfig();
		try {
			ensureDefaultConfig();
			const cfg = loadConfig();
			cfg.ui.sounds = {
				...DEFAULT_SOUNDS,
				enabled: true,
				volume: 0.3,
				pack: 'playful',
			};
			assert.deepEqual(validateConfig(cfg), []);
			saveConfig(cfg);
			const re = loadConfig().ui.sounds;
			assert.equal(re.enabled, true);
			assert.equal(re.volume, 0.3);
			assert.equal(re.pack, 'playful');
		} finally {
			t.restore();
		}
	});
});

describe('preview playback resumes a suspended context', () => {
	it('playKind resumes then plays instead of staying silent', async () => {
		const played = [];
		const resumed = [];
		const fakeGain = () => ({
			gain: {
				setValueAtTime() {},
				exponentialRampToValueAtTime() {},
			},
			connect() {},
		});
		const fakeOsc = () => ({
			frequency: {
				setValueAtTime() {},
				exponentialRampToValueAtTime() {},
			},
			connect() {},
			start() {
				played.push('start');
			},
			stop() {},
		});
		globalThis.window = {
			AudioContext: class {
				constructor() {
					this.state = 'suspended';
					this.destination = {};
				}
				get currentTime() {
					return 0;
				}
				resume() {
					resumed.push('resume');
					this.state = 'running';
					return Promise.resolve();
				}
				createOscillator() {
					return fakeOsc();
				}
				createGain() {
					return fakeGain();
				}
			},
			addEventListener() {},
		};
		globalThis.document = {
			hidden: false,
			addEventListener() {},
			getElementById() {
				return null;
			},
		};
		globalThis.matchMedia = () => ({ matches: false });
		const store = {};
		globalThis.localStorage = {
			getItem: (k) => (k in store ? store[k] : null),
			setItem: (k, v) => {
				store[k] = String(v);
			},
			removeItem: (k) => {
				delete store[k];
			},
		};
		const sound = await import('../dashboard/js/sound.js');
		const ok = sound.playKind('success');
		assert.equal(ok, true);
		await new Promise((r) => setImmediate(r));
		assert.ok(
			resumed.length > 0,
			'expected resume() on a suspended context',
		);
		assert.ok(
			played.length > 0,
			'expected the preset to play after resume',
		);
		delete globalThis.window;
		delete globalThis.document;
		delete globalThis.matchMedia;
		delete globalThis.localStorage;
	});
});
