// theme.js — theme engine: localStorage > config.json > system (GH #115: split from dashboard/index.html).
import { S } from './state.js';
import { renderConfigSection } from './config.js';

export const THEME_KEY = 'devflow:theme';
export const THEME_ENUM = ['light', 'dark', 'system'];
export function getSystemTheme() {
	try {
		return matchMedia('(prefers-color-scheme: dark)').matches
			? 'dark'
			: 'light';
	} catch {
		return 'light';
	}
}
export function getStoredTheme() {
	try {
		const v = localStorage.getItem(THEME_KEY);
		return THEME_ENUM.includes(v) ? v : null;
	} catch {
		return null;
	}
}
export function getConfigTheme() {
	return S.configData?.ui?.theme || 'system';
}
export function resolveTheme() {
	const ls = getStoredTheme();
	if (ls && ls !== 'system') return ls;
	if (ls === 'system') return getSystemTheme();
	const cfg = getConfigTheme();
	if (cfg === 'light' || cfg === 'dark') return cfg;
	return getSystemTheme();
}
export function resolveSource() {
	const ls = getStoredTheme();
	if (ls === 'light' || ls === 'dark') return 'local';
	if (S.configData?.ui?.theme && S.configData.ui.theme !== 'system')
		return 'config';
	return 'system';
}
export function themeCaption() {
	const resolved = resolveTheme(),
		source = resolveSource();
	if (source === 'local')
		return `Current: ${resolved === 'dark' ? 'Dark' : 'Light'} — this browser override (saved locally)`;
	if (source === 'config')
		return `Current: ${resolved === 'dark' ? 'Dark' : 'Light'} — saved to config`;
	return `Current: ${resolved === 'dark' ? 'Dark' : 'Light'} — following system`;
}
export function applyTheme(t) {
	document.documentElement.dataset.theme = t;
	document.documentElement.style.colorScheme = t;
	document.dispatchEvent(new CustomEvent('devflow:theme', { detail: t }));
}
applyTheme(resolveTheme());
window.addEventListener('storage', (e) => {
	if (e.key === THEME_KEY) applyTheme(resolveTheme());
});
document.addEventListener('devflow:theme', () => {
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
try {
	S._themeMql = matchMedia('(prefers-color-scheme: dark)');
	S._themeMql.addEventListener('change', () => {
		if (resolveSource() === 'system') applyTheme(getSystemTheme());
	});
} catch {}
