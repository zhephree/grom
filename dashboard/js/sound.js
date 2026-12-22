// sound.js — subtle synthesized UI sounds: lazy AudioContext, 4 presets x 2 packs, grom:sound bus.
import { S } from './state.js';

export const SOUND_KEY = 'grom:sounds';
export const SOUND_KINDS = ['success', 'error', 'arrival', 'task'];
export const SOUND_PACKS = ['subtle', 'playful'];

export const DEFAULT_SOUNDS = Object.freeze({
	enabled: false,
	volume: 0.5,
	pack: 'subtle',
	success: true,
	error: true,
	arrival: true,
	task: true,
});

export function getStoredSounds() {
	try {
		const raw = localStorage.getItem(SOUND_KEY);
		if (!raw) return null;
		const v = JSON.parse(raw);
		if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
		return v;
	} catch {
		return null;
	}
}

export function getConfigSounds() {
	const v = S.configData?.ui?.sounds;
	if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
	return v;
}

export function getRepoSounds(repo) {
	if (!repo) return {};
	const v = S.configData?.repos?.[repo]?.sounds;
	if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
	return v;
}

function pickBool(...vals) {
	for (const v of vals) if (typeof v === 'boolean') return v;
	return undefined;
}

function pickVolume(...vals) {
	for (const v of vals) {
		if (typeof v === 'number' && Number.isFinite(v))
			return Math.min(1, Math.max(0, v));
	}
	return undefined;
}

function pickPack(...vals) {
	for (const v of vals) if (v === 'subtle' || v === 'playful') return v;
	return undefined;
}

// resolution: local > repo > config > default (mirrors resolveTheme)
export function resolveSoundPrefs(repo) {
	const ls = getStoredSounds() || {};
	const rp = getRepoSounds(repo);
	const cfg = getConfigSounds();
	const d = DEFAULT_SOUNDS;
	return {
		enabled: pickBool(ls.enabled, rp.enabled, cfg.enabled, d.enabled),
		volume: pickVolume(ls.volume, rp.volume, cfg.volume, d.volume),
		pack: pickPack(ls.pack, rp.pack, cfg.pack, d.pack),
		success: pickBool(ls.success, rp.success, cfg.success, d.success),
		error: pickBool(ls.error, rp.error, cfg.error, d.error),
		arrival: pickBool(ls.arrival, rp.arrival, cfg.arrival, d.arrival),
		task: pickBool(ls.task, rp.task, cfg.task, d.task),
	};
}

function prefersReducedMotion() {
	try {
		return matchMedia('(prefers-reduced-motion: reduce)').matches;
	} catch {
		return false;
	}
}

function isHidden() {
	try {
		return !!document.hidden;
	} catch {
		return false;
	}
}

export function shouldPlay(kind, repo) {
	if (!SOUND_KINDS.includes(kind)) return false;
	const p = resolveSoundPrefs(repo);
	if (!p.enabled) return false;
	if (!p[kind]) return false;
	if (!(p.volume > 0)) return false;
	if (isHidden()) return false;
	if (prefersReducedMotion()) {
		let explicit = false;
		try {
			explicit = getStoredSounds()?.enabled === true;
		} catch {}
		if (!explicit) return false;
	}
	return true;
}

let _ctx = null;
function getCtx() {
	if (_ctx) {
		try {
			if (_ctx.state === 'closed') {
				try {
					_ctx.close();
				} catch {}
				_ctx = null;
			} else {
				return _ctx;
			}
		} catch {
			_ctx = null;
		}
	}
	try {
		const AC = window.AudioContext || window.webkitAudioContext;
		if (!AC) return null;
		_ctx = new AC();
		return _ctx;
	} catch (e) {
		console.warn('[grom:sound] AudioContext failed', e);
		return null;
	}
}

// suspended (all browsers on idle) + interrupted (Safari on hide/lock/call)
// both need resume; anything not running needs it. closed is handled in getCtx.
function needsResume(state) {
	return state !== 'running';
}

function resumeIfNeeded(ctx) {
	try {
		if (!ctx) return Promise.resolve(false);
		if (ctx.state === 'running') return Promise.resolve(true);
		if (ctx.state === 'closed') return Promise.resolve(false);
		const r = ctx.resume();
		if (r && typeof r.then === 'function')
			return r
				.then(() => ctx.state === 'running')
				.catch((e) => {
					console.warn('[grom:sound] resume failed', e);
					return false;
				});
		return Promise.resolve(ctx.state === 'running');
	} catch (e) {
		console.warn('[grom:sound] resume failed', e);
		return Promise.resolve(false);
	}
}

function ensureUnlocked(create = true) {
	try {
		if (!create && !_ctx) return;
		const ctx = getCtx();
		if (!ctx) return;
		if (ctx.state === 'closed') {
			_ctx = null;
			getCtx();
			return;
		}
		if (needsResume(ctx.state))
			ctx.resume().catch((e) => {
				console.warn('[grom:sound] resume failed', e);
			});
	} catch (e) {
		console.warn('[grom:sound] unlock failed', e);
	}
}

function tone(ctx, { type, from, to, at, dur, gain }) {
	const t0 = ctx.currentTime + (at || 0);
	const osc = ctx.createOscillator();
	const g = ctx.createGain();
	osc.type = type;
	osc.frequency.setValueAtTime(from, t0);
	if (to && to !== from)
		osc.frequency.exponentialRampToValueAtTime(to, t0 + dur);
	g.gain.setValueAtTime(0.0001, t0);
	g.gain.exponentialRampToValueAtTime(Math.max(0.0001, gain), t0 + 0.015);
	g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
	osc.connect(g);
	g.connect(ctx.destination);
	try {
		osc.onended = () => {
			try {
				osc.disconnect();
			} catch {}
			try {
				g.disconnect();
			} catch {}
		};
	} catch {}
	osc.start(t0);
	osc.stop(t0 + dur + 0.05);
}

function playNow(ctx, kind, pack, volume) {
	const notes = presetNotes(kind, pack === 'playful' ? 'playful' : 'subtle');
	if (!notes.length) return false;
	for (const n of notes) tone(ctx, { ...n, gain: n.gain * volume });
	return true;
}

function presetNotes(kind, pack) {
	const playful = pack === 'playful';
	switch (kind) {
		case 'success':
			return playful
				? [
						{
							type: 'triangle',
							from: 660,
							to: 880,
							dur: 0.14,
							gain: 0.35,
						},
						{
							type: 'sine',
							from: 880,
							to: 1174,
							dur: 0.16,
							gain: 0.22,
							at: 0.09,
						},
					]
				: [{ type: 'sine', from: 660, to: 880, dur: 0.18, gain: 0.4 }];
		case 'error':
			return playful
				? [
						{
							type: 'triangle',
							from: 280,
							to: 180,
							dur: 0.2,
							gain: 0.28,
						},
						{
							type: 'triangle',
							from: 200,
							to: 140,
							dur: 0.18,
							gain: 0.2,
							at: 0.1,
						},
					]
				: [
						{
							type: 'triangle',
							from: 300,
							to: 210,
							dur: 0.22,
							gain: 0.2,
						},
					];
		case 'arrival':
			return playful
				? [
						{
							type: 'sine',
							from: 520,
							to: 520,
							dur: 0.12,
							gain: 0.3,
						},
						{
							type: 'sine',
							from: 620,
							to: 620,
							dur: 0.12,
							gain: 0.3,
							at: 0.1,
						},
					]
				: [{ type: 'sine', from: 520, to: 520, dur: 0.15, gain: 0.3 }];
		case 'task':
			return playful
				? [
						{
							type: 'triangle',
							from: 740,
							to: 988,
							dur: 0.16,
							gain: 0.32,
						},
						{
							type: 'sine',
							from: 988,
							to: 1100,
							dur: 0.14,
							gain: 0.28,
							at: 0.12,
						},
					]
				: [
						{
							type: 'sine',
							from: 540,
							to: 810,
							dur: 0.2,
							gain: 0.32,
						},
					];
		default:
			return [];
	}
}

export function playPreset(kind, pack, volume) {
	const ctx = getCtx();
	if (!ctx) return false;
	try {
		if (ctx.state === 'closed') {
			_ctx = null;
			return false;
		}
		if (needsResume(ctx.state)) {
			resumeIfNeeded(ctx).then((ok) => {
				if (!ok) return;
				try {
					playNow(ctx, kind, pack, volume);
				} catch (e) {
					console.warn('[grom:sound] play failed', e);
				}
			});
			return true;
		}
		return playNow(ctx, kind, pack, volume);
	} catch (e) {
		console.warn('[grom:sound] play failed', e);
		return false;
	}
}

// direct play for settings Preview — ignores enabled/hidden gates, honors volume 0 + ctx.
// Preview is an explicit user gesture, so a suspended/interrupted context
// resumes first (resume() from the pointerdown unlock rarely resolves before
// the click handler runs — without this the first Preview click is silent).
// Safari quirk: resume() on a context created before any gesture can hang
// pending forever (or resolve while still suspended). In that case a fresh
// context created inside the click gesture usually resumes fine, so fall back
// to one instead of staying silent.
export function playKind(kind, repo) {
	if (!SOUND_KINDS.includes(kind)) return false;
	const p = resolveSoundPrefs(repo);
	if (!(p.volume > 0)) return false;
	let ctx = getCtx();
	if (!ctx) return false;
	const playFresh = () => {
		try {
			try {
				var old = ctx;
				if (old) {
					var cp = old.close();
					if (cp && typeof cp.catch === 'function')
						cp.catch(() => {});
				}
			} catch {}
			_ctx = null;
			const fresh = getCtx();
			if (!fresh) return false;
			if (fresh.state === 'running')
				return playNow(fresh, kind, p.pack, p.volume);
			const r2 = fresh.resume();
			if (r2 && typeof r2.then === 'function')
				r2.then(() => {
					try {
						playNow(fresh, kind, p.pack, p.volume);
					} catch (e) {
						console.warn('[grom:sound] preview failed', e);
					}
				}).catch((e) => {
					console.warn('[grom:sound] preview resume failed', e);
				});
			else {
				try {
					playNow(fresh, kind, p.pack, p.volume);
				} catch (e) {
					console.warn('[grom:sound] preview failed', e);
				}
			}
			return true;
		} catch (e) {
			console.warn('[grom:sound] preview failed', e);
			return false;
		}
	};
	try {
		if (ctx.state === 'closed') {
			_ctx = null;
			ctx = getCtx();
			if (!ctx) return false;
		}
		if (needsResume(ctx.state)) {
			// call resume() synchronously inside the click gesture, schedule tones after
			let r;
			try {
				r = ctx.resume();
			} catch (e) {
				return playFresh();
			}
			if (r && typeof r.then === 'function') {
				r.then(() => {
					try {
						if (ctx.state === 'running')
							playNow(ctx, kind, p.pack, p.volume);
						else playFresh();
					} catch (e) {
						console.warn('[grom:sound] preview failed', e);
					}
				}).catch(() => playFresh());
				// resume() hanging pending forever (observed in Safari) — fall back
				setTimeout(() => {
					try {
						if (ctx.state !== 'running' && _ctx === ctx)
							playFresh();
					} catch {}
				}, 800);
			} else {
				try {
					playNow(ctx, kind, p.pack, p.volume);
				} catch (e) {
					console.warn('[grom:sound] preview failed', e);
				}
			}
			return true;
		}
		return playNow(ctx, kind, p.pack, p.volume);
	} catch (e) {
		console.warn('[grom:sound] preview failed', e);
		return false;
	}
}

export function dispatchSound(kind, repo) {
	try {
		document.dispatchEvent(
			new CustomEvent('grom:sound', {
				detail: { kind, repo: repo || null },
			}),
		);
	} catch {}
}

try {
	const _lastPlay = {};
	document.addEventListener('grom:sound', (e) => {
		const kind = e?.detail?.kind;
		const repo = e?.detail?.repo || null;
		if (!shouldPlay(kind, repo)) return;
		const now = Date.now();
		if (now - (_lastPlay[kind] || 0) < 800) return;
		_lastPlay[kind] = now;
		const p = resolveSoundPrefs(repo);
		playPreset(kind, p.pack, p.volume);
	});
} catch {}

try {
	const unlock = () => ensureUnlocked();
	window.addEventListener('pointerdown', unlock, { capture: true });
	window.addEventListener('keydown', unlock, { capture: true });
	window.addEventListener('click', unlock, { capture: true });
	try {
		window.addEventListener('touchend', unlock, { capture: true });
	} catch {}
	try {
		document.addEventListener('visibilitychange', () => {
			try {
				if (!document.hidden) ensureUnlocked(false);
			} catch {}
		});
	} catch {}
	try {
		window.addEventListener('pageshow', () => ensureUnlocked(false));
	} catch {}
} catch {}

try {
	window.addEventListener('storage', (e) => {
		if (e.key !== SOUND_KEY) return;
		if (S.view !== 'config') return;
		if (S.configDirty) return;
		if (!S.configData || !document.getElementById('configPane')) return;
		try {
			document.dispatchEvent(new CustomEvent('grom:sounds-changed'));
		} catch {}
	});
} catch {}
