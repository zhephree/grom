// config.js — config views (rail, sections, save) (GH #115: split from dashboard/index.html).
import { S, $app } from './state.js';
import { esc, mdToHtml, normalizeMergeConfigClient } from './utils.js';
import { icon } from './icons.js';
import {
	THEME_KEY,
	resolveTheme,
	themeCaption,
	applyTheme,
	getSystemTheme,
	getStoredTheme,
} from './theme.js';
import {
	resolvePalette,
	resolvePaletteSource,
	paletteCaption,
	paletteLabel,
	applyPalette,
	getConfigPalette,
	PALETTE_KEY,
} from './palette.js';
import {
	SOUND_KEY,
	DEFAULT_SOUNDS,
	resolveSoundPrefs,
	playKind,
	dispatchSound,
} from './sound.js';
import { pushUrl, replaceUrl } from './router.js';
import { render } from './app.js';
import { cfgShellHtml, wireShellLog, stopShellPoll } from './shell-log.js';
import { cfgCleanupHtml, wireCleanup, stopCleanupPoll } from './cleanup.js';
import { updateChrome, showToast } from './chrome.js';
import { load } from './overview-store.js';
import {
	SCAN_CATEGORIES,
	SCAN_CATEGORY_KEYS,
	SEVERITY_LEVELS,
} from './scan-categories.js';
import { checkAuth } from './auth.js';
import { scheduleDockUpdate } from './bottom-dock.js';
import { skeletonFor } from './skeleton.js';

export function cfgLabel(t, forId) {
	return `<label class="config-label"${forId ? ` for="${forId}"` : ''}>${t}</label>`;
}

// Deploy-tab environment editor (grom-85). The tab shows one set of deploy
// fields bound to a picked environment; selection + per-env drafts live here
// until Save. Rebuilt when the repo or S.configData identity changes, so tab
// switches (same object) keep drafts while saves/loads start fresh.
let _deployEnvUi = null;

const DEPLOY_ENV_RE = /^[A-Za-z0-9][A-Za-z0-9-_]{0,31}$/;

function deployEnvUiFor(repo, v, dflts) {
	if (_deployEnvUi && _deployEnvUi.repo === repo && _deployEnvUi.data === S.configData) return _deployEnvUi;
	const globalDeploy = dflts.deploy && typeof dflts.deploy === 'object' ? dflts.deploy : {};
	const defVals = { type: 'none', host: '', dir: '', post: '', cmd: '', statusProbe: '', ...globalDeploy, ...(v.deploy || {}) };
	if (!defVals.type) defVals.type = 'none';
	const ownEnvs = Array.isArray(v.environments) ? [...v.environments] : null;
	const globalEnvs = Array.isArray(dflts.environments) ? [...dflts.environments] : [];
	const globalByEnv = dflts.deployByEnv && typeof dflts.deployByEnv === 'object' ? dflts.deployByEnv : {};
	const repoByEnv = v.deployByEnv && typeof v.deployByEnv === 'object' ? v.deployByEnv : {};
	const envs = ownEnvs ?? globalEnvs;
	const vals = { default: { ...defVals } };
	for (const e of envs) vals[e] = { ...defVals, ...(globalByEnv[e] || {}), ...(repoByEnv[e] || {}) };
	_deployEnvUi = { repo, data: S.configData, sel: 'default', envs, inherited: ownEnvs == null && globalEnvs.length > 0, vals, dirty: new Set(), touched: false, origByEnv: { ...repoByEnv }, deleted: new Set(), showAdd: false, showRename: false, error: '' };
	return _deployEnvUi;
}

function deployEnvReadFields(pane) {
	const g = (f) => pane.querySelector(`[data-f="${f}"]`)?.value ?? '';
	return { type: g('deploy.type') || 'none', host: g('deploy.host').trim(), dir: g('deploy.dir').trim(), post: g('deploy.post').trim(), cmd: g('deploy.cmd').trim(), statusProbe: g('deploy.statusProbe').trim() };
}

function deployEnvWriteFields(pane, vals) {
	const set = (f, val) => {
		const el = pane.querySelector(`[data-f="${f}"]`);
		if (el && el.value !== (val ?? '')) el.value = val ?? '';
	};
	set('deploy.type', vals.type || 'none');
	set('deploy.host', vals.host || '');
	set('deploy.dir', vals.dir || '');
	set('deploy.post', vals.post || '');
	set('deploy.cmd', vals.cmd || '');
	set('deploy.statusProbe', vals.statusProbe || '');
	pane.querySelector('[data-f="deploy.type"]')?.dispatchEvent(new Event('change'));
}

function deployEnvRefresh(pane, ui) {
	const pick = pane.querySelector('[data-f="deployEnvPick"]');
	if (pick) {
		pick.innerHTML = `<option value="default">Default target</option>` + ui.envs.map((e) => `<option value="${esc(e)}"${ui.sel === e ? ' selected' : ''}>${esc(e)}</option>`).join('');
		pick.value = ui.sel;
	}
	const del = pane.querySelector('[data-deployenv-delete]');
	if (del) {
		del.disabled = ui.sel === 'default';
		del.textContent = ui.sel === 'default' ? 'Delete' : `Delete ${ui.sel}`;
	}
	pane.querySelector('[data-deployenv-addrow]')?.classList.toggle('is-hidden', !ui.showAdd);
	pane.querySelector('[data-deployenv-renamerow]')?.classList.toggle('is-hidden', !ui.showRename);
	const rn = pane.querySelector('[data-deployenv-renamenote]');
	if (rn) rn.textContent = ui.sel === 'default' ? 'Turns the fallback into a named environment — the fallback itself is cleared.' : `Moves ${ui.sel}'s target to the new name.`;
	pane.querySelector('[data-deployenv-emptyhint]')?.classList.toggle('is-hidden', ui.envs.length > 0);
	pane.querySelector('[data-deployenv-inherited]')?.classList.toggle('is-hidden', !ui.inherited || ui.touched);
	const err = pane.querySelector('[data-deployenv-error]');
	if (err) {
		err.textContent = ui.error || '';
		err.classList.toggle('is-hidden', !ui.error);
	}
}

// appearance trial state: picking a theme/palette previews it immediately
// without touching localStorage; Save persists, Discard reverts.
export function effTheme() {
	const t = S.themeTrial;
	if (t === undefined) return resolveTheme();
	if (t === 'system') return getSystemTheme();
	return t;
}
export function effPalette() {
	const p = S.paletteTrial;
	if (p === undefined) return resolvePalette();
	if (p === '__config') return getConfigPalette();
	return p;
}
function flushAppearanceTrial() {
	try {
		if (S.themeTrial !== undefined) {
			if (S.themeTrial === 'system') localStorage.removeItem(THEME_KEY);
			else localStorage.setItem(THEME_KEY, S.themeTrial);
			S.themeTrial = undefined;
		}
		if (S.paletteTrial !== undefined) {
			if (S.paletteTrial === '__config')
				localStorage.removeItem(PALETTE_KEY);
			else localStorage.setItem(PALETTE_KEY, S.paletteTrial);
			S.paletteTrial = undefined;
		}
	} catch {}
}
function revertAppearanceTrial() {
	S.themeTrial = undefined;
	S.paletteTrial = undefined;
	try {
		applyTheme(resolveTheme());
	} catch {}
	try {
		applyPalette(resolvePalette());
	} catch {}
}
export const FIELD_KEY_BY_ID = {
	'cfg-scanRoots': 'scanRoots',
	'cfg-hosts': 'hosts',
	'cfg-defaults-bugs': 'defaults.bugs',
	'cfg-defaults-scm': 'defaults.scm',
	'cfg-defaults-autoDiscover': 'defaults.autoDiscover',
	'cfg-defaults-max': 'defaults.maxAutoDiscovered',
	'cfg-scan-ignore': 'scan.ignorePatterns',
	'cfg-agent-preset': 'defaults.agent',
	'cfg-agent-command': 'defaults.agent.command',
	'cfg-agent-args': 'defaults.agent.args',
	'cfg-agent-cwd': 'defaults.agent.cwd',
	'cfg-defaults-autofixModel': 'defaults.autofixModel',
	'cfg-defaults-prGenerateModel': 'defaults.prGenerateModel',
	'cfg-defaults-issueGenerateModel': 'defaults.issueGenerateModel',
	'cfg-defaults-autofixTimeout': 'defaults.autofixTimeout',
	'cfg-defaults-mergeBlock': 'defaults.merge.blockOnChangesRequested',
	'cfg-defaults-autoMergeRisk': 'defaults.merge.autoMergeRisk',
	'cfg-defaults-includeScmIssues': 'defaults.includeScmIssues',
	'cfg-defaults-includeGromIssues': 'defaults.includeGromIssues',
	'cfg-defaults-issueSyncMode': 'defaults.issueSync.mode',
	'cfg-defaults-issueSyncRepo': 'defaults.issueSync.repo',
	'cfg-defaults-issueSyncInterval': 'defaults.issueSync.intervalMinutes',
	'cfg-scan-preset': 'scan.agent',
	'cfg-scan-command': 'scan.agent.command',
	'cfg-scan-args': 'scan.agent.args',
	'cfg-scan-model': 'scan.model',
	'cfg-scan-verifierModel': 'scan.verifierModel',
	'cfg-scan-verifierBatch': 'scan.verifierBatch',
	'cfg-scan-verifierEndpoint': 'scan.verifierEndpoint',
	'cfg-scan-verifierApiKeyEnv': 'scan.verifierApiKeyEnv',
	'cfg-scan-enabled': 'scan.enabled',
	'cfg-scan-max': 'scan.maxFindingsPerScan',
	'cfg-scan-keepPromoted': 'scan.keepPromoted',
	'cfg-scan-interval': 'scan.daemon.intervalMinutes',
	'cfg-scan-chunk': 'scan.daemon.chunkSize',
	'cfg-scan-maxPRsPerDay': 'scan.limits.maxPRsPerDay',
	'cfg-scan-maxPRsPerTick': 'scan.limits.maxPRsPerTick',
	'cfg-notify-type': 'notify',
	'cfg-notify-cmd': 'notify.cmd',
	'cfg-notify-exec-cmd': 'notify.command',
	'cfg-notify-exec-args': 'notify.args',
	'cfg-notify-webhook-url': 'notify.url',
	'cfg-notify-webhook-method': 'notify.method',
	'cfg-notify-webhook-headers': 'notify.headers',
	'cfg-notify-webhook-body': 'notify.body',
	'cfg-notify-script-path': 'notify.path',
	'cfg-serve-host': 'serve.host',
	'cfg-serve-port': 'serve.port',
	'cfg-serve-token': 'serve.token',
	'cfg-mcp-enabled': 'mcp.enabled',
	// template editors save outside config.json — the handle is the file
	'cfg-tpl-pr': 'templates/pr.md',
	'cfg-tpl-issues': 'templates/issues.md',
	// sounds hub (appearance tab) — all switch-wrapped, no labels
	'cfg-sounds-enabled': 'ui.sounds.enabled',
	'cfg-sounds-success': 'ui.sounds.success',
	'cfg-sounds-error': 'ui.sounds.error',
	'cfg-sounds-arrival': 'ui.sounds.arrival',
	'cfg-sounds-task': 'ui.sounds.task',
	'cfg-sounds-volume': 'ui.sounds.volume',
	'cfg-show-navstats': 'ui.showNavStats',
};
export function configKeyForEl(el) {
	const f = el.getAttribute && el.getAttribute('data-f');
	if (f) {
		const card = el.closest ? el.closest('[data-repo]') : null;
		const repo = card && card.dataset.repo;
		return repo ? `repos["${repo}"].${f}` : f;
	}
	const cat =
		el.getAttribute &&
		((el.hasAttribute('data-scan-cat-enabled') && [
			'enabled',
			el.getAttribute('data-scan-cat-enabled'),
		]) ||
			(el.hasAttribute('data-scan-cat-schedule') && [
				'schedule',
				el.getAttribute('data-scan-cat-schedule'),
			]) ||
			(el.hasAttribute('data-scan-cat-action') && [
				'action',
				el.getAttribute('data-scan-cat-action'),
			]) ||
			(el.hasAttribute('data-scan-cat-minconf') && [
				'minConfidence',
				el.getAttribute('data-scan-cat-minconf'),
			]) ||
			(el.hasAttribute('data-scan-cat-minsev') && [
				'minSeverity',
				el.getAttribute('data-scan-cat-minsev'),
			]) ||
			(el.hasAttribute('data-scan-cat-verifier') && [
				'verifierModel',
				el.getAttribute('data-scan-cat-verifier'),
			]) ||
			(el.hasAttribute('data-scan-cat-vbatch') && [
				'verifierBatch',
				el.getAttribute('data-scan-cat-vbatch'),
			]));
	if (cat) {
		const card = el.closest ? el.closest('[data-repo]') : null;
		const repo = card && card.dataset.repo;
		const kp = `categories.${cat[1]}.${cat[0]}`;
		return repo ? `repos["${repo}"].scan.${kp}` : `scan.${kp}`;
	}
	if (el.id && FIELD_KEY_BY_ID[el.id]) return FIELD_KEY_BY_ID[el.id];
	// per-repo notify override UI: the edited path follows the repo picker
	if (el.id === 'cfg-notify-repo-pick' || el.id === 'cfg-notify-repo-mode') {
		const pick =
			typeof document !== 'undefined'
				? document.getElementById('cfg-notify-repo-pick')
				: null;
		const repo = pick && pick.value;
		return repo ? `repos["${repo}"].notify` : 'repos[<repo>].notify';
	}
	// repos-list enable toggles write repos[repo].enabled (absent = enabled)
	const repEnabled =
		el.getAttribute && el.getAttribute('data-config-repo-enabled');
	if (repEnabled) return `repos["${repEnabled}"].enabled`;
	return null;
}
export function annotateFieldKeys() {
	const pane = document.getElementById('configPane');
	if (!pane) return;
	pane.querySelectorAll('.field-key').forEach((b) => b.remove());
	const skip = new Set([
		'config-repos-search',
		'cfg-add-repo',
		'cfg-new-path',
		'cfg-raw',
		// destructive action, not a field — no config key to copy
		'cfg-serve-token-clear',
	]);
	pane.querySelectorAll('input, select, textarea').forEach((el) => {
		if (el.id && skip.has(el.id)) return;
		const key = configKeyForEl(el);
		if (!key) return;
		const host = keyHostFor(pane, el);
		if (!host || host.querySelector('.field-key')) return;
		const b = document.createElement('button');
		b.type = 'button';
		b.className = 'field-key';
		b.title = 'Copy config key';
		b.dataset.key = key;
		b.innerHTML = `<span>${esc(key)}</span>${icon('copy', { size: 12 })}`;
		b.addEventListener('click', async (e) => {
			e.stopPropagation();
			try {
				await navigator.clipboard.writeText(key);
				showToast('Copied ' + key);
			} catch {
				showToast('Copy failed');
			}
		});
		host.appendChild(b);
		host.classList.add('has-key');
	});
}

// find where a field's key button lives: the cfgLabel() sibling first,
// then any associated label[for=id] (token field, volume slider), then the
// scan-category table's own cell when the row has no per-field label
function keyHostFor(pane, el) {
	const prev = el.previousElementSibling;
	if (prev && prev.classList && prev.classList.contains('config-label'))
		return prev;
	if (el.id) {
		try {
			const assoc = pane.querySelector(
				`label.config-label[for="${CSS.escape(el.id)}"]`,
			);
			if (assoc) return assoc;
		} catch {}
	}
	// switch-wrapped toggles have no label at all — hang the key on the
	// row that carries the toggle's text (toggle-row, sounds row)
	const wrapLabel = el.closest ? el.closest('label.switch') : null;
	if (wrapLabel) {
		const row = wrapLabel.closest
			? wrapLabel.closest('.config__toggle-row, .sounds-row')
			: null;
		if (row) return row;
		return wrapLabel.parentElement || null;
	}
	const knownScan =
		el.getAttributeNames &&
		el.getAttributeNames().some((n) => n.indexOf('data-scan-cat-') === 0);
	if (knownScan) {
		// own cell (global table) or per-repo override cell
		const cell = el.closest
			? el.closest('td.config__table-cell, td.config__per-repo-cell, td')
			: null;
		if (cell) return cell;
	}
	return null;
}

export async function renderConfig() {
	// never clobber dirty edits — e.g. auto-refresh race or stray render() while typing
	if (
		S.configDirty &&
		S.configData &&
		document.getElementById('configPane')
	) {
		renderConfigRail();
		renderConfigSection();
		return;
	}
	document
		.getElementById('app')
		.setAttribute('data-config-density', 'linear');
	$app.innerHTML = skeletonFor('config');
	try {
		const r = await fetch('/api/config');
		const j = await r.json();
		// if we became dirty while fetching, keep the user's edits (don't overwrite S.configData)
		if (S.configDirty && S.configData) {
			try {
				const ap = await fetch('/api/agent-presets');
				if (ap.ok) S.agentPresetsCache = await ap.json();
			} catch {}
			renderConfigRail();
			renderConfigSection();
			return;
		}
		S.configData = j.config || {};
		S.configEnv = j.env || {};
		S.configErrors = j.errors || [];
		S.configSnapshot = JSON.parse(JSON.stringify(S.configData));
		try {
			applyTheme(resolveTheme());
		} catch {}
		try {
			applyPalette(resolvePalette());
		} catch {}
		try {
			const ap = await fetch('/api/agent-presets');
			if (ap.ok) S.agentPresetsCache = await ap.json();
		} catch {}
		renderConfigRail();
		renderConfigSection();
	} catch (e) {
		const pane = document.getElementById('configPane');
		if (pane)
			pane.innerHTML = `<div class="config__load-error">Failed to load config: ${esc(e.message)}</div>`;
	}
}

export function renderConfigRail() {
	const rail = document.getElementById('configRail');
	if (!rail || !S.configData) return;
	const railItem = (id, name, label) =>
		`<div class="config-rail-item ${S.configSection === id && !S.configRepo ? 'active' : ''}" data-config-section="${id}" role="tab" aria-selected="${S.configSection === id && !S.configRepo}" tabindex="0">${icon(name, { size: 16 })}${label}</div>`;
	let h = `<div class="config-rail-group">Source</div>`;
	h += railItem('discovery', 'compass', 'Discovery');
	h += `<div class="config-rail-group">Intelligence</div>`;
	h += railItem('automation', 'bolt', 'Automation');
	h += railItem('scanning', 'scan', 'Scanning');
	h += `<div class="config-rail-group">Platform</div>`;
	h += railItem('notifications', 'bell', 'Notifications');
	h += railItem('network', 'globe', 'Network');
	h += `<div class="config-rail-group">Display</div>`;
	h += railItem('appearance', 'moon', 'Appearance');
	h += `<div class="config-rail-group">System</div>`;
	{
		const activeTasks = (S.tasksCache || []).filter(
			(t) => t.status === 'running' || t.status === 'queued',
		).length;
		const badge = `<span class="rail-count${activeTasks ? '' : ' is-dim'}">${activeTasks}</span>`;
		const isTasks = S.view === 'tasks';
		h += `<div class="config-rail-item ${isTasks ? 'active' : ''}" data-config-tasks role="tab" aria-selected="${isTasks}" tabindex="0">${icon('stack', { size: 16 })}Tasks ${badge}</div>`;
		const isShell = S.configSection === 'shell' && S.view !== 'tasks';
		h += `<div class="config-rail-item ${isShell ? 'active' : ''}" data-config-shell role="tab" aria-selected="${isShell}" tabindex="0">${icon('terminal', { size: 16 })}Shell log</div>`;
		const isCleanup = S.configSection === 'cleanup' && S.view !== 'tasks';
		h += `<div class="config-rail-item ${isCleanup ? 'active' : ''}" data-config-cleanup role="tab" aria-selected="${isCleanup}" tabindex="0">${icon('trash', { size: 16 })}Cleanup</div>`;
	}
	h += `<div class="config-rail-group">Repos</div>`;
	const counts = {};
	if (S.overview)
		for (const r of S.overview.repos)
			counts[r.repo] =
				(r.pendingBugs || []).length + (r.openPRs || []).length;
	const allKeys = S.overview
		? S.overview.repos.map((r) => r.repo)
		: Object.keys(S.configData.repos || {});
	const top = [...new Set(allKeys)]
		.sort(
			(a, b) =>
				(counts[b] || 0) - (counts[a] || 0) ||
				(S.overview
					? a.localeCompare(b)
					: String(a).localeCompare(String(b))),
		)
		.slice(0, 5);
	for (const repo of top) {
		const active = S.configSection === 'repos' && S.configRepo === repo;
		h += `<div class="config-rail-item ${active ? 'active' : ''}" data-config-section="repos" data-config-repo="${esc(repo)}" role="tab" aria-selected="${active}" tabindex="0" title="${esc(repo)}">${icon('folder', { size: 16 })}<span class="config__repo-name config__repo-name--ellipsis">${esc(repo)}</span></div>`;
	}
	const total = S.overview
		? S.overview.repos.length
		: Object.keys(S.configData.repos || {}).length;
	const listActive = S.configSection === 'repos' && !S.configRepo;
	if (total > 5)
		h += `<div class="config-rail-item ${listActive ? 'active' : ''}" data-config-section="repos" role="tab" aria-selected="${listActive}" tabindex="0">${icon('folder', { size: 16 })}More… →</div>`;
	else
		h += `<div class="config-rail-item ${listActive ? 'active' : ''}" data-config-section="repos" role="tab" aria-selected="${listActive}" tabindex="0">${icon('folder', { size: 16 })}All repos →</div>`;
	rail.innerHTML = h;
	rail.querySelectorAll('[data-config-section]').forEach((el) => {
		const go = () =>
			configNavigate(
				el.dataset.configSection,
				el.dataset.configRepo || null,
			);
		el.addEventListener('click', go);
		el.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				go();
			}
		});
	});
	rail.querySelectorAll('[data-config-tasks]').forEach((el) => {
		const go = () => {
			stopShellPoll();
			stopCleanupPoll();
			S.view = 'tasks';
			pushUrl();
			render();
		};
		el.addEventListener('click', go);
		el.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				go();
			}
		});
	});
	rail.querySelectorAll('[data-config-shell]').forEach((el) => {
		const go = () => {
			S.view = 'config';
			S.configSection = 'shell';
			S.configRepo = null;
			replaceUrl();
			renderConfig();
		};
		el.addEventListener('click', go);
		el.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				go();
			}
		});
	});
	rail.querySelectorAll('[data-config-cleanup]').forEach((el) => {
		const go = () => {
			S.view = 'config';
			S.configSection = 'cleanup';
			S.configRepo = null;
			replaceUrl();
			renderConfig();
		};
		el.addEventListener('click', go);
		el.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				go();
			}
		});
	});
}

export function configNavigate(section, repo) {
	if (section === 'repos' && repo) S.configTab = 'overview';
	if (section === 'automation' && !repo) S.automationTab = 'agents';
	if (S.configDirty) {
		showDirtyModal(() => {
			S.configDirty = false;
			S.configSection = section;
			S.configRepo = repo;
			replaceUrl();
			renderConfig();
		});
		return;
	}
	S.configSection = section;
	S.configRepo = repo;
	replaceUrl();
	renderConfig();
}

export function showDirtyModal(onDiscard) {
	const box = document.getElementById('modalBox');
	box.innerHTML = `<div class="pr__bulk-modal"><h3 class="config__modal-title">Unsaved changes</h3><div class="meta">You have unsaved config changes. Save them before navigating?</div><div class="repo__modal-actions"><button class="btn" id="dm-cancel">Cancel</button><button class="btn" id="dm-discard">Discard</button><button class="btn primary" id="dm-save">Save &amp; continue</button></div><div id="dm-out" class="meta repo__section--spaced"></div></div>`;
	document.getElementById('modal').classList.add('open');
	document.getElementById('dm-cancel').onclick = () =>
		document.getElementById('modal').classList.remove('open');
	document.getElementById('dm-discard').onclick = () => {
		document.getElementById('modal').classList.remove('open');
		onDiscard();
	};
	document.getElementById('dm-save').onclick = async () => {
		const out = document.getElementById('dm-out');
		out.textContent = 'Saving…';
		const ok = await saveConfigGlobal();
		if (ok) {
			document.getElementById('modal').classList.remove('open');
			onDiscard();
		} else out.textContent = 'Save failed — fix errors first';
	};
}

export function markConfigDirty() {
	S.configDirty = true;
	updateConfigSaveBar();
}

export function renderConfigSection() {
	const pane = document.getElementById('configPane');
	if (!pane || !S.configData) return;
	const prevY = window.scrollY;
	const detailsOpen = new Map();
	pane.querySelectorAll('details[id]').forEach((dt) =>
		detailsOpen.set(dt.id, dt.open),
	);
	// preserve dirty inputs across re-renders (e.g. repos search filtering or stray render() calls)
	let dirtySnapshot = null;
	let dirtyFocus = null;
	if (S.configDirty) {
		dirtySnapshot = new Map();
		pane.querySelectorAll('input, select, textarea').forEach((el) => {
			const key =
				el.id ||
				el.getAttribute('data-f') ||
				el.getAttribute('data-scan-cat-enabled') ||
				el.getAttribute('data-scan-cat-schedule') ||
				el.getAttribute('data-scan-cat-action') ||
				el.getAttribute('data-scan-cat-minconf') ||
				el.getAttribute('data-scan-cat-verifier') ||
				el.getAttribute('data-scan-cat-vbatch') ||
				el.getAttribute('data-scan-cat-verifier') ||
				el.getAttribute('data-scan-cat-vbatch');
			if (!key) return;
			const k =
				el.tagName === 'INPUT' && el.type === 'checkbox'
					? key + ':checked'
					: key;
			dirtySnapshot.set(
				k,
				el.type === 'checkbox' ? el.checked : el.value,
			);
			if (document.activeElement === el) {
				try {
					dirtyFocus = {
						key: k,
						start: el.selectionStart,
						end: el.selectionEnd,
					};
				} catch {
					dirtyFocus = { key: k };
				}
			}
		});
	}
	let body = '';
	if (S.configSection === 'discovery') body = cfgDiscoveryHtml();
	else if (S.configSection === 'automation') body = cfgAutomationHtml();
	else if (S.configSection === 'scanning') body = cfgScanningHtml();
	else if (S.configSection === 'network') body = cfgNetworkHtml();
	else if (
		S.configSection === 'notifications' ||
		S.configSection === 'notify'
	)
		body = cfgNotifyHtml();
	else if (S.configSection === 'appearance') body = cfgAppearanceHtml();
	else if (S.configSection === 'shell') body = cfgShellHtml();
	else if (S.configSection === 'cleanup') body = cfgCleanupHtml();
	else if (S.configSection === 'repos')
		body = S.configRepo
			? cfgRepoDetailHtml(S.configRepo)
			: cfgReposListHtml();
	else body = cfgDiscoveryHtml();
	const errorsHtml = S.configErrors.length
		? `<div class="config__validation-errors"><b>Validation:</b><br>${S.configErrors.map(esc).join('<br>')}</div>`
		: '';
	const focusHtml =
		S.globalRepo != null
			? `<div class="config__focus-banner">Focused on <span class="mono config__focus-repo">${esc(S.globalRepo)}</span>. Clear the header selector to edit everything.</div>`
			: '';
	pane.innerHTML =
		errorsHtml +
		focusHtml +
		body +
		(S.configSection === 'shell' || S.configSection === 'cleanup' ? '' : cfgAdvancedHtml()) +
		`<div id="config-pane-out"></div>`;
	updateConfigSaveBar();
	wireConfigSection();
	if (S.configSection === 'shell') wireShellLog();
	else stopShellPoll();
	if (S.configSection === 'cleanup') wireCleanup();
	else stopCleanupPoll();
	annotateFieldKeys();
	detailsOpen.forEach((wasOpen, id) => {
		const dt = document.getElementById(id);
		if (dt && wasOpen) {
			dt.open = true;
			if (id === 'config-advanced') pane.classList.add('show-field-keys');
		}
	});
	if (dirtySnapshot) {
		pane.querySelectorAll('input, select, textarea').forEach((el) => {
			const key =
				el.id ||
				el.getAttribute('data-f') ||
				el.getAttribute('data-scan-cat-enabled') ||
				el.getAttribute('data-scan-cat-schedule') ||
				el.getAttribute('data-scan-cat-action') ||
				el.getAttribute('data-scan-cat-minconf') ||
				el.getAttribute('data-scan-cat-verifier') ||
				el.getAttribute('data-scan-cat-vbatch') ||
				el.getAttribute('data-scan-cat-verifier') ||
				el.getAttribute('data-scan-cat-vbatch');
			if (!key) return;
			const k =
				el.tagName === 'INPUT' && el.type === 'checkbox'
					? key + ':checked'
					: key;
			if (dirtySnapshot.has(k)) {
				if (el.type === 'checkbox') el.checked = dirtySnapshot.get(k);
				else el.value = dirtySnapshot.get(k);
			}
		});
		if (dirtyFocus) {
			let target = null;
			pane.querySelectorAll('input, select, textarea').forEach((el) => {
				const key =
					el.id ||
					el.getAttribute('data-f') ||
					el.getAttribute('data-scan-cat-enabled') ||
					el.getAttribute('data-scan-cat-schedule') ||
					el.getAttribute('data-scan-cat-action') ||
					el.getAttribute('data-scan-cat-minconf') ||
					el.getAttribute('data-scan-cat-verifier') ||
					el.getAttribute('data-scan-cat-vbatch') ||
					el.getAttribute('data-scan-cat-verifier') ||
					el.getAttribute('data-scan-cat-vbatch');
				if (!key) return;
				const k =
					el.tagName === 'INPUT' && el.type === 'checkbox'
						? key + ':checked'
						: key;
				if (k === dirtyFocus.key) target = el;
			});
			if (target) {
				target.focus();
				try {
					if (dirtyFocus.start != null)
						target.setSelectionRange(
							dirtyFocus.start,
							dirtyFocus.end,
						);
				} catch {}
			}
		}
	}
	if (window.scrollY !== prevY) window.scrollTo(0, prevY);
}

export function cfgDiscoveryHtml() {
	const d = S.configData.defaults || {};
	const dBugs = d.bugs || 'github';
	const dScm = d.scm || 'github';
	const dAuto = d.autoDiscover !== false;
	const dMax = d.maxAutoDiscovered ?? 50;
	const dMergeBlock = normalizeMergeConfigClient(
		d.merge,
	).blockOnChangesRequested;
	const dAutoMergeRisk =
		normalizeMergeConfigClient(d.merge).autoMergeRisk || 'off';
	const dIncludeScm = d.includeScmIssues === true;
	const dIncludeGrom = d.includeGromIssues !== false;
	const dSync = d.issueSync || {};
	const dSyncMode = dSync.mode || 'local';
	const dSyncRepo = dSync.repo || '';
	const dSyncInterval = dSync.intervalMinutes ?? 15;
	const hosts = S.configData.hosts || {};
	const hostsLines = Object.entries(hosts)
		.map(([h, scm]) => `${h}=${scm}`)
		.join('\n');
	const scan = S.configData.scan || {};
	const rootCount = (S.configData.scanRoots || []).length;
	const repoCount = Object.keys(S.configData.repos || {}).length;
	const queueRepoCount = (S.overview?.repos || []).length;
	return `<div class="config-section-head"><h2>Discovery</h2><div class="meta config__discovery-output" id="cfg-discovery-output">Scanning ${rootCount} root${rootCount === 1 ? '' : 's'} &rarr; ${repoCount} repo${repoCount === 1 ? '' : 's'} configured &middot; ${queueRepoCount} in queue</div></div><div class="config-card config-card--primary"><h4>Scan roots</h4><div class="meta">one per line · depth 4</div><div class="config__field">${cfgLabel('Folders to scan', 'cfg-scanRoots')}<textarea id="cfg-scanRoots" class="config-input config__textarea--tall" aria-describedby="cfg-roots-note">${esc((S.configData.scanRoots || []).join('\n'))}</textarea><div class="meta config__field-note" id="cfg-roots-note" aria-live="polite"></div></div></div>
  <div class="config-card config__card--spaced"><h4>Hosts</h4><div class="meta">one per line as <span class="mono">host=scm</span> · scm is github, gitlab, bitbucket or forgejo</div><div class="config__field">${cfgLabel('Host overrides', 'cfg-hosts')}<textarea id="cfg-hosts" placeholder="gitlab.myco.com=gitlab&#10;codeberg.org=forgejo" class="config-input config__textarea--tall" aria-describedby="cfg-hosts-note">${esc(hostsLines)}</textarea><div class="meta config__field-note" id="cfg-hosts-note" aria-live="polite"></div></div></div>
  <div class="config-card config-card--divided config__card--spaced"><h4>Defaults</h4><div class="meta config__card-sub">New repos inherit these. Merge, unions and sync live under Advanced below.</div><div class="config__grid--2col"><div>${cfgLabel('Bug tracker')}<select id="cfg-defaults-bugs" class="config-input"><option value="github" ${dBugs === 'github' ? 'selected' : ''}>github (issues)</option><option value="gitlab" ${dBugs === 'gitlab' ? 'selected' : ''}>gitlab (issues)</option><option value="detail" ${dBugs === 'detail' ? 'selected' : ''}>detail</option><option value="forgejo" ${dBugs === 'forgejo' ? 'selected' : ''}>forgejo</option></select></div><div>${cfgLabel('Code host')}<select id="cfg-defaults-scm" class="config-input"><option value="github" ${dScm === 'github' ? 'selected' : ''}>github</option><option value="gitlab" ${dScm === 'gitlab' ? 'selected' : ''}>gitlab</option><option value="bitbucket" ${dScm === 'bitbucket' ? 'selected' : ''}>bitbucket</option><option value="forgejo" ${dScm === 'forgejo' ? 'selected' : ''}>forgejo</option></select></div></div><div class="config__grid--2col-spaced"><div class="config__toggle-row"><label class="switch"><input type="checkbox" id="cfg-defaults-autoDiscover" aria-label="Auto-discover repos" ${dAuto ? 'checked' : ''}><span class="switch-slider"></span></label><span class="config__toggle-label" aria-live="polite">${dAuto ? 'autoDiscover on' : 'autoDiscover off'}</span></div><div>${cfgLabel('Stop auto-adding after')}<input id="cfg-defaults-max" type="number" min="0" value="${esc(String(dMax))}" class="config-input"></div></div><details class="config__advanced"><summary class="filter-label">Advanced defaults — merge, issue unions, sync</summary><div class="config__toggle-row"><label class="switch"><input type="checkbox" id="cfg-defaults-mergeBlock" aria-label="Block merge on changes requested" ${dMergeBlock ? 'checked' : ''}><span class="switch-slider"></span></label><span class="config__toggle-label">block merge on changes-requested</span></div><div class="config__grid--2col-spaced"><div>${cfgLabel('Auto-merge risk threshold')}<select id="cfg-defaults-autoMergeRisk" class="config-input"><option value="off" ${dAutoMergeRisk === 'off' ? 'selected' : ''}>off</option><option value="low" ${dAutoMergeRisk === 'low' ? 'selected' : ''}>low only</option><option value="medium" ${dAutoMergeRisk === 'medium' ? 'selected' : ''}>low + medium</option><option value="high" ${dAutoMergeRisk === 'high' ? 'selected' : ''}>all risks</option></select></div><div class="meta config__hint">queues auto-merge when risk is at/below threshold (pending → green, bitbucket unsupported)</div></div><div class="config__toggle-row"><label class="switch"><input type="checkbox" id="cfg-defaults-includeScmIssues" aria-label="Include SCM issues" ${dIncludeScm ? 'checked' : ''}><span class="switch-slider"></span></label><span class="config__toggle-label">include SCM issues</span></div><div class="meta config__hint">opt-in — also pulls orphan github/gitlab/forgejo issues when bugs != scm (mirrors suppressed)</div><div class="config__toggle-row"><label class="switch"><input type="checkbox" id="cfg-defaults-includeGromIssues" aria-label="Include grom issues" ${dIncludeGrom ? 'checked' : ''}><span class="switch-slider"></span></label><span class="config__toggle-label">include grom issues</span></div><div class="meta config__hint">on — unions local grom issues into every queue unless primary is grom</div><div class="config__grid--2col-spaced"><div>${cfgLabel('Issue sync mode')}<select id="cfg-defaults-issueSyncMode" class="config-input"><option value="local" ${dSyncMode === 'local' ? 'selected' : ''}>local</option><option value="sidecar" ${dSyncMode === 'sidecar' ? 'selected' : ''}>sidecar</option><option value="in-repo" ${dSyncMode === 'in-repo' ? 'selected' : ''}>in-repo</option></select></div><div>${cfgLabel('Team sync repo')}<input id="cfg-defaults-issueSyncRepo" value="${esc(dSyncRepo)}" placeholder="acme/grom-issues" class="config-input"></div><div>${cfgLabel('Sync every (minutes)')}<input id="cfg-defaults-issueSyncInterval" type="number" min="5" value="${esc(String(dSyncInterval))}" class="config-input"></div></div><div class="repo__section--spaced">${cfgLabel('Deploy environments (one per line, blank = single deploy)')}<textarea id="cfg-defaults-environments" class="config-input config__textarea--ignore" placeholder="staging&#10;production">${esc(((d.environments || []).join('\n')))}</textarea><div class="meta config__field-note">Global env list — repos can override it. Per-env targets live on each repo Deploy tab.</div></div><div class="config-card__footer"><span class="meta" id="cfg-apply-scope"></span><button class="btn btn--edge" id="cfg-apply-all">Apply to all repos</button></div></details></div>
  <div class="config-card config__card--spaced${(scan.ignorePatterns || []).length ? '' : ' is-empty'}"><h4>Ignore</h4><div class="config__field">${cfgLabel('Ignore patterns', 'cfg-scan-ignore')}<textarea id="cfg-scan-ignore" class="config-input config__textarea--ignore">${esc((scan.ignorePatterns || []).join('\n'))}</textarea></div></div>`;
}

export function cfgAutomationHtml() {
	const presets = S.agentPresetsCache.presets || {};
	const dflts = S.configData.defaults || {};
	const rawAgent = dflts.agent;
	const curAgent =
		typeof rawAgent === 'string'
			? presets[rawAgent]
				? {
						command: presets[rawAgent].command,
						args: [...presets[rawAgent].args],
						cwd: presets[rawAgent].cwd || '',
					}
				: { command: rawAgent, args: ['{prompt}'], cwd: '{worktree}' }
			: {
					command: (rawAgent && rawAgent.command) || 'opencode',
					args:
						rawAgent && Array.isArray(rawAgent.args)
							? rawAgent.args
							: null,
					cwd:
						rawAgent && typeof rawAgent.cwd === 'string'
							? rawAgent.cwd
							: null,
				};
	const matchKey =
		Object.entries(presets).find(
			([k, pr]) =>
				pr.command === curAgent.command &&
				(!curAgent.args ||
					JSON.stringify(pr.args) ===
						JSON.stringify(curAgent.args)) &&
				(curAgent.cwd == null ||
					(pr.cwd || '') === (curAgent.cwd || '')),
		)?.[0] || 'custom';
	const agentOpts =
		Object.entries(presets)
			.map(
				([k, pr]) =>
					`<option value="${esc(k)}" ${matchKey === k ? 'selected' : ''}>${esc(pr.label || k)}</option>`,
			)
			.join('') +
		`<option value="custom" ${matchKey === 'custom' ? 'selected' : ''}>custom…</option>`;
	const scan = S.configData.scan || {
		agent: 'opencode',
		model: null,
		verifierModel: null,
		verifierBatch: true,
		verifierEndpoint: null,
		verifierApiKeyEnv: null,
	};
	const scanAgentRaw = scan.agent || 'opencode';
	const scanAgentStr =
		typeof scanAgentRaw === 'string'
			? scanAgentRaw
			: scanAgentRaw.command || 'opencode';
	const isScanPreset = !!presets[scanAgentStr];
	const scanPresetOpts =
		Object.entries(presets)
			.map(
				([k, pr]) =>
					`<option value="${esc(k)}" ${scanAgentStr === k ? 'selected' : ''}>${esc(pr.label || k)}</option>`,
			)
			.join('') +
		`<option value="custom" ${!isScanPreset ? 'selected' : ''}>custom…</option>`;
	const scanAgentCmd =
		typeof scanAgentRaw === 'string'
			? presets[scanAgentRaw]?.command || scanAgentRaw
			: scanAgentRaw.command || 'opencode';
	const scanAgentArgs =
		typeof scanAgentRaw === 'string'
			? (presets[scanAgentRaw]?.args || ['{prompt}']).join('\n')
			: Array.isArray(scanAgentRaw.args)
				? scanAgentRaw.args.join('\n')
				: '{prompt}';
	const ph = (S.agentPresetsCache.placeholders || [])
		.map(
			(v) =>
				`<span class="config__placeholder-item"><span class="pr__strong">${esc(v)}</span> ${esc((S.agentPresetsCache.help || {})[v] || '')}</span>`,
		)
		.join('');
	const scanHelp =
		S.agentPresetsCache.scanHelp || S.agentPresetsCache.help || {};
	const scanPh = (S.agentPresetsCache.placeholders || [])
		.map(
			(v) =>
				`<span class="config__placeholder-item"><span class="pr__strong">${esc(v)}</span> ${esc(scanHelp[v] || '')}</span>`,
		)
		.join('');
	const dAutofixModel = dflts.autofixModel || '';
	const dPrGenerateModel = dflts.prGenerateModel || '';
	const dIssueGenerateModel = dflts.issueGenerateModel || '';
	const dAutofixTimeout = dflts.autofixTimeout || '15m';
	const at = ['agents', 'templates', 'scan'].includes(S.automationTab)
		? S.automationTab
		: 'agents';
	const autoTab = (k, label) =>
		`<div class="config-tab${at === k ? ' active' : ''}" data-automation-tab="${k}" role="tab" aria-selected="${at === k}" tabindex="0">${label}</div>`;
	return `<div class="config-section-head"><h2>◈ Automation</h2></div>
  <div class="config-tabs" role="tablist" aria-label="Automation">${autoTab('agents', 'Agents')}${autoTab('templates', 'Templates')}${autoTab('scan', 'Scan &amp; verify')}</div><div data-automation-tabpane="agents"${at === 'agents' ? '' : ' class="is-hidden"'}><div class="config__automation-stack"><div class="config-card config-card--divided"><h4>Autofix agent</h4><div class="meta config__card-sub">What runs when you press Autofix.</div><div>${cfgLabel('Agent preset')}<select id="cfg-agent-preset" class="config-input">${agentOpts}</select></div><div>${cfgLabel('Agent command')}<input id="cfg-agent-command" value="${esc(curAgent.command)}" class="config-input"></div><div class="repo__section--spaced">${cfgLabel('Arguments (one per line)')}<textarea id="cfg-agent-args" class="config-input config__textarea--args">${esc((curAgent.args || ['{prompt}']).join('\n'))}</textarea></div><div class="repo__section--spaced">${cfgLabel('Working directory (blank = inherit)')}<input id="cfg-agent-cwd" value="${esc(curAgent.cwd || '')}" placeholder="{worktree}" class="config-input"></div><div class="mono config__code-note">Placeholders:<br>${ph}</div><div class="config__effective"><span class="config__effective-label">Will run</span><span class="mono config__effective-cmd" id="cfg-agent-effective"></span><button class="btn btn--slim" id="cfg-agent-copy">Copy</button></div><div class="config__grid--2col"><div>${cfgLabel('Autofix model (blank = agent default)')}<input id="cfg-defaults-autofixModel" value="${esc(dAutofixModel)}" placeholder="anthropic/claude-haiku-4.5 or leave blank" class="config-input"></div><div>${cfgLabel('Autofix timeout')}<input id="cfg-defaults-autofixTimeout" value="${esc(dAutofixTimeout)}" placeholder="15m" class="config-input"></div></div><div class="config__grid--2col"><div>${cfgLabel('PR text model (blank = autofix)')}<input id="cfg-defaults-prGenerateModel" value="${esc(dPrGenerateModel)}" placeholder="inherit autofix model" class="config-input input--inherit"></div><div>${cfgLabel('Issue text model (blank = autofix)')}<input id="cfg-defaults-issueGenerateModel" value="${esc(dIssueGenerateModel)}" placeholder="inherit autofix model" class="config-input input--inherit"></div></div></div><div class="config-card config-card--compact"><h4>Agent skill</h4><div class="meta">One-time setup for your autofix agent.</div><div class="config-card__footer"><span class="meta" id="cfg-skill-note" aria-live="polite"></span><button class="btn primary btn--slim" id="cfg-skill-install">Install skill</button></div></div></div></div>
  <div data-automation-tabpane="templates"${at === 'templates' ? '' : ' class="is-hidden"'}><div class="config__automation-stack"><div class="config-card config-card--divided"><h4>Generation templates</h4><div>${cfgLabel('pr template')}<textarea id="cfg-tpl-pr" rows="8" class="config-input" placeholder="Leave blank for default — Summary / Changes / Testing"></textarea><div class="markdown config__tpl-preview" id="cfg-tpl-pr-preview" aria-label="PR template preview" aria-live="polite"></div></div><div>${cfgLabel('issue template')}<textarea id="cfg-tpl-issues" rows="8" class="config-input" placeholder="Leave blank — Description / Expected / Repro"></textarea><div class="markdown config__tpl-preview" id="cfg-tpl-issues-preview" aria-label="Issue template preview" aria-live="polite"></div></div><div class="meta config__code-note">Available context — already sent to the model, so templates only shape the body:<br><span class="config__placeholder-item"><span class="pr__strong">PR template</span> repo, head → base, last 5 commits, stat, diff (first 2000 chars), repo conventions (AGENTS.md), auto-closes footer</span><span class="config__placeholder-item"><span class="pr__strong">Issue template</span> repo, title, repo conventions (AGENTS.md)</span></div><div><button class="btn primary btn--slim" id="cfg-tpl-save">Save templates</button> <span class="meta" id="cfg-tpl-note" aria-live="polite"></span></div></div></div></div>
  <div data-automation-tabpane="scan"${at === 'scan' ? '' : ' class="is-hidden"'}><div class="config__automation-grid"><div class="config-card config-card--divided"><h4>Scan agent</h4><div class="meta config__card-sub">What runs on each scheduled scan.</div><div>${cfgLabel('Agent preset')}<select id="cfg-scan-preset" class="config-input">${scanPresetOpts}</select></div><div>${cfgLabel('Agent command')}<input id="cfg-scan-command" value="${esc(scanAgentCmd)}" class="config-input"></div><div class="repo__section--spaced">${cfgLabel('Arguments (one per line)')}<textarea id="cfg-scan-args" class="config-input config__textarea--short">${esc(scanAgentArgs)}</textarea></div><div class="mono config__code-note">Placeholders:<br>${scanPh}</div><div class="config__effective"><span class="config__effective-label">Will run</span><span class="mono config__effective-cmd" id="cfg-scan-effective"></span><button class="btn btn--slim" id="cfg-scan-copy">Copy</button></div><div class="repo__section--spaced">${cfgLabel('Scan model (dashed = agent default)')}<input id="cfg-scan-model" value="${esc(scan.model || '')}" placeholder="agent default" class="config-input input--inherit"></div></div>
  <div class="config-card config-card--divided"><h4>Verifier</h4><div class="config__grid--2col"><div>${cfgLabel('Verifier model (blank = off)')}<input id="cfg-scan-verifierModel" value="${esc(scan.verifierModel || '')}" placeholder="leave blank to disable" class="config-input"></div><div>${cfgLabel('Batch size')}<select id="cfg-scan-verifierBatch" class="config-input"><option value="true" ${scan.verifierBatch !== false ? 'selected' : ''}>batch 5 (default)</option><option value="false" ${scan.verifierBatch === false ? 'selected' : ''}>per-candidate</option></select></div></div><div class="config__grid--2col"><div>${cfgLabel('Gateway endpoint (blank = auto)')}<input id="cfg-scan-verifierEndpoint" value="${esc(scan.verifierEndpoint || '')}" placeholder="auto — e.g. https://openrouter.ai/api/alpha/decisions" class="config-input input--inherit"></div><div>${cfgLabel('Gateway key (env name, blank = auto)')}<input id="cfg-scan-verifierApiKeyEnv" value="${esc(scan.verifierApiKeyEnv || '')}" placeholder="auto — e.g. OPENROUTER_API_KEY" class="config-input input--inherit"></div></div><div class="meta config__field-note" id="cfg-verifier-hint">Any gateway: set endpoint + key env + model. Leave blank for auto (<span class="mono">TYPESAFE_API_KEY</span> → <span class="mono">api.typesafe.ai</span>, else <span class="mono">OPENCODE_API_KEY</span> → <span class="mono">opencode.ai/inference/systemone</span>).</div></div></div></div>
`;
}

export function cfgScanningHtml() {
	const scan = S.configData.scan || {
		enabled: false,
		agent: 'opencode',
		model: null,
		maxFindingsPerScan: 5,
		limits: { maxPRsPerDay: 3, maxPRsPerTick: 2 },
		daemon: { intervalMinutes: 60, chunkSize: 50 },
		ignorePatterns: [],
		categories: {},
	};
	const limits = scan.limits || { maxPRsPerDay: 3, maxPRsPerTick: 2 };
	const cats = scan.categories || {};
	const CAT_DEFAULTS = Object.fromEntries(
		SCAN_CATEGORIES.map((c) => [c.key, { ...c.defaults }]),
	);
	function catRow(k, meta) {
		const d = CAT_DEFAULTS[k] || {
			enabled: false,
			schedule: 'off',
			action: 'issue',
		};
		const v = cats[k] || d;
		const sched = v.schedule || d.schedule || 'off';
		const action = v.action || d.action;
		const minConf = v.minConfidence || d.minConfidence || 'medium';
		const minSev = v.minSeverity || d.minSeverity || '';
		const minSevOpts = [
			['', 'keep all'],
			...SEVERITY_LEVELS.map((s) => [s, s]),
		]
			.map(
				([val, text]) =>
					`<option value="${val}" ${minSev === val ? 'selected' : ''}>${text}</option>`,
			)
			.join('');
		const isOff = sched === 'off';
		const isBilled = k === 'defects';
		return `<tr data-scan-cat-row="${esc(k)}" class="${isOff ? 'is-off' : ''}"><td class="config__table-cell"><span class="config__category-title">${esc(meta.label || k)}</span>${isBilled ? '<span class="pill pill--scan-billed">LLM · billed</span>' : ''}<div class="meta config__category-desc">${esc(meta.desc || k)}</div></td><td class="config__table-cell" data-label="Schedule"><select data-scan-cat-schedule="${esc(k)}" aria-label="${esc(meta.label || k)} schedule" class="config-input config__table-select"><option value="diff-and-full" ${sched === 'diff-and-full' ? 'selected' : ''}>Changed + nightly</option><option value="full-only" ${sched === 'full-only' ? 'selected' : ''}>Nightly sweep</option><option value="diff-only" ${sched === 'diff-only' ? 'selected' : ''}>Changed files</option><option value="off" ${isOff ? 'selected' : ''}>Off</option></select></td><td class="config__table-cell" data-label="Action"><select data-scan-cat-action="${esc(k)}" aria-label="${esc(meta.label || k)} action" class="config-input config__table-select${action === 'pr' ? ' is-caution' : ''}"><option value="issue" ${action !== 'pr' ? 'selected' : ''}>Stage to inbox</option><option value="pr" ${action === 'pr' ? 'selected' : ''}>Open PR directly</option></select></td><td class="config__table-cell" data-label="Min conf"><select data-scan-cat-minconf="${esc(k)}" aria-label="${esc(meta.label || k)} minimum confidence" class="config-input config__table-select"><option value="high" ${minConf === 'high' ? 'selected' : ''}>high</option><option value="medium" ${minConf === 'medium' ? 'selected' : ''}>medium</option><option value="low" ${minConf === 'low' ? 'selected' : ''}>low</option></select></td><td class="config__table-cell" data-label="Min sev"><select data-scan-cat-minsev="${esc(k)}" aria-label="${esc(meta.label || k)} minimum severity" class="config-input config__table-select">${minSevOpts}</select></td></tr>`;
	}
	const catRows = SCAN_CATEGORIES.map((c) =>
		catRow(c.key, { label: c.label, desc: c.desc }),
	).join('');
	const extraCats = Object.keys(cats)
		.filter((k) => !SCAN_CATEGORY_KEYS.includes(k))
		.map((k) => {
			const v = cats[k];
			const action = v.action || 'issue';
			const xsched = v.schedule || 'off';
			const xoff = xsched === 'off';
			return `<tr data-scan-cat-row="${esc(k)}" class="${xoff ? 'is-off' : ''}"><td class="config__table-cell"><span class="mono config__table-key">${esc(k)}</span><div class="meta config__category-desc">Unknown key — check spelling or delete it below</div><button class="btn btn--slim" data-scan-cat-delete="${esc(k)}">Delete</button></td><td class="config__table-cell" data-label="Schedule"><select data-scan-cat-schedule="${esc(k)}" aria-label="${esc(k)} schedule" class="config-input config__table-select"><option value="diff-and-full" ${xsched === 'diff-and-full' ? 'selected' : ''}>Changed + nightly</option><option value="full-only" ${xsched === 'full-only' ? 'selected' : ''}>Nightly sweep</option><option value="diff-only" ${xsched === 'diff-only' ? 'selected' : ''}>Changed files</option><option value="off" ${xoff ? 'selected' : ''}>Off</option></select></td><td class="config__table-cell" data-label="Action"><select data-scan-cat-action="${esc(k)}" aria-label="${esc(k)} action" class="config-input config__table-select${action === 'pr' ? ' is-caution' : ''}"><option value="issue" ${action !== 'pr' ? 'selected' : ''}>Stage to inbox</option><option value="pr" ${action === 'pr' ? 'selected' : ''}>Open PR directly</option></select></td><td class="config__table-cell" data-label="Min conf"><select data-scan-cat-minconf="${esc(k)}" aria-label="${esc(k)} minimum confidence" class="config-input config__table-select"><option value="high" ${(v.minConfidence || '') === 'high' ? 'selected' : ''}>high</option><option value="medium" ${(v.minConfidence || 'medium') === 'medium' ? 'selected' : ''}>medium</option><option value="low" ${(v.minConfidence || '') === 'low' ? 'selected' : ''}>low</option></select></td><td class="config__table-cell" data-label="Min sev"><select data-scan-cat-minsev="${esc(k)}" aria-label="${esc(k)} minimum severity" class="config-input config__table-select"><option value="">keep all</option></select></td></tr>`;
		})
		.join('');
	function advRow(k, labelHtml) {
		const v = cats[k] || {};
		const minConf =
			v.minConfidence || CAT_DEFAULTS[k]?.minConfidence || 'medium';
		const minSev = v.minSeverity || '';
		const minSevOpts = [
			['', 'keep all'],
			...SEVERITY_LEVELS.map((s) => [s, s]),
		]
			.map(
				([val, text]) =>
					`<option value="${val}" ${minSev === val ? 'selected' : ''}>${text}</option>`,
			)
			.join('');
		const vModel = v.verifierModel || '';
		const vBatch = v.verifierBatch !== false;
		return `<tr><td class="config__table-cell">${labelHtml}</td><td class="config__table-cell" data-label="Verifier model"><input data-scan-cat-verifier="${esc(k)}" value="${esc(vModel)}" placeholder="inherit (global ${esc(scan.verifierModel || 'off')})" aria-label="${esc(k)} verifier model" class="config-input config__table-input"></td><td class="config__table-cell" data-label="Batch"><select data-scan-cat-vbatch="${esc(k)}" aria-label="${esc(k)} verifier batching" class="config-input config__table-input"><option value="true" ${vBatch ? 'selected' : ''}>batch 5</option><option value="false" ${!vBatch ? 'selected' : ''}>per-candidate</option></select></td></tr>`;
	}
	const advRows = [
		...SCAN_CATEGORIES.map((c) => [
			c.key,
			`<span class="config__category-title">${esc(c.label)}</span><div class="meta config__category-desc">${esc(c.desc)}</div>`,
		]),
		...Object.keys(cats)
			.filter((k) => !SCAN_CATEGORY_KEYS.includes(k))
			.map((k) => [
				k,
				`<span class="mono config__table-key">${esc(k)}</span>`,
			]),
	]
		.map(([k, label]) => advRow(k, label))
		.join('');
	return `
  <div class="config-section-head"><h2>Scanning</h2><label class="switch"><input type="checkbox" id="cfg-scan-enabled" aria-label="Enable scan" ${scan.enabled ? 'checked' : ''}><span class="switch-slider"></span></label><span class="config__toggle-label">${scan.enabled ? 'Enabled' : 'Disabled'}</span></div><div class="meta config__discovery-output" id="cfg-scan-summary" aria-live="polite"></div>
  <div class="config-card config-card--divided config__card--spaced"><div class="meta config__card-desc">Progressive, chunked scan staged locally — promote to GitHub/Forgejo, autofix, or dismiss. Daemon runs inside <span class="mono">serve</span> (30s check, respects interval).</div>
    <div class="config__toggle-row"><label class="switch"><input type="checkbox" id="cfg-scan-keepPromoted" aria-label="Keep promoted findings in queue" ${scan.keepPromoted ? 'checked' : ''}><span class="switch-slider"></span></label><span class="config__toggle-label">Keep promoted in queue</span><span class="meta config__toggle-note">Detail repos keep GitHub promotions visible until closed/merged</span></div>
    <div class="config-cols-3"><div>${cfgLabel('daemon interval (min)')}<input id="cfg-scan-interval" type="number" min="5" value="${esc(String(scan.daemon?.intervalMinutes || 60))}" class="config-input"></div><div>${cfgLabel('chunk size (files)')}<input id="cfg-scan-chunk" type="number" min="1" value="${esc(String(scan.daemon?.chunkSize || 50))}" class="config-input"></div><div>${cfgLabel('max per tick')}<input id="cfg-scan-max" type="number" min="1" value="${esc(String(scan.maxFindingsPerScan || 5))}" class="config-input"></div></div>
    <div class="config__section--spaced"><h4 class="config__table-title">Categories</h4><div class="config__table-wrap"><table class="config__table"><thead><tr class="config__table-head-row"><th class="config__table-head" scope="col">Category</th><th class="config__table-head" scope="col">Schedule</th><th class="config__table-head" scope="col">Action</th><th class="config__table-head" scope="col" title="Verifier certainty cutoff — findings below this never stage">Min conf</th><th class="config__table-head" scope="col" title="Drops findings below this severity — dead-code rarely emits severity, so keep all is normal there">Min sev</th></tr></thead><tbody>${catRows}${extraCats}</tbody></table></div><div class="meta config__table-note">Changed files = push/PR diff · Nightly sweep = chunked full scan. Min conf is the verifier certainty cutoff; min sev drops weak findings — dead-code rarely emits severity, so keep all is normal there. Opening PRs directly spends review attention — staging to inbox is the safe default.</div></div>
  </div>
  <details class="config-card config__card--spaced" id="cfg-scan-advanced"><summary>Advanced — limits & per-category overrides</summary><div class="config__grid--2col-spaced"><div>${cfgLabel('max PRs/day')}<input id="cfg-scan-maxPRsPerDay" type="number" min="1" value="${esc(String(limits.maxPRsPerDay || 3))}" class="config-input"></div><div>${cfgLabel('max PRs/tick')}<input id="cfg-scan-maxPRsPerTick" type="number" min="1" value="${esc(String(limits.maxPRsPerTick || 2))}" class="config-input"></div></div><div class="meta config__field-note">per-repo UTC counters in <span class="mono">scan/&lt;repo&gt;/pr-state.json</span></div>
  <div class="config__section--spaced"><div class="config__table-wrap"><table class="config__table"><thead><tr class="config__table-head-row"><th class="config__table-head" scope="col">Category</th><th class="config__table-head" scope="col">Verifier model</th><th class="config__table-head" scope="col">Batch</th></tr></thead><tbody>${advRows}</tbody></table></div><div class="meta config__table-note">Min confidence gates staging. Min sev drops findings below the severity floor (none = keep all).</div></div></details>`;
}

export function cfgNetworkHtml() {
	const serve = S.configData.serve || { host: '127.0.0.1', port: 4747 };
	const hosts = S.configData.hosts || {};
	const hostsLines = Object.entries(hosts)
		.map(([h, s]) => `${h}=${s}`)
		.join('\n');
	const tokenHasValue = !!serve.token;
	const mcp = S.configData.mcp || { enabled: false };
	const mcpOn = mcp.enabled === true;
	const effHost = serve.host || '127.0.0.1';
	const effPort = serve.port || 4747;
	const isLan = effHost === '0.0.0.0';
	return `<div class="config-section-head"><h2>Network</h2><div class="meta config__discovery-output" id="cfg-net-effective">Effective: <span class="mono">http://${esc(effHost)}:${esc(String(effPort))}</span> · auth: ${tokenHasValue ? 'token in file' : 'off in file'} · flags or env override at runtime</div></div><div class="config-card config-card--divided"><div class="config__grid--2col"><div>${cfgLabel('Host', 'cfg-serve-host')}<input id="cfg-serve-host" value="${esc(serve.host || '127.0.0.1')}" placeholder="127.0.0.1" class="config-input" aria-describedby="cfg-serve-host-hint"><div class="meta config__hint" id="cfg-serve-host-hint"><span class="mono">127.0.0.1</span> loopback for local use, <span class="mono">0.0.0.0</span> only behind a proxy. <span class="mono">--host</span> / <span class="mono">GROM_HOST</span> override the file.</div></div><div>${cfgLabel('Port', 'cfg-serve-port')}<input id="cfg-serve-port" type="number" min="1" max="65535" value="${esc(String(serve.port || 4747))}" class="config-input" aria-describedby="cfg-serve-port-hint"><div class="meta config__hint" id="cfg-serve-port-hint"><span class="mono">GROM_PORT</span> / <span class="mono">--port</span> override the file.</div><div class="meta config__field-note is-hidden" id="cfg-serve-port-err" aria-live="polite"></div></div></div><div class="config__card--spaced">${cfgLabel('API token', 'cfg-serve-token')}<div class="config__token-status" id="cfg-token-status" role="status">${tokenHasValue ? '<span class="pill pill--ok">Saved in file</span>' : '<span class="pill pill--muted">Not set</span>'}<span class="meta">env <span class="mono">GROM_TOKEN</span> wins when set — then this input is ignored</span></div><div class="repo__status-row"><input id="cfg-serve-token" type="password" value="" placeholder="${tokenHasValue ? 'Saved — enter a new token to replace' : 'Empty = no auth — prefer GROM_TOKEN env'}" class="config-input config__token-input" autocomplete="new-password"><button class="btn btn--slim" id="cfg-serve-token-show" type="button" aria-label="Show token">Show</button><button class="btn config__token-generate" id="cfg-serve-token-generate" type="button">Generate</button><button class="btn btn--slim is-hidden" id="cfg-serve-token-copy" type="button">Copy</button><button class="btn btn--slim is-hidden" id="cfg-serve-token-revert" type="button">Revert</button>${tokenHasValue ? `<label class="config__token-clear"><input type="checkbox" id="cfg-serve-token-clear"> clear</label>` : ''}<button class="btn primary btn--slim" id="cfg-serve-token-save" type="button">Save token</button></div><div class="meta config__field-note is-hidden" id="cfg-serve-token-err" aria-live="polite"></div><div class="meta config__hint">Opt-in auth for shared use: everything under <span class="mono">/api/*</span> plus the dashboard needs a bearer token or cookie, except <span class="mono">/api/health</span>. <span class="mono">Generate</span> creates a 64-hex secret (same as <span class="mono">openssl rand -hex 32</span>) — saving below activates it. Loopback clients without proxy headers bypass auth even when a token is set.</div>${isLan && !tokenHasValue ? '<div class="meta config__field-note is-error" id="cfg-lan-warn">Listening on all interfaces with no file token — set a token or GROM_TOKEN, or switch back to 127.0.0.1.</div>' : '<div class="meta config__field-note is-hidden" id="cfg-lan-warn" aria-live="polite"></div>'}</div></div></div><div class="config-card config__card--spaced"><h4>MCP server</h4><div class="meta config__card-hint">Disabled by default (opt-in). When on, agents talk to grom at <span class="mono">POST /api/mcp</span> on the host above instead of shelling out to the CLI.</div><div class="config__toggle-row"><label class="switch"><input type="checkbox" id="cfg-mcp-enabled" aria-label="Enable MCP server" ${mcpOn ? 'checked' : ''}><span class="switch-slider"></span></label><span class="config__toggle-label">${mcpOn ? 'Enabled' : 'Disabled'}</span><span class="meta">(default off)</span></div><div class="meta config__field-note is-hidden" id="cfg-mcp-warn" aria-live="polite"></div><div class="meta config__hint">Same bearer auth as the API token above — <button class="btn btn--slim" id="cfg-mcp-goto-host" type="button">see Host</button> Saving requires a serve restart. When off, agents use the CLI instead.</div><div class="config__notify-test"><button class="btn btn--slim" id="cfg-mcp-test" type="button">Test MCP</button><span class="meta" id="cfg-mcp-test-note" aria-live="polite"></span></div></div>`;
}

export function cfgNotifyHtml() {
	const n = S.configData.notify;
	let notifyStr = '';
	let notifyType = 'auto';
	if (n == null) notifyType = 'off';
	else if (typeof n === 'string') notifyType = n;
	else if (typeof n === 'object' && n.type) notifyType = n.type;
	// prepare fields per type
	const isObj = typeof n === 'object' && n !== null;
	const cmd = isObj && n.type === 'command' ? n.cmd || '' : '';
	const execCmd = isObj && n.type === 'exec' ? n.command || '' : '';
	const execArgs =
		isObj && n.type === 'exec' && Array.isArray(n.args)
			? n.args.join('\n')
			: '';
	const webhookUrl = isObj && n.type === 'webhook' ? n.url || '' : '';
	const webhookMethod =
		isObj && n.type === 'webhook' ? n.method || 'POST' : 'POST';
	const webhookBody = isObj && n.type === 'webhook' ? n.body || '' : '';
	const webhookHeaders =
		isObj && n.type === 'webhook' && n.headers
			? JSON.stringify(n.headers, null, 2)
			: '';
	const scriptPath = isObj && n.type === 'script' ? n.path || '' : '';
	const rawJson =
		(isObj && !['command', 'exec', 'webhook', 'script'].includes(n.type)) ||
		(typeof n === 'string' && !['auto', 'off'].includes(n))
			? JSON.stringify(n, null, 2)
			: '';
	const showRaw = !!rawJson;
	const notifyPlaceholders = [
		['{title}', 'title'],
		['{message}', 'message'],
		['{subtitle}', 'subtitle'],
		['{repo}', 'owner/repo'],
		['{pr}', 'PR number'],
		['{bugId}', 'bug id'],
		['{ci}', 'CI status'],
	]
		.map(
			([k, v]) =>
				`<span class="config__placeholder-item"><span class="pr__strong">${esc(k)}</span> ${esc(v)}</span>`,
		)
		.join('');
	return `<div class="config-section-head"><h2>Notifications</h2></div><div class="config-card config-card--divided"><div class="meta config__notify-desc">Global <span class="mono">notify</span>. Per-repo <span class="mono">repos[repo].notify</span> overrides. Precedence <span class="mono">repos[repo].notify ?? config.notify ?? "auto"</span>. Failures → <span class="mono">~/.cache/grom/notify.log</span>.</div><div class="mono config__code-note">Placeholders:<br>${notifyPlaceholders}</div><div class="meta config__card-hint">Just notify me → auto · Run a program → run · POST somewhere → webhook · A file → script.</div>${cfgLabel('type', 'cfg-notify-type')}<select id="cfg-notify-type" class="config-input"><option value="auto" ${notifyType === 'auto' ? 'selected' : ''}>auto — osascript → notify-send → noop</option><option value="off" ${notifyType === 'off' ? 'selected' : ''}>off — disabled</option><option value="exec" ${notifyType === 'exec' ? 'selected' : ''}>run — direct binary (safest)</option><option value="command" ${notifyType === 'command' ? 'selected' : ''}>shell — bash -c (pipes, globs)</option><option value="webhook" ${notifyType === 'webhook' ? 'selected' : ''}>webhook — HTTP POST</option><option value="script" ${notifyType === 'script' ? 'selected' : ''}>script — file</option><option value="custom" ${showRaw ? 'selected' : ''}>custom — raw JSON (advanced)</option></select><div id="cfg-notify-hints" class="meta pr__spaced-block" aria-live="polite"></div><div id="cfg-notify-fields"></div><div class="meta config__field-note is-hidden" id="cfg-notify-error" aria-live="polite"></div><div class="config__notify-test"><button class="btn btn--slim" id="cfg-notify-test">Send test</button><span class="meta" id="cfg-notify-test-note" aria-live="polite"></span></div></div><div class="config-card config__card--spaced"><h4>Per-repo notify</h4><div class="meta config__card-hint">Pick a repo to preview or override its channel — blank inherits the global above.</div><div class="config__grid--2col"><div>${cfgLabel('Repo', 'cfg-notify-repo-pick')}<select id="cfg-notify-repo-pick" class="config-input"></select></div><div>${cfgLabel('Override', 'cfg-notify-repo-mode')}<select id="cfg-notify-repo-mode" class="config-input"><option value="inherit">inherit global</option><option value="off">off for this repo</option><option value="mirror">mirror global type</option></select></div></div><div class="mono config__notify-current" id="cfg-notify-repo-preview" aria-live="polite"></div><div class="config-card__footer"><span class="meta">Writes repos[repo].notify on save.</span><button class="btn btn--slim" id="cfg-notify-repo-apply">Apply to repo</button></div></div>`;
}
export function getNotifyFormValues() {
	const t = document.getElementById('cfg-notify-type')?.value || 'auto';
	if (t === 'auto') return 'auto';
	if (t === 'off') return 'off';
	if (t === 'custom') {
		const raw = document.getElementById('cfg-notify-raw')?.value.trim();
		if (!raw) return 'auto';
		try {
			return JSON.parse(raw);
		} catch {
			return raw;
		}
	}
	if (t === 'command') {
		const cmdEl = document.getElementById('cfg-notify-cmd');
		const cmd = cmdEl?.value || '';
		const errEl = document.getElementById('cfg-notify-error');
		if (cmdEl) cmdEl.classList.toggle('is-error', !cmd.trim());
		if (errEl) {
			errEl.textContent = cmd.trim()
				? ''
				: 'Check: shell command is empty';
			errEl.classList.toggle('is-hidden', !!cmd.trim());
		}
		return { type: 'command', cmd };
	}
	if (t === 'exec') {
		const cmdEl = document.getElementById('cfg-notify-exec-cmd');
		const command = cmdEl?.value.trim() || '';
		const args = (
			document.getElementById('cfg-notify-exec-args')?.value || ''
		)
			.split(/\n/)
			.map((s) => s.trim())
			.filter(Boolean);
		const errEl = document.getElementById('cfg-notify-error');
		if (cmdEl) cmdEl.classList.toggle('is-error', !command);
		if (errEl) {
			errEl.textContent = command ? '' : 'Check: program is empty';
			errEl.classList.toggle('is-hidden', !!command);
		}
		return { type: 'exec', command, ...(args.length ? { args } : {}) };
	}
	if (t === 'webhook') {
		const urlEl = document.getElementById('cfg-notify-webhook-url');
		const url = urlEl?.value.trim() || '';
		const method =
			document.getElementById('cfg-notify-webhook-method')?.value ||
			'POST';
		const body =
			document.getElementById('cfg-notify-webhook-body')?.value || '';
		const headers = {};
		document
			.querySelectorAll('#cfg-notify-headers .config__header-row')
			.forEach((row) => {
				const [kEl, vEl] = row.querySelectorAll('input');
				const k = kEl?.value.trim();
				if (k) headers[k] = vEl?.value ?? '';
			});
		const errEl = document.getElementById('cfg-notify-error');
		const problems = [];
		if (!url) problems.push('endpoint URL is empty');
		else if (!/^https?:\/\//.test(url))
			problems.push('endpoint URL should start with https://');
		if (urlEl) urlEl.classList.toggle('is-error', problems.length > 0);
		if (errEl) {
			errEl.textContent = problems.length
				? `Check: ${problems.join('; ')}`
				: '';
			errEl.classList.toggle('is-hidden', problems.length === 0);
		}
		const out = { type: 'webhook', url };
		if (method && method !== 'POST') out.method = method;
		if (Object.keys(headers).length) out.headers = headers;
		if (body) out.body = body;
		return out;
	}
	if (t === 'script') {
		const pathEl = document.getElementById('cfg-notify-script-path');
		const p = pathEl?.value.trim() || '';
		const errEl = document.getElementById('cfg-notify-error');
		if (pathEl) pathEl.classList.toggle('is-error', !p);
		if (errEl) {
			errEl.textContent = p ? '' : 'Check: script path is empty';
			errEl.classList.toggle('is-hidden', !!p);
		}
		return { type: 'script', path: p };
	}
	return 'auto';
}
const notifyDrafts = {};
let notifyShowSecrets = false;
function stashNotifyBranch() {
	const get = (id) => document.getElementById(id)?.value ?? null;
	const cur = document.getElementById('cfg-notify-type')?.value;
	if (!cur || cur === 'auto' || cur === 'off') return;
	const snap = {};
	for (const id of [
		'cfg-notify-cmd',
		'cfg-notify-exec-cmd',
		'cfg-notify-exec-args',
		'cfg-notify-webhook-url',
		'cfg-notify-webhook-method',
		'cfg-notify-webhook-body',
		'cfg-notify-script-path',
		'cfg-notify-raw',
	]) {
		const v = get(id);
		if (v != null) snap[id] = v;
	}
	snap.headers = [
		...document.querySelectorAll('#cfg-notify-headers .config__header-row'),
	].map((row) => {
		const [kEl, vEl] = row.querySelectorAll('input');
		return [kEl?.value ?? '', vEl?.value ?? ''];
	});
	notifyDrafts[cur] = snap;
}
function restoreNotifyDraft(type) {
	const snap = notifyDrafts[type];
	if (!snap) return false;
	let restored = false;
	for (const [id, v] of Object.entries(snap)) {
		if (id === 'headers') continue;
		const el = document.getElementById(id);
		if (el && el.value !== v) {
			el.value = v;
			restored = true;
		}
	}
	if (snap.headers && type === 'webhook') {
		const box = document.getElementById('cfg-notify-headers');
		if (box) {
			box.innerHTML = snap.headers
				.map(
					([hk, hv]) =>
						`<div class="config__header-row"><input value="${esc(hk)}" placeholder="Header name" aria-label="Header name" class="config-input"><input value="${esc(hv)}" placeholder="value or $ENV_NAME" aria-label="Header value or environment variable" type="${notifyShowSecrets ? 'text' : 'password'}" class="config-input"><button class="btn btn--slim config__header-remove" aria-label="Remove header">\u2715</button></div>`,
				)
				.join('');
			restored = true;
		}
	}
	return restored;
}

export function updateNotifyFields() {
	const n = S.configData.notify;
	const isObj = typeof n === 'object' && n !== null;
	const curType =
		document.getElementById('cfg-notify-type')?.value ||
		(n == null
			? 'off'
			: typeof n === 'string'
				? n
				: isObj && n.type
					? n.type
					: 'auto');
	const container = document.getElementById('cfg-notify-fields');
	const hints = document.getElementById('cfg-notify-hints');
	if (!container) return;
	stashNotifyBranch();
	let html = '';
	let hint = '';
	if (curType === 'auto')
		hint =
			'Probes <span class="mono">osascript</span> then <span class="mono">notify-send</span>, else no-op. Works on macOS and Linux.';
	else if (curType === 'off') hint = 'No notifications.';
	else if (curType === 'command') {
		const cmd = isObj && n.type === 'command' ? n.cmd || '' : '';
		html = `${cfgLabel('Shell command', 'cfg-notify-cmd')}<input id="cfg-notify-cmd" value="${esc(cmd)}" placeholder="notify-send '{title}' '{message}'" class="config-input"><div class="meta config__hint">Runs via <span class="mono">bash -c</span> — prefer <span class="mono">run</span> above to avoid injection.</div>`;
		hint =
			"Example: <span class=\"mono\">notify-send '{title}' '{message}'</span> or <span class=\"mono\">curl -X POST ... '{repo}'</span>";
	} else if (curType === 'exec') {
		const command = isObj && n.type === 'exec' ? n.command || '' : '';
		const args =
			isObj && n.type === 'exec' && Array.isArray(n.args)
				? n.args.join('\n')
				: '';
		html = `${cfgLabel('Program', 'cfg-notify-exec-cmd')}<input id="cfg-notify-exec-cmd" value="${esc(command)}" placeholder="/usr/bin/notify-send" class="config-input"><div class="repo__section--spaced">${cfgLabel('Arguments (one per line)', 'cfg-notify-exec-args')}<textarea id="cfg-notify-exec-args" placeholder="{title}&#10;{message}" class="config-input config__textarea--short">${esc(args)}</textarea></div>`;
		hint = 'Direct exec via <span class="mono">execFile</span>, no shell.';
	} else if (curType === 'webhook') {
		const url = isObj && n.type === 'webhook' ? n.url || '' : '';
		const method =
			isObj && n.type === 'webhook' ? n.method || 'POST' : 'POST';
		const body = isObj && n.type === 'webhook' ? n.body || '' : '';
		const headers =
			isObj && n.type === 'webhook' && n.headers
				? Object.entries(n.headers)
				: [];
		const headerRows = [...headers, ['', '']]
			.map(
				([hk, hv]) =>
					`<div class="config__header-row"><input value="${esc(hk)}" placeholder="Header name" aria-label="Header name" class="config-input"><input value="${esc(typeof hv === 'string' ? hv : JSON.stringify(hv ?? ''))}" placeholder="value or $ENV_NAME" aria-label="Header value or environment variable" type="${notifyShowSecrets ? 'text' : 'password'}" class="config-input"><button class="btn btn--slim config__header-remove" aria-label="Remove header">${icon('x')}</button></div>`,
			)
			.join('');
		html = `${cfgLabel('Endpoint URL', 'cfg-notify-webhook-url')}<input id="cfg-notify-webhook-url" value="${esc(url)}" placeholder="https://hooks.example.com/..." class="config-input"><div class="config__webhook-grid"><div>${cfgLabel('Method', 'cfg-notify-webhook-method')}<select id="cfg-notify-webhook-method" class="config-input">${['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => `<option value="${m}" ${method === m ? 'selected' : ''}>${m}</option>`).join('')}</select></div><div>${cfgLabel('Headers', 'cfg-notify-headers-add')}<div id="cfg-notify-headers" role="group" aria-label="Webhook headers">${headerRows}</div><button class="btn btn--slim" id="cfg-notify-headers-add">Add header</button><label class="modal-check"><input type="checkbox" id="cfg-notify-headers-show"${notifyShowSecrets ? ' checked' : ''}> Show values</label></div></div><div class="repo__section--spaced">${cfgLabel('Body template (blank = JSON payload)', 'cfg-notify-webhook-body')}<textarea id="cfg-notify-webhook-body" placeholder='{"text":"{title}: {message}"}' class="config-input config__textarea--short">${esc(body)}</textarea></div>`;
		hint =
			'5s timeout, failures → notify.log. Secrets belong in <span class="mono">$ENV_NAME</span>, expanded at send time — never paste a Bearer token.';
	} else if (curType === 'script') {
		const p = isObj && n.type === 'script' ? n.path || '' : '';
		html = `${cfgLabel('Script path', 'cfg-notify-script-path')}<input id="cfg-notify-script-path" value="${esc(p)}" placeholder="~/bin/hook.sh" class="config-input"><div class="meta config__hint">Executed with no args. Placeholders expanded in path.</div>`;
	} else if (curType === 'custom') {
		const raw =
			isObj && !['command', 'exec', 'webhook', 'script'].includes(n.type)
				? JSON.stringify(n, null, 2)
				: typeof n === 'string' && !['auto', 'off'].includes(n)
					? JSON.stringify(n, null, 2)
					: '';
		html = `${cfgLabel('Raw JSON (advanced)', 'cfg-notify-raw')}<textarea id="cfg-notify-raw" class="config-input config__raw-json">${esc(raw)}</textarea>`;
	}
	container.innerHTML = html;
	const restored = restoreNotifyDraft(curType);
	if (hints)
		hints.innerHTML =
			hint +
			(restored
				? ' <span class="meta">(restored unsaved edits)</span>'
				: '');
	// wire new inputs to dirty
	container.querySelectorAll('input, textarea, select').forEach((el) => {
		el.addEventListener('input', markConfigDirty);
		el.addEventListener('change', markConfigDirty);
	});
	annotateFieldKeys();
}

export function cfgSoundsHtml() {
	const p = resolveSoundPrefs(null);
	const kinds = [
		['success', 'Successes', 'merges, closes, creates, deploys'],
		['error', 'Failures', 'merge failures, task errors'],
		['arrival', 'Arrivals', 'a new version banner appears'],
		[
			'task',
			'Background tasks done',
			'Autofix, watch and scan jobs finish',
		],
	];
	const kindRows = kinds
		.map(
			([k, name, desc]) =>
				`<li class="sounds-row"><label class="switch"><input type="checkbox" id="cfg-sounds-${k}" ${p[k] ? 'checked' : ''} aria-label="${esc(name)} sounds, ${p[k] ? 'on' : 'off'}"><span class="switch-slider"></span></label><span class="sounds-row__text"><span class="sounds-row__name">${esc(name)}</span><span class="sounds-row__desc">${esc(desc)}</span></span><button class="btn btn--slim" data-sounds-preview="${k}" type="button">Preview</button></li>`,
		)
		.join('');
	const packSeg = ['subtle', 'playful']
		.map(
			(v) =>
				`<button class="theme-opt${p.pack === v ? ' active' : ''}" data-sounds-pack="${v}" role="radio" aria-checked="${p.pack === v}">${v === 'subtle' ? 'Subtle' : 'Playful'}</button>`,
		)
		.join('');
	return (
		`<div class="config-card theme-card sounds-card"><div class="sounds-head"><h4>Sounds</h4><label class="switch"><input type="checkbox" id="cfg-sounds-enabled" ${p.enabled ? 'checked' : ''} aria-label="Enable UI sounds"><span class="switch-slider"></span></label></div><div class="meta theme-caption" id="sounds-caption">${p.enabled ? 'On — subtle synthesized alerts (no audio files)' : 'Off'}</div>` +
		`<div class="theme-seg" role="radiogroup" aria-label="Sound style">${packSeg}</div>` +
		`<div>${cfgLabel('Volume', 'cfg-sounds-volume')}<div class="config__inline-row"><input id="cfg-sounds-volume" class="sounds-volume" type="range" min="0" max="1" step="0.05" value="${esc(String(p.volume))}"><span class="mono" id="cfg-volume-pct" aria-live="polite">${Math.round(p.volume * 100)}%</span><button class="btn btn--slim" id="cfg-volume-mute" type="button">${p.volume > 0 ? 'Mute' : 'Unmute'}</button></div></div>` +
		`<div class="meta" id="sounds-note" aria-live="polite">Silent when the tab is hidden. With reduced motion on, sounds stay off until you turn the master switch on.</div>` +
		`<div class="sounds-divider" role="separator"></div><h4 class="config__table-title">Sound events</h4><ul class="sounds-list">${kindRows}</ul><div class="meta" id="sounds-preview-note" aria-live="polite"></div></div>`
	);
}

export function cfgAppearanceHtml() {
	const resolved = effTheme();
	const opts = ['light', 'system', 'dark']
		.map((v) => {
			const active =
				resolved === v ||
				(v === 'system' &&
					(S.themeTrial === 'system' ||
						(S.themeTrial === undefined && !getStoredTheme())));
			const label =
				v === 'light' ? 'Light' : v === 'system' ? 'System' : 'Dark';
			return `<button class="theme-opt${active ? ' active' : ''}" data-theme-opt="${v}" role="radio" aria-checked="${active}">${label}</button>`;
		})
		.join('');
	const palette = effPalette();
	const paletteSource =
		S.paletteTrial !== undefined ? 'trial' : resolvePaletteSource();
	const paletteOpts = ['classic', 'violet', 'ocean', 'ember']
		.map((v) => {
			const active = palette === v;
			const label = paletteLabel(v);
			return `<button class="theme-opt${active ? ' active' : ''}" data-palette-opt="${v}" role="radio" aria-checked="${active}">${esc(label)}</button>`;
		})
		.join('');
	const paletteFollow = paletteSource === 'local';
	const showNavStats = S.configData?.ui?.showNavStats !== false;
	return (
		`<div class="config-section-head"><h2>Appearance</h2><span class="meta" id="cfg-appearance-dirty" aria-live="polite"></span></div>` +
		`<div class="config-card theme-card"><h4>Theme</h4><div class="theme-seg" role="radiogroup" aria-label="Theme">${opts}</div>` +
		`<div class="meta theme-caption" id="theme-caption">${esc(themeCaption())}</div>` +
		`<div class="meta">Trying a theme applies it everywhere right now — saving below shares it as the default.</div>` +
		`</div>` +
		`<div class="config-card theme-card"><h4>Priority palette</h4><div class="theme-seg" role="radiogroup" aria-label="Priority palette">${paletteOpts}</div>` +
		`<div class="meta theme-caption" id="palette-caption">${esc(paletteCaption())}</div>` +
		`<div class="palette-preview palette-preview--light" data-preview-palette="${esc(palette)}" aria-label="Palette preview, light surface"><span class="mono config__preview-label">Light</span><span class="badge p1">P1</span><span class="badge p2">P2</span><span class="badge p3">P3</span><span class="badge none">none</span><span class="badge sec">SEC</span></div>` +
		`<div class="palette-preview palette-preview--dark" data-preview-palette="${esc(palette)}" aria-label="Palette preview, dark surface"><span class="mono config__preview-label">Dark</span><span class="badge p1">P1</span><span class="badge p2">P2</span><span class="badge p3">P3</span><span class="badge none">none</span><span class="badge sec">SEC</span></div>` +
		`<div class="meta">SEC marks security findings — every badge pairs color with text, never color alone. Flip Theme to Dark above to verify dark truth live.</div>` +
		(paletteFollow
			? `<div><button class="btn" id="palette-follow">Follow config</button></div>`
			: '') +
		`</div>` +
		cfgSoundsHtml() +
		`<div class="config-card theme-card"><div class="sounds-head"><h4>Queue stats</h4><label class="switch"><input type="checkbox" id="cfg-show-navstats" ${showNavStats ? 'checked' : ''} aria-label="Show queue stats on every page"><span class="switch-slider"></span></label></div><div class="meta theme-caption">Show the queue summary strip on every page (desktop). Off keeps it on Queue only.</div>` +
		`</div>`
	);
}

export function cfgReposListHtml() {
	const allRepos = S.overview
		? S.overview.repos.map((r) => r.repo).sort()
		: Object.keys(S.configData.repos || {}).sort();
	const q = S.configReposSearch.toLowerCase();
	const filtered = allRepos.filter((r) => r.toLowerCase().includes(q));
	let rows = '';
	if (!allRepos.length) {
		rows = `<div class="config__repos-empty">No repos yet — add scanRoots or create one below.<div class="config__section--spaced"><input id="cfg-add-repo" placeholder="owner/repo" class="config-input config__repo-input"><button class="btn config__repo-add-btn" id="cfg-add-repo-btn">Add repo</button></div></div>`;
	} else if (!filtered.length) {
		rows = `<div class="config__repos-no-match">No repos match “${esc(S.configReposSearch)}”.</div>`;
	} else {
		for (const repo of filtered) {
			const v = (S.configData.repos || {})[repo] || {};
			const enabled = v.enabled !== false;
			const isFocus = S.globalRepo != null && repo === S.globalRepo;
			const dep =
				v.deploy && v.deploy.type && v.deploy.type !== 'none'
					? `<span class="pr__pill--success">deploy</span>`
					: `<span class="config__pill--muted">no deploy</span>`;
			rows += `<div class="config-repo-row ${isFocus ? 'focused' : ''}" data-config-repo-row="${esc(repo)}"><span class="mono config__repo-name">${esc(repo)}</span><span class="mono config__repo-path">${esc(v.path || '')}</span>${dep}<label class="switch" data-config-repo-switch="${esc(repo)}"><input type="checkbox" data-config-repo-enabled="${esc(repo)}" ${enabled ? 'checked' : ''} aria-label="Enable ${esc(repo)}"><span class="switch-slider"></span></label><span class="pr__chevron">›</span></div>`;
		}
	}
	const hint =
		S.globalRepo != null
			? `<div class="mono config__focus-hint">Focused on ${esc(S.globalRepo)} — clear the header selector to multi-search.</div>`
			: '';
	return `<div class="config-card config__repos-card"><div class="config__repos-head"><span class="mono config__repos-count">${filtered.length}${filtered.length !== allRepos.length ? ' / ' + allRepos.length : ''} repos</span><input id="config-repos-search" placeholder="Filter repos…" value="${esc(S.configReposSearch)}" class="config-input config__repos-search">${hint}</div>${rows}</div>`;
}

export function cfgRepoDetailHtml(repo) {
	const allRepos = S.overview
		? S.overview.repos.map((r) => r.repo).sort()
		: Object.keys(S.configData.repos || {}).sort();
	if (!allRepos.includes(repo) && !(S.configData.repos || {})[repo]) {
		return `<div class="config-card"><h4>Repo not found</h4><div class="meta config__repo-missing">“${esc(repo)}” isn’t in the config or discovered repos. Create an entry?</div>${cfgLabel('Local path')}<input id="cfg-new-path" value="${esc(repo)}" class="config-input"><div class="config__section--spaced"><button class="btn primary" id="cfg-create-repo" data-repo="${esc(repo)}">Create entry</button></div></div>`;
	}
	const v = (S.configData.repos || {})[repo] || {};
	const _deUi = deployEnvUiFor(repo, v, S.configData.defaults || {});
	const _deOpts = `<option value="default">Default target</option>` + _deUi.envs.map((e) => `<option value="${esc(e)}"${_deUi.sel === e ? ' selected' : ''}>${esc(e)}</option>`).join('');
	const dep = _deUi.vals[_deUi.sel] || { type: 'none' };
	const type = dep.type || 'none';
	const dflts = S.configData.defaults || {};
	const dBugs = dflts.bugs || 'github';
	const dScm = dflts.scm || 'github';
	const bugsVal = v.bugs || '';
	const scmVal = v.scm || '';
	const scmIssuesVal =
		v.includeScmIssues == null ? '' : String(v.includeScmIssues);
	const dIncludeScmRepo = dflts.includeScmIssues === true;
	const gromIssuesVal =
		v.includeGromIssues == null ? '' : String(v.includeGromIssues);
	const dIncludeGromRepo = dflts.includeGromIssues !== false;
	const syncV = v.issueSync || {};
	const syncModeVal = syncV.mode || '';
	const syncRepoVal = syncV.repo || '';
	const syncIntVal = syncV.intervalMinutes ?? '';
	const dSyncMode = (dflts.issueSync || {}).mode || 'local';
	const prioStr = v.priorityLabels ? JSON.stringify(v.priorityLabels) : '';
	const enabled = v.enabled !== false;
	const scanV = v.scan || null;
	const scanEnabledSel =
		scanV == null || scanV.enabled == null ? '' : String(scanV.enabled);
	const scanKeepSel =
		scanV == null || scanV.keepPromoted == null
			? ''
			: String(scanV.keepPromoted);
	const globalScanEnabled = S.configData.scan?.enabled
		? 'enabled'
		: 'disabled';
	const globalKeep = S.configData.scan?.keepPromoted ? 'on' : 'off';
	const t = ['overview', 'deploy', 'automation', 'scan'].includes(S.configTab)
		? S.configTab
		: 'overview';
	const autoN =
		(v.autofixModel ? 1 : 0) +
		(v.autofixTimeout ? 1 : 0) +
		(v.prGenerateModel ? 1 : 0) +
		(v.issueGenerateModel ? 1 : 0);
	const scanN = scanV
		? (scanV.enabled != null ? 1 : 0) +
			(scanV.keepPromoted != null ? 1 : 0) +
			(scanV.verifierModel ? 1 : 0) +
			(scanV.verifierBatch != null ? 1 : 0) +
			(scanV.limits && Object.keys(scanV.limits).length ? 1 : 0) +
			(scanV.ignorePatterns && scanV.ignorePatterns.length ? 1 : 0) +
			Object.keys(scanV.categories || {}).length
		: 0;
	const _mCfg = normalizeMergeConfigClient(v.merge);
	const _mStrat =
		typeof v.merge === 'string' && v.merge !== ''
			? v.merge
			: _mCfg.strategy === 'squash' && !v.merge
				? ''
				: _mCfg.strategy;
	const _mBlock = _mCfg.blockOnChangesRequested;
	const _mRisk = _mCfg.autoMergeRisk || 'off';
	const sndV = v.sounds || {};
	const sndEnabledSel = sndV.enabled == null ? '' : String(sndV.enabled);
	const sndPackSel = sndV.pack || '';
	return `<div class="config__repo-detail-head"><button class="btn config__repo-nav-btn" id="cfg-back-repos">← Repos</button><span class="mono config__repo-detail-name">${esc(repo)}</span><button class="btn btn--review config__repo-nav-btn" data-save-repo="${esc(repo)}">Save</button></div><div class="config-tabs" role="tablist"><div class="config-tab${t === 'overview' ? ' active' : ''}" data-config-tab="overview" role="tab" aria-selected="${t === 'overview'}" tabindex="0">Overview</div><div class="config-tab${t === 'deploy' ? ' active' : ''}" data-config-tab="deploy" role="tab" aria-selected="${t === 'deploy'}" tabindex="0">Deploy</div><div class="config-tab${t === 'automation' ? ' active' : ''}" data-config-tab="automation" role="tab" aria-selected="${t === 'automation'}" tabindex="0">Automation</div><div class="config-tab${t === 'scan' ? ' active' : ''}" data-config-tab="scan" role="tab" aria-selected="${t === 'scan'}" tabindex="0">Scan</div></div><div data-repo="${esc(repo)}"><div data-config-tabpane="overview"${t === 'overview' ? '' : ' class="is-hidden"'}><div class="config-overview"><div class="config-overview-col"><div class="config-card">${cfgLabel('Local path override')}<input data-f="path" value="${esc(v.path || '')}" class="config-input">${cfgLabel('reference key')}<input data-f="key" value="${esc(v.key || '')}" placeholder="derived from repo name" class="config-input"><div class="meta config__field-note">Canonical issue refs — GROM-GR-12 style (grom-54, display refresh grom-81). Empty = derived display key; repos without one fall back to owner/repo#id. 2-5 chars, uppercase, unique.</div><div class="config__grid--2col-spaced"><div>${cfgLabel('merge strategy')}<select data-f="merge" class="config-input"><option value="" ${!_mStrat ? 'selected' : ''}>squash (default)</option><option value="squash" ${_mStrat === 'squash' ? 'selected' : ''}>squash</option><option value="merge" ${_mStrat === 'merge' ? 'selected' : ''}>merge</option><option value="rebase" ${_mStrat === 'rebase' ? 'selected' : ''}>rebase</option></select></div><div>${cfgLabel('merge gate')}<label class="modal-check"><input type="checkbox" data-f="mergeBlock" ${_mBlock ? 'checked' : ''}> block on changes-requested</label></div><div>${cfgLabel('Auto-merge risk threshold')}<select data-f="mergeRisk" class="config-input"><option value="" ${!_mRisk || _mRisk === 'off' ? 'selected' : ''}>off (default)</option><option value="low" ${_mRisk === 'low' ? 'selected' : ''}>low only</option><option value="medium" ${_mRisk === 'medium' ? 'selected' : ''}>low + medium</option><option value="high" ${_mRisk === 'high' ? 'selected' : ''}>all risks</option></select></div></div></div><div class="config-card"><div class="config__repo-select-grid"><div>${cfgLabel('Bug tracker')}<select data-f="bugs" class="config-input${bugsVal ? '' : ' input--inherit'}"><option value="" ${!bugsVal ? 'selected' : ''}>default (${esc(dBugs)})</option><option value="github" ${bugsVal === 'github' ? 'selected' : ''}>github</option><option value="gitlab" ${bugsVal === 'gitlab' ? 'selected' : ''}>gitlab</option><option value="detail" ${bugsVal === 'detail' ? 'selected' : ''}>detail</option><option value="forgejo" ${bugsVal === 'forgejo' ? 'selected' : ''}>forgejo</option></select></div><div>${cfgLabel('Code host')}<select data-f="scm" class="config-input${scmVal ? '' : ' input--inherit'}"><option value="" ${!scmVal ? 'selected' : ''}>default (${esc(dScm)})</option><option value="github" ${scmVal === 'github' ? 'selected' : ''}>github</option><option value="gitlab" ${scmVal === 'gitlab' ? 'selected' : ''}>gitlab</option><option value="bitbucket" ${scmVal === 'bitbucket' ? 'selected' : ''}>bitbucket</option><option value="forgejo" ${scmVal === 'forgejo' ? 'selected' : ''}>forgejo</option></select></div></div><div>${cfgLabel('include SCM issues')}<select data-f="includeScmIssues" class="config-input"><option value="" ${scmIssuesVal === '' ? 'selected' : ''}>inherit (global ${dIncludeScmRepo ? 'on' : 'off'})</option><option value="true" ${scmIssuesVal === 'true' ? 'selected' : ''}>on — pulls orphan github/gitlab/forgejo issues</option><option value="false" ${scmIssuesVal === 'false' ? 'selected' : ''}>off</option></select></div><div>${cfgLabel('include grom issues')}<select data-f="includeGromIssues" class="config-input"><option value="" ${gromIssuesVal === '' ? 'selected' : ''}>inherit (global ${dIncludeGromRepo ? 'on' : 'off'})</option><option value="true" ${gromIssuesVal === 'true' ? 'selected' : ''}>on — unions local grom issues</option><option value="false" ${gromIssuesVal === 'false' ? 'selected' : ''}>off</option></select></div><div class="config__grid--2col-spaced"><div>${cfgLabel('Issue sync mode')}<select data-f="issueSyncMode" class="config-input"><option value="" ${!syncModeVal ? 'selected' : ''}>inherit (global ${esc(dSyncMode)})</option><option value="local" ${syncModeVal === 'local' ? 'selected' : ''}>local</option><option value="sidecar" ${syncModeVal === 'sidecar' ? 'selected' : ''}>sidecar</option><option value="in-repo" ${syncModeVal === 'in-repo' ? 'selected' : ''}>in-repo</option></select></div><div>${cfgLabel('Team sync repo')}<input data-f="issueSyncRepo" value="${esc(syncRepoVal)}" placeholder="acme/grom-issues" class="config-input"></div><div>${cfgLabel('Sync every (minutes)')}<input data-f="issueSyncInterval" value="${esc(String(syncIntVal))}" type="number" min="5" class="config-input"></div></div></div><div class="config-card"><div class="repo__section--spaced">${cfgLabel('priorityLabels (json, e.g. {"p0":"P1"})')}<input data-f="priorityLabels" value="${esc(prioStr)}" placeholder='{"p0":"P1"}' class="config-input"><div data-prio-error class="mono field-err is-hidden"></div></div><div class="repo__section--spaced">${cfgLabel('notify override (blank = use global)')}<textarea data-f="notify" placeholder='auto or {"type":"webhook","url":"https://..."}' class="config-input config__textarea--short">${esc(v.notify ? (typeof v.notify === 'string' ? v.notify : JSON.stringify(v.notify, null, 2)) : '')}</textarea><div class="meta config__field-note">Leave blank to use global. Examples: <span class="mono">auto</span>, <span class="mono">off</span>, <span class="mono">{"type":"command","cmd":"notify-send '{title}'"}</span>, <span class="mono">{"type":"webhook","url":"https://"}</span></div></div>
</div></div><div class="config-overview-col"><div class="config-card config-card--link" data-goto-tab="automation" role="link" tabindex="0"><h4>Automation</h4>${cfgLabel('autofix model')}<div class="config-input${v.autofixModel ? '' : ' input--inherit'}">${v.autofixModel ? esc(v.autofixModel) : 'inherit (global ' + esc(dflts.autofixModel || 'agent default') + ')'}</div>${cfgLabel('autofix timeout')}<div class="config-input${v.autofixTimeout ? '' : ' input--inherit'}">${v.autofixTimeout ? esc(v.autofixTimeout) : 'inherit (global ' + esc(dflts.autofixTimeout || '15m') + ')'}</div><div class="meta">${autoN === 1 && v.autofixModel ? 'only this field is overridden' : autoN ? 'overridden fields show values — rest inherits the hub' : 'inherits Automation hub'}</div></div><div class="config-card config-card--link input--inherit" data-goto-tab="scan" role="link" tabindex="0"><h4>Scan</h4><div class="meta">${scanN ? scanN + ' override' + (scanN === 1 ? '' : 's') + ' — see Scan tab' : 'inherit'}</div></div><div class="config-card"><h4>Sounds</h4><div class="config__grid--2col-spaced"><div>${cfgLabel('repo sounds')}<select data-f="sounds.enabled" class="config-input"><option value="" ${sndEnabledSel === '' ? 'selected' : ''}>inherit</option><option value="true" ${sndEnabledSel === 'true' ? 'selected' : ''}>on for this repo</option><option value="false" ${sndEnabledSel === 'false' ? 'selected' : ''}>muted for this repo</option></select></div><div>${cfgLabel('pack')}<select data-f="sounds.pack" class="config-input"><option value="" ${!sndPackSel ? 'selected' : ''}>inherit</option><option value="subtle" ${sndPackSel === 'subtle' ? 'selected' : ''}>subtle</option><option value="playful" ${sndPackSel === 'playful' ? 'selected' : ''}>playful</option></select></div></div><div class="meta">Per-repo override — empty inherits the shared Sounds default.</div></div></div></div></div><div data-config-tabpane="deploy"${t === 'deploy' ? '' : ' class="is-hidden"'}><div class="config-card config-card--divided"><div>${cfgLabel('Environment')}<select data-f="deployEnvPick" class="config-input">${_deOpts}</select><div class="meta config__field-note">Default is the fallback every environment inherits. Pick one to review or edit its target.</div><div class="meta config__field-note${_deUi.inherited ? '' : ' is-hidden'}" data-deployenv-inherited>List inherited from global defaults — adding or removing an environment makes it this repo's own.</div><div class="meta config__field-note${_deUi.envs.length ? ' is-hidden' : ''}" data-deployenv-emptyhint>Single target for now — add a staging or production environment to deploy this repo twice.</div></div><div class="repo__section--spaced"><button class="btn btn--slim" data-deployenv-add>+ Add environment</button> <button class="btn btn--slim" data-deployenv-rename>Rename</button> <button class="btn btn--slim btn--danger-secondary" data-deployenv-delete${_deUi.sel === 'default' ? ' disabled' : ''}>Delete</button></div><div class="is-hidden" data-deployenv-addrow><div class="repo__section--spaced">${cfgLabel('Environment name')}<input id="cfg-deployenv-name" class="config-input" placeholder="staging" maxlength="32" autocomplete="off"><div class="meta config__field-note">Letters, numbers, - and _ only, up to 32 chars. Starts as a copy of the target above.</div></div><div class="repo__section--spaced"><button class="btn btn--slim primary" data-deployenv-create>Create environment</button> <button class="btn btn--slim" data-deployenv-cancel>Cancel</button></div></div><div class="is-hidden" data-deployenv-renamerow><div class="repo__section--spaced">${cfgLabel('New name')}<input id="cfg-deployenv-rename" class="config-input" placeholder="dev" maxlength="32" autocomplete="off"><div class="meta config__field-note" data-deployenv-renamenote>${_deUi.sel === 'default' ? 'Turns the fallback into a named environment — the fallback itself is cleared.' : `Moves ${esc(_deUi.sel)}'s target to the new name.`}</div></div><div class="repo__section--spaced"><button class="btn btn--slim primary" data-deployenv-renameapply>Rename environment</button> <button class="btn btn--slim" data-deployenv-renamecancel>Cancel</button></div></div><div data-deployenv-error class="mono field-err is-hidden"></div><div class="config__grid--2col-spaced"><div>${cfgLabel('deploy type')}<select data-f="deploy.type" class="config-input"><option value="none" ${type === 'none' ? 'selected' : ''}>none</option><option value="ssh-pull" ${type === 'ssh-pull' ? 'selected' : ''}>ssh-pull</option><option value="docker" ${type === 'docker' ? 'selected' : ''}>docker</option><option value="script" ${type === 'script' ? 'selected' : ''}>script</option></select></div></div><div class="config__deploy-fields" data-deploy-fields><div class="config__grid--2col"><div>${cfgLabel('host')}<input data-f="deploy.host" value="${esc(dep.host || '')}" class="config-input"></div><div>${cfgLabel('dir')}<input data-f="deploy.dir" value="${esc(dep.dir || '')}" class="config-input"></div></div><div>${cfgLabel('post command')}<input data-f="deploy.post" value="${esc(dep.post || '')}" class="config-input"></div><div>${cfgLabel('cmd (script)')}<input data-f="deploy.cmd" value="${esc(dep.cmd || '')}" class="config-input"></div><div>${cfgLabel('status probe (live check)')}<input data-f="deploy.statusProbe" value="${esc(dep.statusProbe || '')}" class="config-input" placeholder="git rev-parse --short HEAD"><div class="config__deploy-hint">Shell command that prints deployed SHA — for script deploys, leave empty to use lastRun for live count (ssh deploys use git rev-parse automatically)</div></div></div></div></div><div data-config-tabpane="automation"${t === 'automation' ? '' : ' class="is-hidden"'}><div class="config-card"><div class="repo__section--spaced">${cfgLabel('autofix model (fast — blank = use default)')}<input data-f="autofixModel" value="${esc(v.autofixModel || '')}" placeholder="inherit (global ${esc(dflts.autofixModel || 'agent default')})" class="config-input input--inherit"><div class="meta config__field-note">Overrides defaults.autofixModel — use haiku/mini for speed. Wired via withScanModel.</div></div><div class="repo__section--spaced">${cfgLabel('autofix timeout (e.g. 15m, 0 to disable — blank = use default)')}<input data-f="autofixTimeout" value="${esc(v.autofixTimeout || '')}" placeholder="inherit (global ${esc(dflts.autofixTimeout || '15m')})" class="config-input input--inherit"><div class="meta config__field-note">Overrides defaults.autofixTimeout — max run time before auto-kill. Use 0 to disable.</div></div></div></div><div data-config-tabpane="scan"${t === 'scan' ? '' : ' class="is-hidden"'}><div class="config__scan-override"><h4 class="config__scan-override-title">Scan override for this repo</h4>
<div class="config__grid--2col"><div>${cfgLabel('scan enabled')}<select data-f="scan.enabled" class="config-input"><option value="" ${scanEnabledSel == '' ? 'selected' : ''}>inherit (global ${globalScanEnabled})</option><option value="true" ${scanEnabledSel === 'true' ? 'selected' : ''}>enabled</option><option value="false" ${scanEnabledSel === 'false' ? 'selected' : ''}>disabled</option></select></div><div>${cfgLabel('keep promoted')}<select data-f="scan.keepPromoted" class="config-input"><option value="" ${scanKeepSel == '' ? 'selected' : ''}>inherit (global ${globalKeep})</option><option value="true" ${scanKeepSel === 'true' ? 'selected' : ''}>keep in queue</option><option value="false" ${scanKeepSel === 'false' ? 'selected' : ''}>hide after promote</option></select></div></div>
<div class="config__grid--2col-spaced"><div>${cfgLabel('verifier model')}<input data-f="scan.verifierModel" placeholder="inherit (global ${esc(S.configData.scan?.verifierModel || 'off')})" value="${esc(scanV?.verifierModel || '')}" class="config-input"></div><div>${cfgLabel('verifier batch')}<select data-f="scan.verifierBatch" class="config-input"><option value="" ${scanV?.verifierBatch == null ? 'selected' : ''}>inherit (global ${S.configData.scan?.verifierBatch !== false ? 'batch 5' : 'per-candidate'})</option><option value="true" ${String(scanV?.verifierBatch) === 'true' ? 'selected' : ''}>batch 5</option><option value="false" ${String(scanV?.verifierBatch) === 'false' ? 'selected' : ''}>per-candidate</option></select></div></div>
<div class="config__grid--2col-spaced"><div>${cfgLabel('limits: max PRs/day')}<input data-f="scan.limits.maxPRsPerDay" type="number" min="1" placeholder="inherit (global ${esc(String(S.configData.scan?.limits?.maxPRsPerDay || 3))})" value="${esc(scanV?.limits?.maxPRsPerDay != null ? String(scanV.limits.maxPRsPerDay) : '')}" class="config-input"></div><div>${cfgLabel('max PRs/tick')}<input data-f="scan.limits.maxPRsPerTick" type="number" min="1" placeholder="inherit (global ${esc(String(S.configData.scan?.limits?.maxPRsPerTick || 2))})" value="${esc(scanV?.limits?.maxPRsPerTick != null ? String(scanV.limits.maxPRsPerTick) : '')}" class="config-input"></div></div>
<div class="repo__section--spaced">${cfgLabel('additional ignore patterns (union with global, one per line)')}<textarea data-f="scan.ignorePatterns" class="config-input config__textarea--ignore" placeholder="${esc((S.configData.scan?.ignorePatterns || []).length ? 'global: ' + (S.configData.scan.ignorePatterns || []).join(', ') : 'no global patterns — e.g. vendor/**')}">${esc((scanV?.ignorePatterns || []).join('\n'))}</textarea><div class="meta config__field-note">Added to global ignorePatterns (${(S.configData.scan?.ignorePatterns || []).length} patterns). Empty = no extra. Effective: ${esc([...(S.configData.scan?.ignorePatterns || []), ...(scanV?.ignorePatterns || [])].filter((v, i, a) => a.indexOf(v) === i).join(', ') || 'none')}</div></div>
<div class="repo__section--spaced"><h4 class="config__table-title">Categories (per-repo override)</h4><div class="config__table-wrap"><table class="config__table"><thead><tr class="config__table-head-row"><th class="config__per-repo-head">Category</th><th class="config__per-repo-head--center">Enabled</th><th class="config__per-repo-head">Schedule</th><th class="config__per-repo-head">Action</th><th class="config__per-repo-head">Min conf</th><th class="config__per-repo-head">Min sev</th></tr></thead><tbody>${(() => {
		const globalCats = S.configData.scan?.categories || {};
		// known categories + any global/per-repo custom keys — no exclusion list,
		// a new backend category must show up here without a second code change
		const perRepoCats = scanV?.categories || {};
		const allKeys = [
			...new Set([
				...SCAN_CATEGORY_KEYS,
				...Object.keys(globalCats),
				...Object.keys(perRepoCats),
			]),
		];
		return allKeys
			.map((k) => {
				const gv = globalCats[k] || {
					enabled: true,
					schedule: 'off',
					action: 'issue',
					minConfidence: 'medium',
					verifierModel: null,
					verifierBatch: true,
				};
				const pv = perRepoCats[k] || {};
				const enabledVal = pv.enabled == null ? '' : String(pv.enabled);
				const enabledSel =
					enabledVal === ''
						? `inherit (global ${gv.enabled ? 'on' : 'off'})`
						: enabledVal === 'true'
							? 'on'
							: 'off';
				const schedVal = pv.schedule ?? '';
				const actionVal = pv.action ?? '';
				const minConfVal = pv.minConfidence ?? '';
				const minSevSet = Object.prototype.hasOwnProperty.call(
					pv,
					'minSeverity',
				);
				const minSevVal = minSevSet ? (pv.minSeverity ?? 'none') : '';
				const minSevOpts = [
					`<option value="" ${minSevVal === '' ? 'selected' : ''}>inherit (global ${esc(gv.minSeverity || 'none')})</option>`,
					`<option value="none" ${minSevVal === 'none' ? 'selected' : ''}>keep all</option>`,
					...SEVERITY_LEVELS.map(
						(s) =>
							`<option value="${s}" ${minSevVal === s ? 'selected' : ''}>${s}</option>`,
					),
				].join('');
				const meta = SCAN_CATEGORIES.find((c) => c.key === k) || {};
				const effSched = schedVal || gv.schedule || 'off';
				const effOn =
					enabledVal === ''
						? effSched !== 'off' && gv.enabled !== false
						: enabledVal === 'true';
				const rowOff = !effOn || effSched === 'off';
				return `<tr data-scan-cat-row="${esc(k)}" class="${rowOff ? 'is-off' : ''}"><td class="config__per-repo-cell"><span class="config__category-title">${esc(meta.label || k)}</span>${k === 'defects' ? '<span class="pill pill--scan-billed">LLM · billed</span>' : ''}<div class="meta config__category-desc">${esc(meta.desc || k)}</div></td><td class="config__per-repo-cell--center" data-label="Enabled"><select data-scan-cat-enabled="${esc(k)}" data-f="scan.categories.${esc(k)}.enabled" class="config-input config__per-repo-select"><option value="" ${enabledVal === '' ? 'selected' : ''}>inherit (global ${esc(String(gv.enabled ? 'on' : 'off'))})</option><option value="true" ${enabledVal === 'true' ? 'selected' : ''}>on</option><option value="false" ${enabledVal === 'false' ? 'selected' : ''}>off</option></select></td><td class="config__per-repo-cell" data-label="Schedule"><select data-f="scan.categories.${esc(k)}.schedule" class="config-input config__per-repo-select"><option value="" ${!schedVal ? 'selected' : ''}>inherit (global ${esc(gv.schedule || 'off')})</option><option value="diff-and-full" ${schedVal === 'diff-and-full' ? 'selected' : ''}>Changed + nightly</option><option value="full-only" ${schedVal === 'full-only' ? 'selected' : ''}>Nightly sweep</option><option value="diff-only" ${schedVal === 'diff-only' ? 'selected' : ''}>Changed files</option><option value="off" ${schedVal === 'off' ? 'selected' : ''}>Off</option></select></td><td class="config__per-repo-cell" data-label="Action"><select data-f="scan.categories.${esc(k)}.action" class="config-input config__per-repo-select${(actionVal || gv.action) === 'pr' ? ' is-caution' : ''}"><option value="" ${!actionVal ? 'selected' : ''}>inherit (global ${esc(gv.action || 'issue')})</option><option value="issue" ${actionVal === 'issue' ? 'selected' : ''}>Stage to inbox</option><option value="pr" ${actionVal === 'pr' ? 'selected' : ''}>Open PR directly</option></select></td><td class="config__per-repo-cell" data-label="Min conf"><select data-f="scan.categories.${esc(k)}.minConfidence" class="config-input config__per-repo-select"><option value="" ${!minConfVal ? 'selected' : ''}>inherit (global ${esc(gv.minConfidence || 'medium')})</option><option value="high" ${minConfVal === 'high' ? 'selected' : ''}>high</option><option value="medium" ${minConfVal === 'medium' ? 'selected' : ''}>medium</option><option value="low" ${minConfVal === 'low' ? 'selected' : ''}>low</option></select></td><td class="config__per-repo-cell" data-label="Min sev"><select data-f="scan.categories.${esc(k)}.minSeverity" class="config-input config__per-repo-select">${minSevOpts}</select></td></tr><tr class="config__per-repo-sub"><td colspan="6"><details class="config__per-repo-more"><summary>Verifier &amp; batch for ${esc(k)}</summary><div class="config__per-repo-more-body"><div>${cfgLabel('Verifier model')}<input data-f="scan.categories.${esc(k)}.verifierModel" value="${esc(pv.verifierModel || '')}" placeholder="inherit (${esc(gv.verifierModel || 'off')})" aria-label="${esc(k)} verifier model override" class="config-input config__per-repo-select"></div><div>${cfgLabel('Batching')}<select data-f="scan.categories.${esc(k)}.verifierBatch" aria-label="${esc(k)} verifier batching override" class="config-input config__per-repo-select"><option value="" ${pv.verifierBatch == null ? 'selected' : ''}>inherit (${esc(gv.verifierBatch !== false ? 'batch 5' : 'per-candidate')})</option><option value="true" ${String(pv.verifierBatch) === 'true' ? 'selected' : ''}>batch 5</option><option value="false" ${String(pv.verifierBatch) === 'false' ? 'selected' : ''}>per-candidate</option></select></div></div></details></td></tr>`;
			})
			.join('');
	})()}</tbody></table></div></div></div>
<div class="meta config__table-note">Blank = inherit the global row above. Explicit Off silences a category for this repo only. Opening PRs directly spends review attention — staging to inbox is the safe default.</div>
</div>
</div>
<div class="meta config__save-out" data-save-out></div></div>`;
}

export function cfgAdvancedHtml() {
	return `<details class="config-advanced" id="config-advanced"><summary>Advanced — Raw JSON (optional, overrides form on save)</summary><div class="config-advanced-body"><div class="config__raw-banner hint-conditional" id="cfg-raw-banner">Raw JSON is non-empty — it will override form values on save.</div>${cfgLabel('Raw JSON')}<textarea id="cfg-raw" placeholder="Leave empty to use form values" class="config-input config__raw-textarea"></textarea></div></details>`;
}

export function updateConfigSaveBar() {
	const pane = document.getElementById('configPane');
	if (!pane) return;
	let bar = document.getElementById('config-global-save');
	if (!S.configDirty) {
		if (bar) {
			bar.remove();
			scheduleDockUpdate();
		}
		return;
	}
	if (bar) return;
	bar = document.createElement('div');
	bar.id = 'config-global-save';
	bar.className = 'config-global-save';
	pane.appendChild(bar);
	bar.innerHTML = `<span class="config__save-label">Unsaved changes</span><button class="btn config__save-discard" id="config-discard">Discard</button><button class="btn primary config__save-confirm" id="config-save-global">Save config</button><span class="config__save-hint">Ctrl+S</span>`;
	scheduleDockUpdate();
	bar.querySelector('#config-discard').onclick = () => {
		S.configData = JSON.parse(JSON.stringify(S.configSnapshot));
		S.configDirty = false;
		revertAppearanceTrial();
		renderConfigSection();
	};
	bar.querySelector('#config-save-global').onclick = async () => {
		const b = bar.querySelector('#config-save-global');
		if (b.disabled) return;
		b.disabled = true;
		b.textContent = 'Saving…';
		const ok = await saveConfigGlobal();
		if (ok) flushAppearanceTrial();
		if (!document.body.contains(b)) {
			/* bar was removed on success */ return;
		}
		b.disabled = false;
		b.textContent = 'Save config';
		if (ok) {
			await load();
		}
	};
}

export function wireConfigSection() {
	const pane = document.getElementById('configPane');
	if (!pane) return;
	const adv = document.getElementById('config-advanced');
	if (adv) {
		const syncAdv = () =>
			document
				.getElementById('configPane')
				?.classList.toggle('show-field-keys', adv.open);
		adv.addEventListener('toggle', syncAdv);
		syncAdv();
	}
	pane.querySelectorAll('input, select, textarea').forEach((el) => {
		// template boxes save through their own button — keep them out of global dirty
		if (
			el.id === 'config-repos-search' ||
			el.id === 'cfg-add-repo' ||
			el.id === 'cfg-tpl-pr' ||
			el.id === 'cfg-tpl-issues'
		)
			return;
		el.addEventListener('input', markConfigDirty);
		el.addEventListener('change', markConfigDirty);
	});
	const notifyTypeEl = document.getElementById('cfg-notify-type');
	if (notifyTypeEl) {
		// initial render of fields (in case renderConfigSection didn't)
		updateNotifyFields();
		notifyTypeEl.addEventListener('change', () => {
			updateNotifyFields();
			markConfigDirty();
		});
	}
	wireNotifyExtras(pane);
	const search = document.getElementById('config-repos-search');
	if (search) {
		search.addEventListener('input', (e) => {
			S.configReposSearch = e.target.value;
			renderConfigSection();
			const s = document.getElementById('config-repos-search');
			if (s) {
				s.focus();
				try {
					s.setSelectionRange(s.value.length, s.value.length);
				} catch {}
			}
		});
	}
	pane.querySelectorAll('[data-config-repo-row]').forEach((row) => {
		row.addEventListener('click', (e) => {
			if (e.target.closest('[data-config-repo-switch]')) return;
			configNavigate('repos', row.dataset.configRepoRow);
		});
	});
	pane.querySelectorAll('[data-config-repo-enabled]').forEach((cb) => {
		cb.addEventListener('click', (e) => e.stopPropagation());
		cb.addEventListener('change', async () => {
			const repo = cb.dataset.configRepoEnabled;
			const had = repo in (S.configData.repos || {});
			const prev = had
				? JSON.parse(JSON.stringify(S.configData.repos[repo]))
				: null;
			S.configData.repos = S.configData.repos || {};
			const cur = S.configData.repos[repo] || {};
			if (cb.checked) {
				delete cur.enabled;
			} else {
				cur.enabled = false;
			}
			if (Object.keys(cur).length === 0) {
				delete S.configData.repos[repo];
			} else {
				S.configData.repos[repo] = cur;
			}
			cb.disabled = true;
			const ok = await saveConfigGlobal({ stay: true });
			cb.disabled = false;
			if (ok) {
				renderConfigSection();
			} else {
				if (had) S.configData.repos[repo] = prev;
				else delete S.configData.repos[repo];
				cb.checked = !cb.checked;
			}
		});
	});
	pane.querySelectorAll('[data-config-tab],[data-goto-tab]').forEach(
		(btn) => {
			const goTab = () => {
				const tb = btn.dataset.configTab || btn.dataset.gotoTab;
				if (tb === S.configTab) return;
				const go = () => {
					S.configTab = tb;
					replaceUrl();
					renderConfigSection();
				};
				if (S.configDirty) {
					showDirtyModal(() => {
						S.configDirty = false;
						go();
					});
					return;
				}
				go();
			};
			btn.addEventListener('click', goTab);
			btn.addEventListener('keydown', (e) => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
					goTab();
				}
			});
		},
	);
	document.getElementById('cfg-back-repos')?.addEventListener('click', () => {
		configNavigate('repos', null);
	});
	document
		.getElementById('cfg-apply-all')
		?.addEventListener('click', wireApplyAll);
	wireDiscoveryValidation(pane);
	wireScanRows(pane);
	pane.querySelectorAll('[data-theme-opt]').forEach((btn) => {
		btn.addEventListener('click', () => {
			const v = btn.dataset.themeOpt;
			if (v !== 'light' && v !== 'dark' && v !== 'system') return;
			S.configData.ui = S.configData.ui || { theme: 'system' };
			S.configData.ui.theme = v;
			S.themeTrial = v;
			applyTheme(v === 'system' ? getSystemTheme() : v);
			markConfigDirty();
			renderConfigSection();
			pane.querySelector(`[data-theme-opt="${v}"]`)?.focus();
		});
	});
	pane.querySelectorAll('[data-palette-opt]').forEach((btn) => {
		btn.addEventListener('click', () => {
			const v = btn.dataset.paletteOpt;
			if (!['classic', 'violet', 'ocean', 'ember'].includes(v)) return;
			S.configData.ui = S.configData.ui || {
				theme: 'system',
				priorityScheme: 'classic',
			};
			S.configData.ui.priorityScheme = v;
			S.paletteTrial = v;
			applyPalette(v);
			markConfigDirty();
			renderConfigSection();
			pane.querySelector(`[data-palette-opt="${v}"]`)?.focus();
		});
	});
	document.getElementById('palette-follow')?.addEventListener('click', () => {
		S.configData.ui = S.configData.ui || {
			theme: 'system',
			priorityScheme: 'classic',
		};
		delete S.configData.ui.priorityScheme;
		S.paletteTrial = '__config';
		// follow config: if config is still classic default, keep it
		applyPalette(getConfigPalette());
		markConfigDirty();
		renderConfigSection();
	});
	document
		.getElementById('cfg-show-navstats')
		?.addEventListener('change', (e) => {
			S.configData.ui = S.configData.ui || {
				theme: 'system',
				priorityScheme: 'classic',
				showNavStats: true,
			};
			S.configData.ui.showNavStats = e.target.checked;
			updateChrome();
			markConfigDirty();
		});
	function writeSounds(next) {
		S.configData.ui = S.configData.ui || {
			theme: 'system',
			priorityScheme: 'classic',
			showNavStats: true,
		};
		S.configData.ui.sounds = {
			...(S.configData.ui.sounds || { ...DEFAULT_SOUNDS }),
			...next,
		};
		try {
			const cur = JSON.parse(localStorage.getItem(SOUND_KEY) || '{}');
			localStorage.setItem(
				SOUND_KEY,
				JSON.stringify({ ...cur, ...next }),
			);
		} catch {}
		markConfigDirty();
	}
	document
		.getElementById('cfg-sounds-enabled')
		?.addEventListener('change', (e) => {
			writeSounds({ enabled: e.target.checked });
			renderConfigSection();
		});
	document
		.getElementById('cfg-sounds-volume')
		?.addEventListener('input', (e) => {
			const v = parseFloat(e.target.value);
			if (Number.isFinite(v))
				writeSounds({ volume: Math.min(1, Math.max(0, v)) });
			const pct = document.getElementById('cfg-volume-pct');
			if (pct && Number.isFinite(v))
				pct.textContent = `${Math.round(Math.min(1, Math.max(0, v)) * 100)}%`;
			const mute = document.getElementById('cfg-volume-mute');
			if (mute) mute.textContent = v > 0 ? 'Mute' : 'Unmute';
		});
	document
		.getElementById('cfg-sounds-volume')
		?.addEventListener('change', () => renderConfigSection());
	document
		.getElementById('cfg-volume-mute')
		?.addEventListener('click', () => {
			const slider = document.getElementById('cfg-sounds-volume');
			const cur = parseFloat(slider?.value);
			const next = cur > 0 ? 0 : 0.5;
			writeSounds({ volume: next });
			renderConfigSection();
			// renderConfigSection restores the pre-render (dirty) slider value
			// over the fresh one — re-apply the intended value + label.
			const fresh = document.getElementById('cfg-sounds-volume');
			if (fresh) fresh.value = String(next);
			const pct = document.getElementById('cfg-volume-pct');
			if (pct) pct.textContent = `${Math.round(next * 100)}%`;
			const mute = document.getElementById('cfg-volume-mute');
			if (mute) mute.textContent = next > 0 ? 'Mute' : 'Unmute';
		});
	pane.querySelectorAll('[data-sounds-pack]').forEach((btn) => {
		btn.addEventListener('click', () => {
			const v = btn.dataset.soundsPack;
			if (v !== 'subtle' && v !== 'playful') return;
			writeSounds({ pack: v });
			renderConfigSection();
		});
	});
	for (const k of ['success', 'error', 'arrival', 'task']) {
		document
			.getElementById(`cfg-sounds-${k}`)
			?.addEventListener('change', (e) => {
				writeSounds({ [k]: e.target.checked });
			});
	}
	function soundBlockReason() {
		const p = resolveSoundPrefs(null);
		if (!(p.volume > 0)) return 'Volume is 0% — raise it or press Unmute';
		try {
			const AC = window.AudioContext || window.webkitAudioContext;
			if (!AC) return 'No audio available in this browser';
		} catch {
			return 'No audio available in this browser';
		}
		return null;
	}
	function soundContextNote() {
		const p = resolveSoundPrefs(null);
		const bits = [];
		if (!p.enabled)
			bits.push(
				'master is Off — real events stay silent, preview plays anyway',
			);
		try {
			if (document.hidden) bits.push('this tab is hidden');
		} catch {}
		try {
			if (matchMedia('(prefers-reduced-motion: reduce)').matches)
				bits.push('reduced motion is on');
		} catch {}
		return bits.length ? ` (${bits.join('; ')})` : '';
	}
	pane.querySelectorAll('[data-sounds-preview]').forEach((btn) => {
		btn.addEventListener('click', () => {
			const note = document.getElementById('sounds-preview-note');
			const blocked = soundBlockReason();
			if (blocked) {
				if (note) note.textContent = blocked;
				showToast(blocked, 3000);
				return;
			}
			try {
				const ok = playKind(btn.dataset.soundsPreview);
				if (note)
					note.textContent =
						ok === false
							? 'Preview produced no sound — check volume'
							: `Played ${btn.dataset.soundsPreview} (${resolveSoundPrefs(null).pack} pack)${soundContextNote()}`;
			} catch {
				if (note) note.textContent = 'Preview failed in this browser';
			}
		});
	});
	// arrow-key movement for radio-style segmented controls
	pane.querySelectorAll('[role="radiogroup"]').forEach((group) => {
		group.addEventListener('keydown', (e) => {
			if (
				![
					'ArrowLeft',
					'ArrowRight',
					'ArrowUp',
					'ArrowDown',
					'Home',
					'End',
				].includes(e.key)
			)
				return;
			const opts = [...group.querySelectorAll('[role="radio"]')];
			if (!opts.length) return;
			e.preventDefault();
			let i = opts.indexOf(document.activeElement);
			if (e.key === 'Home') i = 0;
			else if (e.key === 'End') i = opts.length - 1;
			else if (i < 0) i = 0;
			else
				i =
					(i +
						(e.key === 'ArrowLeft' || e.key === 'ArrowUp'
							? -1
							: 1) +
						opts.length) %
					opts.length;
			const next = opts[i];
			const attr = ['themeOpt', 'paletteOpt', 'soundsPack'].find(
				(k) => next.dataset[k] !== undefined,
			);
			next.click();
			// click handlers re-render the pane, replacing the focused node —
			// move focus to the same option in the fresh DOM.
			if (attr) {
				const sel = `[data-${attr.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}="${next.dataset[attr]}"]`;
				pane.querySelector(sel)?.focus();
			}
		});
	});
	const appearanceDirty = document.getElementById('cfg-appearance-dirty');
	if (appearanceDirty)
		appearanceDirty.textContent = S.configDirty
			? 'Unsaved changes — save below to share as the default'
			: '';
	if (S.themeTrial !== undefined) {
		const tc = document.getElementById('theme-caption');
		if (tc)
			tc.textContent = `Previewing ${S.themeTrial === 'system' ? 'system' : S.themeTrial === 'dark' ? 'Dark' : 'Light'} — save below to share as the default, Discard to revert`;
	}
	if (S.paletteTrial !== undefined) {
		const pc = document.getElementById('palette-caption');
		if (pc)
			pc.textContent = `Previewing ${S.paletteTrial === '__config' ? 'config' : S.paletteTrial} — save below to share as the default, Discard to revert`;
	}
	try {
		if (!window._gromSoundsListener) {
			window._gromSoundsListener = true;
			document.addEventListener('grom:sounds-changed', () => {
				if (S.view !== 'config') return;
				if (S.configDirty) return;
				if (!S.configData || !document.getElementById('configPane'))
					return;
				try {
					renderConfigSection();
				} catch {}
			});
		}
	} catch {}
	pane.querySelectorAll('[data-automation-tab]').forEach((btn) => {
		const goHubTab = () => {
			const tb = btn.dataset.automationTab;
			if (!['agents', 'templates', 'scan'].includes(tb)) return;
			if (tb === S.automationTab) return;
			S.automationTab = tb;
			pane.querySelectorAll('[data-automation-tab]').forEach((el) => {
				const on = el.dataset.automationTab === tb;
				el.classList.toggle('active', on);
				el.setAttribute('aria-selected', on ? 'true' : 'false');
			});
			pane.querySelectorAll('[data-automation-tabpane]').forEach((p) => {
				p.classList.toggle(
					'is-hidden',
					p.dataset.automationTabpane !== tb,
				);
			});
		};
		btn.addEventListener('click', goHubTab);
		btn.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				goHubTab();
			}
		});
	});
	document
		.getElementById('cfg-agent-preset')
		?.addEventListener('change', (e) => {
			const p = (S.agentPresetsCache.presets || {})[e.target.value];
			if (!p) return;
			document.getElementById('cfg-agent-command').value = p.command;
			document.getElementById('cfg-agent-args').value = (
				p.args || []
			).join('\n');
			document.getElementById('cfg-agent-cwd').value = p.cwd || '';
		});
	document
		.getElementById('cfg-scan-preset')
		?.addEventListener('change', (e) => {
			const p = (S.agentPresetsCache.presets || {})[e.target.value];
			if (!p) return;
			document.getElementById('cfg-scan-command').value = p.command;
			document.getElementById('cfg-scan-args').value = (
				p.args || []
			).join('\n');
		});
	const updateEffective = () => {
		const cmd = document.getElementById('cfg-agent-command');
		const args = document.getElementById('cfg-agent-args');
		const out = document.getElementById('cfg-agent-effective');
		if (cmd && args && out) {
			const first =
				(args.value || '')
					.split('\n')
					.map((s) => s.trim())
					.filter(Boolean)[0] || '{prompt}';
			out.textContent = `${cmd.value.trim() || 'agent'} ${first}${(args.value || '').split('\n').filter((s) => s.trim()).length > 1 ? ' …' : ''}`;
		}
		const sCmd = document.getElementById('cfg-scan-command');
		const sArgs = document.getElementById('cfg-scan-args');
		const sOut = document.getElementById('cfg-scan-effective');
		if (sCmd && sArgs && sOut) {
			const first =
				(sArgs.value || '')
					.split('\n')
					.map((s) => s.trim())
					.filter(Boolean)[0] || '{prompt}';
			sOut.textContent = `${sCmd.value.trim() || 'agent'} ${first}${(sArgs.value || '').split('\n').filter((s) => s.trim()).length > 1 ? ' …' : ''}`;
		}
		const ep = document.getElementById('cfg-scan-verifierEndpoint');
		const key = document.getElementById('cfg-scan-verifierApiKeyEnv');
		const model = document.getElementById('cfg-scan-verifierModel');
		const hint = document.getElementById('cfg-verifier-hint');
		if (ep && key && model && hint) {
			const epV = (ep.value || '').trim();
			const keyV = (key.value || '').trim();
			const modelV = (model.value || '').trim();
			const problems = [];
			if (epV && !/^https:\/\//.test(epV))
				problems.push('endpoint should start with https://');
			if (keyV && !/^[A-Z][A-Z0-9_]*$/.test(keyV))
				problems.push('key env looks like ENV_NAME (A-Z, 0-9, _)');
			if (modelV && /\s/.test(modelV))
				problems.push('model should have no spaces');
			const custom = epV || keyV;
			const base = custom
				? `Custom gateway → ${epV || 'endpoint from key'} · ${modelV || 'verifier model not set'}`
				: `Auto backend → TYPESAFE_API_KEY ? api.typesafe.ai : OPENCODE_API_KEY ? openai inference : off · ${modelV || 'verifier off until model set'}`;
			hint.textContent = problems.length
				? `${base} — ${problems.join('; ')}`
				: base;
			hint.classList.toggle('is-error', problems.length > 0);
			ep.classList.toggle('is-error', !!epV && !/^https:\/\//.test(epV));
			key.classList.toggle(
				'is-error',
				!!keyV && !/^[A-Z][A-Z0-9_]*$/.test(keyV),
			);
		}
		const am = document.getElementById('cfg-defaults-autofixModel');
		if (am)
			am.classList.toggle('is-error', /\s/.test((am.value || '').trim()));
	};
	[
		'cfg-agent-command',
		'cfg-agent-args',
		'cfg-scan-command',
		'cfg-scan-args',
		'cfg-scan-verifierEndpoint',
		'cfg-scan-verifierApiKeyEnv',
		'cfg-scan-verifierModel',
	].forEach((id) => {
		document.getElementById(id)?.addEventListener('input', updateEffective);
	});
	updateEffective();
	const copyText = async (id) => {
		const el = document.getElementById(id);
		if (!el) return;
		try {
			await navigator.clipboard.writeText(el.textContent || '');
			showToast('Copied');
		} catch {
			showToast('Copy failed');
		}
	};
	document
		.getElementById('cfg-agent-copy')
		?.addEventListener('click', () => copyText('cfg-agent-effective'));
	document
		.getElementById('cfg-scan-copy')
		?.addEventListener('click', () => copyText('cfg-scan-effective'));
	const tplPr = document.getElementById('cfg-tpl-pr');
	const tplIssues = document.getElementById('cfg-tpl-issues');
	const renderTplPreview = () => {
		const prPrev = document.getElementById('cfg-tpl-pr-preview');
		if (prPrev && tplPr) prPrev.innerHTML = mdToHtml(tplPr.value);
		const isPrev = document.getElementById('cfg-tpl-issues-preview');
		if (isPrev && tplIssues) isPrev.innerHTML = mdToHtml(tplIssues.value);
	};
	if (tplPr || tplIssues) {
		(async () => {
			try {
				const [prR, isR] = await Promise.all([
					fetch('/api/templates/pr').then((r) =>
						r.json().catch(() => ({})),
					),
					fetch('/api/templates/issues').then((r) =>
						r.json().catch(() => ({})),
					),
				]);
				if (tplPr && !tplPr.dataset.tplFilled) {
					if (typeof prR.content === 'string')
						tplPr.value = prR.content;
					else if (typeof prR.defaultContent === 'string')
						tplPr.value = prR.defaultContent;
					tplPr.dataset.tplFilled = '1';
				}
				if (tplIssues && !tplIssues.dataset.tplFilled) {
					if (typeof isR.content === 'string')
						tplIssues.value = isR.content;
					else if (typeof isR.defaultContent === 'string')
						tplIssues.value = isR.defaultContent;
					tplIssues.dataset.tplFilled = '1';
				}
				renderTplPreview();
			} catch {}
		})();
		// no stopPropagation here: at-target capture listeners run first in
		// Chrome and swallow same-node input listeners (preview would go dead)
		[tplPr, tplIssues].forEach((el) => {
			if (!el) return;
			el.addEventListener('input', renderTplPreview);
		});
		document
			.getElementById('cfg-tpl-save')
			?.addEventListener('click', async () => {
				const note = document.getElementById('cfg-tpl-note');
				const btn = document.getElementById('cfg-tpl-save');
				if (btn) btn.disabled = true;
				if (note) note.textContent = 'Saving…';
				try {
					const puts = [
						fetch('/api/templates/pr', {
							method: 'PUT',
							headers: { 'Content-Type': 'application/json' },
							body: JSON.stringify({
								content: tplPr ? tplPr.value : '',
							}),
						}),
						fetch('/api/templates/issues', {
							method: 'PUT',
							headers: { 'Content-Type': 'application/json' },
							body: JSON.stringify({
								content: tplIssues ? tplIssues.value : '',
							}),
						}),
					];
					const rs = await Promise.all(puts);
					const bad = rs.find((r) => !r.ok);
					if (note) {
						note.textContent = bad
							? `Save failed (${bad.status})`
							: 'Saved ✓';
						note.classList.toggle('is-error', !!bad);
						note.classList.toggle('is-ok', !bad);
					}
				} catch (e) {
					if (note)
						note.textContent = `Save failed: ${(e.message || String(e)).slice(0, 120)}`;
				} finally {
					if (btn) btn.disabled = false;
				}
			});
		document
			.getElementById('cfg-skill-install')
			?.addEventListener('click', async () => {
				const note = document.getElementById('cfg-skill-note');
				const btn = document.getElementById('cfg-skill-install');
				if (btn) btn.disabled = true;
				if (note) note.textContent = 'Installing…';
				try {
					// use the currently selected autofix preset, else saved default
					const sel =
						document.getElementById('cfg-agent-preset')?.value;
					const saved = S.configData?.defaults?.agent;
					const agent =
						sel && sel !== 'custom'
							? sel
							: typeof saved === 'string'
								? saved
								: saved?.command || 'opencode';
					const r = await fetch('/api/skill/install', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ agent }),
					});
					const j = await r.json().catch(() => ({}));
					if (note) {
						if (r.ok)
							note.textContent = `Installed ✓ ${j.path || ''}`;
						else
							note.textContent = `Install failed: ${(j.error || r.status).toString().slice(0, 160)}`;
					}
				} catch (e) {
					if (note)
						note.textContent = `Install failed: ${(e.message || String(e)).slice(0, 120)}`;
				} finally {
					if (btn) btn.disabled = false;
				}
			});
	}
	pane.querySelectorAll('[data-save-repo]').forEach((btn) => {
		btn.addEventListener('click', async () => {
			const card = btn.closest('[data-repo]');
			const out =
				card?.querySelector('[data-save-out]') ||
				pane.querySelector('[data-save-out]');
			const prio = pane.querySelector('[data-f="priorityLabels"]');
			const prioErr = pane.querySelector('[data-prio-error]');
			if (prio && prio.value.trim()) {
				try {
					JSON.parse(prio.value);
					if (prioErr) prioErr.classList.add('is-hidden');
				} catch (err) {
					if (prioErr) {
						prioErr.textContent =
							'priorityLabels must be valid JSON';
						prioErr.classList.remove('is-hidden');
					}
					if (out) out.textContent = 'Fix priorityLabels JSON first';
					return;
				}
			}
			btn.disabled = true;
			const old = btn.textContent;
			btn.textContent = 'Saving…';
			if (out) out.textContent = '';
			const ok = await saveConfigGlobal({ stay: true });
			btn.disabled = false;
			btn.textContent = old;
			if (ok) {
				if (out) out.textContent = 'Saved';
				if (card) {
					card.classList.add('save-flash');
					setTimeout(() => card.classList.remove('save-flash'), 800);
				}
			} else if (out) out.textContent = 'Save failed — see errors above';
		});
	});
	document
		.getElementById('cfg-create-repo')
		?.addEventListener('click', async () => {
			const btn = document.getElementById('cfg-create-repo');
			const repo = btn.dataset.repo;
			const path =
				document.getElementById('cfg-new-path')?.value.trim() || '';
			S.configData.repos = S.configData.repos || {};
			S.configData.repos[repo] = {};
			if (path) S.configData.repos[repo].path = path;
			S.configDirty = true;
			const ok = await saveConfigGlobal({ stay: true });
			if (ok) {
				S.configReposSearch = '';
				configNavigate('repos', repo);
			}
		});
	document
		.getElementById('cfg-add-repo-btn')
		?.addEventListener('click', async () => {
			const inp = document.getElementById('cfg-add-repo');
			const repo = inp?.value.trim();
			if (!repo || !repo.includes('/')) {
				alert('Use owner/repo format');
				return;
			}
			S.configData.repos = S.configData.repos || {};
			S.configData.repos[repo] = {};
			S.configDirty = true;
			await saveConfigGlobal({ stay: true });
			S.configReposSearch = '';
			configNavigate('repos', repo);
		});
	const raw = document.getElementById('cfg-raw');
	if (raw) {
		raw.addEventListener('input', () => {
			const b = document.getElementById('cfg-raw-banner');
			if (b) b.classList.toggle('is-visible', !!raw.value.trim());
			markConfigDirty();
		});
	}
	const scanIgnoreEl = document.getElementById('cfg-scan-ignore');
	if (scanIgnoreEl) {
		const syncIgnoreEmpty = () =>
			scanIgnoreEl
				.closest('.config-card')
				?.classList.toggle('is-empty', !scanIgnoreEl.value.trim());
		scanIgnoreEl.addEventListener('input', syncIgnoreEmpty);
	}
	const genBtn = document.getElementById('cfg-serve-token-generate');
	let genTimer = null;
	const tokenNote = () => pane.querySelector('#cfg-serve-token-err');
	if (genBtn) {
		genBtn.addEventListener('click', () => {
			const input = document.getElementById('cfg-serve-token');
			const clearCb = document.getElementById('cfg-serve-token-clear');
			if (clearCb) clearCb.checked = false;
			const bytes = new Uint8Array(32);
			crypto.getRandomValues(bytes);
			const hex = [...bytes]
				.map((b) => b.toString(16).padStart(2, '0'))
				.join('');
			if (input) {
				input.value = hex;
				markConfigDirty();
				syncTokenState();
			}
			try {
				navigator.clipboard.writeText(hex);
			} catch {}
			genBtn.textContent = 'Generated — save below to activate';
			if (genTimer) clearTimeout(genTimer);
			genTimer = setTimeout(() => {
				if (document.body.contains(genBtn))
					genBtn.textContent = 'Generate';
			}, 4000);
		});
	}
	const showBtn = document.getElementById('cfg-serve-token-show');
	if (showBtn) {
		showBtn.addEventListener('click', () => {
			const input = document.getElementById('cfg-serve-token');
			if (!input) return;
			const show = input.type === 'password';
			input.type = show ? 'text' : 'password';
			showBtn.textContent = show ? 'Hide' : 'Show';
			showBtn.setAttribute(
				'aria-label',
				show ? 'Hide token' : 'Show token',
			);
		});
	}
	function syncTokenState() {
		const input = document.getElementById('cfg-serve-token');
		const status = document.getElementById('cfg-token-status');
		const err = tokenNote();
		const v = (input?.value || '').trim();
		const copyBtn = document.getElementById('cfg-serve-token-copy');
		const revertBtn = document.getElementById('cfg-serve-token-revert');
		if (copyBtn) copyBtn.classList.toggle('is-hidden', !v);
		if (revertBtn) revertBtn.classList.toggle('is-hidden', !v);
		if (input) {
			const bad = v.length > 0 && v.length < 16;
			input.classList.toggle('is-error', bad);
			if (err) {
				err.textContent = bad
					? 'Check: tokens need at least 16 characters'
					: '';
				err.classList.toggle('is-hidden', !bad);
			}
		}
		if (status) {
			const dirty = S.configDirty;
			status.innerHTML = v
				? `<span class="pill pill--ok">New token entered</span><span class="meta">${dirty ? 'save below to activate' : ''}</span>`
				: `${S.configData.serve?.token ? '<span class="pill pill--ok">Saved in file</span>' : '<span class="pill pill--muted">Not set</span>'}<span class="meta">env <span class="mono">GROM_TOKEN</span> wins when set — then this input is ignored</span>`;
		}
		syncNetEffective();
	}
	function syncNetEffective() {
		const line = document.getElementById('cfg-net-effective');
		const env = S.configEnv || {};
		const fileHost =
			document.getElementById('cfg-serve-host')?.value.trim() ||
			S.configData.serve?.host ||
			'127.0.0.1';
		const filePort =
			document.getElementById('cfg-serve-port')?.value.trim() ||
			String(S.configData.serve?.port || 4747);
		const host = env.host || fileHost;
		const port = env.port || filePort;
		const hasFile =
			!!S.configData.serve?.token ||
			!!document.getElementById('cfg-serve-token')?.value.trim();
		const auth = env.hasToken
			? 'token (env GROM_TOKEN — file ignored)'
			: hasFile
				? 'token in file'
				: 'off';
		if (line)
			line.innerHTML = `Effective: <span class="mono">http://${esc(host)}:${esc(port)}</span> · auth: ${esc(auth)}${env.host || env.port ? ' · host/port from env' : ''}`;
		const portEl = document.getElementById('cfg-serve-port');
		const portErr = document.getElementById('cfg-serve-port-err');
		const p = Number(portEl?.value);
		const badPort =
			portEl &&
			(portEl.value.trim() === '' ||
				!Number.isInteger(p) ||
				p < 1 ||
				p > 65535);
		if (portEl) portEl.classList.toggle('is-error', !!badPort);
		if (portErr) {
			portErr.textContent = badPort ? 'Check: port must be 1–65535' : '';
			portErr.classList.toggle('is-hidden', !badPort);
		}
		const lanWarn = document.getElementById('cfg-lan-warn');
		const lanRisk = host === '0.0.0.0' && !env.hasToken && !hasFile;
		if (lanWarn) {
			lanWarn.textContent = lanRisk
				? 'Listening on all interfaces with no token — set a token or GROM_TOKEN, or switch back to 127.0.0.1.'
				: '';
			lanWarn.classList.toggle('is-hidden', !lanRisk);
		}
		const warn = document.getElementById('cfg-mcp-warn');
		const mcpOn =
			document.getElementById('cfg-mcp-enabled')?.checked || false;
		if (warn) {
			const risky =
				mcpOn && host === '0.0.0.0' && !env.hasToken && !hasFile;
			warn.textContent = risky
				? 'MCP would listen on all interfaces with no token — set a token first.'
				: '';
			warn.classList.toggle('is-hidden', !risky);
		}
	}
	document
		.getElementById('cfg-serve-token')
		?.addEventListener('input', () => {
			syncTokenState();
			markConfigDirty();
		});
	document.getElementById('cfg-serve-host')?.addEventListener('input', () => {
		syncNetEffective();
		markConfigDirty();
	});
	document.getElementById('cfg-serve-port')?.addEventListener('input', () => {
		syncNetEffective();
		markConfigDirty();
	});
	document
		.getElementById('cfg-mcp-enabled')
		?.addEventListener('change', () => {
			syncNetEffective();
			markConfigDirty();
		});
	document
		.getElementById('cfg-serve-token-copy')
		?.addEventListener('click', async () => {
			const input = document.getElementById('cfg-serve-token');
			const note = pane.querySelector('#cfg-serve-token-err');
			try {
				await navigator.clipboard.writeText(input?.value || '');
				if (note) {
					note.textContent = 'Copied to clipboard';
					note.classList.remove('is-hidden');
					note.classList.remove('is-error');
				}
			} catch {
				if (note) {
					note.textContent =
						'Copy failed — select the field and copy manually';
					note.classList.remove('is-hidden');
				}
			}
		});
	document
		.getElementById('cfg-serve-token-revert')
		?.addEventListener('click', () => {
			const input = document.getElementById('cfg-serve-token');
			if (input) {
				input.value = '';
				input.type = 'password';
				document.getElementById('cfg-serve-token-show').textContent =
					'Show';
			}
			syncTokenState();
			markConfigDirty();
			showToast('Reverted to saved token state');
		});
	document
		.getElementById('cfg-serve-token-save')
		?.addEventListener('click', async () => {
			const ok = await saveConfigGlobal();
			if (ok) {
				syncTokenState();
				syncNetEffective();
			}
		});
	document
		.getElementById('cfg-mcp-goto-host')
		?.addEventListener('click', () => {
			document.getElementById('cfg-serve-host')?.focus();
			document
				.getElementById('cfg-serve-host')
				?.scrollIntoView({ block: 'center' });
		});
	document
		.getElementById('cfg-mcp-test')
		?.addEventListener('click', async () => {
			const note = document.getElementById('cfg-mcp-test-note');
			const btn = document.getElementById('cfg-mcp-test');
			if (btn) btn.disabled = true;
			if (note) note.textContent = 'Pinging…';
			try {
				const r = await fetch('/api/mcp', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						jsonrpc: '2.0',
						id: 1,
						method: 'ping',
					}),
				});
				const j = await r.json().catch(() => ({}));
				if (note) {
					note.textContent = r.ok
						? 'MCP reachable — server answered ping'
						: `MCP test failed: ${j.error?.message || j.error || r.status}${r.status === 404 ? ' (disabled — toggle it on and save first)' : ''}`;
					note.classList.toggle('is-error', !r.ok);
				}
			} catch (e) {
				if (note) {
					note.textContent = `MCP test failed: ${(e.message || String(e)).slice(0, 120)}`;
					note.classList.add('is-error');
				}
			} finally {
				if (btn) btn.disabled = false;
			}
		});
	const depSel = pane.querySelector('[data-f="deploy.type"]');
	if (depSel) {
		const f = pane.querySelector('[data-deploy-fields]');
		const t = () => {
			if (f) f.classList.toggle('is-faded', depSel.value === 'none');
		};
		depSel.addEventListener('change', t);
		t();
	}
	// deploy environment picker (grom-85): one field set, many targets
	const envPick = pane.querySelector('[data-f="deployEnvPick"]');
	if (envPick && S.configRepo) {
		const uiFor = () => deployEnvUiFor(S.configRepo, (S.configData.repos || {})[S.configRepo] || {}, S.configData.defaults || {});
		envPick.addEventListener('change', () => {
			const ui = uiFor();
			ui.vals[ui.sel] = deployEnvReadFields(pane);
			ui.sel = envPick.value;
			ui.error = '';
			deployEnvWriteFields(pane, ui.vals[ui.sel] || { type: 'none' });
			deployEnvRefresh(pane, ui);
		});
		pane.querySelector('[data-deploy-fields]')?.addEventListener('input', () => {
			uiFor().dirty.add(uiFor().sel);
			markConfigDirty();
		});
		pane.querySelector('[data-deployenv-add]')?.addEventListener('click', () => {
			const ui = uiFor();
			ui.showAdd = true;
			ui.showRename = false;
			ui.error = '';
			deployEnvRefresh(pane, ui);
			pane.querySelector('#cfg-deployenv-name')?.focus();
		});
		pane.querySelector('[data-deployenv-cancel]')?.addEventListener('click', () => {
			const ui = uiFor();
			ui.showAdd = false;
			ui.error = '';
			deployEnvRefresh(pane, ui);
			envPick.focus();
		});
		const createEnv = () => {
			const ui = uiFor();
			const input = pane.querySelector('#cfg-deployenv-name');
			const name = (input?.value || '').trim();
			if (!DEPLOY_ENV_RE.test(name)) {
				ui.error = `"${name || '(blank)'}" won't work — use letters, numbers, - or _ (up to 32 characters).`;
				deployEnvRefresh(pane, ui);
				return;
			}
			if (name === 'default' || ui.envs.includes(name)) {
				ui.error = `"${name}" already exists — pick another name.`;
				deployEnvRefresh(pane, ui);
				return;
			}
			if (ui.envs.length >= 10) {
				ui.error = 'Ten environments is the cap — delete one first.';
				deployEnvRefresh(pane, ui);
				return;
			}
			ui.vals[ui.sel] = deployEnvReadFields(pane);
			ui.envs.push(name);
			ui.vals[name] = { ...ui.vals[ui.sel] };
			ui.dirty.add(name);
			ui.touched = true;
			ui.sel = name;
			ui.showAdd = false;
			ui.error = '';
			if (input) input.value = '';
			markConfigDirty();
			deployEnvWriteFields(pane, ui.vals[name]);
			deployEnvRefresh(pane, ui);
			envPick.focus();
			showToast(`Added ${name} — save to apply`);
		};
		pane.querySelector('[data-deployenv-create]')?.addEventListener('click', createEnv);
		pane.querySelector('#cfg-deployenv-name')?.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				createEnv();
			}
		});
		pane.querySelector('[data-deployenv-rename]')?.addEventListener('click', () => {
			const ui = uiFor();
			ui.showRename = true;
			ui.showAdd = false;
			ui.error = '';
			deployEnvRefresh(pane, ui);
			const input = pane.querySelector('#cfg-deployenv-rename');
			if (input) {
				input.value = ui.sel === 'default' ? '' : ui.sel;
				input.placeholder = ui.sel === 'default' ? 'production' : ui.sel;
				input.focus();
				input.select();
			}
		});
		pane.querySelector('[data-deployenv-renamecancel]')?.addEventListener('click', () => {
			const ui = uiFor();
			ui.showRename = false;
			ui.error = '';
			deployEnvRefresh(pane, ui);
			envPick.focus();
		});
		const renameEnv = () => {
			const ui = uiFor();
			const name = (pane.querySelector('#cfg-deployenv-rename')?.value || '').trim();
			if (name === ui.sel) {
				ui.showRename = false;
				ui.error = '';
				deployEnvRefresh(pane, ui);
				return;
			}
			if (!DEPLOY_ENV_RE.test(name)) {
				ui.error = `"${name || '(blank)'}" won't work — use letters, numbers, - or _ (up to 32 characters).`;
				deployEnvRefresh(pane, ui);
				return;
			}
			if (name === 'default' || ui.envs.includes(name) || (ui.origByEnv[name] && !ui.deleted.has(name))) {
				ui.error = `"${name}" already exists — pick another name.`;
				deployEnvRefresh(pane, ui);
				return;
			}
			if (ui.sel === 'default') {
				ui.vals.default = deployEnvReadFields(pane);
				ui.envs.push(name);
				ui.vals[name] = { ...ui.vals.default };
				ui.dirty.add(name);
				ui.vals.default = { type: 'none', host: '', dir: '', post: '', cmd: '', statusProbe: '' };
			} else {
				const old = ui.sel;
				ui.vals[old] = deployEnvReadFields(pane);
				ui.envs[ui.envs.indexOf(old)] = name;
				ui.vals[name] = ui.vals[old];
				delete ui.vals[old];
				if (ui.dirty.has(old)) {
					ui.dirty.delete(old);
					ui.dirty.add(name);
				}
				if (ui.origByEnv[old]) {
					ui.origByEnv[name] = ui.origByEnv[old];
					delete ui.origByEnv[old];
				}
			}
			ui.touched = true;
			ui.sel = name;
			ui.showRename = false;
			ui.error = '';
			markConfigDirty();
			deployEnvWriteFields(pane, ui.vals[name]);
			deployEnvRefresh(pane, ui);
			envPick.focus();
			showToast(`Renamed to ${name} — save to apply`);
		};
		pane.querySelector('[data-deployenv-renameapply]')?.addEventListener('click', renameEnv);
		pane.querySelector('#cfg-deployenv-rename')?.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				renameEnv();
			}
		});
		pane.querySelector('[data-deployenv-delete]')?.addEventListener('click', () => {
			const ui = uiFor();
			if (ui.sel === 'default') return;
			const gone = ui.sel;
			ui.envs = ui.envs.filter((e) => e !== gone);
			ui.deleted.add(gone);
			delete ui.vals[gone];
			ui.dirty.delete(gone);
			ui.touched = true;
			ui.sel = 'default';
			ui.error = '';
			markConfigDirty();
			deployEnvWriteFields(pane, ui.vals.default);
			deployEnvRefresh(pane, ui);
			showToast(`Removed ${gone} — save to apply`);
		});
	}
	const bugsSel = pane.querySelector('[data-f="bugs"]');
	const scmSel = pane.querySelector('[data-f="scm"]');
	[bugsSel, scmSel].forEach((sel) => {
		if (sel)
			sel.addEventListener('change', () =>
				sel.classList.toggle('input--inherit', !sel.value),
			);
	});
	const en = pane.querySelector('[data-f="enabled"]');
	if (en) {
		en.addEventListener('change', () => {
			const lab = pane.querySelector('[data-f="enabled"] + span');
			if (lab) {
				lab.textContent = en.checked ? 'Enabled' : 'Disabled';
				lab.classList.toggle('is-on', en.checked);
			}
		});
	}
	if (S.globalRepo && S.configSection === 'repos' && !S.configRepo) {
		pane.querySelector('.config-repo-row.focused')?.scrollIntoView({
			block: 'center',
		});
	}
	scheduleDockUpdate();
}

function wireScanRows(pane) {
	const summary = pane.querySelector('#cfg-scan-summary');
	const scheds = [
		...pane.querySelectorAll('[data-scan-cat-schedule]:not([data-f])'),
	];
	if (!scheds.length) return;
	const maxPerDay = () =>
		Number(pane.querySelector('#cfg-scan-maxPRsPerDay')?.value || 3);
	const update = () => {
		for (const sel of scheds) {
			const row = sel.closest('tr');
			const off = sel.value === 'off';
			if (row) row.classList.toggle('is-off', off);
			const k = sel.dataset.scanCatSchedule;
			const act = pane.querySelector(
				`[data-scan-cat-action="${k}"]:not([data-f])`,
			);
			if (act) act.classList.toggle('is-caution', act.value === 'pr');
		}
		if (summary) {
			const masterOff =
				pane.querySelector('#cfg-scan-enabled') &&
				!pane.querySelector('#cfg-scan-enabled').checked;
			if (masterOff) {
				summary.textContent =
					'Scanning disabled globally — nothing will run';
			} else {
				let push = 0,
					nightly = 0,
					pr = 0;
				for (const sel of scheds) {
					const v = sel.value;
					if (v === 'off') continue;
					if (v.includes('diff')) push++;
					if (v.includes('full')) nightly++;
					const k = sel.dataset.scanCatSchedule;
					const act = pane.querySelector(
						`[data-scan-cat-action="${k}"]:not([data-f])`,
					);
					if (act && act.value === 'pr') pr++;
				}
				const defectsOff = scheds.some(
					(s) =>
						s.dataset.scanCatSchedule === 'defects' &&
						s.value === 'off',
				);
				const cap = maxPerDay();
				summary.textContent = scheds.every((s) => s.value === 'off')
					? 'All categories off — nothing will run'
					: `${push} on push · ${nightly} nightly · ≤${cap} PRs/day${pr ? ` · ${pr} open PRs directly (cap ≤${cap}/day)` : ''}${defectsOff ? ' · billed defects off' : ''} · per-repo overrides may change this`;
			}
		}
	};
	scheds.forEach((s) => s.addEventListener('change', update));
	pane.querySelector('#cfg-scan-enabled')?.addEventListener('change', update);
	pane.querySelectorAll('[data-scan-cat-delete]:not([data-f])').forEach(
		(btn) =>
			btn.addEventListener('click', () => {
				const k = btn.dataset.scanCatDelete;
				if (S.configData.scan?.categories?.[k]) {
					delete S.configData.scan.categories[k];
					markConfigDirty();
					renderConfigSection();
					showToast(`Removed ${k} — save to apply`);
				}
			}),
	);
	const repoRows = [...pane.querySelectorAll('[data-f$=".schedule"]')]
		.map((el) => el.closest('tr'))
		.filter(Boolean);
	const seen = new Set();
	for (const row of repoRows) {
		if (seen.has(row)) continue;
		seen.add(row);
		const sched = row.querySelector('[data-f$=".schedule"]');
		const en = row.querySelector('[data-f$=".enabled"]');
		const act = row.querySelector('[data-f$=".action"]');
		const syncRepoRow = () => {
			const sv = sched?.value ?? '';
			const ev = en?.value ?? '';
			const off =
				sv === 'off' ||
				ev === 'false' ||
				(sv === '' && ev === '' && row.classList.contains('is-off'));
			row.classList.toggle('is-off', off);
			if (act) act.classList.toggle('is-caution', act.value === 'pr');
		};
		sched?.addEventListener('change', syncRepoRow);
		en?.addEventListener('change', syncRepoRow);
		act?.addEventListener('change', syncRepoRow);
	}
	pane.querySelectorAll('[data-scan-cat-action]:not([data-f])').forEach((a) =>
		a.addEventListener('change', update),
	);
	pane.querySelector('#cfg-scan-maxPRsPerDay')?.addEventListener(
		'input',
		update,
	);
	update();
}

function wireNotifyExtras(pane) {
	const fields = pane.querySelector('#cfg-notify-fields');
	if (fields && !fields.dataset.wired) {
		fields.dataset.wired = '1';
		fields.addEventListener('input', () => {
			stashNotifyBranch();
			markConfigDirty();
		});
		fields.addEventListener('change', () => {
			stashNotifyBranch();
			markConfigDirty();
		});
		fields.addEventListener('click', (e) => {
			if (e.target.closest('#cfg-notify-headers-add')) {
				e.preventDefault();
				const box = pane.querySelector('#cfg-notify-headers');
				if (!box) return;
				const row = document.createElement('div');
				row.className = 'config__header-row';
				row.innerHTML =
					'<input placeholder="Header name" aria-label="Header name" class="config-input"><input placeholder="value or $ENV_NAME" aria-label="Header value or environment variable" type="' +
					(notifyShowSecrets ? 'text' : 'password') +
					'" class="config-input"><button class="btn btn--slim config__header-remove" aria-label="Remove header">' +
					icon('x') +
					'</button>';
				box.appendChild(row);
				stashNotifyBranch();
				markConfigDirty();
			}
			if (e.target.closest('.config__header-remove')) {
				e.preventDefault();
				e.target.closest('.config__header-row')?.remove();
				stashNotifyBranch();
				markConfigDirty();
			}
		});
		fields.addEventListener('change', (e) => {
			if (e.target.closest('#cfg-notify-headers-show')) {
				notifyShowSecrets = e.target.checked;
				pane.querySelectorAll(
					'#cfg-notify-headers .config__header-row input:nth-child(2)',
				).forEach((el) => {
					el.type = notifyShowSecrets ? 'text' : 'password';
				});
			}
		});
	}
	pane.querySelector('#cfg-notify-test')?.addEventListener(
		'click',
		async () => {
			const note = pane.querySelector('#cfg-notify-test-note');
			const btn = pane.querySelector('#cfg-notify-test');
			if (btn) btn.disabled = true;
			if (note) note.textContent = 'Sending test…';
			try {
				const notifier = getNotifyFormValues();
				const r = await fetch('/api/notify/test', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ notifier }),
				});
				const j = await r.json().catch(() => ({}));
				if (note) {
					note.textContent = j.ok
						? `Test ok via ${j.via || 'channel'} — ${j.detail || ''}`
						: `Test failed (${j.via || 'channel'}): ${j.detail || r.status}`;
					note.classList.toggle('is-error', !j.ok);
					note.classList.toggle('is-ok', !!j.ok);
				}
			} catch (e) {
				if (note) {
					note.textContent = `Test failed: ${(e.message || String(e)).slice(0, 120)}`;
					note.classList.add('is-error');
				}
			} finally {
				if (btn) btn.disabled = false;
			}
		},
	);
	const pick = pane.querySelector('#cfg-notify-repo-pick');
	const mode = pane.querySelector('#cfg-notify-repo-mode');
	const preview = pane.querySelector('#cfg-notify-repo-preview');
	if (pick && !pick.dataset.wired) {
		pick.dataset.wired = '1';
		const repos = Object.keys(S.configData.repos || {}).sort();
		pick.innerHTML = repos.length
			? repos
					.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`)
					.join('')
			: '<option value="">No repos configured</option>';
		const syncPreview = () => {
			const repo = pick.value;
			if (!repo || !preview) return;
			const over = S.configData.repos?.[repo]?.notify;
			const eff = over !== undefined ? over : S.configData.notify;
			const label =
				over === undefined ? 'inherits global' : 'override set';
			preview.innerHTML = `${esc(repo)} → ${esc(typeof eff === 'string' ? eff : eff == null ? 'null (auto)' : JSON.stringify(eff))} <span class="meta">(${label})</span>`;
		};
		// the override key buttons embed the picked repo — refresh them too
		pick.addEventListener('change', () => {
			syncPreview();
			annotateFieldKeys();
		});
		syncPreview();
		pane.querySelector('#cfg-notify-repo-apply')?.addEventListener(
			'click',
			() => {
				const repo = pick.value;
				if (!repo) {
					showToast('No repo selected');
					return;
				}
				const m = mode?.value || 'inherit';
				S.configData.repos = S.configData.repos || {};
				S.configData.repos[repo] = S.configData.repos[repo] || {};
				if (m === 'inherit') delete S.configData.repos[repo].notify;
				else if (m === 'off') S.configData.repos[repo].notify = 'off';
				else {
					const g = S.configData.notify;
					S.configData.repos[repo].notify =
						g == null ? 'auto' : JSON.parse(JSON.stringify(g));
				}
				if (Object.keys(S.configData.repos[repo]).length === 0)
					delete S.configData.repos[repo];
				markConfigDirty();
				syncPreview();
				showToast(
					m === 'inherit'
						? `Cleared ${repo} override — save to apply`
						: `Set ${repo} override — save to apply`,
				);
			},
		);
	}
}

function wireDiscoveryValidation(pane) {
	const rootsEl = pane.querySelector('#cfg-scanRoots');
	const rootsNote = pane.querySelector('#cfg-roots-note');
	const hostsEl = pane.querySelector('#cfg-hosts');
	const hostsNote = pane.querySelector('#cfg-hosts-note');
	const scopeEl = pane.querySelector('#cfg-apply-scope');
	if (scopeEl) {
		const n = Object.keys(S.configData.repos || {}).length;
		scopeEl.textContent = n
			? `Will touch ${n} repo${n === 1 ? '' : 's'}`
			: 'No repos configured yet';
	}
	const validScm = new Set(['github', 'gitlab', 'bitbucket', 'forgejo']);
	const update = () => {
		if (rootsEl && rootsNote) {
			const lines = rootsEl.value
				.split('\n')
				.map((l) => l.trim())
				.filter(Boolean);
			rootsNote.textContent = lines.length
				? `${lines.length} root${lines.length === 1 ? '' : 's'} · depth 4`
				: 'No roots yet — add one per line, e.g. ~/code';
		}
		if (hostsEl && hostsNote) {
			const lines = hostsEl.value
				.split('\n')
				.map((l) => l.trim())
				.filter(Boolean);
			if (!lines.length) {
				hostsNote.textContent =
					'No host overrides — github.com works by default';
				return;
			}
			let bad = 0;
			for (const line of lines) {
				const parts = line.split('=').map((x) => x.trim());
				if (
					parts.length !== 2 ||
					!parts[0] ||
					!validScm.has((parts[1] || '').toLowerCase())
				)
					bad++;
			}
			const good = lines.length - bad;
			hostsNote.textContent = bad
				? `${good}/${lines.length} valid — ${bad} line${bad === 1 ? '' : 's'} need host=scm (github, gitlab, bitbucket, forgejo)`
				: `${lines.length} host${lines.length === 1 ? '' : 's'} valid`;
			hostsNote.classList.toggle('is-error', bad > 0);
		}
	};
	if (rootsEl) rootsEl.addEventListener('input', update);
	if (hostsEl) hostsEl.addEventListener('input', update);
	update();
}

export function wireApplyAll() {
	const dB = document.getElementById('cfg-defaults-bugs')?.value || 'github';
	const dS = document.getElementById('cfg-defaults-scm')?.value || 'github';
	const box = document.getElementById('modalBox');
	box.innerHTML = `<div class="pr__bulk-modal"><h3 class="config__modal-title">Apply defaults to all repos?</h3><div class="meta">Sets <span class="mono">bugs=${esc(dB)}</span> and <span class="mono">scm=${esc(dS)}</span> for every repo, overwriting per-repo overrides. Then click Save config.</div><div class="config__apply-note"><span class="mono">priorityLabels</span> and other keys are kept.</div><div class="repo__modal-actions"><button class="btn" id="aa-cancel">Cancel</button><button class="btn primary" id="aa-apply">Apply to all</button></div></div>`;
	document.getElementById('modal').classList.add('open');
	document.getElementById('aa-cancel').onclick = () =>
		document.getElementById('modal').classList.remove('open');
	document.getElementById('aa-apply').onclick = () => {
		const repos = S.configData.repos || {};
		let n = 0;
		for (const r of Object.keys(repos)) {
			repos[r] = { ...repos[r], bugs: dB, scm: dS };
			n++;
		}
		markConfigDirty();
		document.getElementById('modal').classList.remove('open');
		const out = document.getElementById('config-pane-out');
		if (out)
			out.innerHTML = `<div class="status-note">Applied bugs=${esc(dB)}, scm=${esc(dS)} to ${n} repos — click Save config.</div>`;
	};
}

export async function saveConfigGlobal(opts = {}) {
	const pane = document.getElementById('configPane');
	const out = opts.outEl || document.getElementById('config-pane-out');
	const setStatus = (msg, err) => {
		if (out)
			out.innerHTML = `<div class="status-note${err ? ' is-err' : ''}">${msg}</div>`;
	};
	setStatus('Saving…');
	const raw = document.getElementById('cfg-raw')?.value.trim() || '';
	let payload;
	if (raw) {
		try {
			payload = JSON.parse(raw);
		} catch (e) {
			setStatus(`<b>Raw JSON invalid:</b> ${esc(e.message)}`, true);
			return false;
		}
	} else {
		const scanRootsEl = document.getElementById('cfg-scanRoots');
		const scanRoots = scanRootsEl
			? scanRootsEl.value
					.split(/\n+/)
					.map((s) => s.trim())
					.filter(Boolean)
			: S.configData.scanRoots || [];
		const defaults = { ...(S.configData.defaults || {}) };
		const dBugsEl = document.getElementById('cfg-defaults-bugs');
		if (dBugsEl) defaults.bugs = dBugsEl.value;
		const dScmEl = document.getElementById('cfg-defaults-scm');
		if (dScmEl) defaults.scm = dScmEl.value;
		const dAutoEl = document.getElementById('cfg-defaults-autoDiscover');
		if (dAutoEl)
			defaults.autoDiscover =
				dAutoEl.type === 'checkbox'
					? dAutoEl.checked
					: dAutoEl.value === 'true';
		const dMaxEl = document.getElementById('cfg-defaults-max');
		if (dMaxEl) {
			const v = dMaxEl.value;
			if (v !== '' && v != null) {
				const n = parseInt(v, 10);
				if (!isNaN(n)) defaults.maxAutoDiscovered = n;
			}
		}
		const dAutofixEl = document.getElementById('cfg-defaults-autofixModel');
		if (dAutofixEl) defaults.autofixModel = dAutofixEl.value.trim() || null;
		const dPrGenEl = document.getElementById(
			'cfg-defaults-prGenerateModel',
		);
		if (dPrGenEl) defaults.prGenerateModel = dPrGenEl.value.trim() || null;
		const dIssueGenEl = document.getElementById(
			'cfg-defaults-issueGenerateModel',
		);
		if (dIssueGenEl)
			defaults.issueGenerateModel = dIssueGenEl.value.trim() || null;
		const dAutofixTimeoutEl = document.getElementById(
			'cfg-defaults-autofixTimeout',
		);
		if (dAutofixTimeoutEl) {
			const v = dAutofixTimeoutEl.value.trim();
			defaults.autofixTimeout = v || '15m';
		}
		const dMergeBlockEl = document.getElementById(
			'cfg-defaults-mergeBlock',
		);
		const dAutoRiskEl = document.getElementById(
			'cfg-defaults-autoMergeRisk',
		);
		const wantRisk = dAutoRiskEl
			? String(dAutoRiskEl.value || 'off')
					.trim()
					.toLowerCase()
			: null;
		if (dMergeBlockEl || dAutoRiskEl) {
			const want = dMergeBlockEl ? !!dMergeBlockEl.checked : undefined;
			const cur = defaults.merge;
			const applyRisk = (obj) => {
				if (wantRisk && wantRisk !== 'off')
					obj.autoMergeRisk = wantRisk;
				else delete obj.autoMergeRisk;
				return obj;
			};
			if (typeof cur === 'string' && cur !== '') {
				if (want || (wantRisk && wantRisk !== 'off')) {
					const next = { strategy: cur };
					if (want) next.blockOnChangesRequested = true;
					applyRisk(next);
					defaults.merge = next;
				} else defaults.merge = cur;
			} else if (cur && typeof cur === 'object') {
				const next = { ...cur };
				if (want !== undefined) {
					if (want) next.blockOnChangesRequested = true;
					else delete next.blockOnChangesRequested;
				}
				if (wantRisk !== null) applyRisk(next);
				if (!next.strategy) delete next.strategy;
				if (next.autoMergeRisk === 'off') delete next.autoMergeRisk;
				defaults.merge = Object.keys(next).length ? next : undefined;
				if (defaults.merge === undefined) delete defaults.merge;
			} else {
				const next = {};
				if (want) next.blockOnChangesRequested = true;
				if (wantRisk && wantRisk !== 'off')
					next.autoMergeRisk = wantRisk;
				if (Object.keys(next).length) defaults.merge = next;
			}
		}
		const dIncludeEl = document.getElementById(
			'cfg-defaults-includeScmIssues',
		);
		if (dIncludeEl) defaults.includeScmIssues = !!dIncludeEl.checked;
		const dGromEl = document.getElementById(
			'cfg-defaults-includeGromIssues',
		);
		if (dGromEl) defaults.includeGromIssues = !!dGromEl.checked;
		const dSyncModeEl = document.getElementById(
			'cfg-defaults-issueSyncMode',
		);
		const dSyncRepoEl = document.getElementById(
			'cfg-defaults-issueSyncRepo',
		);
		const dSyncIntEl = document.getElementById(
			'cfg-defaults-issueSyncInterval',
		);
		if (dSyncModeEl || dSyncRepoEl || dSyncIntEl) {
			const next = { ...(defaults.issueSync || {}) };
			if (dSyncModeEl) next.mode = dSyncModeEl.value;
			if (dSyncRepoEl) next.repo = dSyncRepoEl.value.trim() || null;
			if (dSyncIntEl && dSyncIntEl.value !== '')
				next.intervalMinutes = Number(dSyncIntEl.value);
			defaults.issueSync = next;
		}
		const dEnvsEl = document.getElementById('cfg-defaults-environments');
		if (dEnvsEl) {
			const list = dEnvsEl.value.split(/\n+/).map((x) => x.trim()).filter(Boolean);
			if (list.length) defaults.environments = [...new Set(list)];
			else delete defaults.environments;
		}
		const aCmdEl = document.getElementById('cfg-agent-command');
		if (aCmdEl) {
			const aCmd = aCmdEl.value.trim();
			if (aCmd) {
				const aArgs = (
					document.getElementById('cfg-agent-args')?.value || ''
				)
					.split(/\n+/)
					.map((s) => s.trim())
					.filter(Boolean);
				const aCwd =
					document.getElementById('cfg-agent-cwd')?.value.trim() ||
					'';
				const aSel = document.getElementById('cfg-agent-preset')?.value;
				const p =
					aSel && aSel !== 'custom'
						? (S.agentPresetsCache.presets || {})[aSel]
						: null;
				if (
					p &&
					p.command === aCmd &&
					JSON.stringify(p.args || []) === JSON.stringify(aArgs) &&
					(p.cwd || '') === (aCwd || '')
				)
					defaults.agent = aSel;
				else
					defaults.agent = {
						command: aCmd,
						args: aArgs,
						...(aCwd ? { cwd: aCwd } : {}),
					};
			} else defaults.agent = 'opencode';
		}
		const base = { ...(S.configData.repos || {}) };
		const card = pane ? pane.querySelector('[data-repo]') : null;
		if (card) {
			const repo = card.dataset.repo;
			const pathVal = card.querySelector('[data-f="path"]')?.value.trim();
			// grom-54: repo reference key — uppercase on save; empty = derived chip
			const keyVal =
				card
					.querySelector('[data-f="key"]')
					?.value.trim()
					.toUpperCase() || '';
			const merge = card.querySelector('[data-f="merge"]')?.value.trim();
			const bugs = card.querySelector('[data-f="bugs"]')?.value.trim();
			const scm = card.querySelector('[data-f="scm"]')?.value.trim();
			const prioRaw = card
				.querySelector('[data-f="priorityLabels"]')
				?.value.trim();
			const enabledEl = card.querySelector('[data-f="enabled"]');
			const enabled = enabledEl
				? enabledEl.checked
				: ((S.configData.repos || {})[repo] || {}).enabled !== false;
			const e = {};
			if (pathVal) e.path = pathVal;
			if (keyVal) e.key = keyVal;
			const mergeBlock = card.querySelector(
				'[data-f="mergeBlock"]',
			)?.checked;
			const mergeRisk =
				card
					.querySelector('[data-f="mergeRisk"]')
					?.value.trim()
					.toLowerCase() || '';
			if (mergeBlock || (mergeRisk && mergeRisk !== 'off'))
				e.merge = {
					...(merge ? { strategy: merge } : {}),
					...(mergeBlock ? { blockOnChangesRequested: true } : {}),
					...(mergeRisk && mergeRisk !== 'off'
						? { autoMergeRisk: mergeRisk }
						: {}),
				};
			else if (merge) e.merge = merge;
			if (bugs) e.bugs = bugs;
			if (scm) e.scm = scm;
			const scmIssues = card.querySelector(
				'[data-f="includeScmIssues"]',
			)?.value;
			if (scmIssues === 'true') e.includeScmIssues = true;
			else if (scmIssues === 'false') e.includeScmIssues = false;
			const gromIssues = card.querySelector(
				'[data-f="includeGromIssues"]',
			)?.value;
			if (gromIssues === 'true') e.includeGromIssues = true;
			else if (gromIssues === 'false') e.includeGromIssues = false;
			const syncMode = card
				.querySelector('[data-f="issueSyncMode"]')
				?.value.trim();
			const syncRepo = card
				.querySelector('[data-f="issueSyncRepo"]')
				?.value.trim();
			const syncInt = card
				.querySelector('[data-f="issueSyncInterval"]')
				?.value.trim();
			if (syncMode || syncRepo || syncInt) {
				const next = {};
				if (syncMode) next.mode = syncMode;
				if (syncRepo) next.repo = syncRepo;
				if (syncInt) next.intervalMinutes = Number(syncInt);
				e.issueSync = next;
			}
			if (enabled === false) e.enabled = false;
			const autofixModelVal = card
				.querySelector('[data-f="autofixModel"]')
				?.value.trim();
			if (autofixModelVal) e.autofixModel = autofixModelVal;
			const prGenVal = card
				.querySelector('[data-f="prGenerateModel"]')
				?.value.trim();
			if (prGenVal) e.prGenerateModel = prGenVal;
			const issueGenVal = card
				.querySelector('[data-f="issueGenerateModel"]')
				?.value.trim();
			if (issueGenVal) e.issueGenerateModel = issueGenVal;
			const autofixTimeoutVal = card
				.querySelector('[data-f="autofixTimeout"]')
				?.value.trim();
			if (autofixTimeoutVal) e.autofixTimeout = autofixTimeoutVal;
			if (prioRaw) {
				try {
					const parsed = JSON.parse(prioRaw);
					if (
						parsed &&
						typeof parsed === 'object' &&
						Object.keys(parsed).length
					)
						e.priorityLabels = parsed;
				} catch {
					e.priorityLabels = prioRaw;
				}
			}
			// grom-85: one field set edits the picked env target — stash it, then compose deploy/deployByEnv/environments
			const dui = deployEnvUiFor(repo, (S.configData.repos || {})[repo] || {}, S.configData.defaults || {});
			dui.vals[dui.sel] = deployEnvReadFields(card);
			const pruneDeploy = (o) => {
				const p = {};
				if (o.type) p.type = o.type;
				for (const k of ['host', 'dir', 'post', 'cmd', 'statusProbe']) if (o[k]) p[k] = o[k];
				return p;
			};
			const defPruned = pruneDeploy(dui.vals.default || {});
			if (defPruned.type && defPruned.type !== 'none') e.deploy = defPruned;
			if (dui.touched && dui.envs.length) e.environments = [...dui.envs];
			const _byEnv = {};
			for (const env of dui.envs) {
				if (dui.dirty.has(env)) {
					const p = pruneDeploy(dui.vals[env] || {});
					if (p.type && p.type !== 'none') _byEnv[env] = p;
				} else if (dui.origByEnv[env]) _byEnv[env] = dui.origByEnv[env];
			}
			for (const [env, val] of Object.entries(dui.origByEnv)) if (!(env in _byEnv) && !dui.deleted.has(env)) _byEnv[env] = val;
			if (Object.keys(_byEnv).length) e.deployByEnv = _byEnv;
			// per-repo scan override (including limits + per-category with inherit)
			const scanEnabledVal = card.querySelector(
				'[data-f="scan.enabled"]',
			)?.value;
			const scanKeepVal = card.querySelector(
				'[data-f="scan.keepPromoted"]',
			)?.value;
			const scanLimitDayVal = card
				.querySelector('[data-f="scan.limits.maxPRsPerDay"]')
				?.value.trim();
			const scanLimitTickVal = card
				.querySelector('[data-f="scan.limits.maxPRsPerTick"]')
				?.value.trim();
			const scanIgnoreEl = card.querySelector(
				'[data-f="scan.ignorePatterns"]',
			);
			const scanIgnoreRaw = scanIgnoreEl
				? scanIgnoreEl.value
						.split('\n')
						.map((s) => s.trim())
						.filter(Boolean)
				: [];
			const scanIgnoreSeen = new Set();
			const scanIgnoreDeduped = [];
			for (const p of scanIgnoreRaw) {
				if (!scanIgnoreSeen.has(p)) {
					scanIgnoreSeen.add(p);
					scanIgnoreDeduped.push(p);
				}
			}
			const existingIgnore =
				S.configData.repos?.[repo]?.scan?.ignorePatterns || [];
			const ignoreChanged = scanIgnoreEl
				? JSON.stringify(scanIgnoreDeduped) !==
					JSON.stringify(existingIgnore)
				: false;
			// collect per-category overrides from this card
			const perCatNodes = card.querySelectorAll(
				'[data-f^="scan.categories."]',
			);
			let hasPerCatOverride = false;
			const perCatOverride = {};
			perCatNodes.forEach((el) => {
				const attr = el.getAttribute('data-f'); // e.g. scan.categories.doc-drift.enabled
				const m = attr.match(
					/^scan\.categories\.(.+)\.(enabled|schedule|action|minConfidence|minSeverity|verifierModel|verifierBatch)$/,
				);
				if (!m) return;
				const cat = m[1],
					field = m[2];
				const val = el.value;
				if (val !== '' && val != null) {
					hasPerCatOverride = true;
					if (!perCatOverride[cat]) perCatOverride[cat] = {};
					if (field === 'enabled')
						perCatOverride[cat][field] = val === 'true';
					else if (field === 'verifierBatch')
						perCatOverride[cat][field] = val === 'true';
					else if (field === 'verifierModel')
						perCatOverride[cat][field] = val.trim() || null;
					else if (field === 'minSeverity')
						perCatOverride[cat][field] =
							val === 'none' ? null : val;
					else perCatOverride[cat][field] = val;
				}
			});
			const scanVerifierVal =
				card
					.querySelector('[data-f="scan.verifierModel"]')
					?.value.trim() || '';
			const scanVBatchVal =
				card.querySelector('[data-f="scan.verifierBatch"]')?.value ||
				'';
			const hasScanOverride =
				scanEnabledVal !== '' ||
				scanKeepVal !== '' ||
				scanVerifierVal !== '' ||
				scanVBatchVal !== '' ||
				(scanLimitDayVal !== '' && scanLimitDayVal != null) ||
				(scanLimitTickVal !== '' && scanLimitTickVal != null) ||
				hasPerCatOverride ||
				ignoreChanged ||
				scanIgnoreDeduped.length > 0;
			const existingScan = S.configData.repos?.[repo]?.scan || null;
			if (hasScanOverride) {
				e.scan = {};
				// start from existingScan only if we want to preserve other keys? But spec says only non-inherit keys written.
				// So we only write what user explicitly set; don't copy stale keys.
				if (scanEnabledVal === 'true') e.scan.enabled = true;
				else if (scanEnabledVal === 'false') e.scan.enabled = false;
				if (scanVerifierVal) e.scan.verifierModel = scanVerifierVal;
				if (scanVBatchVal === 'true') e.scan.verifierBatch = true;
				else if (scanVBatchVal === 'false')
					e.scan.verifierBatch = false;
				if (scanKeepVal === 'true') e.scan.keepPromoted = true;
				else if (scanKeepVal === 'false') e.scan.keepPromoted = false;
				if (scanLimitDayVal !== '' && scanLimitDayVal != null) {
					const n = parseInt(scanLimitDayVal, 10);
					if (!isNaN(n) && n >= 1) {
						e.scan.limits = {
							...(e.scan.limits || {}),
							maxPRsPerDay: n,
						};
					}
				}
				if (scanLimitTickVal !== '' && scanLimitTickVal != null) {
					const n = parseInt(scanLimitTickVal, 10);
					if (!isNaN(n) && n >= 1) {
						e.scan.limits = {
							...(e.scan.limits || {}),
							maxPRsPerTick: n,
						};
					}
				}
				// also preserve the other limit side if one side was inherited but we set the other? Already handled via e.scan.limits
				// if both limits not set, don't create limits
				if (scanIgnoreDeduped.length > 0) {
					e.scan.ignorePatterns = [...scanIgnoreDeduped];
				} else if (ignoreChanged) {
					// cleared to empty — don't write key so global only applies; fall through without adding
				}
				if (hasPerCatOverride) {
					e.scan.categories = { ...perCatOverride };
				}
				if (Object.keys(e.scan).length === 0) delete e.scan;
				else {
					// if limits has only one side set but existingScan had other side, we keep existing? No — inherit means global, so don't carry over.
					// keep as is.
				}
			} else if (existingScan) {
				// preserve existing scan if user didn't touch scan overrides
				e.scan = { ...existingScan };
				if (ignoreChanged && scanIgnoreDeduped.length === 0)
					delete e.scan.ignorePatterns;
				if (Object.keys(e.scan).length === 0) delete e.scan;
				else if (
					e.scan.ignorePatterns &&
					e.scan.ignorePatterns.length === 0
				)
					delete e.scan.ignorePatterns;
			}
			base[repo] = e;
		}
		// hosts / serve / notify (network & notifications)
		let hosts = { ...(S.configData.hosts || {}) };
		const hostsEl = document.getElementById('cfg-hosts');
		if (hostsEl) {
			hosts = {};
			const lines = hostsEl.value
				.split(/\n+/)
				.map((l) => l.trim())
				.filter(Boolean);
			for (const line of lines) {
				const [h, scm] = line.split('=').map((x) => x.trim());
				if (h && scm) hosts[h] = scm.toLowerCase();
			}
		}
		let serve = {
			...(S.configData.serve || { host: '127.0.0.1', port: 4747 }),
		};
		const serveHostEl = document.getElementById('cfg-serve-host');
		const servePortEl = document.getElementById('cfg-serve-port');
		const serveTokenEl = document.getElementById('cfg-serve-token');
		if (serveHostEl) serve.host = serveHostEl.value.trim() || '127.0.0.1';
		if (servePortEl) {
			const p = parseInt(servePortEl.value, 10);
			if (!isNaN(p)) serve.port = p;
		}
		if (serveTokenEl) {
			const v = serveTokenEl.value;
			// empty + was masked means unchanged — keep existing; explicit empty when no token means null; if user typed, use it; if user cleared a previously set token (input empty but no longer masked?) we need to allow clearing.
			// We treat: if input has value → set to that value; else if previously had token and input is empty → check if user cleared intentionally via a data attribute? Simple: empty with existing token means keep — to clear, user must delete and we provide a clear button. For now: empty means keep existing.
			// Instead we use: if input value is non-empty → new token; if input is empty and there was no token → null; if input empty and there was token → keep.
			if (v && v.trim()) serve.token = v.trim();
			else if (!v && !S.configData.serve?.token) serve.token = null;
			else if (!v && S.configData.serve?.token) {
				/* keep existing — to clear, handle below */
			}
			// allow explicit clear via a future clear checkbox — for now if user wants to clear, they can enter a single space? We add handling for empty + input was focused and cleared: if they delete the masked placeholder? Simpler: if they want to clear, they can manually edit config file or we add a checkbox.
		}
		// handle explicit clear: if token input is empty and user checked a clear flag (we add a tiny link)
		const clearCb = document.getElementById('cfg-serve-token-clear');
		if (clearCb && clearCb.checked) serve.token = null;
		let mcp = { ...(S.configData.mcp || { enabled: false }) };
		const mcpEl = document.getElementById('cfg-mcp-enabled');
		if (mcpEl) mcp.enabled = mcpEl.checked;
		let notify = S.configData.notify;
		const notifyTypeEl = document.getElementById('cfg-notify-type');
		if (notifyTypeEl) {
			notify = getNotifyFormValues();
		}
		// scan global (visible only on scanning tab, but always save if present)
		let scan = {
			...(S.configData.scan || {
				enabled: false,
				agent: 'opencode',
				model: null,
				maxFindingsPerScan: 5,
				limits: { maxPRsPerDay: 3, maxPRsPerTick: 2 },
				daemon: { intervalMinutes: 60, chunkSize: 50 },
				ignorePatterns: [],
				categories: {},
			}),
		};
		const scanEnabledEl = document.getElementById('cfg-scan-enabled');
		if (scanEnabledEl) scan.enabled = scanEnabledEl.checked;
		const scanKeepEl = document.getElementById('cfg-scan-keepPromoted');
		if (scanKeepEl) scan.keepPromoted = scanKeepEl.checked;
		const scanMaxEl = document.getElementById('cfg-scan-max');
		if (scanMaxEl) {
			const v = parseInt(scanMaxEl.value, 10);
			if (!isNaN(v) && v >= 1) scan.maxFindingsPerScan = v;
		}
		const scanModelEl = document.getElementById('cfg-scan-model');
		if (scanModelEl) scan.model = scanModelEl.value.trim() || null;
		const scanVerifierEl = document.getElementById(
			'cfg-scan-verifierModel',
		);
		if (scanVerifierEl)
			scan.verifierModel = scanVerifierEl.value.trim() || null;
		const scanVBatchEl = document.getElementById('cfg-scan-verifierBatch');
		if (scanVBatchEl) scan.verifierBatch = scanVBatchEl.value === 'true';
		const scanVerifierEpEl = document.getElementById(
			'cfg-scan-verifierEndpoint',
		);
		if (scanVerifierEpEl)
			scan.verifierEndpoint = scanVerifierEpEl.value.trim() || null;
		const scanVerifierKeyEl = document.getElementById(
			'cfg-scan-verifierApiKeyEnv',
		);
		if (scanVerifierKeyEl)
			scan.verifierApiKeyEnv = scanVerifierKeyEl.value.trim() || null;
		const scanIgnoreEl = document.getElementById('cfg-scan-ignore');
		if (scanIgnoreEl)
			scan.ignorePatterns = scanIgnoreEl.value
				.split(/\n+/)
				.map((s) => s.trim())
				.filter(Boolean);
		const scanIntervalEl = document.getElementById('cfg-scan-interval');
		const scanChunkEl = document.getElementById('cfg-scan-chunk');
		if (scanIntervalEl || scanChunkEl) {
			scan.daemon = {
				...(scan.daemon || { intervalMinutes: 60, chunkSize: 50 }),
			};
			if (scanIntervalEl) {
				const v = parseInt(scanIntervalEl.value, 10);
				if (!isNaN(v)) scan.daemon.intervalMinutes = v;
			}
			if (scanChunkEl) {
				const v = parseInt(scanChunkEl.value, 10);
				if (!isNaN(v)) scan.daemon.chunkSize = v;
			}
		}
		const scanLimitDayEl = document.getElementById('cfg-scan-maxPRsPerDay');
		const scanLimitTickEl = document.getElementById(
			'cfg-scan-maxPRsPerTick',
		);
		if (scanLimitDayEl || scanLimitTickEl) {
			scan.limits = {
				...(scan.limits || { maxPRsPerDay: 3, maxPRsPerTick: 2 }),
			};
			if (scanLimitDayEl) {
				const v = parseInt(scanLimitDayEl.value, 10);
				if (!isNaN(v) && v >= 1) scan.limits.maxPRsPerDay = v;
			}
			if (scanLimitTickEl) {
				const v = parseInt(scanLimitTickEl.value, 10);
				if (!isNaN(v) && v >= 1) scan.limits.maxPRsPerTick = v;
			}
		}
		const scanCmdEl = document.getElementById('cfg-scan-command');
		const scanArgsEl = document.getElementById('cfg-scan-args');
		const scanPresetEl = document.getElementById('cfg-scan-preset');
		if (scanCmdEl) {
			const cmd = scanCmdEl.value.trim();
			const args = (scanArgsEl?.value || '')
				.split(/\n+/)
				.map((s) => s.trim())
				.filter(Boolean);
			const sel = scanPresetEl?.value;
			const p =
				sel && sel !== 'custom'
					? (S.agentPresetsCache.presets || {})[sel]
					: null;
			if (
				p &&
				p.command === cmd &&
				JSON.stringify(p.args || []) === JSON.stringify(args)
			)
				scan.agent = sel;
			else if (cmd) scan.agent = { command: cmd, args: args };
			else scan.agent = 'opencode';
		}
		// categories (global scanning tab uses data-scan-cat-* attributes; per-repo also uses data-f but we handle global here)
		// detect if we're on global scanning tab (no data-f categories); otherwise per-repo save handled below
		const isGlobalScanning = !!document.getElementById('cfg-scan-enabled');
		if (isGlobalScanning) {
			const catEls = document.querySelectorAll(
				'[data-scan-cat-schedule]:not([data-f])',
			);
			if (catEls.length) {
				scan.categories = { ...(scan.categories || {}) };
				catEls.forEach((el) => {
					const k = el.dataset.scanCatSchedule;
					const sched = el.value || 'off';
					const enabled = sched !== 'off';
					const action =
						document.querySelector(`[data-scan-cat-action="${k}"]`)
							?.value || 'issue';
					const minConf =
						document.querySelector(`[data-scan-cat-minconf="${k}"]`)
							?.value || 'medium';
					const vModel =
						document
							.querySelector(`[data-scan-cat-verifier="${k}"]`)
							?.value.trim() || null;
					const vBatchRaw = document.querySelector(
						`[data-scan-cat-vbatch="${k}"]`,
					)?.value;
					const vBatch =
						vBatchRaw === 'true'
							? true
							: vBatchRaw === 'false'
								? false
								: true;
					scan.categories[k] = {
						enabled,
						schedule: sched,
						action,
						minConfidence: minConf,
						minSeverity:
							document.querySelector(
								`[data-scan-cat-minsev="${k}"]`,
							)?.value || null,
						verifierModel: vModel,
						verifierBatch: vBatch,
					};
				});
				// any schedule row not yet captured (should not happen — loop above covers all)
				document
					.querySelectorAll('[data-scan-cat-schedule]:not([data-f])')
					.forEach((el) => {
						const k = el.dataset.scanCatSchedule;
						if (!scan.categories[k])
							scan.categories[k] = {
								enabled: el.value !== 'off',
								schedule: el.value,
								action:
									document.querySelector(
										`[data-scan-cat-action="${k}"]`,
									)?.value || 'issue',
								minConfidence:
									document.querySelector(
										`[data-scan-cat-minconf="${k}"]`,
									)?.value || 'medium',
								minSeverity:
									document.querySelector(
										`[data-scan-cat-minsev="${k}"]`,
									)?.value || null,
							};
					});
			} else {
				// fallback for global tab when categories rendered with data-scan-cat-* but not :not filter
				const fallbackEls = document.querySelectorAll(
					'[data-scan-cat-schedule]',
				);
				if (fallbackEls.length && !card) {
					scan.categories = { ...(scan.categories || {}) };
					fallbackEls.forEach((el) => {
						const k =
							el.dataset.scanCatSchedule ||
							el.dataset.scanCatEnabled;
						if (card && card.contains(el)) return; // skip per-repo rows when saving global but per-repo card present?
						const sched =
							document.querySelector(
								`[data-scan-cat-schedule="${k}"]`,
							)?.value || 'off';
						const enabled = sched !== 'off';
						const action =
							document.querySelector(
								`[data-scan-cat-action="${k}"]`,
							)?.value || 'issue';
						const minConf =
							document.querySelector(
								`[data-scan-cat-minconf="${k}"]`,
							)?.value || 'medium';
						const vModel =
							document
								.querySelector(
									`[data-scan-cat-verifier="${k}"]`,
								)
								?.value.trim() || null;
						const vBatchRaw = document.querySelector(
							`[data-scan-cat-vbatch="${k}"]`,
						)?.value;
						const vBatch =
							vBatchRaw === 'true'
								? true
								: vBatchRaw === 'false'
									? false
									: true;
						scan.categories[k] = {
							enabled,
							schedule: sched,
							action,
							minConfidence: minConf,
							minSeverity:
								document.querySelector(
									`[data-scan-cat-minsev="${k}"]`,
								)?.value || null,
							verifierModel: vModel,
							verifierBatch: vBatch,
						};
					});
				}
			}
		}
		// per-repo notify in detail card (data-f="notify")
		const perNotifyEl = pane
			? pane.querySelector('[data-f="notify"]')
			: null;
		if (perNotifyEl && card) {
			const repo = card.dataset.repo;
			const raw = perNotifyEl.value.trim();
			if (raw) {
				try {
					base[repo].notify = JSON.parse(raw);
				} catch {
					// try to keep as string if not json (for auto/off)
					if (raw === 'auto' || raw === 'off' || raw === 'null')
						base[repo].notify = raw === 'null' ? null : raw;
					else base[repo].notify = raw;
				}
			} else {
				if (base[repo]) delete base[repo].notify;
			}
		}
		if (card) {
			const repo = card.dataset.repo;
			const sndEnabled =
				card.querySelector('[data-f="sounds.enabled"]')?.value ?? '';
			const sndPack =
				card.querySelector('[data-f="sounds.pack"]')?.value.trim() ??
				'';
			if (sndEnabled !== '' || sndPack !== '') {
				const next = {};
				if (sndEnabled === 'true') next.enabled = true;
				else if (sndEnabled === 'false') next.enabled = false;
				if (sndPack === 'subtle' || sndPack === 'playful')
					next.pack = sndPack;
				if (Object.keys(next).length) base[repo].sounds = next;
				else if (base[repo]) delete base[repo].sounds;
			} else if (base[repo] && base[repo].sounds) {
				delete base[repo].sounds;
			}
		}
		const ui = {
			...(S.configData.ui || {
				theme: 'system',
				priorityScheme: 'classic',
				showNavStats: true,
			}),
		};
		if (
			ui.theme == null ||
			ui.theme === '' ||
			!['light', 'dark', 'system'].includes(ui.theme)
		)
			ui.theme = 'system';
		if (
			ui.priorityScheme == null ||
			ui.priorityScheme === '' ||
			!['classic', 'violet', 'ocean', 'ember'].includes(ui.priorityScheme)
		)
			ui.priorityScheme = 'classic';
		if (ui.showNavStats == null) ui.showNavStats = true;
		else ui.showNavStats = !!ui.showNavStats;
		payload = {
			scanRoots,
			hosts,
			serve,
			mcp,
			notify,
			repos: base,
			defaults,
			scan,
			ui,
		};
	}
	try {
		const r = await fetch('/api/config', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(payload),
		});
		const j = await r.json();
		if (!r.ok) {
			setStatus(
				`<b>Validation failed:</b><br>${(j.errors || [j.error]).map(esc).join('<br>')}`,
				true,
			);
			return false;
		}
		if (j.config) S.configData = j.config;
		S.configSnapshot = JSON.parse(JSON.stringify(S.configData));
		S.configDirty = false;
		try {
			applyTheme(resolveTheme());
		} catch {}
		setStatus(
			'Saved ✓ — auth ' +
				(S.configData.serve?.token ? 'enabled' : 'disabled') +
				' (reload to apply)',
		);
		updateConfigSaveBar();
		checkAuth();
		return true;
	} catch (e) {
		setStatus(`Save failed: ${esc(e.message)}`, true);
		return false;
	}
}
