// palette.js — priority palette engine: localStorage > config.json > default (GH #20: mirrors theme.js).
import { S } from './state.js';
import { renderConfigSection } from './config.js';

export const PALETTE_KEY = 'grom:priorityScheme';
export const PALETTE_ENUM = ['classic', 'violet', 'ocean', 'ember'];

export function getStoredPalette() {
	try {
		const v = localStorage.getItem(PALETTE_KEY);
		return PALETTE_ENUM.includes(v) ? v : null;
	} catch {
		return null;
	}
}

export function getConfigPalette() {
	const v = S.configData?.ui?.priorityScheme;
	return PALETTE_ENUM.includes(v) ? v : 'classic';
}

export function resolvePalette() {
	const ls = getStoredPalette();
	if (ls) return ls;
	const cfg = getConfigPalette();
	if (cfg) return cfg;
	return 'classic';
}

export function resolvePaletteSource() {
	const ls = getStoredPalette();
	if (ls) return 'local';
	if (
		S.configData?.ui?.priorityScheme &&
		PALETTE_ENUM.includes(S.configData.ui.priorityScheme)
	)
		return 'config';
	return 'default';
}

export function paletteLabel(p) {
	const v = String(p || '').toLowerCase();
	if (v === 'violet') return 'Violet';
	if (v === 'ocean') return 'Ocean';
	if (v === 'ember') return 'Ember';
	return 'Classic';
}

export function paletteCaption() {
	const resolved = resolvePalette();
	const source = resolvePaletteSource();
	const label = paletteLabel(resolved);
	if (source === 'local')
		return `Current: ${label} — this browser override (saved locally)`;
	if (source === 'config') return `Current: ${label} — saved to config`;
	return `Current: ${label} — default`;
}

export function applyPalette(p) {
	const v = PALETTE_ENUM.includes(p) ? p : 'classic';
	document.documentElement.dataset.palette = v;
	document.dispatchEvent(new CustomEvent('grom:palette', { detail: v }));
}

applyPalette(resolvePalette());

window.addEventListener('storage', (e) => {
	if (e.key === PALETTE_KEY) applyPalette(resolvePalette());
});

document.addEventListener('grom:palette', () => {
	if (S.view !== 'config' || S.configSection !== 'appearance') return;
	if (
		S.configDirty ||
		!S.configData ||
		!document.getElementById('configPane')
	)
		return;
	try {
		renderConfigSection();
	} catch {}
});
