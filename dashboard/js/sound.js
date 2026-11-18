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
	if (_ctx) return _ctx;
	try {
		const AC = window.AudioContext || window.webkitAudioContext;
		if (!AC) return null;
		_ctx = new AC();
		return _ctx;
	} catch {
		return null;
	}
}

function ensureUnlocked() {
	try {
		const ctx = getCtx();
		if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
	} catch {}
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
	osc.start(t0);
	osc.stop(t0 + dur + 0.05);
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
							dur: 0.22,
							gain: 0.5,
						},
						{
							type: 'sine',
							from: 1320,
							to: 1320,
							dur: 0.18,
							gain: 0.12,
						},
					]
				: [{ type: 'sine', from: 660, to: 880, dur: 0.18, gain: 0.4 }];
		case 'error':
			return playful
				? [
						{
							type: 'sawtooth',
							from: 220,
							to: 160,
							dur: 0.25,
							gain: 0.25,
						},
						{
							type: 'sawtooth',
							from: 220,
							to: 160,
							dur: 0.2,
							gain: 0.1,
							at: 0.09,
						},
					]
				: [
						{
							type: 'sawtooth',
							from: 220,
							to: 160,
							dur: 0.25,
							gain: 0.24,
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
							gain: 0.4,
						},
						{
							type: 'triangle',
							from: 988,
							to: 1100,
							dur: 0.14,
							gain: 0.4,
							at: 0.12,
						},
					]
				: [
						{
							type: 'triangle',
							from: 740,
							to: 988,
							dur: 0.22,
							gain: 0.4,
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
		if (ctx.state === 'suspended') return false;
		const notes = presetNotes(
			kind,
			pack === 'playful' ? 'playful' : 'subtle',
		);
		if (!notes.length) return false;
		for (const n of notes) tone(ctx, { ...n, gain: n.gain * volume });
		return true;
	} catch {
		return false;
	}
}

// direct play for settings Preview — ignores enabled/hidden gates, honors volume 0 + ctx.
// Preview is an explicit user gesture, so a suspended context resumes first
// (resume() from the pointerdown unlock rarely resolves before the click
// handler runs — without this the first Preview click is always silent).
export function playKind(kind, repo) {
	if (!SOUND_KINDS.includes(kind)) return false;
	const p = resolveSoundPrefs(repo);
	if (!(p.volume > 0)) return false;
	const ctx = getCtx();
	if (!ctx) return false;
	try {
		if (ctx.state === 'suspended') {
			ctx.resume()
				.then(() => {
					try {
						playPreset(kind, p.pack, p.volume);
					} catch {}
				})
				.catch(() => {});
			return true;
		}
		return playPreset(kind, p.pack, p.volume);
	} catch {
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
