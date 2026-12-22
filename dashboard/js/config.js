// config.js — config views (rail, sections, save) (GH #115: split from dashboard/index.html).
import { S, $app } from './state.js';
import {
	esc,
	mdToHtml,
	normalizeMergeConfigClient,
	mergeConfigWithDefaultsClient,
} from './utils.js';
import { highlightCodeBlocks } from './highlight.js';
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
import { wireShellLog, stopShellPoll } from './shell-log.js';
import { wireCleanup, stopCleanupPoll } from './cleanup.js';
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
import { emptyState } from './empty-state.js';
import { ensureView, clone, fragFromHtml, isViewReady } from './template.js';
import {
	armCopyFeedback,
	copyWithFeedback,
	flashCopied,
} from './copy-feedback.js';

export function cfgLabel(t, forId) {
	return `<label class="config-label"${forId ? ` for="${forId}"` : ''}>${t}</label>`;
}

function parseFlakyChecks(v) {
	return [
		...new Set(
			String(v || '')
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean),
		),
	];
}

// Deploy-tab environment editor (grom-85). The tab shows one set of deploy
// fields bound to a picked environment; selection + per-env drafts live here
// until Save. Rebuilt when the repo or S.configData identity changes, so tab
// switches (same object) keep drafts while saves/loads start fresh.
let _deployEnvUi = null;

const DEPLOY_ENV_RE = /^[A-Za-z0-9][A-Za-z0-9-_]{0,31}$/;

function deployEnvUiFor(repo, v, dflts) {
	if (
		_deployEnvUi &&
		_deployEnvUi.repo === repo &&
		_deployEnvUi.data === S.configData
	)
		return _deployEnvUi;
	const globalDeploy =
		dflts.deploy && typeof dflts.deploy === 'object' ? dflts.deploy : {};
	const defVals = {
		type: 'none',
		host: '',
		dir: '',
		post: '',
		cmd: '',
		statusProbe: '',
		statusProbeGit: false,
		auto: false,
		...globalDeploy,
		...(v.deploy || {}),
	};
	if (!defVals.type) defVals.type = 'none';
	const ownEnvs = Array.isArray(v.environments) ? [...v.environments] : null;
	const globalEnvs = Array.isArray(dflts.environments)
		? [...dflts.environments]
		: [];
	const globalByEnv =
		dflts.deployByEnv && typeof dflts.deployByEnv === 'object'
			? dflts.deployByEnv
			: {};
	const repoByEnv =
		v.deployByEnv && typeof v.deployByEnv === 'object' ? v.deployByEnv : {};
	const envs = ownEnvs ?? globalEnvs;
	const vals = { default: { ...defVals } };
	for (const e of envs)
		vals[e] = {
			...defVals,
			...(globalByEnv[e] || {}),
			...(repoByEnv[e] || {}),
		};
	const hasTarget = (e) =>
		!!vals[e] && vals[e].type && vals[e].type !== 'none';
	let initialSel = 'default';
	if (!hasTarget('default')) {
		const first = envs.find(hasTarget);
		if (first) initialSel = first;
	}
	_deployEnvUi = {
		repo,
		data: S.configData,
		sel: initialSel,
		envs,
		inherited: ownEnvs == null && globalEnvs.length > 0,
		vals,
		dirty: new Set(),
		touched: false,
		origByEnv: { ...repoByEnv },
		deleted: new Set(),
		showAdd: false,
		showRename: false,
		error: '',
	};
	return _deployEnvUi;
}

function deployEnvReadFields(pane) {
	const g = (f) => pane.querySelector(`[data-f="${f}"]`)?.value ?? '';
	return {
		type: g('deploy.type') || 'none',
		host: g('deploy.host').trim(),
		dir: g('deploy.dir').trim(),
		post: g('deploy.post').trim(),
		cmd: g('deploy.cmd').trim(),
		statusProbe: g('deploy.statusProbe').trim(),
		statusProbeGit: !!pane.querySelector('[data-f="deploy.statusProbeGit"]')
			?.checked,
		auto: !!pane.querySelector('[data-f="deploy.auto"]')?.checked,
	};
}

// a git probe and a hand-written command are mutually exclusive in the UI:
// the checkout HEAD wins in lib/deploy.mjs, so hide the field it overrides.
function deployProbeMode(pane) {
	const on = !!pane.querySelector('[data-f="deploy.statusProbeGit"]')
		?.checked;
	const input = pane.querySelector('[data-f="deploy.statusProbe"]');
	if (input) input.disabled = on;
	pane.querySelector('[data-deploy-probe-git]')?.classList.toggle(
		'is-hidden',
		!on,
	);
	pane.querySelector('[data-deploy-probe-cmd]')?.classList.toggle(
		'is-hidden',
		on,
	);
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
	const gitBox = pane.querySelector('[data-f="deploy.statusProbeGit"]');
	if (gitBox) gitBox.checked = !!vals.statusProbeGit;
	const autoBox = pane.querySelector('[data-f="deploy.auto"]');
	if (autoBox) autoBox.checked = !!vals.auto;
	deployProbeMode(pane);
}

function syncDeployTypeVisibility(pane, ui) {
	const typeSel = pane.querySelector('[data-f="deploy.type"]');
	const type = typeSel ? typeSel.value || 'none' : 'none';
	const fields = pane.querySelector('[data-deploy-fields]');
	if (fields) fields.classList.toggle('is-hidden', type === 'none');
	const show = {
		host: type === 'ssh-pull' || type === 'docker',
		dir: type === 'ssh-pull' || type === 'docker',
		post: type === 'ssh-pull',
		cmd: type === 'script',
		probe: type !== 'none',
		auto: type !== 'none',
	};
	pane.querySelectorAll('[data-deploy-field]').forEach((el) => {
		const k = el.dataset.deployField;
		el.classList.toggle('is-hidden', !show[k]);
	});
	deployProbeMode(pane);
	const empty = pane.querySelector('[data-deploy-empty]');
	if (empty) empty.classList.toggle('is-hidden', type !== 'none');
	if (type === 'none' && empty && ui) {
		const title = empty.querySelector('[data-deploy-empty-title]');
		const desc = empty.querySelector('[data-deploy-empty-desc]');
		const review = empty.querySelector('[data-deploy-review]');
		const name = ui.sel === 'default' ? 'Default' : ui.sel;
		const first = ui.envs.find(
			(e) => ui.vals[e] && ui.vals[e].type && ui.vals[e].type !== 'none',
		);
		if (title) title.textContent = `No deploy target for ${name}.`;
		if (first && first !== ui.sel) {
			if (desc)
				desc.textContent = `${first} has a ${ui.vals[first].type} target.`;
			if (review) {
				review.textContent = `Review ${first}`;
				review.dataset.deployReview = first;
				review.classList.remove('is-hidden');
			}
		} else {
			if (desc)
				desc.textContent =
					'Pick a deploy type above to set one, or add an environment.';
			if (review) review.classList.add('is-hidden');
		}
	}
}

function deployEnvRefresh(pane, ui) {
	const pick = pane.querySelector('[data-f="deployEnvPick"]');
	if (pick) {
		pick.innerHTML =
			`<option value="default">Default</option>` +
			ui.envs
				.map(
					(e) =>
						`<option value="${esc(e)}"${ui.sel === e ? ' selected' : ''}>${esc(e)}</option>`,
				)
				.join('');
		pick.value = ui.sel;
	}
	const targets = pane.querySelector('#cfg-deploy-targets');
	if (targets) {
		const summary = [
			`Default ${
				ui.vals.default?.type && ui.vals.default.type !== 'none'
					? ui.vals.default.type
					: 'not set'
			}`,
			...ui.envs.map(
				(e) =>
					`${e} ${
						ui.vals[e]?.type && ui.vals[e].type !== 'none'
							? ui.vals[e].type
							: 'not set'
					}`,
			),
		].join(' · ');
		targets.textContent = `Targets: ${summary}`;
	}
	const targetHead = pane.querySelector('[data-deploy-target-head]');
	if (targetHead)
		targetHead.textContent = `${ui.sel === 'default' ? 'Default' : ui.sel} target`;
	const del = pane.querySelector('[data-deployenv-delete]');
	if (del) {
		del.disabled = ui.sel === 'default';
		del.textContent = ui.sel === 'default' ? 'Delete' : `Delete ${ui.sel}`;
	}
	const ren = pane.querySelector('[data-deployenv-rename]');
	if (ren) {
		ren.disabled = ui.sel === 'default';
		ren.textContent = ui.sel === 'default' ? 'Rename' : `Rename ${ui.sel}`;
		ren.title =
			ui.sel === 'default'
				? 'Use + Add environment to move the fallback into a named target'
				: `Rename ${ui.sel}`;
	}
	pane.querySelector('[data-deployenv-addrow]')?.classList.toggle(
		'is-hidden',
		!ui.showAdd,
	);
	pane.querySelector('[data-deployenv-renamerow]')?.classList.toggle(
		'is-hidden',
		!ui.showRename,
	);
	const rn = pane.querySelector('[data-deployenv-renamenote]');
	if (rn)
		rn.textContent =
			ui.sel === 'default'
				? 'Turns the fallback into a named environment — the fallback itself is cleared.'
				: `Moves ${ui.sel}'s target to the new name.`;
	pane.querySelector('[data-deployenv-emptyhint]')?.classList.toggle(
		'is-hidden',
		ui.envs.length > 0,
	);
	pane.querySelector('[data-deployenv-inherited]')?.classList.toggle(
		'is-hidden',
		!ui.inherited || ui.touched,
	);
	const err = pane.querySelector('[data-deployenv-error]');
	if (err) {
		err.textContent = ui.error || '';
		err.classList.toggle('is-hidden', !ui.error);
	}
	const activeInput = ui.showAdd
		? pane.querySelector('#cfg-deployenv-name')
		: ui.showRename
			? pane.querySelector('#cfg-deployenv-rename')
			: null;
	for (const input of [
		pane.querySelector('#cfg-deployenv-name'),
		pane.querySelector('#cfg-deployenv-rename'),
	]) {
		if (!input) continue;
		if (ui.error && input === activeInput) {
			input.setAttribute('aria-invalid', 'true');
			input.setAttribute('aria-errormessage', 'cfg-deployenv-error');
			setDescribedByToken(input, 'cfg-deployenv-error', true);
		} else {
			input.removeAttribute('aria-invalid');
			input.removeAttribute('aria-errormessage');
		}
	}
	syncDeployTypeVisibility(pane, ui);
}

// appearance trial state: picking a theme/palette previews it immediately
// without touching localStorage; Save persists, Discard reverts.
function currentThemePref() {
	const t = S.themeTrial;
	if (t === 'light' || t === 'system' || t === 'dark') return t;
	const stored = getStoredTheme();
	if (stored === 'light' || stored === 'system' || stored === 'dark')
		return stored;
	const cfg = S.configData?.ui?.theme;
	if (cfg === 'light' || cfg === 'dark') return cfg;
	return 'system';
}
function navStatsPhoneOnly() {
	try {
		return window.matchMedia('(max-width: 640px)').matches;
	} catch {
		return false;
	}
}
function syncNavStatsAvailability() {
	const el = document.getElementById('cfg-show-navstats');
	if (!el) return;
	const phone = navStatsPhoneOnly();
	el.disabled = phone;
	el.title = phone
		? 'Desktop only — the queue strip stays visible on phones'
		: '';
}
export function effPalette() {
	const p = S.paletteTrial;
	if (p === undefined) return resolvePalette();
	if (p === '__config') return getConfigPalette();
	return p;
}
let soundsLocalBaseline;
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
	soundsLocalBaseline = undefined;
}
function revertAppearanceTrial() {
	S.themeTrial = undefined;
	S.paletteTrial = undefined;
	try {
		if (soundsLocalBaseline !== undefined) {
			if (soundsLocalBaseline === null)
				localStorage.removeItem(SOUND_KEY);
			else localStorage.setItem(SOUND_KEY, soundsLocalBaseline);
		}
	} catch {}
	soundsLocalBaseline = undefined;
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
	'cfg-defaults-autonomy': 'defaults.autonomy',
	'cfg-defaults-chaperoneEnabled': 'defaults.chaperone.enabled',
	'cfg-defaults-chaperoneMaxRounds': 'defaults.chaperone.maxRounds',
	'cfg-defaults-chaperoneFlakyChecks': 'defaults.chaperone.flakyChecks',
	'cfg-defaults-environments': 'defaults.environments',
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
	'cfg-notify-webhook-body': 'notify.body',
	'cfg-notify-raw': 'notify',
	'cfg-notify-script-path': 'notify.path',
	'cfg-serve-host': 'serve.host',
	'cfg-serve-port': 'serve.port',
	'cfg-serve-token': 'serve.token',
	'cfg-mcp-enabled': 'mcp.enabled',
	// template editors save outside config.json — the handle is the file
	'cfg-tpl-pr': 'templates/pr.md',
	'cfg-tpl-issues': 'templates/issues.md',
	'cfg-inst-pr': 'instructions/pr.md',
	'cfg-inst-issues': 'instructions/issues.md',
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
	if (el.id === 'cfg-notify-repo-pick') {
		const pick =
			typeof document !== 'undefined'
				? document.getElementById('cfg-notify-repo-pick')
				: null;
		const repo = pick && pick.value;
		return repo ? `repos["${repo}"].notify` : 'repos[<repo>].notify';
	}
	if (el.id === 'cfg-notify-repo-mode') return null;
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
	const addKey = (host, key) => {
		if (!host || !key) return;
		let container = host;
		if (
			host.matches?.('label.config-label, .config-label') &&
			host.parentElement?.classList.contains('config-label-row')
		)
			container = host.parentElement;
		else if (
			host.matches?.('label.config-label, .config-label') &&
			host.parentNode
		) {
			const row = document.createElement('div');
			row.className = 'config-label-row';
			host.parentNode.insertBefore(row, host);
			row.appendChild(host);
			container = row;
		}
		if (container.querySelector(':scope > .field-key')) return;
		const b = document.createElement('button');
		b.type = 'button';
		b.className = 'field-key';
		b.dataset.key = key;
		b.title = `Copy config key: ${key}`;
		b.setAttribute('aria-label', `Copy config key ${key}`);
		b.innerHTML = `<span>${esc(key)}</span>${icon('copy', { size: 12 })}`;
		armCopyFeedback(b, { feedback: 'icon' });
		b.addEventListener('click', async (e) => {
			e.stopPropagation();
			const ok = await copyWithFeedback(b, key);
			showToast(ok ? 'Copied ' + key : 'Copy failed');
		});
		container.appendChild(b);
		container.classList.add('has-key');
	};
	pane.querySelectorAll('input, select, textarea').forEach((el) => {
		if (el.id && skip.has(el.id)) return;
		const key = configKeyForEl(el);
		if (!key) return;
		const host = keyHostFor(pane, el);
		addKey(host, key);
	});
	pane.querySelectorAll('[data-config-key]').forEach((host) => {
		addKey(host, host.getAttribute('data-config-key'));
	});
}

// find where a field's key button lives: the cfgLabel() sibling first,
// then any associated label[for=id] (token field, volume slider), then the
// scan-category table's own cell when the row has no per-field label
function keyHostFor(pane, el) {
	const prev = el.previousElementSibling;
	if (prev && prev.classList?.contains('config-label-row')) {
		const inner = prev.querySelector(':scope > .config-label');
		if (inner) return inner;
	}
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
		const host = wrapLabel.parentElement || null;
		if (host && host.closest && host.closest('td, th')) return null;
		return host;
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
		const j = await r.json().catch(() => ({}));
		if (!r.ok) {
			const msg =
				j?.error ||
				(Array.isArray(j?.errors) && j.errors.length
					? j.errors.join('; ')
					: `config request failed (${r.status})`);
			throw new Error(String(msg).slice(0, 400));
		}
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
		templatesDirty = false;
		templatesServer = null;
		templatesLoadPromise = null;
		templatesDefaults = { pr: '', issues: '' };
		templatesLoadError = null;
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
		try {
			document.title = 'grom — Config error';
		} catch {}
		const pane = document.getElementById('configPane');
		if (pane) {
			pane.innerHTML = `<div class="config__load-error">Failed to load config: ${esc(e.message)} — <button type="button" class="btn" id="cfgConfigRetry">Retry</button></div>`;
			document
				.getElementById('cfgConfigRetry')
				?.addEventListener('click', () => renderConfig());
		}
	}
}

let railRefocusPending = false;

export function renderConfigRail() {
	const rail = document.getElementById('configRail');
	if (!rail || !S.configData) return;
	const pane = document.getElementById('configPane');
	const railTab = ({
		attrs = '',
		active = false,
		id = '',
		iconName,
		label,
		title = '',
	}) =>
		`<button type="button" class="config-rail-item${active ? ' active' : ''}" ${attrs} role="tab" aria-selected="${active}" aria-controls="configPane"${id ? ` id="${id}"` : ''}${title ? ` title="${esc(title)}"` : ''} tabindex="${active ? '0' : '-1'}">${icon(iconName, { size: 16 })}${label}</button>`;
	let h = `<div class="config-rail-group" role="presentation">Source</div>`;
	h += railTab({
		attrs: 'data-config-section="discovery"',
		active: S.configSection === 'discovery' && !S.configRepo,
		id: 'config-tab-discovery',
		iconName: 'compass',
		label: 'Discovery',
	});
	h += `<div class="config-rail-group" role="presentation">Intelligence</div>`;
	h += railTab({
		attrs: 'data-config-section="automation"',
		active: S.configSection === 'automation' && !S.configRepo,
		id: 'config-tab-automation',
		iconName: 'bolt',
		label: 'Automation',
	});
	h += railTab({
		attrs: 'data-config-section="scanning"',
		active: S.configSection === 'scanning' && !S.configRepo,
		id: 'config-tab-scanning',
		iconName: 'scan',
		label: 'Scanning',
	});
	h += `<div class="config-rail-group" role="presentation">Platform</div>`;
	h += railTab({
		attrs: 'data-config-section="notifications"',
		active: S.configSection === 'notifications' && !S.configRepo,
		id: 'config-tab-notifications',
		iconName: 'bell',
		label: 'Notifications',
	});
	h += railTab({
		attrs: 'data-config-section="network"',
		active: S.configSection === 'network' && !S.configRepo,
		id: 'config-tab-network',
		iconName: 'globe',
		label: 'Network',
	});
	h += `<div class="config-rail-group" role="presentation">Display</div>`;
	h += railTab({
		attrs: 'data-config-section="appearance"',
		active: S.configSection === 'appearance' && !S.configRepo,
		id: 'config-tab-appearance',
		iconName: 'moon',
		label: 'Appearance',
	});
	h += `<div class="config-rail-group" role="presentation">System</div>`;
	{
		const activeTasks = (S.tasksCache || []).filter(
			(t) =>
				t.status === 'running' ||
				t.status === 'queued' ||
				t.status === 'starting',
		).length;
		const badge = `<span class="rail-count${activeTasks ? '' : ' is-dim'}">${activeTasks}</span>`;
		const isTasks = S.view === 'tasks';
		h += railTab({
			attrs: 'data-config-tasks',
			active: isTasks,
			id: 'config-tab-tasks',
			iconName: 'stack',
			label: `Tasks ${badge}`,
		});
		const isShell = S.configSection === 'shell' && S.view !== 'tasks';
		h += railTab({
			attrs: 'data-config-shell',
			active: isShell,
			id: 'config-tab-shell',
			iconName: 'terminal',
			label: 'Shell log',
		});
		const isCleanup = S.configSection === 'cleanup' && S.view !== 'tasks';
		h += railTab({
			attrs: 'data-config-cleanup',
			active: isCleanup,
			id: 'config-tab-cleanup',
			iconName: 'trash',
			label: 'Cleanup',
		});
		const isRaw = S.configSection === 'raw' && S.view !== 'tasks';
		h += railTab({
			attrs: 'data-config-section="raw"',
			active: isRaw,
			id: 'config-tab-raw',
			iconName: 'file',
			label: 'Raw JSON',
		});
	}
	h += `<div class="config-rail-group" role="presentation">Repos</div>`;
	const counts = {};
	if (S.overview)
		for (const r of S.overview.repos)
			counts[r.repo] =
				(r.pendingBugs || []).length + (r.openPRs || []).length;
	const overviewKeys = S.overview ? S.overview.repos.map((r) => r.repo) : [];
	const configKeys = Object.keys(S.configData.repos || {});
	const allKeys = [...new Set([...overviewKeys, ...configKeys])];
	const top = [...allKeys]
		.sort(
			(a, b) =>
				(counts[b] || 0) - (counts[a] || 0) ||
				String(a).localeCompare(String(b)),
		)
		.slice(0, 5);
	const currentRepo = S.configSection === 'repos' ? S.configRepo : null;
	if (currentRepo && !top.includes(currentRepo)) top.push(currentRepo);
	for (const [i, repo] of top.entries()) {
		const active = S.configSection === 'repos' && S.configRepo === repo;
		h += railTab({
			attrs: `data-config-section="repos" data-config-repo="${esc(repo)}"`,
			active,
			id: `config-tab-repo-${i}`,
			iconName: 'folder',
			label: `<span class="config__repo-name config__repo-name--ellipsis">${esc(repo)}</span>`,
			title: repo,
		});
	}
	const listActive = S.configSection === 'repos' && !S.configRepo;
	h += railTab({
		attrs: 'data-config-section="repos"',
		active: listActive,
		id: 'config-tab-repos',
		iconName: 'folder',
		label: 'All repos →',
	});
	rail.removeAttribute('aria-hidden');
	rail.innerHTML = h;
	let selWrap = document.getElementById('configRailSelectWrap');
	if (!selWrap) {
		selWrap = document.createElement('div');
		selWrap.id = 'configRailSelectWrap';
		selWrap.className = 'config-rail-select-wrap';
		rail.parentElement?.insertBefore(selWrap, rail);
	}
	const groups = [];
	for (const child of rail.children) {
		if (child.classList.contains('config-rail-group')) {
			groups.push({ label: child.textContent, items: [] });
		} else if (child.getAttribute('role') === 'tab') {
			if (!groups.length) groups.push({ label: 'Config', items: [] });
			groups[groups.length - 1].items.push(child);
		}
	}
	const valueOf = (el) => {
		if (el.hasAttribute('data-config-tasks')) return 'tasks';
		if (el.hasAttribute('data-config-shell')) return 'shell';
		if (el.hasAttribute('data-config-cleanup')) return 'cleanup';
		if (el.dataset.configSection === 'repos')
			return `repo:${el.dataset.configRepo || ''}`;
		if (el.dataset.configSection)
			return `section:${el.dataset.configSection}`;
		return '';
	};
	const activeTab = rail.querySelector('[role="tab"][aria-selected="true"]');
	const activeVal =
		S.configSection === 'repos' && S.configRepo
			? `repo:${S.configRepo}`
			: activeTab
				? valueOf(activeTab)
				: '';
	selWrap.innerHTML = `<label class="config-label" for="configRailSelect">Go to</label><select id="configRailSelect" class="config-input config-rail-select">${groups
		.filter((g) => g.items.length)
		.map(
			(g) =>
				`<optgroup label="${esc(g.label)}">${g.items
					.map((item) => {
						const v = valueOf(item);
						const text = item.textContent
							.replace(/\s+/g, ' ')
							.trim();
						return `<option value="${esc(v)}"${v === activeVal ? ' selected' : ''}>${esc(text)}</option>`;
					})
					.join('')}</optgroup>`,
		)
		.join('')}</select>`;
	const railSelect = selWrap.querySelector('#configRailSelect');
	if (railSelect) {
		railSelect.value = activeVal;
		railSelect.onchange = () => {
			const v = railSelect.value;
			if (v === 'tasks') {
				stopShellPoll();
				stopCleanupPoll();
				S.view = 'tasks';
				pushUrl();
				render();
			} else if (v === 'shell') {
				S.view = 'config';
				S.configSection = 'shell';
				S.configRepo = null;
				pushUrl();
				renderConfig();
			} else if (v === 'cleanup') {
				S.view = 'config';
				S.configSection = 'cleanup';
				S.configRepo = null;
				pushUrl();
				renderConfig();
			} else if (v.startsWith('repo:')) {
				configNavigate('repos', v.slice(5) || null);
			} else if (v.startsWith('section:')) {
				configNavigate(v.slice(8), null);
			}
		};
	}
	const tabs = () => [...rail.querySelectorAll('[role="tab"]')];
	tabs().forEach((el) => {
		el.addEventListener('click', () => {
			railRefocusPending = true;
			if (el.dataset.configSection) {
				configNavigate(
					el.dataset.configSection,
					el.dataset.configRepo || null,
				);
			} else if (el.hasAttribute('data-config-tasks')) {
				stopShellPoll();
				stopCleanupPoll();
				S.view = 'tasks';
				pushUrl();
				render();
			} else if (el.hasAttribute('data-config-shell')) {
				S.view = 'config';
				S.configSection = 'shell';
				S.configRepo = null;
				pushUrl();
				renderConfig();
			} else if (el.hasAttribute('data-config-cleanup')) {
				S.view = 'config';
				S.configSection = 'cleanup';
				S.configRepo = null;
				pushUrl();
				renderConfig();
			}
		});
	});
	rail.onkeydown = (e) => {
		if (
			![
				'ArrowDown',
				'ArrowUp',
				'ArrowLeft',
				'ArrowRight',
				'Home',
				'End',
			].includes(e.key)
		)
			return;
		const list = tabs();
		const i = list.indexOf(document.activeElement);
		if (i < 0) return;
		e.preventDefault();
		let next = i;
		if (e.key === 'Home') next = 0;
		else if (e.key === 'End') next = list.length - 1;
		else {
			const delta =
				e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
			next = (i + delta + list.length) % list.length;
		}
		const target = list[next];
		if (!target) return;
		list.forEach((t) =>
			t.setAttribute('tabindex', t === target ? '0' : '-1'),
		);
		target.focus();
	};
	if (pane) {
		pane.setAttribute('role', 'tabpanel');
		const activeTab = rail.querySelector(
			'[role="tab"][aria-selected="true"]',
		);
		if (activeTab?.id) pane.setAttribute('aria-labelledby', activeTab.id);
		else pane.removeAttribute('aria-labelledby');
	}
	if (railRefocusPending) {
		railRefocusPending = false;
		rail.querySelector('[role="tab"][aria-selected="true"]')?.focus();
	}
}

let pendingConfigFocus = null;
let pendingRawFocus = null;
const POLICY_ORIGIN_KEY = 'grom:policyOriginRepo';
function loadPolicyOrigin() {
	try {
		return sessionStorage.getItem(POLICY_ORIGIN_KEY) || null;
	} catch {
		return null;
	}
}
function setPolicyOrigin(repo) {
	policyOriginRepo = repo || null;
	try {
		if (policyOriginRepo)
			sessionStorage.setItem(POLICY_ORIGIN_KEY, policyOriginRepo);
		else sessionStorage.removeItem(POLICY_ORIGIN_KEY);
	} catch {}
}
let policyOriginRepo = loadPolicyOrigin();
let fieldKeysVisible = false;
let rawJsonInvalid = false;
let templatesDirty = false;
let templatesServer = null;
let templatesLoadPromise = null;
let templatesDefaults = { pr: '', issues: '' };
let templatesLoadError = null;
const SKILL_INSTALL_KEY = 'grom:skillLastInstall';

function readStoredSkillInstall() {
	try {
		const raw = localStorage.getItem(SKILL_INSTALL_KEY);
		if (!raw) return null;
		const v = JSON.parse(raw);
		return v && typeof v.path === 'string' && v.path ? v : null;
	} catch {
		return null;
	}
}

function humanizeSkillError(j, status) {
	const err = String(j?.error || '');
	if (j?.code === 'NOT_SUPPORTED')
		return 'This agent doesn’t use a user skills folder. Supported: opencode, claude, codex, gemini.';
	if (j?.code === 'NO_SOURCE')
		return 'grom’s skill file is missing from this installation.';
	if (/EACCES|EPERM/i.test(err))
		return 'Permission denied writing the skill file. Check that the folder is writable.';
	if (/ENOSPC/i.test(err))
		return 'The disk is full while installing the skill.';
	if (err) return `Install failed: ${err.slice(0, 160)}`;
	return `Install failed (HTTP ${status}).`;
}

function skillInstalledHtml(saved) {
	const who = saved.agent ? ` for ${esc(saved.agent)}` : '';
	return `${icon('check', { size: 12 })}<span>Installed${who} — ${esc(saved.path || '')}</span>`;
}

function renderStoredSkillNote() {
	const note = document.getElementById('cfg-skill-note');
	const saved = readStoredSkillInstall();
	const btn = document.getElementById('cfg-skill-install');
	if (!note || !saved) return;
	note.innerHTML = skillInstalledHtml(saved);
	note.classList.remove('is-error');
	note.classList.add('is-ok');
	if (btn) btn.textContent = 'Reinstall skill';
}
let lastConfigField = null;
let lastSavePartial = false;

export function configNavigate(section, repo, automationTab, opts = {}) {
	if (section === 'repos' && repo) S.configTab = 'overview';
	const allowedTabs = ['agents', 'policy', 'templates', 'scan'];
	const targetTab =
		section === 'automation' && !repo
			? allowedTabs.includes(automationTab)
				? automationTab
				: 'agents'
			: null;
	const doNavigate = () => {
		S.view = 'config';
		S.configSection = section;
		S.configRepo = repo;
		S.configReposScanOnly =
			section === 'repos' && !repo && opts.scanScope === 'overrides';
		if (targetTab) S.automationTab = targetTab;
		if (section === 'automation' && targetTab === 'policy')
			setPolicyOrigin(opts.originRepo || null);
		else setPolicyOrigin(null);
		pendingConfigFocus =
			opts.focusSelector ||
			(opts.focusHeading
				? section === 'automation' && targetTab === 'policy'
					? '#automation-tab-policy'
					: '.config-section-head h1, .config-section-head h2, .config-section-head h3, .config__repos-title, .config__repo-detail-name, .config__repo-detail-head'
				: null);
		pendingRawFocus =
			section === 'raw' && opts.rawFocusRepo
				? { repo: String(opts.rawFocusRepo) }
				: null;
		if (pendingRawFocus) pendingConfigFocus = null;
		const urlFn = opts.replace ? replaceUrl : pushUrl;
		urlFn();
		renderConfig();
	};
	if (S.configDirty) {
		showDirtyModal(() => {
			S.configDirty = false;
			templatesDirty = false;
			doNavigate();
		});
		return;
	}
	doNavigate();
}

export function showDirtyModal(onDiscard) {
	const modal = document.getElementById('modal');
	const box = document.getElementById('modalBox');
	const saveBar = document.getElementById('config-global-save');
	if (saveBar) saveBar.classList.add('is-hidden');
	const prevFocus =
		document.activeElement instanceof HTMLElement
			? document.activeElement
			: null;
	box.innerHTML = `<div class="pr__bulk-modal config__dirty-modal" role="dialog" aria-modal="true" aria-labelledby="dm-title" aria-describedby="dm-desc"><h3 class="config__modal-title" id="dm-title" tabindex="-1">Unsaved changes</h3><div class="meta" id="dm-desc">You have unsaved changes. Save them before navigating?</div><div class="repo__modal-actions"><button type="button" class="btn" id="dm-cancel">Cancel</button><button type="button" class="btn config__discard-ghost" id="dm-discard">Discard</button><button type="button" class="btn primary" id="dm-save">Save &amp; continue</button></div><div id="dm-out" class="meta repo__section--spaced" role="alert" aria-live="assertive" tabindex="-1"></div></div>`;
	modal.classList.add('open');
	let closed = false;
	const focusables = () =>
		[
			...box.querySelectorAll(
				'button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), a[href]',
			),
		].filter(
			(el) =>
				el.getAttribute('aria-hidden') !== 'true' &&
				el.offsetParent !== null,
		);
	const cleanup = (restoreFocus) => {
		if (closed) return false;
		closed = true;
		modal.classList.remove('open');
		const bar = document.getElementById('config-global-save');
		if (bar) bar.classList.remove('is-hidden');
		document.removeEventListener('keydown', onKey, true);
		modal.removeEventListener('click', onBackdrop);
		if (restoreFocus) {
			try {
				if (prevFocus && document.contains(prevFocus))
					prevFocus.focus({ preventScroll: true });
			} catch {}
		}
		return true;
	};
	const onKey = (e) => {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			cleanup(true);
			return;
		}
		if (e.key !== 'Tab') return;
		const list = focusables();
		if (!list.length) return;
		const first = list[0];
		const last = list[list.length - 1];
		const active = document.activeElement;
		const idx = list.indexOf(active);
		if (idx < 0) {
			e.preventDefault();
			(e.shiftKey ? last : first).focus();
			return;
		}
		if (e.shiftKey && active === first) {
			e.preventDefault();
			last.focus();
		} else if (!e.shiftKey && active === last) {
			e.preventDefault();
			first.focus();
		}
	};
	const onBackdrop = (e) => {
		if (e.target === modal) cleanup(true);
	};
	document.addEventListener('keydown', onKey, true);
	modal.addEventListener('click', onBackdrop);
	box.querySelector('#dm-cancel').onclick = () => cleanup(true);
	box.querySelector('#dm-discard').onclick = () => {
		S.configData = JSON.parse(JSON.stringify(S.configSnapshot));
		S.configErrors = [];
		resetTemplateFieldsToSavedBaseline();
		revertAppearanceTrial();
		cleanup(false);
		onDiscard();
	};
	box.querySelector('#dm-save').onclick = async () => {
		const out = document.getElementById('dm-out');
		out.textContent = 'Saving…';
		out.classList.remove('is-error');
		const ok = await saveConfigGlobal({ rawConfirmed: true });
		if (ok) {
			cleanup(false);
			onDiscard();
		} else {
			const errs = S.configErrors || [];
			const pane = document.getElementById('configPane');
			const msg = errs.length
				? errs.map((e) => humanizeConfigError(e, pane).text).join(' · ')
				: 'see errors below.';
			out.textContent = lastSavePartial
				? `Config saved. ${msg}`
				: `Save failed: ${msg}`;
			out.classList.add('is-error');
			try {
				out.focus({ preventScroll: true });
			} catch {}
		}
	};
	box.querySelector('#dm-title')?.focus({ preventScroll: true });
}

export function markConfigDirty() {
	const pane = document.getElementById('configPane');
	const card =
		S.configSection === 'repos' && S.configRepo
			? pane?.querySelector('[data-bind="repoWrap"]')
			: null;
	if (
		card &&
		repoDetailBaseline &&
		repoDetailBaseline.data === S.configData &&
		repoDetailBaseline.repo === card.dataset.repo
	) {
		S.configDirty =
			repoDraftSignature(card, card.dataset.repo) !==
			repoDetailBaseline.sig;
	} else {
		S.configDirty = true;
	}
	updateConfigSaveBar();
}

function parseRootLines(raw) {
	const seen = new Set();
	const out = [];
	for (const line of String(raw || '')
		.split(/\n+/)
		.map((s) => s.trim())
		.filter(Boolean)) {
		const key = line.replace(/\/+$/, '') || '/';
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(line);
	}
	return out;
}

const HOST_SCM_VALUES = ['github', 'gitlab', 'bitbucket', 'forgejo'];
const VALID_BUG_TRACKERS = ['github', 'gitlab', 'forgejo', 'detail', 'grom'];

function configSectionLabel() {
	const s = S.configSection;
	if (s === 'repos') return S.configRepo || 'Repo';
	if (s === 'notify' || s === 'notifications') return 'Notifications';
	if (s === 'shell') return 'Shell log';
	if (s === 'discovery') return 'Discovery';
	if (s === 'automation') return 'Automation';
	if (s === 'scanning') return 'Scanning';
	if (s === 'network') return 'Network';
	if (s === 'appearance') return 'Appearance';
	if (s === 'cleanup') return 'Cleanup';
	if (s === 'raw') return 'Raw JSON';
	return 'Config';
}

function hostRowHtml(host, scm, opts = {}) {
	const cur = HOST_SCM_VALUES.includes(String(scm || '').toLowerCase())
		? String(scm).toLowerCase()
		: 'github';
	const options = HOST_SCM_VALUES.map(
		(v) =>
			`<option value="${v}"${v === cur ? ' selected' : ''}>${v}</option>`,
	).join('');
	return `<div class="config__host-row" data-host-row${opts.pristine ? ' data-pristine="true"' : ''}><input class="config-input config__host-input" data-host-field="host" value="${esc(host || '')}" placeholder="e.g. gitlab.myco.com" aria-label="Host domain" aria-describedby="cfg-host-err"><select class="config-input config__host-scm" data-host-field="scm" aria-label="Code host for this domain">${options}</select><button type="button" class="btn btn--slim config__host-remove" data-host-remove aria-label="Remove host override">Remove</button><div class="meta config__host-error" data-host-error></div></div>`;
}

function syncHostRowAttributes(container) {
	if (!container) return;
	[...container.querySelectorAll('[data-host-row]')].forEach((row, i) => {
		const n = i + 1;
		const errEl = row.querySelector('[data-host-error]');
		const errId = `cfg-host-err-${n}`;
		if (errEl) errEl.id = errId;
		const hostInput = row.querySelector('[data-host-field="host"]');
		const scmInput = row.querySelector('[data-host-field="scm"]');
		const removeBtn = row.querySelector('[data-host-remove]');
		if (hostInput) {
			hostInput.setAttribute('aria-label', `Host domain ${n}`);
			hostInput.setAttribute('aria-describedby', errId);
		}
		if (scmInput)
			scmInput.setAttribute('aria-label', `Code host for host ${n}`);
		if (removeBtn)
			removeBtn.setAttribute('aria-label', `Remove host override ${n}`);
	});
}

function renderHostRowsInto(container, entries) {
	if (!container) return;
	if (!entries.length) {
		container.replaceChildren();
		return;
	}
	container.replaceChildren(
		fragFromHtml(entries.map(([h, s]) => hostRowHtml(h, s)).join('')),
	);
	syncHostRowAttributes(container);
}

function readHostRowsFromDom(container) {
	if (!container) return [];
	return [...container.querySelectorAll('[data-host-row]')].map(
		(rowEl, i) => {
			const hostInput = rowEl.querySelector('[data-host-field="host"]');
			const scmInput = rowEl.querySelector('[data-host-field="scm"]');
			return {
				row: i + 1,
				rowEl,
				hostInput,
				scmInput,
				host: (hostInput?.value || '').trim(),
				scm: (scmInput?.value || 'github').toLowerCase(),
			};
		},
	);
}

function validateHostRows(rows) {
	const invalid = [];
	const seen = new Map();
	for (const r of rows) {
		if (!r.host) {
			invalid.push({
				row: r.row,
				input: r.hostInput,
				reason: 'needs a host name (e.g. gitlab.myco.com)',
			});
			continue;
		}
		if (/[=\s]/.test(r.host)) {
			invalid.push({
				row: r.row,
				input: r.hostInput,
				reason: 'host name cannot contain spaces or =',
			});
			continue;
		}
		if (/:\/\//.test(r.host) || r.host.includes('/')) {
			invalid.push({
				row: r.row,
				input: r.hostInput,
				reason: 'use a hostname only — no scheme or / (e.g. gitlab.myco.com)',
			});
			continue;
		}
		if (!HOST_SCM_VALUES.includes(r.scm)) {
			invalid.push({
				row: r.row,
				input: r.scmInput,
				reason: 'needs a code host',
			});
			continue;
		}
		const key = r.host.toLowerCase();
		if (seen.has(key)) {
			invalid.push({
				row: r.row,
				input: r.hostInput,
				reason: `duplicates row ${seen.get(key)}`,
			});
			continue;
		}
		seen.set(key, r.row);
	}
	return invalid;
}

function syncHostsDraftFromDom(container) {
	if (!container || !S.configData) return;
	const hosts = {};
	for (const r of readHostRowsFromDom(container)) {
		if (r.host) hosts[r.host] = r.scm;
	}
	S.configData.hosts = hosts;
}

function syncDiscoveryDependencies(scope) {
	if (!scope) return;
	const auto = scope.querySelector('#cfg-defaults-autoDiscover');
	const max = scope.querySelector('#cfg-defaults-max');
	if (max) max.disabled = !!(auto && !auto.checked);
	const maxNote = scope.querySelector('#cfg-defaults-max-note');
	if (maxNote)
		maxNote.textContent =
			auto && !auto.checked
				? 'Auto-discover is off — this cap is ignored until it is back on.'
				: 'Ignore new repos past this count.';
	const chap = scope.querySelector('#cfg-defaults-chaperoneEnabled');
	const chapOff = !!(chap && !chap.checked);
	for (const id of [
		'cfg-defaults-chaperoneMaxRounds',
		'cfg-defaults-chaperoneFlakyChecks',
	]) {
		const el = scope.querySelector(`#${id}`);
		if (el) el.disabled = chapOff;
	}
	scope
		.querySelector('#cfg-chaperone-off-note')
		?.classList.toggle('is-hidden', !chapOff);
	const syncMode = scope.querySelector('#cfg-defaults-issueSyncMode');
	const syncOff = !!(syncMode && syncMode.value === 'local');
	for (const id of [
		'cfg-defaults-issueSyncRepo',
		'cfg-defaults-issueSyncInterval',
	]) {
		const el = scope.querySelector(`#${id}`);
		if (el) el.disabled = syncOff;
	}
	scope
		.querySelector('#cfg-issueSync-off-note')
		?.classList.toggle('is-hidden', !syncOff);
}

function savedScanRoots() {
	const cfg = S.configSnapshot || S.configData || {};
	return Array.isArray(cfg.scanRoots) ? cfg.scanRoots : [];
}

function matchedOverviewForRoots(roots) {
	const repos = Array.isArray(S.overview?.repos) ? S.overview.repos : [];
	const matched = [];
	const outside = [];
	for (const r of repos) {
		if (roots.some((root) => rootMatchesRepoPath(root, r.path)))
			matched.push(r);
		else outside.push(r);
	}
	return { repos, matched, outside };
}

function discoverySummaryText(draftRoots) {
	const saved = parseRootLines(savedScanRoots().join('\n'));
	let text = `Saved: ${saved.length} root${saved.length === 1 ? '' : 's'}`;
	const queue = S.overview ? (S.overview.queue || []).length : 0;
	if (S.overview) {
		const { matched, outside } = matchedOverviewForRoots(saved);
		text += ` · ${matched.length} repo${matched.length === 1 ? '' : 's'} in roots`;
		if (outside.length) text += ` · ${outside.length} outside`;
	}
	const configured = Object.keys(S.configData?.repos || {}).length;
	if (configured) text += ` · ${configured} configured`;
	if (S.overview) text += ` · ${queue} queue item${queue === 1 ? '' : 's'}`;
	if (draftRoots.join('\n') !== saved.join('\n')) {
		text += `\nDraft differs from saved — preview below, save to rescan`;
	}
	return text;
}

function describeApplyPlan(dB, dS) {
	const defaults = S.configData?.defaults || {};
	const defaultsBefore = {
		bugs: defaults.bugs || 'github',
		scm: defaults.scm || 'github',
	};
	const repos = S.configData?.repos || {};
	const names = Object.keys(repos).sort();
	const explicitChanges = [];
	const inheriting = [];
	let bothInherit = 0;
	let oneInherit = 0;
	let alreadyMatch = 0;
	for (const name of names) {
		const cur = repos[name] || {};
		const bExplicit = cur.bugs != null && cur.bugs !== '';
		const sExplicit = cur.scm != null && cur.scm !== '';
		const parts = [];
		if (bExplicit && cur.bugs !== dB)
			parts.push(`bug tracker ${cur.bugs} → ${dB}`);
		if (sExplicit && cur.scm !== dS)
			parts.push(`code host ${cur.scm} → ${dS}`);
		const inherited = [];
		if (!bExplicit) inherited.push('bug tracker');
		if (!sExplicit) inherited.push('code host');
		if (parts.length)
			explicitChanges.push({ name, parts, alsoInherited: inherited });
		if (inherited.length)
			inheriting.push({
				name,
				inherited,
				alsoChanges: parts.length > 0,
			});
		if (!parts.length) {
			if (inherited.length === 2) bothInherit++;
			else if (inherited.length === 1) oneInherit++;
			else alreadyMatch++;
		}
	}
	return {
		names,
		explicitChanges,
		inheriting,
		bothInherit,
		oneInherit,
		alreadyMatch,
		defaultsBefore,
	};
}

function applyPlanCountText(plan) {
	const parts = [];
	if (plan.explicitChanges.length) {
		const n = plan.explicitChanges.length;
		const alsoInherit = plan.explicitChanges.filter(
			(change) => change.alsoInherited?.length,
		).length;
		parts.push(
			`${n} override${n === 1 ? '' : 's'} will change${alsoInherit ? ` (${alsoInherit} also inherit${alsoInherit === 1 ? 's' : ''} a field)` : ''}`,
		);
	} else {
		parts.push('no overrides change');
	}
	if (plan.bothInherit)
		parts.push(
			`${plan.bothInherit} inherit both default${plan.bothInherit === 1 ? '' : 's'}`,
		);
	if (plan.oneInherit)
		parts.push(
			`${plan.oneInherit} inherit one field${plan.oneInherit === 1 ? '' : ' each'}`,
		);
	if (plan.alreadyMatch) parts.push(`${plan.alreadyMatch} already match`);
	return parts.join(' · ');
}

function updateDiscoveryApplyScope() {
	const scopeEl = document.getElementById('cfg-apply-scope');
	if (!scopeEl) return;
	const dB = document.getElementById('cfg-defaults-bugs')?.value || 'github';
	const dS = document.getElementById('cfg-defaults-scm')?.value || 'github';
	const plan = describeApplyPlan(dB, dS);
	if (!plan.names.length) {
		scopeEl.textContent = 'No repos configured yet';
		return;
	}
	scopeEl.textContent = `Default: bug tracker ${dB} + code host ${dS} · ${applyPlanCountText(plan)}`;
}

function updateDiscoverySummary(el, rawRoots) {
	if (!el) return;
	const text = discoverySummaryText(parseRootLines(rawRoots));
	if (el.textContent !== text) el.textContent = text;
}

function rootMatchesRepoPath(root, repoPath) {
	const r = String(root || '')
		.trim()
		.replace(/\/+$/, '');
	const p = String(repoPath || '');
	if (!r || !p) return false;
	if (r === '~' || r.startsWith('~/')) {
		const rest = r === '~' ? '' : r.slice(2).replace(/\/+$/, '');
		if (!rest) return true;
		return p.includes('/' + rest + '/') || p.endsWith('/' + rest);
	}
	if (r.startsWith('/')) return p === r || p.startsWith(r + '/');
	return p.includes('/' + r + '/') || p.startsWith(r + '/') || p === r;
}

function repoOpenCounts(r) {
	const bugs = Array.isArray(r?.pendingBugs) ? r.pendingBugs.length : 0;
	const prs = Array.isArray(r?.openPRs)
		? r.openPRs.filter(
				(p) => String(p?.state || 'OPEN').toUpperCase() === 'OPEN',
			).length
		: 0;
	return { bugs, prs, total: bugs + prs };
}

function repoQueueLabel(r) {
	const { bugs, prs } = repoOpenCounts(r);
	const parts = [];
	if (bugs) parts.push(`${bugs} bug${bugs === 1 ? '' : 's'}`);
	if (prs) parts.push(`${prs} PR${prs === 1 ? '' : 's'}`);
	return parts.length ? parts.join(' · ') : '';
}

function discoveryJoinHtml(rawRoots) {
	const saved = parseRootLines(savedScanRoots().join('\n'));
	const draft = rawRoots == null ? saved : parseRootLines(rawRoots);
	const isDraft = draft.join('\n') !== saved.join('\n');
	if (!S.overview) {
		return `<div class="config__join-empty meta">Waiting for the overview — matched repos appear here once it loads.</div>`;
	}
	const overviewRepos = Array.isArray(S.overview.repos)
		? [...S.overview.repos]
		: [];
	if (!draft.length) {
		if (saved.length)
			return `<div class="config__join-head"><h3 class="config__join-title">Matched repos</h3><span class="meta">live preview · draft not saved</span></div><div class="config__join-empty meta">No roots in the draft — the current overview still lists ${overviewRepos.length} repo${overviewRepos.length === 1 ? '' : 's'} until saved.</div>`;
		return `<div class="config__join-empty meta">Add a root above to see the repos it matches.</div>`;
	}
	const byRoot = new Map(draft.map((r) => [r, []]));
	const outside = [];
	for (const r of overviewRepos) {
		const hit = draft.find((root) => rootMatchesRepoPath(root, r.path));
		if (hit) byRoot.get(hit).push(r);
		else outside.push(r);
	}
	const sortRepos = (a, b) =>
		repoOpenCounts(b).total - repoOpenCounts(a).total ||
		String(a.repo || '').localeCompare(String(b.repo || ''));
	const repoItem = (r) => {
		const scm = r.scm || 'github';
		const host = r.host || '';
		const meta = !host
			? scm
			: host === 'github.com' && scm === 'github'
				? host
				: `${host} → ${scm}`;
		const label = repoQueueLabel(r);
		const queue = label
			? `<span class="config__join-queue">${esc(label)}</span>`
			: '';
		return `<li class="config__join-repo" title="${esc([r.path || r.repo || '', meta].filter(Boolean).join(' · '))}"><span class="mono config__join-name">${esc(r.repo || '')}</span><span class="config__join-meta">${esc(meta)}</span>${queue}</li>`;
	};
	const group = (label, list, { mono = false, note = '' } = {}) => {
		const listSorted = [...list].sort(sortRepos);
		const active = listSorted.filter(
			(r) => repoOpenCounts(r).total > 0,
		).length;
		const count = `${listSorted.length} repo${listSorted.length === 1 ? '' : 's'}${active ? ` · ${active} with open work` : ''}`;
		const top = listSorted.slice(0, 4);
		const rest = listSorted.slice(4);
		const listHtml = !listSorted.length
			? `<div class="config__join-empty meta">Not in the current overview yet — save to rescan this root.</div>`
			: `<ul class="config__join-list">${top.map(repoItem).join('')}</ul>${
					rest.length
						? `<details class="config__join-more"><summary>Show all ${listSorted.length} repos</summary><ul class="config__join-list">${rest.map(repoItem).join('')}</ul></details>`
						: ''
				}`;
		return `<div class="config__join-group"><div class="config__join-root"><span class="${mono ? 'mono ' : ''}config__join-path">${esc(label)}</span><span class="meta config__join-count">${esc(count)}</span></div>${note ? `<div class="meta config__join-note">${esc(note)}</div>` : ''}${listHtml}</div>`;
	};
	let html = `<div class="config__join-head"><h3 class="config__join-title">Matched repos</h3><span class="meta">${isDraft ? 'live preview of draft roots · save to rescan' : 'from saved roots · live overview'}</span></div>`;
	for (const root of draft)
		html += group(root, byRoot.get(root), { mono: true });
	if (outside.length)
		html += group('Outside scan roots', outside, {
			note: 'Not under any listed root — configured explicitly or discovered elsewhere.',
		});
	return html;
}

function renderDiscoveryJoin(host, rawRoots) {
	if (!host) return;
	host.replaceChildren(fragFromHtml(discoveryJoinHtml(rawRoots)));
}

function refreshDiscoveryDom() {
	const rootsEl = document.getElementById('cfg-scanRoots');
	const out = document.getElementById('cfg-discovery-output');
	if (out && rootsEl) updateDiscoverySummary(out, rootsEl.value);
	const join = document.getElementById('cfg-discovery-join');
	if (join) renderDiscoveryJoin(join, rootsEl?.value);
	updateDiscoveryApplyScope();
	syncDiscoveryDependencies(document.getElementById('configPane'));
}

// GROM-GR-68 slice 6: discovery fills views/config/discovery.html via DOM
// instead of string concat. Ids and data-f attributes are unchanged, so dirty
// tracking, field keys, validation, and save all work untouched.
function fillDiscoveryForm(frag) {
	const d = S.configData.defaults || {};
	const q = (sel) => frag.querySelector(sel);
	const rootsVal = (S.configData.scanRoots || []).join('\n');
	q('#cfg-discovery-output').textContent = discoverySummaryText(
		parseRootLines(rootsVal),
	);
	q('#cfg-scanRoots').value = rootsVal;
	renderHostRowsInto(
		q('#cfg-hosts'),
		Object.entries(S.configData.hosts || {}),
	);
	renderDiscoveryJoin(q('#cfg-discovery-join'), rootsVal);
	const dBugsSel = q('#cfg-defaults-bugs');
	const dBugsVal = d.bugs || 'github';
	dBugsSel.value = dBugsVal;
	if (dBugsSel.value !== dBugsVal) {
		// unknown legacy value — keep it visible instead of blanking the select
		const opt = document.createElement('option');
		opt.value = dBugsVal;
		opt.textContent = `${dBugsVal} (current)`;
		dBugsSel.appendChild(opt);
		dBugsSel.value = dBugsVal;
	}
	const dScmSel = q('#cfg-defaults-scm');
	const dScmVal = d.scm || 'github';
	dScmSel.value = dScmVal;
	if (dScmSel.value !== dScmVal) {
		const opt = document.createElement('option');
		opt.value = dScmVal;
		opt.textContent = `${dScmVal} (current)`;
		dScmSel.appendChild(opt);
		dScmSel.value = dScmVal;
	}
	const dAuto = d.autoDiscover !== false;
	q('#cfg-defaults-autoDiscover').checked = dAuto;
	q('#cfg-defaults-max').value = String(d.maxAutoDiscovered ?? 50);
}

const POLICY_GROUP_FIELDS = {
	autonomy: ['autonomy'],
	chaperone: [
		'chaperone.enabled',
		'chaperone.maxRounds',
		'chaperone.flakyChecks',
	],
	merge: [
		'merge.strategy',
		'merge.blockOnChangesRequested',
		'merge.autoMergeRisk',
	],
	sources: ['includeScmIssues', 'includeGromIssues'],
	sync: ['issueSync.mode', 'issueSync.repo', 'issueSync.intervalMinutes'],
	deploy: ['environments'],
};

const POLICY_GROUP_LABELS = {
	autonomy: 'autonomy',
	chaperone: 'chaperone',
	merge: 'merge',
	sources: 'issue-source',
	sync: 'sync',
	deploy: 'deploy',
};

const POLICY_FIELD_GROUP = Object.fromEntries(
	Object.entries(POLICY_GROUP_FIELDS).flatMap(([group, fields]) =>
		fields.map((field) => [field, group]),
	),
);

function policyRepoHasFieldOverride(repo, field) {
	if (!repo || typeof repo !== 'object') return false;
	switch (field) {
		case 'autonomy':
			return repo.autonomy != null && repo.autonomy !== '';
		case 'chaperone.enabled': {
			const c = repo.chaperone;
			return !!c && typeof c === 'object' && c.enabled != null;
		}
		case 'chaperone.maxRounds': {
			const c = repo.chaperone;
			return (
				!!c &&
				typeof c === 'object' &&
				c.maxRounds != null &&
				c.maxRounds !== ''
			);
		}
		case 'chaperone.flakyChecks': {
			const c = repo.chaperone;
			return (
				!!c && Array.isArray(c.flakyChecks) && c.flakyChecks.length > 0
			);
		}
		case 'merge.strategy': {
			const m = repo.merge;
			if (typeof m === 'string') return m !== '';
			return (
				!!m &&
				typeof m === 'object' &&
				m.strategy != null &&
				m.strategy !== ''
			);
		}
		case 'merge.blockOnChangesRequested': {
			const m = repo.merge;
			return (
				!!m &&
				typeof m === 'object' &&
				m.blockOnChangesRequested != null
			);
		}
		case 'merge.autoMergeRisk': {
			const m = repo.merge;
			return (
				!!m &&
				typeof m === 'object' &&
				m.autoMergeRisk != null &&
				m.autoMergeRisk !== ''
			);
		}
		case 'includeScmIssues':
			return repo.includeScmIssues != null;
		case 'includeGromIssues':
			return repo.includeGromIssues != null;
		case 'issueSync.mode': {
			const sync = repo.issueSync;
			return !!sync && typeof sync === 'object' && sync.mode != null;
		}
		case 'issueSync.repo': {
			const sync = repo.issueSync;
			return (
				!!sync &&
				typeof sync === 'object' &&
				sync.repo != null &&
				sync.repo !== ''
			);
		}
		case 'issueSync.intervalMinutes': {
			const sync = repo.issueSync;
			return (
				!!sync &&
				typeof sync === 'object' &&
				sync.intervalMinutes != null
			);
		}
		case 'environments':
			return (
				Array.isArray(repo.environments) && repo.environments.length > 0
			);
		default:
			return false;
	}
}

function policyRepoHasOverride(repo, group) {
	const fields = POLICY_GROUP_FIELDS[group] || [];
	return fields.some((field) => policyRepoHasFieldOverride(repo, field));
}

function policyRepoOverrideDetails(repo, group = null) {
	const out = [];
	if (!repo || typeof repo !== 'object') return out;
	const include = (field) => !group || POLICY_FIELD_GROUP[field] === group;
	if (include('autonomy') && policyRepoHasFieldOverride(repo, 'autonomy'))
		out.push(`Autonomy profile — ${repo.autonomy}`);
	const c = repo.chaperone;
	if (c && typeof c === 'object') {
		if (include('chaperone.enabled') && c.enabled != null)
			out.push(
				`PR chaperone: watch open PRs and fix blockers — ${c.enabled ? 'on' : 'off'}`,
			);
		if (
			include('chaperone.maxRounds') &&
			c.maxRounds != null &&
			c.maxRounds !== ''
		)
			out.push(`Chaperone max rounds — ${c.maxRounds}`);
		if (
			include('chaperone.flakyChecks') &&
			Array.isArray(c.flakyChecks) &&
			c.flakyChecks.length
		)
			out.push(`Chaperone flaky checks — ${c.flakyChecks.join(', ')}`);
	}
	const m = repo.merge;
	if (typeof m === 'string' && m) {
		if (include('merge.strategy')) out.push(`Merge strategy — ${m}`);
	} else if (m && typeof m === 'object') {
		if (include('merge.strategy') && m.strategy)
			out.push(`Merge strategy — ${m.strategy}`);
		if (
			include('merge.blockOnChangesRequested') &&
			m.blockOnChangesRequested != null
		)
			out.push(
				`Block merge when changes are requested — ${m.blockOnChangesRequested ? 'on' : 'off'}`,
			);
		if (
			include('merge.autoMergeRisk') &&
			m.autoMergeRisk != null &&
			m.autoMergeRisk !== ''
		)
			out.push(
				`Auto-merge risk threshold — ${{ off: 'off', low: 'low only', medium: 'low + medium', high: 'all risks' }[m.autoMergeRisk] || m.autoMergeRisk}`,
			);
	}
	if (include('includeScmIssues') && repo.includeScmIssues != null)
		out.push(
			`Also include issues from the code host — ${repo.includeScmIssues ? 'on' : 'off'}`,
		);
	if (include('includeGromIssues') && repo.includeGromIssues != null)
		out.push(
			`Also include local grom issues — ${repo.includeGromIssues ? 'on' : 'off'}`,
		);
	const sync = repo.issueSync;
	if (sync && typeof sync === 'object') {
		if (include('issueSync.mode') && sync.mode)
			out.push(`Issue sync mode — ${sync.mode}`);
		if (include('issueSync.repo') && sync.repo)
			out.push(`Team sync repo — ${sync.repo}`);
		if (
			include('issueSync.intervalMinutes') &&
			sync.intervalMinutes != null
		)
			out.push(`Sync every (minutes) — ${sync.intervalMinutes}`);
	}
	if (
		include('environments') &&
		Array.isArray(repo.environments) &&
		repo.environments.length
	)
		out.push(
			`Deploy environments (one per line, blank = single deploy) — ${repo.environments.join(', ')}`,
		);
	return out;
}

function policyCoverageText(entries, total) {
	if (!entries.length) return '';
	return `${entries.length} override${entries.length === 1 ? '' : 's'} · ${Math.max(0, total - entries.length)} inherit`;
}

function updatePolicyLiveSummary(root) {
	if (!root) return;
	const repos = S.configData?.repos || {};
	const names = Object.keys(repos);
	const total = names.length;
	const overviewNames = (S.overview?.repos || []).map((r) => r.repo);
	const discoveredOnly = overviewNames.filter(
		(name) => !names.includes(name),
	).length;
	const effectiveTotal = total + discoveredOnly;
	const q = (sel) => root.querySelector(sel);
	for (const group of Object.keys(POLICY_GROUP_FIELDS)) {
		const entries = names
			.filter((name) => policyRepoHasOverride(repos[name], group))
			.map((name) => ({
				name,
				values: policyRepoOverrideDetails(repos[name], group),
			}));
		const el = q(`#cfg-policy-coverage-${group}`);
		if (el) {
			el.textContent = entries.length
				? policyCoverageText(entries, effectiveTotal)
				: '';
			el.classList.toggle('is-hidden', !entries.length);
		}
	}
	const overriding = names.filter((name) =>
		Object.keys(POLICY_GROUP_FIELDS).some((group) =>
			policyRepoHasOverride(repos[name], group),
		),
	).length;
	const effectEl = q('#cfg-policy-effect');
	if (effectEl) {
		const population = `${total} configured${discoveredOnly ? ` + ${discoveredOnly} discovered-only` : ''}`;
		effectEl.textContent = effectiveTotal
			? `${effectiveTotal} repos in scope (${population}) · ${overriding ? `${overriding} override at least one default` : 'no overrides'}`
			: 'No repos yet';
	}
	const draftEl = q('#cfg-policy-draft');
	if (draftEl) {
		const saved =
			S.configSnapshot?.defaults || S.configData?.defaults || {};
		const draft = [];
		const impact = (field) => {
			const group = POLICY_FIELD_GROUP[field];
			const own = names.filter((name) =>
				policyRepoHasFieldOverride(repos[name], field),
			);
			const n = own.length;
			const siblings = names.filter(
				(name) =>
					!own.includes(name) &&
					policyRepoHasOverride(repos[name], group),
			).length;
			const affected = effectiveTotal - n;
			let text = `affects ${affected} repo${affected === 1 ? '' : 's'}`;
			if (n) text += ` (${n} override${n === 1 ? '' : 's'} this field)`;
			if (siblings)
				text += ` · ${siblings} override${siblings === 1 ? '' : 's'} a different ${POLICY_GROUP_LABELS[group] || group} field`;
			return text;
		};
		const savedMerge = normalizeMergeConfigClient(saved.merge);
		const autonomyEl = q('#cfg-defaults-autonomy');
		const savedAutonomy = saved.autonomy || 'assist';
		if (autonomyEl && autonomyEl.value !== savedAutonomy)
			draft.push(
				`Autonomy ${savedAutonomy} → ${autonomyEl.value} ${impact('autonomy')}`,
			);
		const savedCh =
			saved.chaperone && typeof saved.chaperone === 'object'
				? saved.chaperone
				: {};
		const savedChOn = savedCh.enabled === true;
		const chOnEl = q('#cfg-defaults-chaperoneEnabled');
		if (chOnEl && chOnEl.checked !== savedChOn)
			draft.push(
				`Chaperone ${savedChOn ? 'on' : 'off'} → ${chOnEl.checked ? 'on' : 'off'} ${impact('chaperone.enabled')}`,
			);
		const savedRounds = Number.isInteger(savedCh.maxRounds)
			? savedCh.maxRounds
			: 3;
		const roundsEl = q('#cfg-defaults-chaperoneMaxRounds');
		if (roundsEl) {
			const draftRounds = parseInt(roundsEl.value, 10);
			if (Number.isInteger(draftRounds) && draftRounds !== savedRounds)
				draft.push(
					`Max rounds ${savedRounds} → ${draftRounds} ${impact('chaperone.maxRounds')}`,
				);
		}
		const savedFlaky = Array.isArray(savedCh.flakyChecks)
			? savedCh.flakyChecks.join(', ')
			: '';
		const flakyEl = q('#cfg-defaults-chaperoneFlakyChecks');
		if (flakyEl) {
			const draftFlaky = parseFlakyChecks(flakyEl.value).join(', ');
			if (draftFlaky !== savedFlaky)
				draft.push(
					`Flaky checks ${savedFlaky || 'none'} → ${draftFlaky || 'none'} ${impact('chaperone.flakyChecks')}`,
				);
		}
		const mergeBlockEl = q('#cfg-defaults-mergeBlock');
		if (
			mergeBlockEl &&
			mergeBlockEl.checked !== savedMerge.blockOnChangesRequested
		)
			draft.push(
				`Merge gate ${savedMerge.blockOnChangesRequested ? 'on' : 'off'} → ${mergeBlockEl.checked ? 'on' : 'off'} ${impact('merge.blockOnChangesRequested')}`,
			);
		const mergeRiskEl = q('#cfg-defaults-autoMergeRisk');
		if (mergeRiskEl && mergeRiskEl.value !== savedMerge.autoMergeRisk)
			draft.push(
				`Auto-merge risk ${savedMerge.autoMergeRisk} → ${mergeRiskEl.value} ${impact('merge.autoMergeRisk')}`,
			);
		const scmIssuesEl = q('#cfg-defaults-includeScmIssues');
		const savedScmIssues = saved.includeScmIssues === true;
		if (scmIssuesEl && scmIssuesEl.checked !== savedScmIssues)
			draft.push(
				`Code-host issues ${savedScmIssues ? 'on' : 'off'} → ${scmIssuesEl.checked ? 'on' : 'off'} ${impact('includeScmIssues')}`,
			);
		const gromIssuesEl = q('#cfg-defaults-includeGromIssues');
		const savedGromIssues = saved.includeGromIssues !== false;
		if (gromIssuesEl && gromIssuesEl.checked !== savedGromIssues)
			draft.push(
				`Local grom issues ${savedGromIssues ? 'on' : 'off'} → ${gromIssuesEl.checked ? 'on' : 'off'} ${impact('includeGromIssues')}`,
			);
		const savedSync =
			saved.issueSync && typeof saved.issueSync === 'object'
				? saved.issueSync
				: {};
		const syncModeEl = q('#cfg-defaults-issueSyncMode');
		const savedSyncMode = savedSync.mode || 'local';
		if (syncModeEl && syncModeEl.value !== savedSyncMode)
			draft.push(
				`Issue sync ${savedSyncMode} → ${syncModeEl.value} ${impact('issueSync.mode')}`,
			);
		const syncRepoEl = q('#cfg-defaults-issueSyncRepo');
		const savedSyncRepo = savedSync.repo || '';
		if (syncRepoEl && syncRepoEl.value.trim() !== savedSyncRepo)
			draft.push(
				`Sync repo ${savedSyncRepo || 'none'} → ${syncRepoEl.value.trim() || 'none'} ${impact('issueSync.repo')}`,
			);
		const syncIntEl = q('#cfg-defaults-issueSyncInterval');
		const savedSyncInt =
			savedSync.intervalMinutes != null
				? String(savedSync.intervalMinutes)
				: '15';
		if (syncIntEl && String(syncIntEl.value).trim() !== savedSyncInt)
			draft.push(
				`Sync every ${savedSyncInt}m → ${String(syncIntEl.value).trim() || 'inherit'} ${impact('issueSync.intervalMinutes')}`,
			);
		const envEl = q('#cfg-defaults-environments');
		const savedEnvs = Array.isArray(saved.environments)
			? saved.environments.join(', ')
			: '';
		if (envEl) {
			const draftEnvs = String(envEl.value || '')
				.split('\n')
				.map((s) => s.trim())
				.filter(Boolean)
				.join(', ');
			if (draftEnvs !== savedEnvs)
				draft.push(
					`Deploy environments ${savedEnvs || 'single deploy'} → ${draftEnvs || 'single deploy'} ${impact('environments')}`,
				);
		}
		draftEl.textContent = draft.length
			? `Draft impact:\n• ${draft.join('\n• ')}`
			: '';
		draftEl.classList.toggle('is-hidden', !draft.length);
	}
}

function fillPolicyDefaults(frag) {
	const d = S.configData.defaults || {};
	const q = (sel) => frag.querySelector(sel);
	const originRow = q('#cfg-policy-origin-row');
	if (originRow) {
		const show = !!policyOriginRepo;
		originRow.classList.toggle('is-hidden', !show);
		if (show) {
			const link = q('#cfg-policy-origin-back');
			if (link) {
				link.textContent = `← Back to ${policyOriginRepo}`;
				link.href = `/config/repos/${encodeURIComponent(policyOriginRepo)}?tab=overview`;
			}
		}
	}
	const overridesEl = q('#cfg-policy-overrides');
	const repos = S.configData.repos || {};
	const overrides = Object.keys(repos)
		.sort()
		.map((name) => ({
			name,
			details: policyRepoOverrideDetails(repos[name] || {}),
		}))
		.filter((o) => o.details.length);
	if (overridesEl) {
		overridesEl.innerHTML = overrides.length
			? `<details class="config__policy-overrides-details"><summary>Show ${overrides.length} overriding repo${overrides.length === 1 ? '' : 's'}</summary><ul class="config__policy-overrides-list">${overrides
					.map(
						({ name, details }) =>
							`<li><a class="config__policy-repo-link" href="/config/repos/${encodeURIComponent(name)}?tab=overview" data-policy-repo="${esc(name)}">${esc(name)}</a> <span class="meta">${esc(details.join(' · '))}</span></li>`,
					)
					.join('')}</ul></details>`
			: '';
		const details = overridesEl.querySelector(
			'.config__policy-overrides-details',
		);
		const summary = details?.querySelector('summary');
		if (details && summary) {
			const labelFor = (open) =>
				`${open ? 'Hide' : 'Show'} ${overrides.length} overriding repo${overrides.length === 1 ? '' : 's'}`;
			summary.textContent = labelFor(details.open);
			details.addEventListener('toggle', () => {
				summary.textContent = labelFor(details.open);
			});
		}
	}
	q('#cfg-defaults-mergeBlock').checked = normalizeMergeConfigClient(
		d.merge,
	).blockOnChangesRequested;
	q('#cfg-defaults-autoMergeRisk').value =
		normalizeMergeConfigClient(d.merge).autoMergeRisk || 'off';
	q('#cfg-defaults-autonomy').value = d.autonomy || 'assist';
	const dChaperone = d.chaperone || {};
	q('#cfg-defaults-chaperoneEnabled').checked = dChaperone.enabled === true;
	q('#cfg-defaults-chaperoneMaxRounds').value = Number.isInteger(
		dChaperone.maxRounds,
	)
		? String(dChaperone.maxRounds)
		: '3';
	q('#cfg-defaults-chaperoneFlakyChecks').value = Array.isArray(
		dChaperone.flakyChecks,
	)
		? dChaperone.flakyChecks.join(', ')
		: '';
	q('#cfg-defaults-includeScmIssues').checked = d.includeScmIssues === true;
	q('#cfg-defaults-includeGromIssues').checked =
		d.includeGromIssues !== false;
	const dSync = d.issueSync || {};
	q('#cfg-defaults-issueSyncMode').value = dSync.mode || 'local';
	q('#cfg-defaults-issueSyncRepo').value = dSync.repo || '';
	q('#cfg-defaults-issueSyncInterval').value = String(
		dSync.intervalMinutes ?? 15,
	);
	q('#cfg-defaults-environments').value = (d.environments || []).join('\n');
	updatePolicyLiveSummary(frag);
}

function fillNetworkForm(frag) {
	const serve = S.configData.serve || { host: '127.0.0.1', port: 4747 };
	const tokenHasValue = !!serve.token;
	const mcp = S.configData.mcp || { enabled: false };
	const mcpOn = mcp.enabled === true;
	const q = (sel) => frag.querySelector(sel);
	q('#cfg-serve-host').value = serve.host || '127.0.0.1';
	q('#cfg-serve-port').value = String(serve.port || 4747);
	q('#cfg-serve-token').placeholder = tokenHasValue
		? 'Saved — type new'
		: 'No auth — add token';
	q('#cfg-serve-token').title = tokenHasValue
		? 'Saved — enter a new token to replace it'
		: 'Empty = no auth — prefer GROM_TOKEN env';
	q('#cfg-serve-token-clear-wrap').classList.toggle(
		'is-hidden',
		!tokenHasValue,
	);
	q('#cfg-serve-token-clear').checked = false;
	q('#cfg-mcp-enabled').checked = mcpOn;
	q('[data-bind="mcpLabel"]').textContent = mcpOn ? 'Enabled' : 'Disabled';
}

function fillAppearanceForm(frag) {
	const q = (sel) => frag.querySelector(sel);
	const pref = currentThemePref();
	q('[data-bind="themeOpts"]').replaceChildren(
		...['light', 'system', 'dark'].map((v) => {
			const active = pref === v;
			const b = document.createElement('button');
			b.className = 'theme-opt' + (active ? ' active' : '');
			b.dataset.themeOpt = v;
			b.setAttribute('role', 'radio');
			b.setAttribute('aria-checked', String(active));
			b.setAttribute('tabindex', active ? '0' : '-1');
			b.textContent =
				v === 'light' ? 'Light' : v === 'system' ? 'System' : 'Dark';
			return b;
		}),
	);
	q('[data-bind="themeCaption"]').textContent = themeCaption();
	const palette = effPalette();
	q('[data-bind="paletteOpts"]').replaceChildren(
		...['classic', 'violet', 'ocean', 'ember'].map((v) => {
			const active = palette === v;
			const b = document.createElement('button');
			b.className = 'theme-opt' + (active ? ' active' : '');
			b.dataset.paletteOpt = v;
			b.setAttribute('role', 'radio');
			b.setAttribute('aria-checked', String(active));
			b.setAttribute('tabindex', active ? '0' : '-1');
			b.textContent = paletteLabel(v);
			return b;
		}),
	);
	q('[data-bind="paletteCaption"]').textContent = paletteCaption();
	frag.querySelectorAll('.palette-preview').forEach((el) =>
		el.setAttribute('data-preview-palette', palette),
	);
	{
		const follow = q('[data-bind="paletteFollow"]');
		const paletteSource =
			S.paletteTrial !== undefined ? 'trial' : resolvePaletteSource();
		if (paletteSource === 'local')
			follow.replaceChildren(
				fragFromHtml(
					'<div><button class="btn" id="palette-follow">Follow config</button></div>',
				),
			);
		else follow.remove();
	}
	q('[data-bind="soundsCard"]').replaceChildren(
		fragFromHtml(cfgSoundsHtml()),
	);
	const navStats = q('#cfg-show-navstats');
	navStats.checked = S.configData?.ui?.showNavStats !== false;
	navStats.disabled = navStatsPhoneOnly();
}

function fillNotifyForm(frag) {
	const n = S.configData.notify;
	let notifyType = 'auto';
	if (n === null) notifyType = 'off';
	else if (typeof n === 'string') notifyType = n;
	else if (typeof n === 'object' && n.type) notifyType = n.type;
	const isObj = typeof n === 'object' && n !== null;
	const showRaw = !!(
		(isObj && !['command', 'exec', 'webhook', 'script'].includes(n.type)) ||
		(typeof n === 'string' && !['auto', 'off'].includes(n))
	);
	frag.querySelector('#cfg-notify-type').value = showRaw
		? 'custom'
		: notifyType;
}

function syncAgentAdvancedOpen(toggle = false) {
	const details = document.getElementById('cfg-agent-advanced');
	if (!details) return;
	const sel = document.getElementById('cfg-agent-preset');
	const cmd = document.getElementById('cfg-agent-command')?.value || '';
	const args = (document.getElementById('cfg-agent-args')?.value || '')
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean);
	const cwd = document.getElementById('cfg-agent-cwd')?.value || '';
	const preset = (S.agentPresetsCache?.presets || {})[sel?.value];
	const matches =
		!!preset &&
		preset.command === cmd &&
		JSON.stringify(preset.args || []) === JSON.stringify(args) &&
		(preset.cwd || '') === cwd;
	if (!matches) details.open = true;
	else if (toggle) details.open = false;
}

function fillAutomationForm(frag) {
	const q = (sel) => frag.querySelector(sel);
	fillPolicyDefaults(frag);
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
	q('#cfg-agent-preset').innerHTML =
		Object.entries(presets)
			.map(
				([k, pr]) =>
					`<option value="${esc(k)}" ${matchKey === k ? 'selected' : ''}>${esc(pr.label || k)}</option>`,
			)
			.join('') +
		`<option value="custom" ${matchKey === 'custom' ? 'selected' : ''}>custom…</option>`;
	q('#cfg-agent-command').value = curAgent.command;
	q('#cfg-agent-args').value = (curAgent.args || ['{prompt}']).join('\n');
	q('#cfg-agent-cwd').value = curAgent.cwd || '';
	q('[data-bind="agentPh"]').replaceChildren(
		fragFromHtml(
			(S.agentPresetsCache.placeholders || [])
				.map(
					(v) =>
						`<span class="config__placeholder-item"><span class="pr__strong">${esc(v)}</span> ${esc((S.agentPresetsCache.help || {})[v] || '')}</span>`,
				)
				.join(''),
		),
	);
	syncAgentAdvancedOpen();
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
	q('#cfg-scan-preset').innerHTML =
		Object.entries(presets)
			.map(
				([k, pr]) =>
					`<option value="${esc(k)}" ${scanAgentStr === k ? 'selected' : ''}>${esc(pr.label || k)}</option>`,
			)
			.join('') +
		`<option value="custom" ${!isScanPreset ? 'selected' : ''}>custom…</option>`;
	q('#cfg-scan-command').value =
		typeof scanAgentRaw === 'string'
			? presets[scanAgentRaw]?.command || scanAgentRaw
			: scanAgentRaw.command || 'opencode';
	q('#cfg-scan-args').value =
		typeof scanAgentRaw === 'string'
			? (presets[scanAgentRaw]?.args || ['{prompt}']).join('\n')
			: Array.isArray(scanAgentRaw.args)
				? scanAgentRaw.args.join('\n')
				: '{prompt}';
	const scanHelp =
		S.agentPresetsCache.scanHelp || S.agentPresetsCache.help || {};
	q('[data-bind="scanPh"]').replaceChildren(
		fragFromHtml(
			(S.agentPresetsCache.placeholders || [])
				.map(
					(v) =>
						`<span class="config__placeholder-item"><span class="pr__strong">${esc(v)}</span> ${esc(scanHelp[v] || '')}</span>`,
				)
				.join(''),
		),
	);
	q('#cfg-defaults-autofixModel').value = dflts.autofixModel || '';
	q('#cfg-defaults-autofixTimeout').value = dflts.autofixTimeout || '15m';
	q('#cfg-defaults-prGenerateModel').value = dflts.prGenerateModel || '';
	q('#cfg-defaults-issueGenerateModel').value =
		dflts.issueGenerateModel || '';
	q('#cfg-scan-model').value = scan.model || '';
	q('#cfg-scan-verifierModel').value = scan.verifierModel || '';
	q('#cfg-scan-verifierBatch').value =
		scan.verifierBatch !== false ? 'true' : 'false';
	q('#cfg-scan-verifierEndpoint').value = scan.verifierEndpoint || '';
	q('#cfg-scan-verifierApiKeyEnv').value = scan.verifierApiKeyEnv || '';
	const at = ['agents', 'policy', 'templates', 'scan'].includes(
		S.automationTab,
	)
		? S.automationTab
		: 'agents';
	frag.querySelectorAll('[data-automation-tab]').forEach((t) => {
		const isActive = t.dataset.automationTab === at;
		t.classList.toggle('active', isActive);
		t.setAttribute('aria-selected', String(isActive));
		t.setAttribute('tabindex', isActive ? '0' : '-1');
	});
	frag.querySelectorAll('[data-automation-tabpane]').forEach((p) => {
		p.classList.toggle('is-hidden', p.dataset.automationTabpane !== at);
	});
}

async function buildAutomationNode(pane, section) {
	const myData = S.configData;
	if (!isViewReady('config/automation')) {
		try {
			await ensureView('config/automation');
		} catch (e) {
			try {
				console.warn('[config] automation view load failed', e);
			} catch {}
			if (S.configSection !== section || S.configData !== myData)
				return null;
			if (S.configDirty) {
				showToast(
					`Automation view failed to load (${e?.message || 'unknown error'}) — keeping your edits`,
					3500,
				);
				return null;
			}
			pane.innerHTML = `<div class="config__load-error">Failed to load automation view (${esc(e?.message || 'unknown error')}) — <button class="btn" id="cfgAutomationRetry">Retry</button></div>`;
			document
				.getElementById('cfgAutomationRetry')
				?.addEventListener('click', () => renderConfigSection());
			return null;
		}
		if (
			S.configSection !== section ||
			S.configData !== myData ||
			!pane.isConnected
		)
			return null;
	}
	const frag = clone('config-automation');
	fillAutomationForm(frag);
	return frag;
}

const SCAN_SELECT_HELP = {
	schedule:
		'Changed files: scan on push/PR diff. Full sweep (interval): scan one chunk of the repo each daemon interval. Changed + full sweep: both.',
	action: 'Promote to queue: hold findings for review in the queue. Open PR directly: open PRs without review, spending review attention.',
	minconf:
		'Verifier confidence required before a finding proceeds (High, Medium, or Low).',
	minsev: 'Drop findings below this severity; Keep all keeps everything.',
};

function buildScanCategoryRows(scan) {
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
			['', 'Keep all'],
			...SEVERITY_LEVELS.map((s) => [s, s[0].toUpperCase() + s.slice(1)]),
		]
			.map(
				([val, text]) =>
					`<option value="${val}" ${minSev === val ? 'selected' : ''}>${text}</option>`,
			)
			.join('');
		const isOff = sched === 'off';
		const isBilled = k === 'defects';
		return `<tr data-scan-cat-row="${esc(k)}" class="${isOff ? 'is-off' : ''}"><td class="config__table-cell"><span class="config__category-title">${esc(meta.label || k)}</span><span class="pill pill--muted config__category-off">Off</span>${isBilled ? '<span class="pill pill--scan-billed">LLM · billed</span>' : ''}<div class="meta config__category-desc">${esc(meta.desc || k)}</div></td><td class="config__table-cell" data-label="Schedule"><select data-scan-cat-schedule="${esc(k)}" aria-label="${esc(meta.label || k)} schedule" title="${SCAN_SELECT_HELP.schedule}" aria-description="${SCAN_SELECT_HELP.schedule}" class="config-input config__table-select"><option value="diff-and-full" ${sched === 'diff-and-full' ? 'selected' : ''}>Changed + full sweep</option><option value="full-only" ${sched === 'full-only' ? 'selected' : ''}>Full sweep (interval)</option><option value="diff-only" ${sched === 'diff-only' ? 'selected' : ''}>Changed files</option><option value="off" ${isOff ? 'selected' : ''}>Off</option></select></td><td class="config__table-cell" data-label="Action"><select data-scan-cat-action="${esc(k)}" aria-label="${esc(meta.label || k)} action" title="${SCAN_SELECT_HELP.action}" aria-description="${SCAN_SELECT_HELP.action}" class="config-input config__table-select${action === 'pr' ? ' is-caution' : ''}"><option value="issue" ${action !== 'pr' ? 'selected' : ''}>Promote to queue</option><option value="pr" ${action === 'pr' ? 'selected' : ''}>Open PR directly</option></select></td><td class="config__table-cell" data-label="Min confidence"><select data-scan-cat-minconf="${esc(k)}" aria-label="${esc(meta.label || k)} minimum confidence" title="${SCAN_SELECT_HELP.minconf}" aria-description="${SCAN_SELECT_HELP.minconf}" class="config-input config__table-select"><option value="high" ${minConf === 'high' ? 'selected' : ''}>High</option><option value="medium" ${minConf === 'medium' ? 'selected' : ''}>Medium</option><option value="low" ${minConf === 'low' ? 'selected' : ''}>Low</option></select></td><td class="config__table-cell" data-label="Min severity"><select data-scan-cat-minsev="${esc(k)}" aria-label="${esc(meta.label || k)} minimum severity" title="${SCAN_SELECT_HELP.minsev}" aria-description="${SCAN_SELECT_HELP.minsev}" class="config-input config__table-select">${minSevOpts}</select></td></tr>`;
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
			return `<tr data-scan-cat-row="${esc(k)}" class="${xoff ? 'is-off' : ''}"><td class="config__table-cell"><span class="mono config__table-key">${esc(k)}</span><span class="pill pill--muted config__category-off">Off</span><div class="meta config__category-desc">Unknown key — check spelling or delete it below</div><button class="btn btn--slim" data-scan-cat-delete="${esc(k)}">Delete</button></td><td class="config__table-cell" data-label="Schedule"><select data-scan-cat-schedule="${esc(k)}" aria-label="${esc(k)} schedule" title="${SCAN_SELECT_HELP.schedule}" aria-description="${SCAN_SELECT_HELP.schedule}" class="config-input config__table-select"><option value="diff-and-full" ${xsched === 'diff-and-full' ? 'selected' : ''}>Changed + full sweep</option><option value="full-only" ${xsched === 'full-only' ? 'selected' : ''}>Full sweep (interval)</option><option value="diff-only" ${xsched === 'diff-only' ? 'selected' : ''}>Changed files</option><option value="off" ${xoff ? 'selected' : ''}>Off</option></select></td><td class="config__table-cell" data-label="Action"><select data-scan-cat-action="${esc(k)}" aria-label="${esc(k)} action" title="${SCAN_SELECT_HELP.action}" aria-description="${SCAN_SELECT_HELP.action}" class="config-input config__table-select${action === 'pr' ? ' is-caution' : ''}"><option value="issue" ${action !== 'pr' ? 'selected' : ''}>Promote to queue</option><option value="pr" ${action === 'pr' ? 'selected' : ''}>Open PR directly</option></select></td><td class="config__table-cell" data-label="Min confidence"><select data-scan-cat-minconf="${esc(k)}" aria-label="${esc(k)} minimum confidence" title="${SCAN_SELECT_HELP.minconf}" aria-description="${SCAN_SELECT_HELP.minconf}" class="config-input config__table-select"><option value="high" ${(v.minConfidence || '') === 'high' ? 'selected' : ''}>High</option><option value="medium" ${(v.minConfidence || 'medium') === 'medium' ? 'selected' : ''}>Medium</option><option value="low" ${(v.minConfidence || '') === 'low' ? 'selected' : ''}>Low</option></select></td><td class="config__table-cell" data-label="Min severity"><select data-scan-cat-minsev="${esc(k)}" aria-label="${esc(k)} minimum severity" title="${SCAN_SELECT_HELP.minsev}" aria-description="${SCAN_SELECT_HELP.minsev}" class="config-input config__table-select"><option value="">Keep all</option></select></td></tr>`;
		})
		.join('');
	return catRows + extraCats;
}

function buildScanAdvRows(scan) {
	const cats = scan.categories || {};
	const CAT_DEFAULTS = Object.fromEntries(
		SCAN_CATEGORIES.map((c) => [c.key, { ...c.defaults }]),
	);
	function advRow(k, labelHtml) {
		const v = cats[k] || {};
		const minConf =
			v.minConfidence || CAT_DEFAULTS[k]?.minConfidence || 'medium';
		const minSev = v.minSeverity || '';
		const minSevOpts = [
			['', 'Keep all'],
			...SEVERITY_LEVELS.map((s) => [s, s[0].toUpperCase() + s.slice(1)]),
		]
			.map(
				([val, text]) =>
					`<option value="${val}" ${minSev === val ? 'selected' : ''}>${text}</option>`,
			)
			.join('');
		const vModel = v.verifierModel || '';
		const vBatch = v.verifierBatch !== false;
		return `<tr><td class="config__table-cell">${labelHtml}</td><td class="config__table-cell" data-label="Verifier model"><input data-scan-cat-verifier="${esc(k)}" value="${esc(vModel)}" placeholder="inherit: ${esc(scan.verifierModel || 'off')}" title="Inherits ${esc(scan.verifierModel || 'off')} from Automation → Scan & verify" aria-label="${esc(k)} verifier model" class="config-input config__table-input"></td><td class="config__table-cell" data-label="Batch"><select data-scan-cat-vbatch="${esc(k)}" aria-label="${esc(k)} verifier batching" class="config-input config__table-input"><option value="true" ${vBatch ? 'selected' : ''}>Batch 5</option><option value="false" ${!vBatch ? 'selected' : ''}>Per-candidate</option></select></td></tr>`;
	}
	return [
		...SCAN_CATEGORIES.map((c) => [
			c.key,
			`<span class="config__category-title">${esc(c.label)}</span>`,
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
}

function fillScanningForm(frag) {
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
	const q = (sel) => frag.querySelector(sel);
	const enabledEl = q('#cfg-scan-enabled');
	enabledEl.checked = !!scan.enabled;
	const enabledLabel = q('[data-bind="scanEnabledLabel"]');
	enabledLabel.textContent = scan.enabled ? 'Enabled' : 'Disabled';
	enabledLabel.classList.toggle('is-off', !scan.enabled);
	q('#cfg-scan-keepPromoted').checked = !!scan.keepPromoted;
	q('#cfg-scan-interval').value = String(scan.daemon?.intervalMinutes || 60);
	q('#cfg-scan-chunk').value = String(scan.daemon?.chunkSize || 50);
	q('#cfg-scan-max').value = String(scan.maxFindingsPerScan || 5);
	const limits = scan.limits || { maxPRsPerDay: 3, maxPRsPerTick: 2 };
	q('#cfg-scan-maxPRsPerDay').value = String(limits.maxPRsPerDay || 3);
	q('#cfg-scan-maxPRsPerTick').value = String(limits.maxPRsPerTick || 2);
	q('[data-bind="catRows"]').replaceChildren(
		fragFromHtml(buildScanCategoryRows(scan)),
	);
	q('[data-bind="advRows"]').replaceChildren(
		fragFromHtml(buildScanAdvRows(scan)),
	);
	q('#cfg-scan-ignore').value = (scan.ignorePatterns || []).join('\n');
}

function repoHasScanOverrides(repoCfg) {
	const sc = repoCfg && typeof repoCfg === 'object' ? repoCfg.scan : null;
	if (!sc || typeof sc !== 'object') return false;
	return Object.entries(sc).some(([, v]) => {
		if (v === undefined || v === null || v === '') return false;
		if (Array.isArray(v)) return v.length > 0;
		if (typeof v === 'object') return Object.keys(v).length > 0;
		return true;
	});
}

function repoScanOverrideSummary(repoCfg) {
	const sc = repoCfg && typeof repoCfg === 'object' ? repoCfg.scan : null;
	if (!sc || typeof sc !== 'object') return '';
	const parts = [];
	for (const [key, val] of Object.entries(sc)) {
		if (val === undefined || val === null || val === '') continue;
		if (Array.isArray(val)) {
			if (!val.length) continue;
			parts.push(
				key === 'ignorePatterns'
					? `${val.length} ignore pattern${val.length === 1 ? '' : 's'}`
					: `${val.length} ${key}`,
			);
			continue;
		}
		if (typeof val === 'object') {
			const n = Object.keys(val).length;
			if (!n) continue;
			if (key === 'categories')
				parts.push(`${n} categor${n === 1 ? 'y' : 'ies'}`);
			else parts.push(`${key} override`);
			continue;
		}
		if (key === 'enabled') parts.push(val ? 'scan on' : 'scan off');
		else parts.push(`${key}: ${val}`);
	}
	return parts.join(' · ');
}

function fillReposListForm(frag) {
	const overviewList = S.overview?.repos || [];
	const overviewMap = new Map(overviewList.map((r) => [r.repo, r]));
	const configRepos = Object.keys(S.configData.repos || {});
	const allRepos = [
		...new Set([...overviewList.map((r) => r.repo), ...configRepos]),
	].sort();
	const q = S.configReposSearch.toLowerCase();
	const scanOnly = !!S.configReposScanOnly;
	const keywordFiltered = allRepos.filter((r) => r.toLowerCase().includes(q));
	const filtered = scanOnly
		? keywordFiltered.filter((r) =>
				repoHasScanOverrides((S.configData.repos || {})[r]),
			)
		: keywordFiltered;
	const countEl = frag.querySelector('[data-bind="count"]');
	const configuredCount = configRepos.length;
	const discoveredOnly = allRepos.filter(
		(r) => !configRepos.includes(r),
	).length;
	const countText = `${filtered.length === allRepos.length ? allRepos.length : `${filtered.length} / ${allRepos.length}`} repos · ${configuredCount} configured${discoveredOnly ? ` · ${discoveredOnly} discovered` : ''}${scanOnly ? ' · scan overrides only' : ''}`;
	countEl.textContent = countText;
	countEl.title = `${configuredCount} configured in config.json · ${discoveredOnly} discovered from overview`;
	frag.querySelector('#config-repos-search').value = S.configReposSearch;
	frag.querySelector('#config-repos-clear')?.classList.toggle(
		'is-hidden',
		!S.configReposSearch,
	);
	const hint = frag.querySelector('[data-bind="hint"]');
	const hintParts = [];
	if (scanOnly)
		hintParts.push(
			'<div class="config__scan-scope"><span class="config__repo-tag config__repo-tag--scan">scan overrides only</span><button type="button" class="btn btn--slim" id="config-repos-clear-scan-scope">Show all repos</button></div>',
		);
	if (S.globalRepo != null)
		hintParts.push(
			`<div class="mono config__focus-hint">Focused on ${esc(S.globalRepo)} — clear the header selector to multi-search.</div>`,
		);
	if (hintParts.length)
		hint.replaceChildren(fragFromHtml(hintParts.join('')));
	else hint.remove();
	let rows = '';
	if (!allRepos.length) {
		rows = emptyState({
			icon: 'folder',
			title: 'No repos yet',
			sub: 'Add scanRoots or create one below.',
			actionHtml: `<div class="config__section--spaced"><input id="cfg-add-repo" placeholder="owner/repo" class="config-input config__repo-input"><button class="btn config__repo-add-btn" id="cfg-add-repo-btn">Add repo</button></div>`,
			compact: true,
		});
	} else if (!filtered.length) {
		const emptyTitle =
			scanOnly && !S.configReposSearch
				? 'No repos have scan overrides.'
				: `No repos match “${S.configReposSearch}”${scanOnly ? ' with scan overrides' : ''}.`;
		rows = emptyState({
			icon: 'search',
			title: emptyTitle,
			compact: true,
		});
	} else {
		rows = `<div class="config__table-wrap"><table class="config__table config__repos-table"><thead><tr class="config__table-head-row"><th class="config__table-head" scope="col">Repo</th><th class="config__table-head" scope="col">Path</th><th class="config__table-head" scope="col">Deploy</th><th class="config__table-head" scope="col">Enabled</th><th class="config__table-head" scope="col"><span class="meta">Open</span></th></tr></thead><tbody>`;
		const configuredSet = new Set(configRepos);
		for (const repo of filtered) {
			const v = (S.configData.repos || {})[repo] || {};
			const ov = overviewMap.get(repo);
			const repoPath = ov?.path || v.path || '';
			const enabled = v.enabled !== false;
			const isFocus = S.globalRepo != null && repo === S.globalRepo;
			const dep =
				v.deploy && v.deploy.type && v.deploy.type !== 'none'
					? `<span class="pr__pill--success">deploy</span>`
					: `<span class="config__pill--muted">no deploy</span>`;
			const pathHtml = repoPath
				? `<span class="mono config__repo-path" title="${esc(repoPath)}">${esc(repoPath)}</span>`
				: `<span class="config__repo-path config__repo-path--missing">not found locally</span>`;
			const sourceTag = configuredSet.has(repo)
				? ''
				: ` <span class="config__repo-tag">discovered</span>`;
			const scanOv = repoScanOverrideSummary(v);
			const scanTag = scanOv
				? ` <span class="config__repo-tag config__repo-tag--scan" title="Scan overrides: ${esc(scanOv)}">scan override · ${esc(scanOv)}</span>`
				: '';
			rows += `<tr class="config-repo-row ${isFocus ? 'focused' : ''}" data-config-repo-row="${esc(repo)}"><td class="config__table-cell" data-label="Repo"><span class="mono config__repo-name">${esc(repo)}</span>${sourceTag}${scanTag}</td><td class="config__table-cell" data-label="Path">${pathHtml}</td><td class="config__table-cell" data-label="Deploy">${dep}</td><td class="config__table-cell" data-label="Enabled"><label class="switch" data-config-repo-switch="${esc(repo)}"><input type="checkbox" data-config-repo-enabled="${esc(repo)}" ${enabled ? 'checked' : ''} aria-label="Enable ${esc(repo)}"><span class="switch-slider"></span></label></td><td class="config__table-cell"><button type="button" class="btn btn--slim" data-config-repo-open="${esc(repo)}" aria-label="Open ${esc(repo)}">${icon('chevron-right', { size: 14 })}</button></td></tr>`;
		}
		rows += '</tbody></table></div>';
	}
	frag.querySelector('[data-bind="rows"]').replaceChildren(
		fragFromHtml(rows),
	);
	return frag;
}

async function buildReposListNode(pane, section) {
	const myData = S.configData;
	if (!isViewReady('config/repos-list')) {
		try {
			await ensureView('config/repos-list');
		} catch (e) {
			try {
				console.warn('[config] repos view load failed', e);
			} catch {}
			if (S.configSection !== section || S.configData !== myData)
				return null;
			if (S.configDirty) {
				showToast(
					`Repos view failed to load (${e?.message || 'unknown error'}) — keeping your edits`,
					3500,
				);
				return null;
			}
			pane.innerHTML = `<div class="config__load-error">Failed to load repos view (${esc(e?.message || 'unknown error')}) — <button class="btn" id="cfgReposRetry">Retry</button></div>`;
			document
				.getElementById('cfgReposRetry')
				?.addEventListener('click', () => renderConfigSection());
			return null;
		}
		if (
			S.configSection !== section ||
			S.configData !== myData ||
			!pane.isConnected
		)
			return null;
	}
	return fillReposListForm(clone('config-repos-list'));
}

async function buildScanningNode(pane, section) {
	const myData = S.configData;
	if (!isViewReady('config/scanning')) {
		try {
			await ensureView('config/scanning');
		} catch (e) {
			try {
				console.warn('[config] scanning view load failed', e);
			} catch {}
			if (S.configSection !== section || S.configData !== myData)
				return null;
			if (S.configDirty) {
				showToast(
					`Scanning view failed to load (${e?.message || 'unknown error'}) — keeping your edits`,
					3500,
				);
				return null;
			}
			pane.innerHTML = `<div class="config__load-error">Failed to load scanning view (${esc(e?.message || 'unknown error')}) — <button class="btn" id="cfgScanningRetry">Retry</button></div>`;
			document
				.getElementById('cfgScanningRetry')
				?.addEventListener('click', () => renderConfigSection());
			return null;
		}
		if (
			S.configSection !== section ||
			S.configData !== myData ||
			!pane.isConnected
		)
			return null;
	}
	const frag = clone('config-scanning');
	fillScanningForm(frag);
	return frag;
}

function repoScanScheduleLabel(v) {
	return (
		{
			'diff-and-full': 'Changed + full',
			'full-only': 'Full sweep',
			'diff-only': 'Changed files',
			off: 'Off',
		}[v] ||
		v ||
		'Off'
	);
}

function buildRepoScanCatRows(repo) {
	const scanV = S.configData.repos?.[repo]?.scan || null;
	const globalCats = S.configData.scan?.categories || {};
	const perRepoCats = scanV?.categories || {};
	const allKeys = [
		...new Set([
			...SCAN_CATEGORY_KEYS,
			...Object.keys(globalCats),
			...Object.keys(perRepoCats),
		]),
	];
	const actionDisplay = (v) =>
		v === 'pr' ? 'Open PR directly' : 'Promote to queue';
	const cap = (v) => {
		const s = String(v || '');
		return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
	};
	const sevDisplay = (v) => (!v || v === 'none' ? 'Keep all' : cap(v));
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
			const schedVal = pv.schedule ?? '';
			const actionVal = pv.action ?? '';
			const minConfVal = pv.minConfidence ?? '';
			const minSevSet = Object.prototype.hasOwnProperty.call(
				pv,
				'minSeverity',
			);
			const minSevVal = minSevSet ? (pv.minSeverity ?? 'none') : '';
			const effEnabled = gv.enabled ? 'on' : 'off';
			const effSchedule = repoScanScheduleLabel(gv.schedule || 'off');
			const effAction = actionDisplay(gv.action || 'issue');
			const effConf = cap(gv.minConfidence || 'medium');
			const effSev = sevDisplay(gv.minSeverity);
			const effBatch =
				gv.verifierBatch !== false ? 'Batch 5' : 'Per-candidate';
			const effModel = gv.verifierModel || 'off';
			const firstOpt = (selected, label) =>
				`<option value=""${selected ? ' selected' : ''}>Inherit — ${esc(label)}</option>`;
			const catSelect = ({
				id,
				field,
				aria,
				fieldLabel,
				eff,
				selected,
				options,
				extra = '',
			}) =>
				`<select id="${id}" data-f="scan.categories.${esc(k)}.${field}" data-inherit-label="inherit (global ${esc(eff)})" data-inherit-keep="1" data-field-label="${fieldLabel}" aria-label="${label} ${aria}" class="config-input config__per-repo-select${extra}">${firstOpt(selected, eff)}${options}</select>`;
			const meta = SCAN_CATEGORIES.find((c) => c.key === k) || {};
			const label = esc(meta.label || k);
			const effSched = schedVal || gv.schedule || 'off';
			const effOn =
				enabledVal === ''
					? effSched !== 'off' && gv.enabled !== false
					: enabledVal === 'true';
			const rowOff = !effOn || effSched === 'off';
			const overrideNames = [];
			if (enabledVal !== '') overrideNames.push('Enabled');
			if (schedVal !== '') overrideNames.push('Schedule');
			if (actionVal !== '') overrideNames.push('Action');
			if (minConfVal !== '') overrideNames.push('Min confidence');
			if (minSevSet) overrideNames.push('Min severity');
			if (pv.verifierModel) overrideNames.push('Verifier model');
			if (pv.verifierBatch != null) overrideNames.push('Batching');
			const summary = overrideNames.length
				? `${overrideNames.length} override${overrideNames.length === 1 ? '' : 's'}: ${overrideNames.join(', ')}`
				: 'Inherits global settings';
			const idBase = `cfg-repo-cat-${esc(k)}`;
			const minSevOpts = [
				`<option value="none" ${minSevVal === 'none' ? 'selected' : ''}>Keep all</option>`,
				...SEVERITY_LEVELS.map(
					(s) =>
						`<option value="${s}" ${minSevVal === s ? 'selected' : ''}>${cap(s)}</option>`,
				),
			].join('');
			const enabledSelect = catSelect({
				id: `${idBase}-enabled`,
				field: 'enabled',
				aria: 'enabled',
				fieldLabel: 'Enabled',
				eff: effEnabled,
				selected: enabledVal === '',
				options: `<option value="true" ${enabledVal === 'true' ? 'selected' : ''}>on</option><option value="false" ${enabledVal === 'false' ? 'selected' : ''}>off</option>`,
			});
			const scheduleSelect = catSelect({
				id: `${idBase}-schedule`,
				field: 'schedule',
				aria: 'schedule',
				fieldLabel: 'Schedule',
				eff: effSchedule,
				selected: !schedVal,
				options: `<option value="diff-and-full" ${schedVal === 'diff-and-full' ? 'selected' : ''}>Changed + full</option><option value="full-only" ${schedVal === 'full-only' ? 'selected' : ''}>Full sweep</option><option value="diff-only" ${schedVal === 'diff-only' ? 'selected' : ''}>Changed files</option><option value="off" ${schedVal === 'off' ? 'selected' : ''}>Off</option>`,
			});
			const actionSelect = catSelect({
				id: `${idBase}-action`,
				field: 'action',
				aria: 'action',
				fieldLabel: 'Action',
				eff: effAction,
				selected: !actionVal,
				options: `<option value="issue" ${actionVal === 'issue' ? 'selected' : ''}>Promote to queue</option><option value="pr" ${actionVal === 'pr' ? 'selected' : ''}>Open PR directly</option>`,
				extra: (actionVal || gv.action) === 'pr' ? ' is-caution' : '',
			});
			const confSelect = catSelect({
				id: `${idBase}-minConfidence`,
				field: 'minConfidence',
				aria: 'minimum confidence',
				fieldLabel: 'Min confidence',
				eff: effConf,
				selected: !minConfVal,
				options: `<option value="high" ${minConfVal === 'high' ? 'selected' : ''}>High</option><option value="medium" ${minConfVal === 'medium' ? 'selected' : ''}>Medium</option><option value="low" ${minConfVal === 'low' ? 'selected' : ''}>Low</option>`,
			});
			const sevSelect = catSelect({
				id: `${idBase}-minSeverity`,
				field: 'minSeverity',
				aria: 'minimum severity',
				fieldLabel: 'Min severity',
				eff: effSev,
				selected: minSevVal === '',
				options: minSevOpts,
			});
			const head = `<div class="config__category-head"><span class="config__category-title">${label}</span>${k === 'defects' ? '<span class="pill pill--scan-billed">LLM · billed</span>' : ''}</div><div class="meta config__category-desc">${esc(meta.desc || k)}</div><div class="meta config__category-summary">${esc(summary)}</div><button type="button" class="config__per-repo-toggle" data-scan-cat-toggle="${esc(k)}" aria-expanded="false" aria-label="Show ${label} settings">Show settings</button>`;
			const sub = `<tr class="config__per-repo-sub"><td colspan="6"><details class="config__per-repo-more"><summary>Verifier &amp; batch for ${label}</summary><div class="config__per-repo-more-body"><div><label class="config-label" for="${idBase}-verifierModel">Verifier model</label><input id="${idBase}-verifierModel" data-f="scan.categories.${esc(k)}.verifierModel" data-inherit-label="inherit (global ${esc(effModel)})" data-field-label="Verifier model" value="${esc(pv.verifierModel || '')}" placeholder="${esc(`Inherit — ${effModel}`)}" aria-label="${label} verifier model override" class="config-input config__per-repo-select"></div><div><label class="config-label" for="${idBase}-verifierBatch">Batching</label><select id="${idBase}-verifierBatch" data-f="scan.categories.${esc(k)}.verifierBatch" data-inherit-label="inherit (global ${esc(effBatch)})" data-inherit-keep="1" data-field-label="Batching" aria-label="${label} verifier batching override" class="config-input config__per-repo-select">${firstOpt(pv.verifierBatch == null, effBatch)}<option value="true" ${String(pv.verifierBatch) === 'true' ? 'selected' : ''}>Batch 5</option><option value="false" ${String(pv.verifierBatch) === 'false' ? 'selected' : ''}>Per-candidate</option></select></div></div></details></td></tr>`;
			return `<tr data-scan-cat-row="${esc(k)}" class="${rowOff ? 'is-off' : ''}"><td class="config__per-repo-cell">${head}</td><td class="config__per-repo-cell--center" data-label="Enabled">${enabledSelect}</td><td class="config__per-repo-cell" data-label="Schedule">${scheduleSelect}</td><td class="config__per-repo-cell" data-label="Action">${actionSelect}</td><td class="config__per-repo-cell" data-label="Min confidence">${confSelect}</td><td class="config__per-repo-cell" data-label="Min severity">${sevSelect}</td></tr>${sub}`;
		})
		.join('');
}

function inheritEffectiveText(label) {
	const s = String(label || '').trim();
	const m = s.match(/^(?:inherit|default)\s*\((.*)\)$/);
	if (!m) return s;
	const inner = m[1].replace(/^(?:global|default)\s+/i, '').trim();
	if (/^chaperone off$/i.test(inner)) return 'Chaperone is off for this repo';
	return inner;
}

function setDescribedByToken(el, id, on) {
	if (!el || !id) return;
	const cur = (el.getAttribute('aria-describedby') || '')
		.split(/\s+/)
		.filter(Boolean);
	const has = cur.includes(id);
	if (on && !has) cur.push(id);
	if (!on && has) cur.splice(cur.indexOf(id), 1);
	if (cur.length) el.setAttribute('aria-describedby', cur.join(' '));
	else el.removeAttribute('aria-describedby');
}

function syncInheritField(el) {
	if (!el) return;
	const inheritLabel = el.dataset?.inheritLabel;
	if (!inheritLabel) return;
	if (!el.id) el.id = `cfg-inherit-${Math.random().toString(36).slice(2, 8)}`;
	const noteId = `${el.id}-effective`;
	const raw = String(el.value ?? '').trim();
	const overridden = raw !== '';
	const effective = inheritEffectiveText(inheritLabel);
	const compact = !!el.closest?.('.config__table--repo-scan');
	const chaperoneOff = /^Chaperone is off/.test(effective);
	const hideNote = chaperoneOff || (compact && !overridden);
	const holder = el.closest?.(
		'.config__per-repo-cell, .config__per-repo-cell--center, .config__per-repo-more-body > div',
	);
	if (holder) holder.classList.toggle('is-overridden', overridden);
	let note = el.parentElement?.querySelector(
		`:scope > .config__inherit[data-inherit-for="${el.id}"]`,
	);
	if (!note) {
		note = document.createElement('div');
		note.className = 'config__inherit';
		note.id = noteId;
		note.dataset.inheritFor = el.id;
		el.insertAdjacentElement('afterend', note);
	}
	note.id = noteId;
	note.classList.toggle('is-hidden', hideNote);
	setDescribedByToken(el, noteId, !hideNote);
	const noteSig = `${overridden ? '1' : '0'}|${effective}|${compact ? '1' : '0'}`;
	if (note.dataset.sig === noteSig && note.childElementCount) return;
	note.dataset.sig = noteSig;
	note.classList.toggle('is-override', overridden);
	note.replaceChildren();
	const text = document.createElement('span');
	text.className = 'config__inherit-text';
	text.textContent = `Default: ${effective}`;
	note.append(text);
	if (overridden) {
		const lab =
			el.parentElement?.querySelector(
				`label[for="${CSS.escape(el.id)}"]`,
			) ||
			el
				.closest('.config__per-repo-cell, td, div')
				?.querySelector('label');
		const labelText = (
			el.dataset.fieldLabel ||
			lab?.textContent ||
			el.getAttribute('aria-label') ||
			el.dataset.f ||
			'field'
		)
			.replace(/\s+/g, ' ')
			.replace(/\s*\([^)]*\)/g, '')
			.trim();
		const reset = document.createElement('button');
		reset.type = 'button';
		reset.className = 'config__inherit-reset';
		reset.dataset.resetInherit = el.id;
		reset.textContent = 'Reset to inherit';
		reset.setAttribute(
			'aria-label',
			`Reset ${labelText} to inherit ${effective}`,
		);
		note.append(reset);
	}
}

function syncRepoScanRowSummary(row) {
	if (!row) return;
	const list = [];
	row.querySelectorAll('[data-inherit-label]').forEach((el) => {
		if (String(el.value ?? '').trim() !== '')
			list.push(el.dataset.fieldLabel || el.dataset.f || 'field');
	});
	const sub = row.nextElementSibling;
	if (sub?.classList.contains('config__per-repo-sub')) {
		sub.querySelectorAll('[data-inherit-label]').forEach((el) => {
			if (String(el.value ?? '').trim() !== '')
				list.push(el.dataset.fieldLabel || el.dataset.f || 'field');
		});
	}
	const summary = row.querySelector('.config__category-summary');
	if (summary) {
		summary.textContent = list.length
			? `${list.length} override${list.length === 1 ? '' : 's'}: ${list.join(', ')}`
			: 'Inherits global settings';
	}
	row.classList.toggle('has-overrides', list.length > 0);
}

function initInheritFields(root) {
	if (!root) return;
	root.querySelectorAll('[data-inherit-label]').forEach((el) => {
		if (el.tagName === 'SELECT' && el.dataset.inheritKeep !== '1') {
			const first = el.querySelector('option[value=""]');
			if (first) first.textContent = 'Inherit';
		}
		syncInheritField(el);
	});
}

function repoPriorityReason(el) {
	const raw = String(el?.value || '').trim();
	if (!raw) return '';
	try {
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
			return 'must be a JSON object like {"p0":"P1"}.';
		return '';
	} catch {
		return 'must be valid JSON — use {"p0":"P1"}.';
	}
}

function repoTimeoutReason(el) {
	const raw = String(el?.value || '').trim();
	if (!raw || raw === '0') return '';
	if (!/^(\d+)(s|m|h)?$/i.test(raw))
		return 'must be a duration like 15m, 1h, 300s, or 0 to disable.';
	return '';
}

function repoLimitReason(el) {
	const raw = String(el?.value || '').trim();
	if (!raw) return '';
	if (!/^\d+$/.test(raw) || Number(raw) < 1)
		return 'must be a whole number, 1 or more.';
	return '';
}

function syncInlineError(el, errEl, message) {
	if (!el || !errEl) return;
	if (!errEl.id) errEl.id = `${el.id}-err`;
	el.classList.toggle('is-error', !!message);
	errEl.classList.toggle('is-hidden', !message);
	errEl.textContent = message || '';
	if (message) {
		el.setAttribute('aria-invalid', 'true');
		el.setAttribute('aria-errormessage', errEl.id);
		setDescribedByToken(el, errEl.id, true);
	} else {
		el.removeAttribute('aria-invalid');
		el.removeAttribute('aria-errormessage');
	}
}

function syncRepoValidation(scope) {
	if (!scope) return;
	const check = (id, errId, label, fn) => {
		const el = scope.querySelector(`#${CSS.escape(id)}`);
		if (!el) return;
		const errEl = scope.querySelector(`#${CSS.escape(errId)}`);
		const reason = fn(el) || '';
		const msg = reason ? `${label} ${reason}` : '';
		if (errEl) syncInlineError(el, errEl, msg);
		if (reason) el.dataset.invalidMessage = reason;
		else delete el.dataset.invalidMessage;
	};
	check(
		'cfg-repo-priority',
		'cfg-repo-priority-err',
		'Priority labels',
		repoPriorityReason,
	);
	check(
		'cfg-repo-autofixModel',
		'cfg-repo-autofixModel-err',
		'Autofix model',
		(el) =>
			/\s/.test(String(el.value || '').trim())
				? 'must not contain spaces.'
				: '',
	);
	check(
		'cfg-repo-autofixTimeout',
		'cfg-repo-autofixTimeout-err',
		'Autofix timeout',
		repoTimeoutReason,
	);
	check(
		'cfg-repo-maxPRsDay',
		'cfg-repo-maxPRsDay-err',
		'Max PRs/day',
		repoLimitReason,
	);
	check(
		'cfg-repo-maxPRsTick',
		'cfg-repo-maxPRsTick-err',
		'Max PRs/tick',
		repoLimitReason,
	);
}

function setSelectText(sel, value, inheritLabel) {
	if (!sel) return;
	const first = sel.querySelector('option[value=""]');
	if (first) first.textContent = 'Inherit';
	if (inheritLabel != null) sel.dataset.inheritLabel = inheritLabel;
	sel.value = value;
	if (inheritLabel != null) syncInheritField(sel);
}

function syncRepoMergeBlockHint(scope) {
	const sel = scope?.querySelector?.('[data-f="mergeBlock"]');
	const hint = scope?.querySelector?.('[data-bind="mergeBlockHint"]');
	if (!hint) return;
	hint.textContent = '';
	hint.classList.add('is-hidden');
}

function syncRepoChaperoneDeps(scope) {
	const sel = scope?.querySelector?.('[data-f="chaperoneEnabled"]');
	if (!sel) return;
	const globalCh =
		S.configData?.defaults?.chaperone &&
		typeof S.configData.defaults.chaperone === 'object'
			? S.configData.defaults.chaperone
			: {};
	const off =
		sel.value === 'false' ||
		(sel.value === '' && globalCh.enabled !== true);
	const rounds = scope.querySelector('[data-f="chaperoneMaxRounds"]');
	const flaky = scope.querySelector('[data-f="chaperoneFlakyChecks"]');
	const globalRounds = Number.isInteger(globalCh.maxRounds)
		? globalCh.maxRounds
		: 3;
	const globalFlaky =
		Array.isArray(globalCh.flakyChecks) && globalCh.flakyChecks.length
			? globalCh.flakyChecks.join(', ')
			: 'none';
	if (rounds) {
		rounds.disabled = off;
		rounds.placeholder = 'Inherit';
		rounds.dataset.inheritLabel = off
			? 'inherit (chaperone off)'
			: `inherit (global ${globalRounds})`;
		syncInheritField(rounds);
	}
	if (flaky) {
		flaky.disabled = off;
		flaky.placeholder = 'Inherit';
		flaky.dataset.inheritLabel = off
			? 'inherit (chaperone off)'
			: `inherit (global ${globalFlaky})`;
		syncInheritField(flaky);
	}
	const note = scope.querySelector('[data-bind="repoChaperoneOffNote"]');
	if (note) {
		note.textContent = off
			? 'PR chaperone is off for this repo: max rounds and flaky checks are disabled.'
			: '';
		note.classList.toggle('is-hidden', !off);
	}
}

let repoDetailBaseline = null;

function pruneDeployDraft(o) {
	const out = {};
	if (!o) return out;
	if (o.type) out.type = o.type;
	for (const k of ['host', 'dir', 'post', 'cmd', 'statusProbe'])
		if (o[k]) out[k] = o[k];
	if (o.statusProbeGit) out.statusProbeGit = true;
	if (o.auto) out.auto = true;
	return out;
}

function repoDeployDraft(card, repo) {
	const storedRepo = (S.configData.repos || {})[repo] || {};
	const dflts = S.configData.defaults || {};
	const ui = deployEnvUiFor(repo, storedRepo, dflts);
	const vals = {
		...ui.vals,
		[ui.sel]: deployEnvReadFields(card),
	};
	const out = {};
	const defPruned = pruneDeployDraft(vals.default || {});
	if (defPruned.type && defPruned.type !== 'none') out.deploy = defPruned;
	if (ui.touched && ui.envs.length) out.environments = [...ui.envs];
	const byEnv = {};
	for (const env of ui.envs) {
		if (ui.dirty.has(env)) {
			const p = pruneDeployDraft(vals[env] || {});
			if (p.type && p.type !== 'none') byEnv[env] = p;
		} else if (ui.origByEnv[env]) byEnv[env] = ui.origByEnv[env];
	}
	for (const [env, val] of Object.entries(ui.origByEnv))
		if (!(env in byEnv) && !ui.deleted.has(env)) byEnv[env] = val;
	if (Object.keys(byEnv).length) out.deployByEnv = byEnv;
	return out;
}

function repoDraftSignature(card, repo) {
	const fields = {};
	card.querySelectorAll(
		'input[data-f], select[data-f], textarea[data-f]',
	).forEach((el) => {
		const key = el.getAttribute('data-f');
		if (!key || key === 'deployEnvPick' || key.startsWith('deploy.'))
			return;
		fields[key] =
			el.type === 'checkbox' ? (el.checked ? '1' : '0') : el.value;
	});
	return JSON.stringify({
		fields,
		deploy: repoDeployDraft(card, repo),
	});
}

function ensureRepoDetailBaseline(card, repo) {
	if (!card || !repo) {
		repoDetailBaseline = null;
		return;
	}
	if (
		repoDetailBaseline &&
		repoDetailBaseline.data === S.configData &&
		repoDetailBaseline.repo === repo
	)
		return;
	if (S.configDirty) {
		repoDetailBaseline = null;
		return;
	}
	repoDetailBaseline = {
		data: S.configData,
		repo,
		sig: repoDraftSignature(card, repo),
	};
}

function syncRepoDetailDirty() {
	markConfigDirty();
}

function fillRepoDetailForm(frag, repo) {
	const q = (s) => frag.querySelector(s);
	const v = (S.configData.repos || {})[repo] || {};
	const dflts = S.configData.defaults || {};
	const repoNameEl = q('[data-bind="repoName"]');
	repoNameEl.textContent = repo;
	repoNameEl.title = repo;
	q('[data-bind="repoWrap"]').dataset.repo = repo;
	const t = ['overview', 'deploy', 'automation', 'scan'].includes(S.configTab)
		? S.configTab
		: 'overview';
	frag.querySelectorAll('[data-config-tab]').forEach((el) => {
		const isActive = el.dataset.configTab === t;
		el.classList.toggle('active', isActive);
		el.setAttribute('aria-selected', String(isActive));
		el.setAttribute('tabindex', isActive ? '0' : '-1');
	});
	frag.querySelectorAll('[data-config-tabpane]').forEach((el) => {
		el.classList.toggle('is-hidden', el.dataset.configTabpane !== t);
	});
	const openRepoBtn = q('[data-bind="openRepoBtn"]');
	if (openRepoBtn) openRepoBtn.dataset.repo = repo;
	q('[data-f="path"]').value = v.path || '';
	q('[data-f="key"]').value = v.key || '';
	const mergeRaw = v.merge;
	const mergeObj =
		mergeRaw && typeof mergeRaw === 'object' && !Array.isArray(mergeRaw)
			? mergeRaw
			: null;
	const mergeStr =
		typeof mergeRaw === 'string'
			? mergeRaw
			: mergeObj && typeof mergeObj.strategy === 'string'
				? mergeObj.strategy
				: '';
	const dmMerge = normalizeMergeConfigClient(dflts.merge);
	const dmStrategy = dmMerge.strategy || 'squash';
	setSelectText(
		q('[data-f="merge"]'),
		['squash', 'merge', 'rebase'].includes(mergeStr) ? mergeStr : '',
		`inherit (global ${dmStrategy})`,
	);
	const explicitBlock =
		mergeObj && typeof mergeObj.blockOnChangesRequested === 'boolean'
			? String(mergeObj.blockOnChangesRequested)
			: '';
	setSelectText(
		q('[data-f="mergeBlock"]'),
		explicitBlock,
		`inherit (global ${dmMerge.blockOnChangesRequested ? 'on' : 'off'})`,
	);
	const dmRisk = dmMerge.autoMergeRisk || 'off';
	let riskVal = '';
	if (
		mergeObj &&
		mergeObj.autoMergeRisk != null &&
		mergeObj.autoMergeRisk !== ''
	) {
		const risk = String(mergeObj.autoMergeRisk).trim().toLowerCase();
		if (['off', 'low', 'medium', 'high'].includes(risk)) riskVal = risk;
	}
	setSelectText(
		q('[data-f="mergeRisk"]'),
		riskVal,
		`inherit (global ${dmRisk})`,
	);
	setSelectText(
		q('[data-f="autonomy"]'),
		v.autonomy || '',
		`inherit (${dflts.autonomy || 'assist'})`,
	);
	const stewV =
		v.chaperone && typeof v.chaperone === 'object' ? v.chaperone : {};
	const dChaperone =
		dflts.chaperone && typeof dflts.chaperone === 'object'
			? dflts.chaperone
			: {};
	setSelectText(
		q('[data-f="chaperoneEnabled"]'),
		stewV.enabled == null ? '' : String(stewV.enabled),
		`inherit (global ${dChaperone.enabled ? 'on' : 'off'})`,
	);
	q('[data-f="chaperoneMaxRounds"]').value =
		stewV.maxRounds != null ? String(stewV.maxRounds) : '';
	q('[data-f="chaperoneFlakyChecks"]').value = Array.isArray(
		stewV.flakyChecks,
	)
		? stewV.flakyChecks.join(', ')
		: '';
	const dBugs = dflts.bugs || 'github';
	const dScm = dflts.scm || 'github';
	const bugsVal = v.bugs || '';
	const scmVal = v.scm || '';
	setSelectText(q('[data-f="bugs"]'), bugsVal, `inherit (global ${dBugs})`);
	q('[data-f="bugs"]').classList.toggle('input--inherit', !bugsVal);
	setSelectText(q('[data-f="scm"]'), scmVal, `inherit (global ${dScm})`);
	q('[data-f="scm"]').classList.toggle('input--inherit', !scmVal);
	const scmIssuesVal =
		v.includeScmIssues == null ? '' : String(v.includeScmIssues);
	setSelectText(
		q('[data-f="includeScmIssues"]'),
		scmIssuesVal,
		`inherit (global ${dflts.includeScmIssues === true ? 'on' : 'off'})`,
	);
	const gromIssuesVal =
		v.includeGromIssues == null ? '' : String(v.includeGromIssues);
	setSelectText(
		q('[data-f="includeGromIssues"]'),
		gromIssuesVal,
		`inherit (global ${dflts.includeGromIssues !== false ? 'on' : 'off'})`,
	);
	const mondayV = v.monday && typeof v.monday === 'object' ? v.monday : {};
	q('[data-f="monday.boardId"]').value = mondayV.boardId ?? '';
	q('[data-f="monday.groupId"]').value = mondayV.groupId || '';
	q('[data-f="monday.statusColumnId"]').value =
		mondayV.statusColumnId || '';
	q('[data-f="monday.priorityColumnId"]').value =
		mondayV.priorityColumnId || '';
	q('[data-f="monday.statusLabels"]').value =
		mondayV.statusLabels &&
		typeof mondayV.statusLabels === 'object' &&
		Object.keys(mondayV.statusLabels).length
			? JSON.stringify(mondayV.statusLabels)
			: '';
	const syncV = v.issueSync || {};
	const syncModeVal = syncV.mode || '';
	const dSyncMode = (dflts.issueSync || {}).mode || 'local';
	setSelectText(
		q('[data-f="issueSyncMode"]'),
		syncModeVal,
		`inherit (global ${dSyncMode})`,
	);
	q('[data-f="issueSyncRepo"]').value = syncV.repo || '';
	q('[data-f="issueSyncInterval"]').value = String(
		syncV.intervalMinutes ?? '',
	);
	q('[data-f="priorityLabels"]').value = v.priorityLabels
		? JSON.stringify(v.priorityLabels)
		: '';
	q('[data-f="notify"]').value = v.notify
		? typeof v.notify === 'string'
			? v.notify
			: JSON.stringify(v.notify, null, 2)
		: '';
	const autoN =
		(v.autofixModel ? 1 : 0) +
		(v.autofixTimeout ? 1 : 0) +
		(v.prGenerateModel ? 1 : 0) +
		(v.issueGenerateModel ? 1 : 0);
	const autoModel = q('[data-bind="autoModel"]');
	autoModel.textContent = v.autofixModel
		? v.autofixModel
		: 'Default: ' + (dflts.autofixModel || 'agent default');
	autoModel.classList.toggle('input--inherit', !v.autofixModel);
	const autoTimeout = q('[data-bind="autoTimeout"]');
	autoTimeout.textContent = v.autofixTimeout
		? v.autofixTimeout
		: 'Default: ' + (dflts.autofixTimeout || '15m');
	autoTimeout.classList.toggle('input--inherit', !v.autofixTimeout);
	q('[data-bind="autoMeta"]').textContent =
		autoN === 1 && v.autofixModel
			? 'Only this field is overridden'
			: autoN
				? 'Overridden fields shown — others inherit Automation defaults'
				: 'Inherits Automation defaults';
	const scanV = v.scan || null;
	const scanN = scanV
		? (scanV.enabled != null ? 1 : 0) +
			(scanV.keepPromoted != null ? 1 : 0) +
			(scanV.verifierModel ? 1 : 0) +
			(scanV.verifierBatch != null ? 1 : 0) +
			(scanV.limits && Object.keys(scanV.limits).length ? 1 : 0) +
			(scanV.ignorePatterns && scanV.ignorePatterns.length ? 1 : 0) +
			Object.keys(scanV.categories || {}).length
		: 0;
	q('[data-bind="scanMeta"]').textContent = scanN
		? scanN + ' override' + (scanN === 1 ? '' : 's') + ' — see Scan tab'
		: 'Inherits global scan settings';
	q('[data-f="sounds.enabled"]').value =
		v.sounds?.enabled == null ? '' : String(v.sounds.enabled);
	q('[data-f="sounds.pack"]').value = v.sounds?.pack || '';
	q('[data-f="autofixModel"]').value = v.autofixModel || '';
	q('[data-f="autofixModel"]').placeholder = 'Inherit';
	q('[data-f="autofixModel"]').dataset.inheritLabel =
		'inherit (global ' + (dflts.autofixModel || 'agent default') + ')';
	q('[data-f="autofixTimeout"]').value = v.autofixTimeout || '';
	q('[data-f="autofixTimeout"]').placeholder = 'Inherit';
	q('[data-f="autofixTimeout"]').dataset.inheritLabel =
		'inherit (global ' + (dflts.autofixTimeout || '15m') + ')';
	const scanEnabledSel =
		scanV == null || scanV.enabled == null ? '' : String(scanV.enabled);
	const globalScanEnabled = S.configData.scan?.enabled
		? 'enabled'
		: 'disabled';
	setSelectText(
		q('[data-f="scan.enabled"]'),
		scanEnabledSel,
		`inherit (global ${globalScanEnabled})`,
	);
	const scanKeepSel =
		scanV == null || scanV.keepPromoted == null
			? ''
			: String(scanV.keepPromoted);
	const globalKeep = S.configData.scan?.keepPromoted ? 'on' : 'off';
	setSelectText(
		q('[data-f="scan.keepPromoted"]'),
		scanKeepSel,
		`inherit (global ${globalKeep})`,
	);
	q('[data-f="scan.verifierModel"]').value = scanV?.verifierModel || '';
	q('[data-f="scan.verifierModel"]').placeholder = 'Inherit';
	q('[data-f="scan.verifierModel"]').dataset.inheritLabel =
		'inherit (global ' + (S.configData.scan?.verifierModel || 'off') + ')';
	q('[data-f="scan.verifierBatch"]').value =
		scanV?.verifierBatch == null ? '' : String(scanV.verifierBatch);
	q('[data-f="scan.limits.maxPRsPerDay"]').value =
		scanV?.limits?.maxPRsPerDay != null
			? String(scanV.limits.maxPRsPerDay)
			: '';
	q('[data-f="scan.limits.maxPRsPerDay"]').placeholder = 'Inherit';
	q('[data-f="scan.limits.maxPRsPerDay"]').dataset.inheritLabel =
		'inherit (global ' +
		String(S.configData.scan?.limits?.maxPRsPerDay || 3) +
		')';
	q('[data-f="scan.limits.maxPRsPerTick"]').value =
		scanV?.limits?.maxPRsPerTick != null
			? String(scanV.limits.maxPRsPerTick)
			: '';
	q('[data-f="scan.limits.maxPRsPerTick"]').placeholder = 'Inherit';
	q('[data-f="scan.limits.maxPRsPerTick"]').dataset.inheritLabel =
		'inherit (global ' +
		String(S.configData.scan?.limits?.maxPRsPerTick || 2) +
		')';
	q('[data-f="scan.ignorePatterns"]').value = (
		scanV?.ignorePatterns || []
	).join('\n');
	q('[data-f="scan.ignorePatterns"]').placeholder = (
		S.configData.scan?.ignorePatterns || []
	).length
		? 'global: ' + (S.configData.scan.ignorePatterns || []).join(', ')
		: 'no global patterns — e.g. vendor/**';
	const globalIgnore = S.configData.scan?.ignorePatterns || [];
	const effectiveIgnore = [
		...globalIgnore,
		...(scanV?.ignorePatterns || []),
	].filter((x, i, a) => a.indexOf(x) === i);
	q('[data-bind="ignoreNote"]').textContent =
		`Effective ignore patterns: ${effectiveIgnore.join(', ') || 'none'}${globalIgnore.length ? ` (includes ${globalIgnore.length} global)` : ''}. Extra patterns above are added to the global list.`;
	q('[data-bind="repoCatRows"]').replaceChildren(
		fragFromHtml(buildRepoScanCatRows(repo)),
	);
	const _deUi = deployEnvUiFor(repo, v, S.configData.defaults || {});
	deployEnvWriteFields(frag, _deUi.vals[_deUi.sel] || { type: 'none' });
	deployEnvRefresh(frag, _deUi);
	syncRepoMergeBlockHint(frag);
	syncRepoChaperoneDeps(frag);
	initInheritFields(frag);
	syncRepoValidation(frag);
}

async function buildRepoDetailNode(pane, section, repo) {
	const myData = S.configData;
	const overviewKeys = S.overview ? S.overview.repos.map((r) => r.repo) : [];
	const configKeys = Object.keys(S.configData.repos || {});
	const allRepos = [...new Set([...overviewKeys, ...configKeys])].sort();
	if (!allRepos.includes(repo) && !(S.configData.repos || {})[repo]) {
		const frag = document.createDocumentFragment();
		frag.appendChild(
			fragFromHtml(
				`<div class="config__repo-detail-head"><h1 class="config__repo-detail-name">Repo not found</h1></div><div class="config-card"><div class="meta config__repo-missing">“${esc(repo)}” isn’t in the config or discovered repos. Create an entry?</div><label class="config-label">Local path</label><input id="cfg-new-path" value="${esc(repo)}" class="config-input"><div class="config__section--spaced"><button class="btn primary" id="cfg-create-repo" data-repo="${esc(repo)}">Create entry</button></div></div>`,
			),
		);
		return frag;
	}
	if (!isViewReady('config/repo-detail')) {
		try {
			await ensureView('config/repo-detail');
		} catch (e) {
			try {
				console.warn('[config] repo detail view load failed', e);
			} catch {}
			if (
				S.configSection !== section ||
				S.configData !== myData ||
				S.configRepo !== repo
			)
				return null;
			if (S.configDirty) {
				showToast(
					`Repo view failed to load (${e?.message || 'unknown error'}) — keeping your edits`,
					3500,
				);
				return null;
			}
			pane.innerHTML = `<div class="config__load-error">Failed to load repo view (${esc(e?.message || 'unknown error')}) — <button class="btn" id="cfgRepoRetry">Retry</button></div>`;
			document
				.getElementById('cfgRepoRetry')
				?.addEventListener('click', () => renderConfigSection());
			return null;
		}
		if (
			S.configSection !== section ||
			S.configData !== myData ||
			S.configRepo !== repo ||
			!pane.isConnected
		)
			return null;
	}
	const frag = clone('config-repo-detail');
	fillRepoDetailForm(frag, repo);
	return frag;
}

async function buildShellNode(pane, section) {
	if (!isViewReady('config/shell')) {
		try {
			await ensureView('config/shell');
		} catch (e) {
			try {
				console.warn('[config] shell view load failed', e);
			} catch {}
			if (S.configSection !== section || !pane.isConnected) return null;
			pane.innerHTML = `<div class="config__load-error">Failed to load shell view (${esc(e?.message || 'unknown error')}) — <button class="btn" id="cfgShellRetry">Retry</button></div>`;
			document
				.getElementById('cfgShellRetry')
				?.addEventListener('click', () => renderConfigSection());
			return null;
		}
		if (S.configSection !== section || !pane.isConnected) return null;
	}
	return clone('config-shell');
}

async function buildCleanupNode(pane, section) {
	if (!isViewReady('config/cleanup')) {
		try {
			await ensureView('config/cleanup');
		} catch (e) {
			try {
				console.warn('[config] cleanup view load failed', e);
			} catch {}
			if (S.configSection !== section || !pane.isConnected) return null;
			pane.innerHTML = `<div class="config__load-error">Failed to load cleanup view (${esc(e?.message || 'unknown error')}) — <button class="btn" id="cfgCleanupRetry">Retry</button></div>`;
			document
				.getElementById('cfgCleanupRetry')
				?.addEventListener('click', () => renderConfigSection());
			return null;
		}
		if (S.configSection !== section || !pane.isConnected) return null;
	}
	return clone('config-cleanup');
}

async function buildNotifyNode(pane, section) {
	const myData = S.configData;
	if (!isViewReady('config/notify')) {
		try {
			await ensureView('config/notify');
		} catch (e) {
			try {
				console.warn('[config] notify view load failed', e);
			} catch {}
			if (S.configSection !== section || S.configData !== myData)
				return null;
			if (S.configDirty) {
				showToast(
					`Notifications view failed to load (${e?.message || 'unknown error'}) — keeping your edits`,
					3500,
				);
				return null;
			}
			pane.innerHTML = `<div class="config__load-error">Failed to load notifications view (${esc(e?.message || 'unknown error')}) — <button class="btn" id="cfgNotifyRetry">Retry</button></div>`;
			document
				.getElementById('cfgNotifyRetry')
				?.addEventListener('click', () => renderConfigSection());
			return null;
		}
		if (
			S.configSection !== section ||
			S.configData !== myData ||
			!pane.isConnected
		)
			return null;
	}
	if (!S.configDirty) {
		for (const k of Object.keys(notifyDrafts)) delete notifyDrafts[k];
		notifyBaseline = null;
		notifyShowSecrets = false;
	}
	lastNotifyType = null;
	const frag = clone('config-notify');
	fillNotifyForm(frag);
	return frag;
}

async function buildAppearanceNode(pane, section) {
	const myData = S.configData;
	if (!isViewReady('config/appearance')) {
		try {
			await ensureView('config/appearance');
		} catch (e) {
			try {
				console.warn('[config] appearance view load failed', e);
			} catch {}
			if (S.configSection !== section || S.configData !== myData)
				return null;
			if (S.configDirty) {
				showToast(
					`Appearance view failed to load (${e?.message || 'unknown error'}) — keeping your edits`,
					3500,
				);
				return null;
			}
			pane.innerHTML = `<div class="config__load-error">Failed to load appearance view (${esc(e?.message || 'unknown error')}) — <button class="btn" id="cfgAppearanceRetry">Retry</button></div>`;
			document
				.getElementById('cfgAppearanceRetry')
				?.addEventListener('click', () => renderConfigSection());
			return null;
		}
		if (
			S.configSection !== section ||
			S.configData !== myData ||
			!pane.isConnected
		)
			return null;
	}
	const frag = clone('config-appearance');
	fillAppearanceForm(frag);
	return frag;
}

async function buildNetworkNode(pane, section) {
	const myData = S.configData;
	if (!isViewReady('config/network')) {
		try {
			await ensureView('config/network');
		} catch (e) {
			try {
				console.warn('[config] network view load failed', e);
			} catch {}
			if (S.configSection !== section || S.configData !== myData)
				return null;
			if (S.configDirty) {
				showToast(
					`Network view failed to load (${e?.message || 'unknown error'}) — keeping your edits`,
					3500,
				);
				return null;
			}
			pane.innerHTML = `<div class="config__load-error">Failed to load network view (${esc(e?.message || 'unknown error')}) — <button class="btn" id="cfgNetworkRetry">Retry</button></div>`;
			document
				.getElementById('cfgNetworkRetry')
				?.addEventListener('click', () => renderConfigSection());
			return null;
		}
		if (
			S.configSection !== section ||
			S.configData !== myData ||
			!pane.isConnected
		)
			return null;
	}
	const frag = clone('config-network');
	fillNetworkForm(frag);
	return frag;
}

async function buildRawNode(pane, section) {
	const myData = S.configData;
	if (!isViewReady('config/raw')) {
		try {
			await ensureView('config/raw');
		} catch (e) {
			try {
				console.warn('[config] raw view load failed', e);
			} catch {}
			if (S.configSection !== section || S.configData !== myData)
				return null;
			pane.innerHTML = `<div class="config__load-error">Failed to load raw JSON view (${esc(e?.message || 'unknown error')}) — <button class="btn" id="cfgRawRetry">Retry</button></div>`;
			document
				.getElementById('cfgRawRetry')
				?.addEventListener('click', () => renderConfigSection());
			return null;
		}
		if (
			S.configSection !== section ||
			S.configData !== myData ||
			!pane.isConnected
		)
			return null;
	}
	return clone('config-raw');
}

async function buildDiscoveryNode(pane, section) {
	const myData = S.configData;
	if (!isViewReady('config-discovery')) {
		try {
			await ensureView('config/discovery');
		} catch (e) {
			try {
				console.warn('[config] discovery view load failed', e);
			} catch {}
			if (S.configSection !== section || S.configData !== myData)
				return null;
			if (S.configDirty) {
				showToast(
					`Discovery view failed to load (${e?.message || 'unknown error'}) — keeping your edits`,
					3500,
				);
				return null;
			}
			pane.innerHTML = `<div class="config__load-error">Failed to load discovery view (${esc(e?.message || 'unknown error')}) — <button class="btn" id="cfgDiscoveryRetry">Retry</button></div>`;
			document
				.getElementById('cfgDiscoveryRetry')
				?.addEventListener('click', () => renderConfigSection());
			return null;
		}
		if (
			S.configSection !== section ||
			S.configData !== myData ||
			!pane.isConnected
		)
			return null;
	}
	const frag = clone('config-discovery');
	fillDiscoveryForm(frag);
	return frag;
}

export async function renderConfigSection() {
	const pane = document.getElementById('configPane');
	if (!pane || !S.configData) return;
	if (S.configSection !== 'raw') rawJsonInvalid = false;
	try {
		const titleTarget =
			S.configSection === 'repos' && S.configRepo
				? S.configRepo
				: configSectionLabel();
		document.title = `grom — ${titleTarget}`;
	} catch {}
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
	let bodyNode = null;
	if (
		S.configSection === 'raw' ||
		S.configSection === 'discovery' ||
		S.configSection === 'network' ||
		S.configSection === 'appearance' ||
		S.configSection === 'notifications' ||
		S.configSection === 'notify' ||
		S.configSection === 'scanning' ||
		S.configSection === 'shell' ||
		S.configSection === 'cleanup' ||
		!['automation', 'repos'].includes(S.configSection)
	) {
		// unknown sections fall back to discovery, same as before
		bodyNode =
			S.configSection === 'raw'
				? await buildRawNode(pane, S.configSection)
				: S.configSection === 'network'
					? await buildNetworkNode(pane, S.configSection)
					: S.configSection === 'appearance'
						? await buildAppearanceNode(pane, S.configSection)
						: S.configSection === 'notifications' ||
							  S.configSection === 'notify'
							? await buildNotifyNode(pane, S.configSection)
							: S.configSection === 'scanning'
								? await buildScanningNode(pane, S.configSection)
								: S.configSection === 'shell'
									? await buildShellNode(
											pane,
											S.configSection,
										)
									: S.configSection === 'cleanup'
										? await buildCleanupNode(
												pane,
												S.configSection,
											)
										: await buildDiscoveryNode(
												pane,
												S.configSection,
											);
		if (!bodyNode) return;
	} else if (S.configSection === 'automation') {
		bodyNode = await buildAutomationNode(pane, S.configSection);
		if (!bodyNode) return;
	} else if (S.configSection === 'repos') {
		if (S.configRepo) {
			bodyNode = await buildRepoDetailNode(
				pane,
				S.configSection,
				S.configRepo,
			);
			if (!bodyNode) return;
		} else {
			bodyNode = await buildReposListNode(pane, S.configSection);
			if (!bodyNode) return;
		}
	}
	// (no final else — unknown sections take the discovery template path above)
	const errorsHtml = S.configErrors.length
		? `<div class="config__validation-errors" id="config-validation-errors" role="alert" tabindex="-1"><b>Validation:</b><br>${S.configErrors.map(esc).join('<br>')}</div>`
		: '';
	const focusHtml =
		S.globalRepo != null
			? `<div class="config__focus-banner">Focused on <span class="mono config__focus-repo">${esc(S.globalRepo)}</span>. Clear the header selector to edit everything.</div>`
			: '';
	if (bodyNode) {
		pane.replaceChildren();
		const addIsland = (html) => {
			if (html) pane.appendChild(fragFromHtml(html));
		};
		addIsland(errorsHtml);
		addIsland(focusHtml);
		pane.appendChild(bodyNode);
		addIsland(
			['shell', 'cleanup', 'raw'].includes(S.configSection)
				? ''
				: configAdvancedLinksHtml(
						S.configSection !== 'automation' &&
							!(S.configSection === 'repos' && !S.configRepo),
					),
		);
		const out = document.createElement('div');
		out.id = 'config-pane-out';
		out.setAttribute('tabindex', '-1');
		pane.appendChild(out);
	} else {
		pane.innerHTML =
			errorsHtml +
			focusHtml +
			body +
			(['shell', 'cleanup', 'raw'].includes(S.configSection)
				? ''
				: configAdvancedLinksHtml(
						S.configSection !== 'automation' &&
							!(S.configSection === 'repos' && !S.configRepo),
					)) +
			`<div id="config-pane-out" tabindex="-1"></div>`;
	}
	updateConfigSaveBar();
	wireConfigSection();
	if (S.configSection === 'shell') wireShellLog();
	else stopShellPoll();
	if (S.configSection === 'cleanup') wireCleanup();
	else stopCleanupPoll();
	annotateFieldKeys();
	detailsOpen.forEach((wasOpen, id) => {
		const dt = document.getElementById(id);
		if (dt) dt.open = wasOpen;
	});
	pane.classList.toggle('show-field-keys', fieldKeysVisible);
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
	if (document.getElementById('cfg-tpl-pr')) renderTplPreview();
	if (S.configSection === 'discovery') syncDiscoveryDependencies(pane);
	const hadPendingFocus = !!pendingConfigFocus;
	if (pendingConfigFocus) {
		const sel = pendingConfigFocus;
		pendingConfigFocus = null;
		const target = document.querySelector(sel);
		if (target) {
			if (
				!/^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(target.tagName) &&
				!target.hasAttribute('tabindex')
			)
				target.setAttribute('tabindex', '-1');
			target.focus({ preventScroll: true });
			target.scrollIntoView?.({ block: 'nearest' });
		}
	}
	if (!hadPendingFocus && window.scrollY !== prevY) window.scrollTo(0, prevY);
}

const NOTIFY_EDITABLE_TYPES = new Set([
	'command',
	'exec',
	'webhook',
	'script',
	'custom',
]);
const NOTIFY_VALIDATED_IDS = new Set([
	'cfg-notify-cmd',
	'cfg-notify-exec-cmd',
	'cfg-notify-webhook-url',
	'cfg-notify-script-path',
	'cfg-notify-raw',
]);

function notifyCanonical(v) {
	if (Array.isArray(v)) return v.map(notifyCanonical);
	if (v && typeof v === 'object') {
		const out = {};
		for (const k of Object.keys(v).sort()) out[k] = notifyCanonical(v[k]);
		return out;
	}
	return v;
}

function notifyEqual(a, b) {
	return (
		JSON.stringify(notifyCanonical(a)) ===
		JSON.stringify(notifyCanonical(b))
	);
}

function notifySame(a, b) {
	if (a === null || a === 'off') return b === null || b === 'off';
	if (b === null || b === 'off') return a === null || a === 'off';
	return notifyEqual(a, b);
}

function notifyValueLabel(v) {
	if (v === undefined) return 'auto';
	if (v === null || v === 'off') return 'off';
	if (v === 'auto') return 'auto';
	if (typeof v === 'string') return v;
	if (typeof v === 'object') {
		if (v.type === 'exec') return 'run';
		if (v.type === 'command') return 'shell';
		if (v.type === 'webhook' || v.type === 'script') return v.type;
		return typeof v.type === 'string' && v.type ? v.type : 'custom';
	}
	return String(v);
}

function notifyModeForValue(v) {
	if (v === undefined) return 'inherit';
	if (v === 'off' || v === null) return 'off';
	return 'mirror';
}

function notifyShapeError(v) {
	if (v == null) return null;
	if (v === 'auto' || v === 'off') return null;
	if (typeof v !== 'object' || Array.isArray(v))
		return 'Raw JSON must be "auto", "off", null, or a notifier object';
	const t = v.type;
	if (t === 'command') {
		if (typeof v.cmd !== 'string' || !v.cmd.trim())
			return 'Raw JSON command (shell) notifier needs a non-empty string "cmd"';
	} else if (t === 'exec') {
		if (typeof v.command !== 'string' || !v.command.trim())
			return 'Raw JSON exec (run) notifier needs a non-empty string "command"';
		if (
			v.args != null &&
			(!Array.isArray(v.args) ||
				v.args.some((a) => typeof a !== 'string'))
		)
			return 'Raw JSON exec (run) "args" must be an array of strings';
	} else if (t === 'webhook') {
		if (typeof v.url !== 'string' || !v.url.trim())
			return 'Raw JSON webhook notifier needs a non-empty string "url"';
		if (v.method != null && typeof v.method !== 'string')
			return 'Raw JSON webhook "method" must be a string';
		if (
			v.headers != null &&
			(typeof v.headers !== 'object' || Array.isArray(v.headers))
		)
			return 'Raw JSON webhook "headers" must be an object';
		if (v.body != null && typeof v.body !== 'string')
			return 'Raw JSON webhook "body" must be a string';
	} else if (t === 'script') {
		if (typeof v.path !== 'string' || !v.path.trim())
			return 'Raw JSON script notifier needs a non-empty string "path"';
	} else {
		return 'Raw JSON notifier type must be "command" (shell), "exec" (run), "webhook" or "script"';
	}
	return null;
}

function isValidNotifyUrl(url) {
	if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
	try {
		return !!new URL(url).hostname;
	} catch {
		return false;
	}
}

function notifyTargetLabel(v) {
	if (!v || typeof v !== 'object' || Array.isArray(v)) return '';
	const clip = (x) => {
		const t = String(x ?? '')
			.replace(/\s+/g, ' ')
			.trim();
		return t.length > 48 ? `${t.slice(0, 47)}…` : t;
	};
	if (v.type === 'webhook' && v.url) return clip(v.url);
	if (v.type === 'exec' && v.command) return clip(v.command);
	if (v.type === 'command' && v.cmd) return clip(v.cmd);
	if (v.type === 'script' && v.path) return clip(v.path);
	return '';
}

function collectRepoNotifyMap(config) {
	const out = {};
	const repos = config?.repos || {};
	for (const repo of Object.keys(repos).sort()) {
		if (
			repos[repo] &&
			Object.prototype.hasOwnProperty.call(repos[repo], 'notify')
		)
			out[repo] = repos[repo].notify;
	}
	return out;
}

function readNotifyDraft() {
	const t = document.getElementById('cfg-notify-type')?.value || 'auto';
	if (t === 'auto' || t === 'off') return { type: t, value: t, error: null };
	if (t === 'custom') {
		const raw =
			document.getElementById('cfg-notify-raw')?.value.trim() || '';
		if (!raw)
			return {
				type: t,
				value: raw,
				error: {
					message: 'Raw JSON is empty — use "auto" or "off"',
					fieldId: 'cfg-notify-raw',
				},
			};
		let parsed;
		try {
			parsed = JSON.parse(raw);
		} catch (e) {
			let message = 'Raw JSON is invalid';
			try {
				const detail = rawJsonErrorText(e, raw);
				if (detail)
					message =
						`Raw JSON is invalid${detail.replace(/^Invalid JSON/, '')}`
							.replace(/,\s*(?:\.{3})?["'][^"']*["']\s*$/, '')
							.trim();
			} catch {}
			return {
				type: t,
				value: raw,
				error: { message, fieldId: 'cfg-notify-raw' },
			};
		}
		const shape = notifyShapeError(parsed);
		if (shape)
			return {
				type: t,
				value: parsed,
				error: { message: shape, fieldId: 'cfg-notify-raw' },
			};
		return { type: t, value: parsed, error: null };
	}
	if (t === 'command') {
		const cmd = document.getElementById('cfg-notify-cmd')?.value || '';
		const value = { type: 'command', cmd };
		return {
			type: t,
			value,
			error: cmd.trim()
				? null
				: {
						message:
							'Shell command is empty — enter a command to run',
						fieldId: 'cfg-notify-cmd',
					},
		};
	}
	if (t === 'exec') {
		const command =
			document.getElementById('cfg-notify-exec-cmd')?.value.trim() || '';
		const args = (
			document.getElementById('cfg-notify-exec-args')?.value || ''
		)
			.split(/\n/)
			.map((s) => s.trim())
			.filter(Boolean);
		const value = {
			type: 'exec',
			command,
			...(args.length ? { args } : {}),
		};
		return {
			type: t,
			value,
			error: command
				? null
				: {
						message:
							'Program is empty — enter a binary or script path',
						fieldId: 'cfg-notify-exec-cmd',
					},
		};
	}
	if (t === 'webhook') {
		const url =
			document.getElementById('cfg-notify-webhook-url')?.value.trim() ||
			'';
		const method =
			document.getElementById('cfg-notify-webhook-method')?.value ||
			'POST';
		const body =
			document.getElementById('cfg-notify-webhook-body')?.value || '';
		const headers = {};
		const seenHeaderKeys = new Set();
		let headerError = null;
		document
			.querySelectorAll('#cfg-notify-headers .config__header-row')
			.forEach((row) => {
				const [kEl, vEl] = row.querySelectorAll('input');
				const k = kEl?.value.trim();
				const val = vEl?.value ?? '';
				if (!k && val.trim() && !headerError) {
					headerError = {
						message:
							'This header value needs a name — fill Header name or clear the value',
						fieldEl: vEl,
					};
				}
				if (k) {
					const lk = k.toLowerCase();
					if (seenHeaderKeys.has(lk) && !headerError) {
						headerError = {
							message: `Duplicate header name "${k}" — header names must be unique`,
							fieldEl: kEl,
						};
					}
					seenHeaderKeys.add(lk);
					headers[k] = val;
				}
			});
		const value = { type: 'webhook', url };
		if (method && method !== 'POST') value.method = method;
		if (Object.keys(headers).length) value.headers = headers;
		if (body) value.body = body;
		let error = headerError;
		if (!error && !url)
			error = {
				message:
					'Endpoint URL is empty — paste the full http(s):// URL',
				fieldId: 'cfg-notify-webhook-url',
			};
		else if (!error && !isValidNotifyUrl(url))
			error = {
				message:
					'Endpoint URL should be a valid http:// or https:// URL',
				fieldId: 'cfg-notify-webhook-url',
			};
		return { type: t, value, error };
	}
	if (t === 'script') {
		const p =
			document.getElementById('cfg-notify-script-path')?.value.trim() ||
			'';
		const value = { type: 'script', path: p };
		return {
			type: t,
			value,
			error: p
				? null
				: {
						message: 'Script path is empty — enter a file to run',
						fieldId: 'cfg-notify-script-path',
					},
		};
	}
	return { type: 'auto', value: 'auto', error: null };
}

function isNotifySaveError(err) {
	return /^Notify — /.test(String(err || ''));
}

function clearNotifySaveValidation() {
	const list = Array.isArray(S.configErrors) ? S.configErrors : [];
	if (!list.some(isNotifySaveError)) return;
	S.configErrors = list.filter((err) => !isNotifySaveError(err));
	const pane = document.getElementById('configPane');
	const status = document.getElementById('config-save-status');
	if (S.configErrors.length) {
		if (status) {
			status.innerHTML = validationBarText(S.configErrors, pane);
			status.classList.add('is-error');
		}
	} else {
		if (status) {
			status.textContent = '';
			status.classList.remove('is-error');
		}
		const details = document.getElementById('config-save-details');
		if (details) {
			details.hidden = true;
			details.open = false;
		}
		const tech = document.getElementById('config-save-technical');
		if (tech) tech.textContent = '';
		document.getElementById('config-validation-errors')?.remove();
	}
	scheduleDockUpdate();
}

function paintNotifyError(error) {
	const container = document.getElementById('cfg-notify-fields');
	container?.querySelectorAll('.config-input.is-error').forEach((el) => {
		el.classList.remove('is-error');
		el.removeAttribute('aria-invalid');
		el.removeAttribute('aria-describedby');
	});
	document.getElementById('cfg-notify-error')?.remove();
	if (!error) {
		clearNotifySaveValidation();
		return;
	}
	const field =
		error.fieldEl ||
		(error.fieldId ? document.getElementById(error.fieldId) : null);
	if (!field) return;
	field.classList.add('is-error');
	field.setAttribute('aria-invalid', 'true');
	field.setAttribute('aria-describedby', 'cfg-notify-error');
	const errEl = document.createElement('div');
	errEl.id = 'cfg-notify-error';
	errEl.className = 'field-err config__notify-error';
	errEl.setAttribute('role', 'alert');
	errEl.textContent = error.message || '';
	const host = field.closest?.('.config__header-row') || field;
	host.insertAdjacentElement('afterend', errEl);
}

function focusNotifyField(error) {
	const el =
		error?.fieldEl ||
		(error?.fieldId ? document.getElementById(error.fieldId) : null);
	if (!el) return;
	el.focus({ preventScroll: true });
	el.scrollIntoView?.({ block: 'nearest' });
}

export function getNotifyFormValues() {
	const draft = readNotifyDraft();
	paintNotifyError(draft.error);
	return draft.value;
}

const notifyDrafts = {};
let notifyShowSecrets = false;
let lastNotifyType = null;
let notifyBaseline = null;
let notifyTestSeq = 0;
let refreshNotifyExtras = null;
let refreshNetworkExtras = null;
let lastNotifyRepo = null;
let notifyPointerTracked = false;
let notifyPointerDown = false;
let notifyPointerValidate = false;

function ensureNotifyPointerTracking() {
	if (notifyPointerTracked || typeof document === 'undefined') return;
	notifyPointerTracked = true;
	document.addEventListener(
		'pointerdown',
		(e) => {
			if (e.target?.closest?.('#configPane')) notifyPointerDown = true;
		},
		true,
	);
	const endPointer = () => {
		const wasDown = notifyPointerDown;
		notifyPointerDown = false;
		if (!wasDown || !notifyPointerValidate) return;
		notifyPointerValidate = false;
		setTimeout(() => {
			if (document.getElementById('cfg-notify-fields'))
				showNotifyValidation();
		}, 0);
	};
	document.addEventListener('pointerup', endPointer, true);
	document.addEventListener('pointercancel', endPointer, true);
	window.addEventListener('blur', () => {
		notifyPointerDown = false;
		notifyPointerValidate = false;
	});
}

function notifyViaLabel(via) {
	if (via === 'command') return 'shell (command)';
	if (via === 'exec') return 'run (exec)';
	return via || 'channel';
}

function clipNotifyDetail(value, max = 160) {
	const t = String(value ?? '')
		.replace(/\s+/g, ' ')
		.trim();
	return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function notifyHeaderRowHtml(hk, hv, idx) {
	const label = `Header ${idx}`;
	return `<div class="config__header-row"><input value="${esc(hk)}" placeholder="Header name" aria-label="${label} name" class="config-input"><input value="${esc(hv)}" placeholder="value or $ENV_NAME" aria-label="${label} value or environment variable" type="${notifyShowSecrets ? 'text' : 'password'}" class="config-input"><button type="button" class="btn btn--slim config__header-remove" aria-label="Remove header ${idx}">${icon('x')}</button></div>`;
}

function notifyHeaderRowsHtml(pairs) {
	return [...(pairs || []), ['', '']]
		.map(([k, v], i) => notifyHeaderRowHtml(k, v, i + 1))
		.join('');
}

function readNotifyBranchFromDom(type) {
	const val = (id) => document.getElementById(id)?.value;
	const has = (id) => !!document.getElementById(id);
	if (type === 'command')
		return has('cfg-notify-cmd')
			? { cmd: val('cfg-notify-cmd') || '' }
			: null;
	if (type === 'exec')
		return has('cfg-notify-exec-cmd')
			? {
					command: val('cfg-notify-exec-cmd') || '',
					args: val('cfg-notify-exec-args') || '',
				}
			: null;
	if (type === 'script')
		return has('cfg-notify-script-path')
			? { path: val('cfg-notify-script-path') || '' }
			: null;
	if (type === 'custom')
		return has('cfg-notify-raw')
			? { raw: val('cfg-notify-raw') || '' }
			: null;
	if (type === 'webhook') {
		if (!has('cfg-notify-webhook-url')) return null;
		const headers = [
			...document.querySelectorAll(
				'#cfg-notify-headers .config__header-row',
			),
		]
			.map((row) => {
				const [kEl, vEl] = row.querySelectorAll('input');
				return [kEl?.value ?? '', vEl?.value ?? ''];
			})
			.filter(([k, v]) => k !== '' || v !== '');
		return {
			url: val('cfg-notify-webhook-url') || '',
			method: val('cfg-notify-webhook-method') || 'POST',
			body: val('cfg-notify-webhook-body') || '',
			headers,
		};
	}
	return null;
}

function stashNotifyBranch(type = lastNotifyType) {
	if (!type || !NOTIFY_EDITABLE_TYPES.has(type)) return;
	const snap = readNotifyBranchFromDom(type);
	if (snap) notifyDrafts[type] = snap;
}

function restoreNotifyDraft(type) {
	const snap = notifyDrafts[type];
	if (!snap) return false;
	const current = readNotifyBranchFromDom(type);
	if (!current || notifyEqual(current, snap)) return false;
	const setVal = (id, v) => {
		const el = document.getElementById(id);
		if (el && el.value !== v) el.value = v;
	};
	if (type === 'command') setVal('cfg-notify-cmd', snap.cmd || '');
	else if (type === 'exec') {
		setVal('cfg-notify-exec-cmd', snap.command || '');
		setVal('cfg-notify-exec-args', snap.args || '');
	} else if (type === 'script')
		setVal('cfg-notify-script-path', snap.path || '');
	else if (type === 'custom') setVal('cfg-notify-raw', snap.raw || '');
	else if (type === 'webhook') {
		setVal('cfg-notify-webhook-url', snap.url || '');
		setVal('cfg-notify-webhook-method', snap.method || 'POST');
		setVal('cfg-notify-webhook-body', snap.body || '');
		const box = document.getElementById('cfg-notify-headers');
		if (box) box.innerHTML = notifyHeaderRowsHtml(snap.headers || []);
	}
	return true;
}

function clearNotifyTestNote() {
	notifyTestSeq++;
	const note = document.getElementById('cfg-notify-test-note');
	if (!note) return;
	note.textContent = '';
	note.classList.remove('is-ok', 'is-error');
}

function notifyErrorShown() {
	return !!document.getElementById('cfg-notify-error');
}

function showNotifyValidation() {
	const { error } = readNotifyDraft();
	paintNotifyError(error);
	return error;
}

function captureNotifyBaseline() {
	if (!document.getElementById('cfg-notify-fields')) {
		notifyBaseline = null;
		return;
	}
	notifyBaseline = {
		global: readNotifyDraft().value,
		repos: collectRepoNotifyMap(S.configData),
	};
}

function resetNotifyTrackingAfterSave() {
	notifyShowSecrets = false;
	for (const k of Object.keys(notifyDrafts)) delete notifyDrafts[k];
	lastNotifyType = document.getElementById('cfg-notify-type')?.value || null;
	notifyBaseline = null;
	captureNotifyBaseline();
	refreshNotifyExtras?.();
}

export function syncNotifyDirty() {
	const container = document.getElementById('cfg-notify-fields');
	if (!container) return;
	if (!notifyBaseline) captureNotifyBaseline();
	const draft = readNotifyDraft();
	const dirtyGlobal = !notifyEqual(draft.value, notifyBaseline?.global);
	const dirtyRepos = !notifyEqual(
		collectRepoNotifyMap(S.configData),
		notifyBaseline?.repos,
	);
	S.configDirty = dirtyGlobal || dirtyRepos;
	updateConfigSaveBar();
	refreshNotifyExtras?.();
}

export function updateNotifyFields() {
	const n = S.configData.notify;
	const isObj = typeof n === 'object' && n !== null;
	const curType =
		document.getElementById('cfg-notify-type')?.value ||
		(n === null
			? 'off'
			: typeof n === 'string'
				? n
				: isObj && n.type
					? n.type
					: 'auto');
	if (curType !== 'webhook') notifyShowSecrets = false;
	const container = document.getElementById('cfg-notify-fields');
	const hints = document.getElementById('cfg-notify-hints');
	if (!container) return;
	if (lastNotifyType && lastNotifyType !== curType)
		stashNotifyBranch(lastNotifyType);
	let html = '';
	let hint = '';
	if (curType === 'auto')
		hint =
			'Probes <span class="mono">osascript</span> then <span class="mono">notify-send</span>, else no-op. Works on macOS and Linux.';
	else if (curType === 'off') hint = 'No notifications.';
	else if (curType === 'command') {
		const cmd = isObj && n.type === 'command' ? n.cmd || '' : '';
		html = `${cfgLabel('Shell command', 'cfg-notify-cmd')}<input id="cfg-notify-cmd" value="${esc(cmd)}" placeholder="notify-send '{title}' '{message}'" class="config-input"><div class="config__hint">Runs via <span class="mono">bash -c</span> — prefer <span class="mono">run</span> to avoid injection.</div>`;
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
		const headerPairs =
			isObj && n.type === 'webhook' && n.headers
				? Object.entries(n.headers).map(([hk, hv]) => [
						hk,
						typeof hv === 'string' ? hv : JSON.stringify(hv ?? ''),
					])
				: [];
		html = `${cfgLabel('Endpoint URL', 'cfg-notify-webhook-url')}<input id="cfg-notify-webhook-url" value="${esc(url)}" placeholder="https://hooks.example.com/..." class="config-input"><div class="config__webhook-grid"><div>${cfgLabel('Method', 'cfg-notify-webhook-method')}<select id="cfg-notify-webhook-method" class="config-input">${['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => `<option value="${m}" ${method === m ? 'selected' : ''}>${m}</option>`).join('')}</select></div><div><div class="config-label-row"><div class="config-label" id="cfg-notify-headers-label">Headers</div><span data-config-key="notify.headers"></span></div><div id="cfg-notify-headers" role="group" aria-labelledby="cfg-notify-headers-label">${notifyHeaderRowsHtml(headerPairs)}</div><button type="button" class="btn btn--slim" id="cfg-notify-headers-add">Add header</button><label class="modal-check config__notify-check"><input type="checkbox" id="cfg-notify-headers-show"${notifyShowSecrets ? ' checked' : ''}> Show values</label></div></div><div class="repo__section--spaced">${cfgLabel('Body template (blank = JSON payload)', 'cfg-notify-webhook-body')}<textarea id="cfg-notify-webhook-body" placeholder='{"text":"{title}: {message}"}' class="config-input config__textarea--short">${esc(body)}</textarea></div>`;
		hint =
			'5s timeout, failures → notify.log. Secrets belong in <span class="mono">$ENV_NAME</span>, expanded at send time — never paste a Bearer token.';
	} else if (curType === 'script') {
		const p = isObj && n.type === 'script' ? n.path || '' : '';
		html = `${cfgLabel('Script path', 'cfg-notify-script-path')}<input id="cfg-notify-script-path" value="${esc(p)}" placeholder="~/bin/hook.sh" class="config-input"><div class="config__hint">Executed with no args. Placeholders expanded in path.</div>`;
	} else if (curType === 'custom') {
		const raw =
			isObj && !['command', 'exec', 'webhook', 'script'].includes(n.type)
				? JSON.stringify(n, null, 2)
				: typeof n === 'string' && !['auto', 'off'].includes(n)
					? JSON.stringify(n, null, 2)
					: '';
		html = `${cfgLabel('Raw JSON (advanced)', 'cfg-notify-raw')}<textarea id="cfg-notify-raw" class="config-input config__raw-json">${esc(raw)}</textarea><div class="config__hint">Valid JSON written to <span class="mono">config.notify</span> — one object with type <span class="mono">"command"</span> (shell), <span class="mono">"exec"</span> (run), <span class="mono">"webhook"</span> or <span class="mono">"script"</span>, or <span class="mono">"auto"</span> / <span class="mono">"off"</span>. Example: <span class="mono">{"type":"webhook","url":"https://…"}</span>.</div>`;
		hint = '';
	}
	container.innerHTML = html;
	const restored = restoreNotifyDraft(curType);
	paintNotifyError(null);
	clearNotifyTestNote();
	document
		.getElementById('cfg-notify-placeholders')
		?.classList.toggle(
			'is-hidden',
			curType === 'auto' || curType === 'off',
		);
	if (hints)
		hints.innerHTML =
			hint +
			(restored
				? ' <span class="config__notify-restored">(restored unsaved edits)</span>'
				: '');
	const testBtn = document.getElementById('cfg-notify-test');
	if (testBtn) {
		const busy = testBtn.dataset.busy === '1';
		const off = curType === 'off';
		testBtn.disabled = busy || off;
		testBtn.title = off
			? 'Channel is off — choose a channel to send a test.'
			: '';
	}
	lastNotifyType = curType;
	annotateFieldKeys();
	refreshNotifyExtras?.();
}

export function cfgSoundsHtml() {
	const p = resolveSoundPrefs(null);
	const kinds = [
		['success', 'Successes', 'merges, closes, creates, deploys', 'success'],
		['error', 'Failures', 'merge failures, task errors', 'failure'],
		['arrival', 'Arrivals', 'a new version banner appears', 'arrival'],
		[
			'task',
			'Background tasks done',
			'Autofix, watch and scan jobs finish',
			'task done',
		],
	];
	const kindRows = kinds
		.map(
			([k, name, desc, previewName]) =>
				`<li class="sounds-row"><label class="switch"><input type="checkbox" id="cfg-sounds-${k}" ${p[k] ? 'checked' : ''} aria-label="${esc(name)} sounds"><span class="switch-slider"></span></label><span class="sounds-row__text"><span class="sounds-row__name">${esc(name)}</span><span class="sounds-row__desc">${esc(desc)}</span></span><button class="btn btn--slim" data-sounds-preview="${k}" type="button" aria-label="Preview ${esc(previewName)} sound">Preview</button></li>`,
		)
		.join('');
	const packSeg = ['subtle', 'playful']
		.map(
			(v) =>
				`<button class="theme-opt${p.pack === v ? ' active' : ''}" data-sounds-pack="${v}" role="radio" aria-checked="${p.pack === v}" tabindex="${p.pack === v ? '0' : '-1'}">${v === 'subtle' ? 'Subtle' : 'Playful'}</button>`,
		)
		.join('');
	return (
		`<div class="config-card theme-card sounds-card"><div class="sounds-head"><h2>Sounds</h2><label class="switch"><input type="checkbox" id="cfg-sounds-enabled" ${p.enabled ? 'checked' : ''} aria-label="Enable UI sounds"><span class="switch-slider"></span></label></div><div class="meta theme-caption" id="sounds-caption">${p.enabled ? 'On — subtle synthesized alerts (no audio files)' : 'Off'}</div>` +
		`<div class="meta" id="sounds-note" aria-live="polite">Silent when the tab is hidden. With reduced motion on, sounds stay off until you turn the master switch on.</div>` +
		`<div class="sounds-body${p.enabled ? '' : ' is-hidden'}" data-sounds-body>` +
		`<div class="theme-seg" role="radiogroup" aria-label="Sound style">${packSeg}</div>` +
		`<div>${cfgLabel('Volume', 'cfg-sounds-volume')}<div class="config__inline-row"><input id="cfg-sounds-volume" class="sounds-volume" type="range" min="0" max="1" step="0.05" value="${esc(String(p.volume))}"><span class="mono" id="cfg-volume-pct" aria-live="polite">${Math.round(p.volume * 100)}%</span><button class="btn btn--slim" id="cfg-volume-mute" type="button">${p.volume > 0 ? 'Mute' : 'Unmute'}</button></div></div>` +
		`<div class="sounds-divider" role="separator"></div><h3 class="config__table-title">Sound events</h3><ul class="sounds-list">${kindRows}</ul><div class="meta" id="sounds-preview-note" aria-live="polite"></div></div></div>`
	);
}

function canonicalJsonValue(value) {
	if (Array.isArray(value))
		return '[' + value.map(canonicalJsonValue).join(',') + ']';
	if (value && typeof value === 'object')
		return (
			'{' +
			Object.keys(value)
				.sort()
				.map(
					(k) =>
						JSON.stringify(k) + ':' + canonicalJsonValue(value[k]),
				)
				.join(',') +
			'}'
		);
	return JSON.stringify(value);
}

function configJsonEquals(a, b) {
	return canonicalJsonValue(a) === canonicalJsonValue(b);
}

function jsonErrorPosition(text) {
	const s = String(text || '');
	const n = s.length;
	let i = 0;
	const fail = () => {
		throw i;
	};
	const ws = () => {
		while (i < n && /\s/.test(s[i])) i++;
	};
	const parseString = () => {
		if (s[i] !== '"') fail();
		i++;
		while (i < n) {
			const c = s[i++];
			if (c === '\\') {
				if (i >= n) fail();
				i++;
				continue;
			}
			if (c === '"') return;
			if (c.charCodeAt(0) < 32) fail();
		}
		fail();
	};
	const parseNumber = () => {
		const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(
			s.slice(i),
		);
		if (!m) fail();
		i += m[0].length;
	};
	const parseLiteral = () => {
		for (const lit of ['true', 'false', 'null']) {
			if (s.startsWith(lit, i)) {
				i += lit.length;
				return;
			}
		}
		fail();
	};
	const parseValue = () => {
		ws();
		if (i >= n) fail();
		const c = s[i];
		if (c === '{') return parseObject();
		if (c === '[') return parseArray();
		if (c === '"') return parseString();
		if (c === '-' || (c >= '0' && c <= '9')) return parseNumber();
		return parseLiteral();
	};
	const parseObject = () => {
		i++;
		ws();
		if (s[i] === '}') {
			i++;
			return;
		}
		for (;;) {
			ws();
			parseString();
			ws();
			if (s[i] !== ':') fail();
			i++;
			parseValue();
			ws();
			if (s[i] === ',') {
				i++;
				ws();
				if (s[i] === '}') fail();
				continue;
			}
			if (s[i] === '}') {
				i++;
				return;
			}
			fail();
		}
	};
	const parseArray = () => {
		i++;
		ws();
		if (s[i] === ']') {
			i++;
			return;
		}
		for (;;) {
			parseValue();
			ws();
			if (s[i] === ',') {
				i++;
				ws();
				if (s[i] === ']') fail();
				continue;
			}
			if (s[i] === ']') {
				i++;
				return;
			}
			fail();
		}
	};
	try {
		parseValue();
		ws();
		if (i < n) fail();
		return null;
	} catch (pos) {
		return typeof pos === 'number' && pos >= 0 ? Math.min(pos, n) : i;
	}
}

function lineColAt(text, pos) {
	const upto = String(text || '').slice(0, Math.max(0, pos));
	const lines = upto.split('\n');
	return { line: lines.length, column: lines[lines.length - 1].length + 1 };
}

function rawJsonErrorText(e, text) {
	const msg = String(e?.message || e || 'Invalid JSON');
	if (/^Top-level config/.test(msg)) return msg;
	let line = null;
	let column = null;
	const at = msg.match(/line\s+(\d+)\s+column\s+(\d+)/i);
	if (at) {
		line = Number(at[1]);
		column = Number(at[2]);
	} else {
		let pos = null;
		const posMatch = msg.match(/position\s+(\d+)/i);
		if (posMatch) pos = Number(posMatch[1]);
		else if (text) pos = jsonErrorPosition(text);
		if (pos != null && text) {
			const lc = lineColAt(text, pos);
			line = lc.line;
			column = lc.column;
		}
	}
	const reason = msg
		.replace(/\s+in JSON at position\s+\d+.*$/i, '')
		.replace(/,?\s+".*"\s+is not valid JSON\s*$/s, '')
		.replace(/^JSON\.parse:\s*/i, '')
		.trim();
	return `Invalid JSON${line != null ? ` at line ${line}, column ${column}` : ''} — ${reason || 'Invalid JSON'}`;
}

function rawJsonState() {
	const rawEl = document.getElementById('cfg-raw');
	if (!rawEl) return null;
	const text = rawEl.value;
	if (!text.trim())
		return {
			text,
			empty: true,
			invalid: false,
			changed: false,
			parsed: null,
			repoCount: 0,
			error: null,
		};
	try {
		const parsed = JSON.parse(text);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
			throw new Error('Top-level config must be a JSON object');
		const repoCount =
			parsed.repos && typeof parsed.repos === 'object'
				? Object.keys(parsed.repos).length
				: 0;
		const changed = !configJsonEquals(
			parsed,
			S.configSnapshot || S.configData || {},
		);
		return {
			text,
			empty: false,
			invalid: false,
			changed,
			parsed,
			repoCount,
			error: null,
		};
	} catch (e) {
		return {
			text,
			empty: false,
			invalid: true,
			changed: false,
			parsed: null,
			repoCount: 0,
			error: e,
		};
	}
}

function rawConfigDiff(parsed, current) {
	const next =
		parsed && typeof parsed === 'object' && !Array.isArray(parsed)
			? parsed
			: {};
	const cur =
		current && typeof current === 'object' && !Array.isArray(current)
			? current
			: {};
	const keys = [
		...new Set([...Object.keys(cur), ...Object.keys(next)]),
	].sort();
	const lines = [];
	for (const key of keys) {
		const inNext = Object.prototype.hasOwnProperty.call(next, key);
		const inCur = Object.prototype.hasOwnProperty.call(cur, key);
		if (inNext && !inCur) lines.push(`added: ${key}`);
		else if (!inNext && inCur) lines.push(`removed: ${key}`);
		else if (!configJsonEquals(next[key], cur[key])) {
			if (
				key === 'repos' &&
				next.repos &&
				cur.repos &&
				typeof next.repos === 'object' &&
				typeof cur.repos === 'object'
			) {
				const nextNames = Object.keys(next.repos || {});
				const curNames = Object.keys(cur.repos || {});
				const added = nextNames.filter((r) => !curNames.includes(r));
				const removed = curNames.filter((r) => !nextNames.includes(r));
				const changed = nextNames.filter(
					(r) =>
						curNames.includes(r) &&
						!configJsonEquals(next.repos[r], cur.repos[r]),
				);
				const bits = [];
				const list = (items) =>
					items.length <= 3 ? ` (${items.join(', ')})` : '';
				if (added.length)
					bits.push(`+${added.length} added${list(added)}`);
				if (removed.length)
					bits.push(`-${removed.length} removed${list(removed)}`);
				if (changed.length)
					bits.push(`${changed.length} changed${list(changed)}`);
				lines.push(`repos: ${bits.join(' · ') || 'changed'}`);
			} else lines.push(`changed: ${key}`);
		}
	}
	return lines;
}

function hideRawReplaceConfirm() {
	const el = document.getElementById('cfg-raw-confirm');
	if (!el) return;
	el.classList.add('is-hidden');
	el.replaceChildren();
}

function renderRawReplaceConfirm(parsed) {
	const el = document.getElementById('cfg-raw-confirm');
	if (!el) return;
	const diff = rawConfigDiff(parsed, S.configSnapshot || S.configData || {});
	if (!diff.length) {
		hideRawReplaceConfirm();
		return;
	}
	el.replaceChildren(
		fragFromHtml(
			`<div class="config__raw-confirm-title" id="cfg-raw-confirm-title">Replace the whole config?</div><div class="meta config__prose">This replaces every section and repo. Differences from the saved config:</div><ul class="config__raw-confirm-list">${diff.map((line) => `<li>${esc(line)}</li>`).join('')}</ul><div class="config__raw-confirm-actions"><button type="button" class="btn btn--slim" id="cfg-raw-confirm-cancel">Back to editing</button><button type="button" class="btn primary btn--slim" id="cfg-raw-confirm-go">Replace config</button></div>`,
		),
	);
	el.classList.remove('is-hidden');
	el.scrollIntoView?.({ block: 'center' });
	el.querySelector('#cfg-raw-confirm-cancel')?.addEventListener(
		'click',
		() => {
			hideRawReplaceConfirm();
			document.getElementById('cfg-raw')?.focus();
		},
	);
	el.querySelector('#cfg-raw-confirm-go')?.addEventListener(
		'click',
		async () => {
			const go = document.getElementById('cfg-raw-confirm-go');
			if (!go || go.disabled) return;
			go.disabled = true;
			go.textContent = 'Saving…';
			const ok = await saveConfigGlobal({ rawConfirmed: true });
			if (!ok && document.body.contains(go)) {
				go.disabled = false;
				go.textContent = 'Replace config';
			}
		},
	);
	el.querySelector('#cfg-raw-confirm-go')?.focus({ preventScroll: true });
}

function updateRawEditorStatus() {
	const rawEl = document.getElementById('cfg-raw');
	const statusEl = document.getElementById('cfg-raw-status');
	if (!rawEl || !statusEl) return;
	const state = rawJsonState();
	if (!state) return;
	const barStatus = document.getElementById('config-save-status');
	if (barStatus?.classList.contains('is-error')) {
		barStatus.textContent = '';
		barStatus.classList.remove('is-error');
	}
	statusEl.classList.remove('is-error', 'is-ok');
	if (state.empty) {
		statusEl.textContent =
			'Nothing to save — paste JSON or click Load current config.';
		rawJsonInvalid = false;
		if (S.configSection === 'raw') {
			S.configDirty = false;
			S.configErrors = [];
		}
		hideRawReplaceConfirm();
	} else if (state.invalid) {
		const reason = rawJsonErrorText(state.error, state.text);
		statusEl.textContent = reason;
		statusEl.classList.add('is-error');
		S.configErrors = [reason];
		rawJsonInvalid = true;
		if (S.configSection === 'raw') S.configDirty = true;
	} else {
		statusEl.textContent = `Valid JSON · ${state.repoCount} repo${state.repoCount === 1 ? '' : 's'} · ${state.changed ? 'differs from current config' : 'matches current config'}`;
		statusEl.classList.add('is-ok');
		rawJsonInvalid = false;
		S.configErrors = [];
		if (S.configSection === 'raw') {
			S.configDirty = state.changed;
			if (!state.changed) hideRawReplaceConfirm();
		}
	}
	updateConfigSaveBar();
}

function templateFields() {
	const pr = document.getElementById('cfg-tpl-pr');
	const issues = document.getElementById('cfg-tpl-issues');
	const instPr = document.getElementById('cfg-inst-pr');
	const instIssues = document.getElementById('cfg-inst-issues');
	if (!pr && !issues && !instPr && !instIssues) return null;
	return { pr, issues, instPr, instIssues };
}

const TEMPLATE_FIELD_ERROR_IDS = {
	'cfg-tpl-pr': 'cfg-tpl-pr-err',
	'cfg-tpl-issues': 'cfg-tpl-issues-err',
	'cfg-inst-pr': 'cfg-inst-pr-err',
	'cfg-inst-issues': 'cfg-inst-issues-err',
};

function clearTemplateFieldError(el) {
	if (!el) return;
	el.classList.remove('is-error');
	el.removeAttribute('aria-invalid');
	el.removeAttribute('aria-errormessage');
	delete el.dataset.validationInvalid;
	const errId = TEMPLATE_FIELD_ERROR_IDS[el.id];
	if (!errId) return;
	const errEl = document.getElementById(errId);
	if (errEl) {
		errEl.textContent = '';
		errEl.classList.add('is-hidden');
	}
}

function clearTemplateSaveErrors() {
	for (const [fieldId, errId] of Object.entries(TEMPLATE_FIELD_ERROR_IDS)) {
		const el = document.getElementById(fieldId);
		if (el) {
			el.classList.remove('is-error');
			el.removeAttribute('aria-invalid');
			el.removeAttribute('aria-errormessage');
			delete el.dataset.validationInvalid;
		}
		const errEl = document.getElementById(errId);
		if (errEl) {
			errEl.textContent = '';
			errEl.classList.add('is-hidden');
		}
	}
}

function resetTemplateFieldsToSavedBaseline() {
	S.configErrors = [];
	document.getElementById('config-validation-errors')?.remove();
	const fields = templateFields();
	if (fields && templatesServer) {
		if (fields.pr) fields.pr.value = templatesServer.pr;
		if (fields.issues) fields.issues.value = templatesServer.issues;
		if (fields.instPr) fields.instPr.value = templatesServer.instPr;
		if (fields.instIssues)
			fields.instIssues.value = templatesServer.instIssues;
		renderTplPreview();
	}
	clearTemplateSaveErrors();
	templatesDirty = false;
	updateTemplateCounters();
}

function showTemplateSaveErrors(kind, message) {
	const pair =
		kind === 'pr'
			? [
					['cfg-tpl-pr', 'pr'],
					['cfg-inst-pr', 'instPr'],
				]
			: kind === 'issues'
				? [
						['cfg-tpl-issues', 'issues'],
						['cfg-inst-issues', 'instIssues'],
					]
				: [
						['cfg-tpl-pr', 'pr'],
						['cfg-tpl-issues', 'issues'],
						['cfg-inst-pr', 'instPr'],
						['cfg-inst-issues', 'instIssues'],
					];
	const changed = pair.filter(([fieldId, key]) => {
		const el = document.getElementById(fieldId);
		if (!el) return false;
		return !templatesServer || el.value !== templatesServer[key];
	});
	const ids = (changed.length ? changed : pair).map(([id]) => id);
	for (const id of ids) {
		const el = document.getElementById(id);
		if (!el) continue;
		el.classList.add('is-error');
		el.setAttribute('aria-invalid', 'true');
		el.dataset.validationInvalid = '1';
		const errEl = document.getElementById(TEMPLATE_FIELD_ERROR_IDS[id]);
		if (errEl) {
			errEl.textContent = message;
			errEl.classList.remove('is-hidden');
		}
	}
}

function templateFieldValues(fields) {
	return {
		pr: fields.pr?.value ?? '',
		issues: fields.issues?.value ?? '',
		instPr: fields.instPr?.value ?? '',
		instIssues: fields.instIssues?.value ?? '',
	};
}

function flattenPreviewHeadings(root) {
	if (!root) return;
	root.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((heading) => {
		const div = document.createElement('div');
		div.className = `markdown-heading markdown-heading--${heading.tagName.toLowerCase()}`;
		while (heading.firstChild) div.appendChild(heading.firstChild);
		heading.replaceWith(div);
	});
}

function updatePreviewOverflow() {
	for (const id of ['cfg-tpl-pr-preview', 'cfg-tpl-issues-preview']) {
		const el = document.getElementById(id);
		if (!el) continue;
		const scrollable =
			el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 2;
		el.classList.toggle('is-scrollable', scrollable);
		const more = document.getElementById(
			id.replace(/-preview$/, '') + '-more',
		);
		if (more) more.hidden = !scrollable;
	}
}

function renderTplPreview() {
	const prEl = document.getElementById('cfg-tpl-pr');
	const issueEl = document.getElementById('cfg-tpl-issues');
	const prPrev = document.getElementById('cfg-tpl-pr-preview');
	if (prPrev && prEl) {
		prPrev.innerHTML = mdToHtml(prEl.value);
		highlightCodeBlocks(prPrev);
		flattenPreviewHeadings(prPrev);
	}
	const isPrev = document.getElementById('cfg-tpl-issues-preview');
	if (isPrev && issueEl) {
		isPrev.innerHTML = mdToHtml(issueEl.value);
		highlightCodeBlocks(isPrev);
		flattenPreviewHeadings(isPrev);
	}
	updatePreviewOverflow();
}

const TEMPLATE_LIMITS = {
	'cfg-tpl-pr': { max: 50000, label: 'Template' },
	'cfg-tpl-issues': { max: 50000, label: 'Template' },
	'cfg-inst-pr': { max: 4000, label: 'Extra instructions' },
	'cfg-inst-issues': { max: 4000, label: 'Extra instructions' },
};
const TEMPLATE_DEFAULT_KEYS = {
	'cfg-tpl-pr': 'pr',
	'cfg-tpl-issues': 'issues',
};

function updateTemplateCounters() {
	for (const [id, spec] of Object.entries(TEMPLATE_LIMITS)) {
		const el = document.getElementById(id);
		if (!el) continue;
		const count = document.getElementById(`${id}-count`);
		if (!count) continue;
		const n = el.value.length;
		count.textContent = `${n.toLocaleString()} / ${spec.max.toLocaleString()} characters`;
		count.classList.toggle('is-error', n > spec.max);
	}
}

function validateTemplateLimit(id) {
	const spec = TEMPLATE_LIMITS[id];
	const el = document.getElementById(id);
	if (!spec || !el) return false;
	const over = el.value.length > spec.max;
	const errId = TEMPLATE_FIELD_ERROR_IDS[id];
	const errEl = document.getElementById(errId);
	if (over) {
		const msg =
			spec.max === 4000
				? 'Extra instructions are too long (max 4,000 characters).'
				: `${spec.label} is too long (max ${spec.max.toLocaleString()} characters).`;
		if (errEl) {
			errEl.textContent = msg;
			errEl.classList.remove('is-hidden');
		}
		el.classList.add('is-error');
		el.setAttribute('aria-invalid', 'true');
		if (errEl) el.setAttribute('aria-errormessage', errId);
	} else if (errEl && /is too long \(max/i.test(errEl.textContent)) {
		clearTemplateFieldError(el);
	}
	return over;
}

function collectTemplateLimitErrors() {
	const labels = {
		'cfg-tpl-pr': 'PR template',
		'cfg-tpl-issues': 'Issue template',
		'cfg-inst-pr': 'PR extra instructions',
		'cfg-inst-issues': 'Issue extra instructions',
	};
	const errors = [];
	for (const [id, spec] of Object.entries(TEMPLATE_LIMITS)) {
		if (validateTemplateLimit(id)) {
			errors.push(
				spec.max === 4000
					? `${labels[id]} are too long (max 4,000 characters).`
					: `${labels[id]} is too long (max 50,000 characters).`,
			);
		}
	}
	updateTemplateCounters();
	return errors;
}

function humanizeTemplateLoadError(e) {
	const msg = String(e?.message || e || '').trim();
	if (/^HTTP \d+$/i.test(msg))
		return `the template service returned ${msg.toUpperCase()}`;
	if (/Failed to fetch|NetworkError|Load failed/i.test(msg))
		return 'couldn’t reach the template service';
	if (msg) return msg.slice(0, 140).replace(/\.$/, '');
	return 'the template service didn’t respond';
}

function applyTemplatesLoadState() {
	const banner = document.getElementById('cfg-templates-load-err');
	if (!banner) return;
	const failed = !!templatesLoadError;
	banner.classList.toggle('is-hidden', !failed);
	const msg = document.getElementById('cfg-templates-load-msg');
	if (msg) {
		msg.textContent = failed
			? `Couldn’t load saved templates — ${templatesLoadError}. Your saved templates are untouched.`
			: '';
	}
	const retry = document.getElementById('cfg-templates-retry');
	if (retry) {
		retry.disabled = false;
		retry.textContent = 'Retry';
	}
	for (const [id] of Object.entries(TEMPLATE_LIMITS)) {
		const el = document.getElementById(id);
		if (el) el.disabled = !!(failed && !templatesDirty);
		const key = TEMPLATE_DEFAULT_KEYS[id];
		const btn = key ? document.getElementById(`${id}-default`) : null;
		if (btn) btn.disabled = failed || !templatesDefaults[key];
	}
	updateTemplateCounters();
}

function describeTemplateSaveFailure(detail, status) {
	const raw = String(detail || '').trim();
	const pathMatch =
		raw.match(
			/(?:open|rename|write|mkdir|unlink)[^'"]*['"]([^'"]+)['"]/i,
		) || raw.match(/['"]([^'"]+)['"]/);
	const file = pathMatch ? pathMatch[1].split('/').pop() : '';
	if (/EACCES|EPERM/i.test(raw))
		return {
			text: `permission denied writing ${file || 'the template file'} — check the file and folder permissions`,
			technical: raw,
		};
	if (/ENOENT/i.test(raw))
		return {
			text: `a template file or folder is missing${file ? ` (${file})` : ''}`,
			technical: raw,
		};
	if (/ENOSPC/i.test(raw))
		return { text: 'the disk is full', technical: raw };
	if (/EROFS/i.test(raw))
		return { text: 'the template location is read-only', technical: raw };
	if (/content too large|template too large/i.test(raw))
		return {
			text: 'template is too long (max 50,000 characters)',
			technical: raw,
		};
	if (/instructions too large/i.test(raw))
		return {
			text: 'extra instructions are too long (max 4,000 characters)',
			technical: raw,
		};
	if (raw)
		return {
			text: raw.replace(/^Template save failed:\s*/i, ''),
			technical: raw,
		};
	return {
		text: status
			? `the template service returned HTTP ${status}`
			: 'the template service didn’t respond',
		technical: status ? `HTTP ${status}` : '',
	};
}

async function ensureTemplatesLoaded(opts = {}) {
	const force = !!opts.force;
	if (force) {
		templatesLoadPromise = null;
		templatesServer = null;
		templatesLoadError = null;
	}
	const fields = templateFields();
	if (!fields) return;
	if (!templatesServer) {
		if (templatesLoadError) {
			applyTemplatesLoadState();
			return;
		}
		if (!templatesLoadPromise) {
			templatesLoadPromise = (async () => {
				const fetchOne = async (kind) => {
					const r = await fetch(`/api/templates/${kind}`);
					if (!r.ok) throw new Error(`HTTP ${r.status}`);
					return r.json().catch(() => ({}));
				};
				const [prR, isR] = await Promise.all([
					fetchOne('pr'),
					fetchOne('issues'),
				]);
				templatesDefaults = {
					pr:
						typeof prR.defaultContent === 'string'
							? prR.defaultContent
							: '',
					issues:
						typeof isR.defaultContent === 'string'
							? isR.defaultContent
							: '',
				};
				return {
					pr:
						typeof prR.content === 'string'
							? prR.content
							: templatesDefaults.pr,
					issues:
						typeof isR.content === 'string'
							? isR.content
							: templatesDefaults.issues,
					instPr:
						typeof prR.instructions === 'string'
							? prR.instructions
							: '',
					instIssues:
						typeof isR.instructions === 'string'
							? isR.instructions
							: '',
				};
			})();
		}
		try {
			templatesServer = await templatesLoadPromise;
			templatesLoadError = null;
		} catch (e) {
			templatesLoadPromise = null;
			templatesLoadError = humanizeTemplateLoadError(e);
			applyTemplatesLoadState();
			return;
		}
	}
	applyTemplatesLoadState();
	const cur = templateFields();
	if (!cur || templatesDirty) {
		updateTemplateCounters();
		return;
	}
	const v = templatesServer;
	if (cur.pr) cur.pr.value = v.pr;
	if (cur.issues) cur.issues.value = v.issues;
	if (cur.instPr) cur.instPr.value = v.instPr;
	if (cur.instIssues) cur.instIssues.value = v.instIssues;
	renderTplPreview();
	updateTemplateCounters();
}

async function saveTemplatesIfDirty() {
	if (!templatesDirty) return { ok: true };
	if (templatesLoadError) {
		const error =
			'Templates didn’t load — open Templates and press Retry before saving.';
		return {
			ok: false,
			kind: 'all',
			kinds: ['pr', 'issues'],
			savedKinds: [],
			error,
			summary: error,
			technical: '',
		};
	}
	const fields = templateFields();
	if (!fields) return { ok: true };
	const vals = templateFieldValues(fields);
	const halfLabel = {
		pr: 'PR template & instructions',
		issues: 'Issue template & instructions',
	};
	let rs;
	try {
		rs = await Promise.all([
			fetch('/api/templates/pr', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					content: vals.pr,
					instructions: vals.instPr,
				}),
			}),
			fetch('/api/templates/issues', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					content: vals.issues,
					instructions: vals.instIssues,
				}),
			}),
		]);
	} catch (e) {
		const desc = describeTemplateSaveFailure(e?.message || String(e), 0);
		const error = `Couldn’t save: ${desc.text}.`;
		return {
			ok: false,
			kind: 'all',
			kinds: ['pr', 'issues'],
			savedKinds: [],
			error,
			summary: `${halfLabel.pr} & ${halfLabel.issues} failed — ${desc.text}.`,
			technical: desc.technical,
		};
	}
	const prOk = !!rs[0]?.ok;
	const issuesOk = !!rs[1]?.ok;
	if (prOk || issuesOk) {
		const next = { ...(templatesServer || {}) };
		if (prOk) {
			next.pr = vals.pr;
			next.instPr = vals.instPr;
		}
		if (issuesOk) {
			next.issues = vals.issues;
			next.instIssues = vals.instIssues;
		}
		templatesServer = next;
	}
	const failedKinds = [];
	if (!prOk) failedKinds.push('pr');
	if (!issuesOk) failedKinds.push('issues');
	if (failedKinds.length) {
		const bad = rs[failedKinds[0] === 'pr' ? 0 : 1];
		let detail = '';
		try {
			const j = await bad.json();
			if (j?.error) detail = String(j.error).slice(0, 160);
		} catch {}
		const desc = describeTemplateSaveFailure(detail, bad.status);
		const savedKinds = [];
		if (prOk) savedKinds.push('pr');
		if (issuesOk) savedKinds.push('issues');
		const savedLabels = savedKinds.map((k) => halfLabel[k]);
		const failedLabels = failedKinds.map((k) => halfLabel[k]);
		const summary = savedLabels.length
			? `${savedLabels.join(' & ')} saved; ${failedLabels.join(' & ')} failed — ${desc.text}.`
			: `${failedLabels.join(' & ')} failed — ${desc.text}.`;
		return {
			ok: false,
			kind: failedKinds.length > 1 ? 'all' : failedKinds[0],
			kinds: failedKinds,
			savedKinds,
			error: `Couldn’t save: ${desc.text}.`,
			summary,
			technical: desc.technical,
		};
	}
	templatesServer = vals;
	templatesDirty = false;
	return { ok: true };
}

export function configAdvancedLinksHtml(showKeys = true) {
	return `<div class="config__advanced-links">${showKeys ? '<button type="button" class="config__text-link" id="cfg-field-keys-toggle" aria-pressed="false">Show config keys</button><span aria-hidden="true">·</span>' : ''}<a class="config__text-link" href="/config/raw" data-goto-raw>Edit whole config JSON (advanced)</a></div>`;
}

export function updateConfigSaveBar() {
	const pane = document.getElementById('configPane');
	if (!pane) return;
	// Shell log is a read-only viewer and never owns unsaved config edits;
	// its filters must not summon the global save bar or leave guard.
	if (S.configSection === 'shell') {
		const oldBar = document.getElementById('config-global-save');
		if (oldBar) {
			oldBar.remove();
			scheduleDockUpdate();
		}
		return;
	}
	if (S.configDirty) {
		const saveOut = pane.querySelector('[data-save-out]');
		if (saveOut) saveOut.textContent = '';
		const paneOut = document.getElementById('config-pane-out');
		if (paneOut && !paneOut.querySelector('.status-note.is-err'))
			paneOut.replaceChildren();
	}
	let bar = document.getElementById('config-global-save');
	if (!S.configDirty) {
		if (bar) {
			bar.remove();
			scheduleDockUpdate();
		}
		return;
	}
	const syncSaveBtn = (btn) => {
		if (!btn) return;
		btn.disabled = !!rawJsonInvalid;
		btn.title = rawJsonInvalid ? 'Fix the JSON before saving' : '';
	};
	if (bar) {
		syncSaveBtn(bar.querySelector('#config-save-global'));
		return;
	}
	bar = document.createElement('div');
	bar.id = 'config-global-save';
	bar.className = 'config-global-save';
	pane.insertBefore(bar, pane.firstChild);
	bar.innerHTML = `<span class="config__save-label" id="config-save-label">Unsaved changes</span><span class="config__save-status" id="config-save-status" role="status" aria-live="polite"></span><details class="config__save-details" id="config-save-details" hidden><summary>Details</summary><span class="config__save-code" id="config-save-technical"></span></details><button type="button" class="btn config__save-discard" id="config-discard">Discard</button><button type="button" class="btn primary config__save-confirm" id="config-save-global">Save changes</button><span class="config__save-hint">${typeof navigator !== 'undefined' && /^Mac/.test(navigator.platform || '') ? '⌘S' : 'Ctrl+S'}</span>`;
	const saveBarBtn = bar.querySelector('#config-save-global');
	syncSaveBtn(saveBarBtn);
	scheduleDockUpdate();
	bar.querySelector('#config-discard').onclick = () => {
		S.configData = JSON.parse(JSON.stringify(S.configSnapshot));
		S.configDirty = false;
		S.configErrors = [];
		clearValidationErrors(pane);
		resetTemplateFieldsToSavedBaseline();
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
		b.textContent = 'Save changes';
		if (ok) {
			await load();
		}
	};
}

function revealConfigTab(tab) {
	const strip = tab?.closest('.config-tabs');
	if (!strip || strip.scrollWidth <= strip.clientWidth) return;
	const stripRect = strip.getBoundingClientRect();
	const tabRect = tab.getBoundingClientRect();
	if (tabRect.left < stripRect.left)
		strip.scrollLeft -= stripRect.left - tabRect.left + 8;
	else if (tabRect.right > stripRect.right)
		strip.scrollLeft += tabRect.right - stripRect.right + 8;
}

function switchRepoDetailTab(tb, opts = {}) {
	const pane = document.getElementById('configPane');
	const wrap = pane?.querySelector('[data-bind="repoWrap"]');
	if (!pane || !wrap) return false;
	const tabs = [...pane.querySelectorAll('[data-config-tab]')];
	if (!tabs.some((t) => t.dataset.configTab === tb)) return false;
	const changed = S.configTab !== tb;
	S.configTab = tb;
	for (const t of tabs) {
		const active = t.dataset.configTab === tb;
		t.classList.toggle('active', active);
		t.setAttribute('aria-selected', String(active));
		t.setAttribute('tabindex', active ? '0' : '-1');
	}
	for (const p of pane.querySelectorAll('[data-config-tabpane]')) {
		p.classList.toggle('is-hidden', p.dataset.configTabpane !== tb);
	}
	if (opts.push !== false) pushUrl();
	if (opts.focus)
		tabs.find((t) => t.dataset.configTab === tb)?.focus({
			preventScroll: true,
		});
	return changed;
}

export function applyLocalRepoTabFromLocation() {
	const pane = document.getElementById('configPane');
	const wrap = pane?.querySelector('[data-bind="repoWrap"]');
	if (!pane || !wrap) return false;
	const m = location.pathname.match(/^\/config\/repos\/(.+)$/);
	if (!m) return false;
	let repo = '';
	try {
		repo = decodeURIComponent(m[1]);
	} catch {
		return false;
	}
	if (repo !== wrap.dataset.repo) return false;
	const tab = new URLSearchParams(location.search).get('tab');
	const tb = ['overview', 'deploy', 'automation', 'scan'].includes(tab)
		? tab
		: 'overview';
	switchRepoDetailTab(tb, { push: false });
	return true;
}

export function wireConfigSection() {
	const pane = document.getElementById('configPane');
	if (!pane) return;
	refreshNotifyExtras = null;
	refreshNetworkExtras = null;
	pane.addEventListener('focusin', (e) => {
		const t = e.target;
		if (t && t.matches && t.matches('input, select, textarea'))
			lastConfigField = t;
	});
	revealConfigTab(pane.querySelector('.config-tab.active'));
	const fieldKeysToggle = document.getElementById('cfg-field-keys-toggle');
	if (fieldKeysToggle) {
		fieldKeysToggle.setAttribute('aria-pressed', String(fieldKeysVisible));
		fieldKeysToggle.textContent = fieldKeysVisible
			? 'Hide config keys'
			: 'Show config keys';
		fieldKeysToggle.addEventListener('click', () => {
			fieldKeysVisible = !fieldKeysVisible;
			pane.classList.toggle('show-field-keys', fieldKeysVisible);
			fieldKeysToggle.setAttribute(
				'aria-pressed',
				String(fieldKeysVisible),
			);
			fieldKeysToggle.textContent = fieldKeysVisible
				? 'Hide config keys'
				: 'Show config keys';
		});
	}
	pane.querySelectorAll('[data-goto-raw]').forEach((link) => {
		link.addEventListener('click', (e) => {
			e.preventDefault();
			configNavigate('raw', null, null, {
				push: true,
				focusHeading: true,
			});
		});
	});
	pane.querySelectorAll('input, select, textarea').forEach((el) => {
		// raw and template editors manage dirty state through their own helpers
		if (
			el.closest('[data-config-shell-pane]') ||
			el.hasAttribute('data-view-only') ||
			el.id === 'config-repos-search' ||
			el.id === 'cfg-add-repo' ||
			el.id === 'cfg-raw' ||
			el.id === 'cfg-tpl-pr' ||
			el.id === 'cfg-tpl-issues' ||
			el.id === 'cfg-inst-pr' ||
			el.id === 'cfg-inst-issues' ||
			el.id === 'cfg-notify-type' ||
			el.id === 'cfg-notify-repo-pick' ||
			el.id === 'cfg-notify-repo-mode'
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
			syncNotifyDirty();
		});
	}
	wireNotifyExtras(pane);
	const policyPane = pane.querySelector('[data-automation-tabpane="policy"]');
	if (policyPane) {
		let policyTimer = null;
		const syncPolicyLive = () => updatePolicyLiveSummary(policyPane);
		policyPane.addEventListener('input', () => {
			if (policyTimer) clearTimeout(policyTimer);
			policyTimer = setTimeout(() => {
				policyTimer = null;
				syncPolicyLive();
			}, 250);
		});
		policyPane.addEventListener('change', () => {
			if (policyTimer) {
				clearTimeout(policyTimer);
				policyTimer = null;
			}
			syncPolicyLive();
		});
		syncPolicyLive();
	}
	const search = document.getElementById('config-repos-search');
	if (search) {
		search.addEventListener('input', async (e) => {
			S.configReposSearch = e.target.value;
			const start = e.target.selectionStart;
			const end = e.target.selectionEnd;
			await renderConfigSection();
			const s = document.getElementById('config-repos-search');
			if (s) {
				s.focus();
				try {
					s.setSelectionRange(start, end);
				} catch {}
			}
		});
	}
	document
		.getElementById('config-repos-clear')
		?.addEventListener('click', async () => {
			S.configReposSearch = '';
			await renderConfigSection();
			document.getElementById('config-repos-search')?.focus();
		});
	document
		.getElementById('config-repos-clear-scan-scope')
		?.addEventListener('click', async () => {
			S.configReposScanOnly = false;
			replaceUrl();
			await renderConfigSection();
		});
	pane.querySelectorAll('[data-config-repo-row]').forEach((row) => {
		row.addEventListener('click', (e) => {
			if (e.target.closest('[data-config-repo-switch]')) return;
			configNavigate('repos', row.dataset.configRepoRow);
		});
	});
	pane.querySelectorAll('[data-config-repo-enabled]').forEach((cb) => {
		cb.addEventListener('click', (e) => e.stopPropagation());
		cb.addEventListener('change', () => {
			const repo = cb.dataset.configRepoEnabled;
			S.configData.repos = S.configData.repos || {};
			const cur = { ...(S.configData.repos[repo] || {}) };
			if (cb.checked) delete cur.enabled;
			else cur.enabled = false;
			if (Object.keys(cur).length === 0) {
				delete S.configData.repos[repo];
			} else {
				S.configData.repos[repo] = cur;
			}
			markConfigDirty();
		});
	});
	const configTabs = [...pane.querySelectorAll('[data-config-tab]')];
	const repoDetailActive = !!pane.querySelector('[data-bind="repoWrap"]');
	pane.querySelectorAll('[data-config-tab],[data-goto-tab]').forEach(
		(btn) => {
			const goTab = () => {
				const tb = btn.dataset.configTab || btn.dataset.gotoTab;
				if (tb === S.configTab) return;
				if (repoDetailActive) {
					switchRepoDetailTab(tb, { push: true, focus: true });
					return;
				}
				const go = async () => {
					S.configTab = tb;
					pushUrl();
					await renderConfigSection();
					if (
						btn.hasAttribute('data-config-tab') ||
						btn.hasAttribute('data-goto-tab')
					) {
						document
							.querySelector(`[data-config-tab="${tb}"]`)
							?.focus({ preventScroll: true });
					}
				};
				if (S.configDirty) {
					showDirtyModal(() => {
						S.configDirty = false;
						templatesDirty = false;
						go();
					});
					return;
				}
				go();
			};
			btn.addEventListener('click', goTab);
			btn.addEventListener('keydown', (e) => {
				if (e.key === 'Enter' || e.key === ' ') {
					if (btn.tagName === 'BUTTON') return;
					e.preventDefault();
					goTab();
					return;
				}
				if (
					!btn.hasAttribute('data-config-tab') ||
					![
						'ArrowRight',
						'ArrowLeft',
						'ArrowDown',
						'ArrowUp',
						'Home',
						'End',
					].includes(e.key)
				)
					return;
				e.preventDefault();
				const i = configTabs.indexOf(btn);
				let next = i;
				if (e.key === 'Home') next = 0;
				else if (e.key === 'End') next = configTabs.length - 1;
				else {
					const delta =
						e.key === 'ArrowRight' || e.key === 'ArrowDown'
							? 1
							: -1;
					next = (i + delta + configTabs.length) % configTabs.length;
				}
				const target = configTabs[next];
				if (!target) return;
				target.focus();
				target.click();
			});
		},
	);
	document.getElementById('cfg-back-repos')?.addEventListener('click', () => {
		configNavigate('repos', null);
	});
	document
		.getElementById('cfg-policy-goto-repos')
		?.addEventListener('click', (e) => {
			e.preventDefault();
			configNavigate('repos', null, null, {
				push: true,
				focusSelector: '#config-repos-search',
			});
		});
	document
		.getElementById('cfg-policy-goto-sourcing')
		?.addEventListener('click', (e) => {
			e.preventDefault();
			configNavigate('discovery', null, null, {
				push: true,
				focusHeading: true,
			});
		});
	document
		.getElementById('cfg-policy-origin-back')
		?.addEventListener('click', (e) => {
			e.preventDefault();
			const repo = policyOriginRepo;
			configNavigate('repos', repo, null, {
				push: true,
				focusHeading: true,
			});
		});
	pane.querySelectorAll('[data-goto-policy]').forEach((btn) => {
		btn.addEventListener('click', (e) => {
			e.preventDefault();
			const originRepo =
				S.configSection === 'repos' && S.configRepo
					? S.configRepo
					: null;
			configNavigate('automation', null, 'policy', {
				push: true,
				originRepo,
				focusHeading: true,
			});
		});
	});
	pane.querySelectorAll('[data-goto-scanning]').forEach((btn) => {
		btn.addEventListener('click', (e) => {
			e.preventDefault();
			configNavigate('scanning', null, null, {
				push: true,
				focusHeading: true,
			});
		});
	});
	pane.querySelectorAll('[data-policy-repo]').forEach((link) => {
		link.addEventListener('click', (e) => {
			e.preventDefault();
			const repo = link.dataset.policyRepo;
			if (repo)
				configNavigate('repos', repo, null, {
					push: true,
					focusHeading: true,
				});
		});
	});
	document.getElementById('cfg-open-repo')?.addEventListener('click', (e) => {
		const repo = e.currentTarget.dataset.repo || S.configRepo;
		if (!repo) return;
		const go = () => {
			S.selectedRepo = repo;
			S.view = 'repo';
			pushUrl();
			render();
		};
		if (S.configDirty) {
			showDirtyModal(() => {
				S.configDirty = false;
				templatesDirty = false;
				go();
			});
			return;
		}
		go();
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
			markConfigDirty();
			pendingConfigFocus = `[data-theme-opt="${v}"]`;
			applyTheme(v === 'system' ? getSystemTheme() : v);
			renderConfigSection();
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
			markConfigDirty();
			pendingConfigFocus = `[data-palette-opt="${v}"]`;
			applyPalette(v);
			renderConfigSection();
		});
	});
	document.getElementById('palette-follow')?.addEventListener('click', () => {
		S.configData.ui = S.configData.ui || {
			theme: 'system',
			priorityScheme: 'classic',
		};
		delete S.configData.ui.priorityScheme;
		S.paletteTrial = '__config';
		markConfigDirty();
		pendingConfigFocus = `[data-palette-opt="${effPalette()}"]`;
		// follow config: if config is still classic default, keep it
		applyPalette(getConfigPalette());
		renderConfigSection();
	});
	document
		.getElementById('cfg-show-navstats')
		?.addEventListener('change', (e) => {
			if (e.target.disabled) return;
			S.configData.ui = S.configData.ui || {
				theme: 'system',
				priorityScheme: 'classic',
				showNavStats: true,
			};
			S.configData.ui.showNavStats = e.target.checked;
			markConfigDirty();
		});
	syncNavStatsAvailability();
	try {
		if (!window._gromNavStatsPhoneMq) {
			window._gromNavStatsPhoneMq =
				window.matchMedia('(max-width: 640px)');
			window._gromNavStatsPhoneMq.addEventListener?.(
				'change',
				syncNavStatsAvailability,
			);
		}
	} catch {}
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
			if (soundsLocalBaseline === undefined)
				soundsLocalBaseline = localStorage.getItem(SOUND_KEY);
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
			if (slider) slider.value = String(next);
			pendingConfigFocus = '#cfg-volume-mute';
			renderConfigSection();
		});
	pane.querySelectorAll('[data-sounds-pack]').forEach((btn) => {
		btn.addEventListener('click', () => {
			const v = btn.dataset.soundsPack;
			if (v !== 'subtle' && v !== 'playful') return;
			writeSounds({ pack: v });
			pendingConfigFocus = `[data-sounds-pack="${v}"]`;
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
			next.click();
		});
	});
	const appearanceDirty = document.getElementById('cfg-appearance-dirty');
	if (appearanceDirty)
		appearanceDirty.textContent = S.configDirty
			? 'Unsaved changes — save below to share as the default'
			: '';
	if (S.themeTrial !== undefined) {
		const tc = document.getElementById('theme-caption');
		if (tc) {
			const label =
				S.themeTrial === 'light'
					? 'Light'
					: S.themeTrial === 'dark'
						? 'Dark'
						: 'System';
			tc.textContent = `Previewing ${label} — save below to share as the default, Discard to revert`;
		}
	}
	if (S.paletteTrial !== undefined) {
		const pc = document.getElementById('palette-caption');
		if (pc) {
			const label =
				S.paletteTrial === '__config'
					? 'Config'
					: paletteLabel(S.paletteTrial);
			pc.textContent = `Previewing ${label} — save below to share as the default, Discard to revert`;
		}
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
	const automationTabs = [...pane.querySelectorAll('[data-automation-tab]')];
	automationTabs.forEach((btn, idx) => {
		const goHubTab = () => {
			const tb = btn.dataset.automationTab;
			if (!['agents', 'policy', 'templates', 'scan'].includes(tb)) return;
			if (tb === S.automationTab) return;
			S.automationTab = tb;
			setPolicyOrigin(null);
			document
				.getElementById('cfg-policy-origin-row')
				?.classList.add('is-hidden');
			pane.querySelectorAll('[data-automation-tab]').forEach((el) => {
				const on = el.dataset.automationTab === tb;
				el.classList.toggle('active', on);
				el.setAttribute('aria-selected', on ? 'true' : 'false');
				el.setAttribute('tabindex', on ? '0' : '-1');
			});
			pane.querySelectorAll('[data-automation-tabpane]').forEach((p) => {
				p.classList.toggle(
					'is-hidden',
					p.dataset.automationTabpane !== tb,
				);
			});
			revealConfigTab(btn);
			if (tb === 'templates') setTimeout(updatePreviewOverflow, 0);
			pushUrl();
		};
		btn.addEventListener('click', goHubTab);
		btn.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				goHubTab();
				return;
			}
			if (
				![
					'ArrowRight',
					'ArrowLeft',
					'ArrowDown',
					'ArrowUp',
					'Home',
					'End',
				].includes(e.key)
			)
				return;
			e.preventDefault();
			let next = idx;
			if (e.key === 'Home') next = 0;
			else if (e.key === 'End') next = automationTabs.length - 1;
			else {
				const delta =
					e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
				next =
					(idx + delta + automationTabs.length) %
					automationTabs.length;
			}
			const target = automationTabs[next];
			if (!target) return;
			target.focus();
			target.click();
		});
	});
	document
		.getElementById('cfg-agent-preset')
		?.addEventListener('change', (e) => {
			if (e.target.value === 'custom') {
				syncAgentAdvancedOpen();
				return;
			}
			const p = (S.agentPresetsCache.presets || {})[e.target.value];
			if (!p) return;
			document.getElementById('cfg-agent-command').value = p.command;
			document.getElementById('cfg-agent-args').value = (
				p.args || []
			).join('\n');
			document.getElementById('cfg-agent-cwd').value = p.cwd || '';
			updateEffective();
			syncAgentAdvancedOpen(true);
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
			updateEffective();
		});
	const setFieldError = (el, bad, errEl = null, message = '') => {
		if (!el) return;
		el.classList.toggle('is-error', !!bad);
		if (bad) {
			el.setAttribute('aria-invalid', 'true');
			if (errEl?.id) el.setAttribute('aria-errormessage', errEl.id);
		} else {
			el.removeAttribute('aria-invalid');
			el.removeAttribute('aria-errormessage');
		}
		if (errEl) {
			errEl.textContent = bad ? message : '';
			errEl.classList.toggle('is-hidden', !bad);
		}
	};
	const setEffective = (cmdId, argsId, outId) => {
		const cmd = document.getElementById(cmdId);
		const args = document.getElementById(argsId);
		const out = document.getElementById(outId);
		if (!cmd || !args || !out) return;
		const base = (cmd.value || '').trim() || 'agent';
		const argv = (args.value || '')
			.split('\n')
			.map((line) => line.trim())
			.filter(Boolean);
		const full = argv.length
			? `${base} ${argv.join(' ')}`
			: `${base} {prompt}`;
		out.textContent = full;
		out.title = full;
	};
	const updateEffective = () => {
		setEffective(
			'cfg-agent-command',
			'cfg-agent-args',
			'cfg-agent-effective',
		);
		setEffective('cfg-scan-command', 'cfg-scan-args', 'cfg-scan-effective');
		const ep = document.getElementById('cfg-scan-verifierEndpoint');
		const key = document.getElementById('cfg-scan-verifierApiKeyEnv');
		const model = document.getElementById('cfg-scan-verifierModel');
		const hint = document.getElementById('cfg-verifier-hint');
		if (ep && key && hint) {
			const epV = (ep.value || '').trim();
			const keyV = (key.value || '').trim();
			const modelV = (model?.value || '').trim();
			const epBad = !!epV && !/^https:\/\//.test(epV);
			const keyBad = !!keyV && !/^[A-Z][A-Z0-9_]*$/.test(keyV);
			const modelBad = /\s/.test(modelV);
			const savedScan =
				S.configSnapshot?.scan || S.configData?.scan || {};
			const statusEp =
				epBad || keyBad ? savedScan.verifierEndpoint || '' : epV;
			const statusKey =
				epBad || keyBad ? savedScan.verifierApiKeyEnv || '' : keyV;
			const statusModel = modelBad
				? savedScan.verifierModel || ''
				: modelV;
			const appleModel = /^(apple-fm|apple|apple-local)$/i.test(
				statusModel,
			);
			const custom = statusEp || statusKey;
			const base = appleModel
				? 'Apple Foundation Model (local, on-device) — no gateway key needed'
				: custom
					? `Custom gateway → ${statusEp || 'endpoint from key'} · ${statusModel || 'verifier model not set'}`
					: `Auto backend → TYPESAFE_API_KEY ? api.typesafe.ai : OPENCODE_API_KEY ? openai inference : off · ${statusModel || 'verifier off until model set'}`;
			hint.textContent = base;
			hint.classList.remove('is-error');
			setFieldError(
				ep,
				epBad,
				document.getElementById('cfg-scan-verifierEndpoint-err'),
				'Endpoint must start with https://.',
			);
			setFieldError(
				key,
				keyBad,
				document.getElementById('cfg-scan-verifierApiKeyEnv-err'),
				'Use an env var name like OPENROUTER_API_KEY (A-Z, 0-9, _).',
			);
			ep.title = epV;
			key.title = keyV;
		}
		for (const id of [
			'cfg-defaults-autofixModel',
			'cfg-defaults-prGenerateModel',
			'cfg-defaults-issueGenerateModel',
			'cfg-scan-model',
		]) {
			const el = document.getElementById(id);
			if (!el) continue;
			el.classList.toggle('input--inherit', !el.value.trim());
		}
		for (const id of [
			'cfg-defaults-autofixModel',
			'cfg-defaults-prGenerateModel',
			'cfg-defaults-issueGenerateModel',
			'cfg-scan-model',
			'cfg-scan-verifierModel',
		]) {
			const el = document.getElementById(id);
			if (!el) continue;
			const bad = /\s/.test((el.value || '').trim());
			const errEl = document.getElementById(`${id}-err`);
			setFieldError(el, bad, errEl, 'Model ID must not contain spaces.');
			el.title = el.value || '';
		}
	};
	[
		'cfg-agent-command',
		'cfg-agent-args',
		'cfg-scan-command',
		'cfg-scan-args',
		'cfg-scan-verifierEndpoint',
		'cfg-scan-verifierApiKeyEnv',
		'cfg-scan-verifierModel',
		'cfg-defaults-autofixModel',
		'cfg-defaults-prGenerateModel',
		'cfg-defaults-issueGenerateModel',
		'cfg-scan-model',
	].forEach((id) => {
		document.getElementById(id)?.addEventListener('input', updateEffective);
	});
	updateEffective();
	syncAgentAdvancedOpen();
	const copyText = async (btn, id) => {
		const el = document.getElementById(id);
		if (!el) return;
		const ok = await copyWithFeedback(btn, el.textContent || '');
		showToast(ok ? 'Copied' : 'Copy failed');
	};
	for (const [btnId, srcId] of [
		['cfg-agent-copy', 'cfg-agent-effective'],
		['cfg-scan-copy', 'cfg-scan-effective'],
	]) {
		const btn = document.getElementById(btnId);
		if (!btn) continue;
		armCopyFeedback(btn);
		btn.addEventListener('click', () => copyText(btn, srcId));
	}
	const tplFields = templateFields();
	if (tplFields) {
		for (const id of [
			'cfg-tpl-pr',
			'cfg-tpl-issues',
			'cfg-inst-pr',
			'cfg-inst-issues',
		]) {
			const field = document.getElementById(id);
			field?.addEventListener('input', () => {
				templatesDirty = true;
				clearTemplateFieldError(field);
				validateTemplateLimit(id);
				updateTemplateCounters();
				renderTplPreview();
				markConfigDirty();
			});
		}
		for (const [id, key] of Object.entries(TEMPLATE_DEFAULT_KEYS)) {
			document
				.getElementById(`${id}-default`)
				?.addEventListener('click', () => {
					const defaults = templatesDefaults[key] || '';
					if (!defaults) return;
					const field = document.getElementById(id);
					if (!field) return;
					field.value = defaults;
					templatesDirty = true;
					clearTemplateFieldError(field);
					validateTemplateLimit(id);
					updateTemplateCounters();
					renderTplPreview();
					markConfigDirty();
					field.focus();
				});
		}
		document
			.getElementById('cfg-templates-retry')
			?.addEventListener('click', async () => {
				const btn = document.getElementById('cfg-templates-retry');
				if (btn) {
					btn.disabled = true;
					btn.textContent = 'Retrying…';
				}
				await ensureTemplatesLoaded({ force: true });
			});
		applyTemplatesLoadState();
		renderTplPreview();
		ensureTemplatesLoaded();
	}
	renderStoredSkillNote();
	document
		.getElementById('cfg-skill-install')
		?.addEventListener('click', async () => {
			const note = document.getElementById('cfg-skill-note');
			const btn = document.getElementById('cfg-skill-install');
			if (btn) btn.disabled = true;
			if (note) {
				note.textContent = 'Installing…';
				note.classList.remove('is-ok', 'is-error');
			}
			try {
				// use the currently selected autofix preset, else saved default
				const sel = document.getElementById('cfg-agent-preset')?.value;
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
					if (r.ok) {
						const saved = {
							agent: j.agent || agent,
							path: j.path || '',
							at: Date.now(),
						};
						try {
							localStorage.setItem(
								SKILL_INSTALL_KEY,
								JSON.stringify(saved),
							);
						} catch {}
						note.innerHTML = skillInstalledHtml(saved);
						note.classList.add('is-ok');
						note.classList.remove('is-error');
						if (btn) btn.textContent = 'Reinstall skill';
					} else {
						note.textContent = humanizeSkillError(j, r.status);
						note.classList.remove('is-ok');
						note.classList.add('is-error');
					}
				}
			} catch (e) {
				if (note) {
					note.textContent = humanizeSkillError(
						{ error: e.message || String(e) },
						0,
					);
					note.classList.remove('is-ok');
					note.classList.add('is-error');
				}
			} finally {
				if (btn) btn.disabled = false;
			}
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
			hideRawReplaceConfirm();
			updateRawEditorStatus();
		});
		const loadRawConfig = (repo = null) => {
			raw.value = JSON.stringify(S.configData || {}, null, 2);
			hideRawReplaceConfirm();
			updateRawEditorStatus();
			raw.focus({ preventScroll: true });
			let start = 0;
			let end = 0;
			let scrollTop = 0;
			if (repo) {
				const text = raw.value;
				const reposAt = text.indexOf('"repos"');
				const repoToken = JSON.stringify(String(repo));
				const repoAt = text.indexOf(repoToken, Math.max(0, reposAt));
				const notifyAt =
					repoAt >= 0
						? text.indexOf('"notify"', repoAt + repoToken.length)
						: -1;
				start = notifyAt >= 0 ? notifyAt : repoAt >= 0 ? repoAt : 0;
				end =
					start +
					(notifyAt >= 0
						? '"notify"'.length
						: repoAt >= 0
							? repoToken.length
							: 0);
				const line = text.slice(0, start).split('\n').length - 1;
				const lineHeight =
					parseFloat(getComputedStyle(raw).lineHeight) || 20;
				scrollTop = Math.max(
					0,
					line * lineHeight - raw.clientHeight / 3,
				);
			}
			try {
				raw.setSelectionRange(start, end);
			} catch {}
			raw.scrollTop = scrollTop;
			if (typeof requestAnimationFrame === 'function')
				requestAnimationFrame(() => {
					raw.scrollTop = scrollTop;
				});
		};
		document
			.getElementById('cfg-raw-load')
			?.addEventListener('click', () => loadRawConfig());
		updateRawEditorStatus();
		if (pendingRawFocus) {
			const { repo } = pendingRawFocus;
			pendingRawFocus = null;
			loadRawConfig(repo);
		}
	}
	const scanIgnoreEl = document.getElementById('cfg-scan-ignore');
	if (scanIgnoreEl) {
		const syncIgnoreEmpty = () =>
			scanIgnoreEl
				.closest('.config-card')
				?.classList.toggle('is-empty', !scanIgnoreEl.value.trim());
		scanIgnoreEl.addEventListener('input', syncIgnoreEmpty);
	}
	let pendingCopyToken = null;
	let effectiveAnnounceTimer = null;
	let lastEffectiveAnnounce = '';
	const setNodeText = (el, text) => {
		if (!el) return;
		if (el.textContent !== text) el.textContent = text;
	};
	const setNodeHtml = (el, html) => {
		if (!el) return;
		if (el.innerHTML !== html) el.innerHTML = html;
	};
	const setFieldNote = (el, text, isError = false) => {
		if (!el) return;
		if (el.textContent !== text) el.textContent = text;
		el.classList.toggle('is-error', !!text && !!isError);
		el.classList.toggle('is-hidden', !text);
	};
	const isLoopbackHost = (host) => {
		const h = String(host || '')
			.trim()
			.toLowerCase()
			.replace(/^\[|\]$/g, '');
		return h === '127.0.0.1' || h === 'localhost' || h === '::1';
	};
	const ensureNetworkFeedbackVisible = (field, feedbackEl = null) => {
		if (!field || typeof window === 'undefined' || window.innerWidth > 640)
			return;
		requestAnimationFrame(() => {
			const errId =
				field.getAttribute('aria-errormessage') ||
				(field.getAttribute('aria-describedby') || '')
					.split(/\s+/)
					.find((id) => id && /(?:err|warn)$/.test(id));
			const errEl =
				feedbackEl || (errId ? document.getElementById(errId) : null);
			const targets = [field];
			if (
				errEl &&
				!errEl.classList.contains('is-hidden') &&
				errEl.textContent.trim()
			)
				targets.push(errEl);
			const bar = document.getElementById('config-global-save');
			const barRect = bar?.getBoundingClientRect();
			const stackTop =
				barRect && barRect.height > 0
					? Math.min(window.innerHeight, barRect.top)
					: window.innerHeight;
			const bottomLimit = stackTop - 12;
			const bottom = targets.reduce(
				(max, el) => Math.max(max, el.getBoundingClientRect().bottom),
				-Infinity,
			);
			const top = Math.min(
				...targets.map((el) => el.getBoundingClientRect().top),
			);
			if (bottom > bottomLimit || top < 12) {
				const main =
					errEl &&
					errEl.textContent.trim() &&
					errEl.getBoundingClientRect().bottom > bottomLimit
						? errEl
						: field;
				try {
					main.scrollIntoView({
						block: 'center',
						behavior: 'smooth',
					});
				} catch {
					main.scrollIntoView?.({ block: 'center' });
				}
			}
		});
	};
	const fallbackCopyText = (text) => {
		const value = String(text ?? '');
		const prev = document.activeElement;
		const ta = document.createElement('textarea');
		ta.value = value;
		ta.className = 'config__copy-proxy';
		ta.setAttribute('readonly', '');
		ta.setAttribute('aria-hidden', 'true');
		document.body.appendChild(ta);
		let ok = false;
		try {
			ta.focus();
			ta.select();
			ta.setSelectionRange(0, value.length);
			ok = !!document.execCommand?.('copy');
		} catch {}
		ta.remove();
		try {
			if (prev && prev.isConnected) prev.focus({ preventScroll: true });
		} catch {}
		return ok;
	};
	const readNetworkDraft = () => {
		const env = S.configEnv || {};
		const hostEl = document.getElementById('cfg-serve-host');
		const portEl = document.getElementById('cfg-serve-port');
		const tokenEl = document.getElementById('cfg-serve-token');
		const clearEl = document.getElementById('cfg-serve-token-clear');
		const mcpEl = document.getElementById('cfg-mcp-enabled');
		const savedServe = S.configData?.serve || {
			host: '127.0.0.1',
			port: 4747,
		};
		const hostRaw = hostEl?.value ?? '';
		const parsedHost = parseNetworkHost(hostRaw);
		const hostValid = parsedHost.ok;
		const fileHost = hostValid ? parsedHost.host : hostRaw.trim();
		const savedHost = env.host || savedServe.host || '127.0.0.1';
		const savedPort = env.port || String(savedServe.port ?? 4747);
		const host = env.host || fileHost || '127.0.0.1';
		const portRaw = portEl?.value.trim() ?? '';
		const portNum = Number(portRaw);
		const portValid =
			portRaw !== '' &&
			Number.isInteger(portNum) &&
			portNum >= 1 &&
			portNum <= 65535;
		const draftPort = env.port || (portValid ? String(portNum) : null);
		const typed = (tokenEl?.value || '').trim();
		const clear = !!clearEl?.checked;
		const savedTokenValue = savedServe.token || '';
		const savedToken = !!savedServe.token;
		const typedMatchesSaved = !!typed && typed === savedTokenValue;
		const badToken = !!typed && !typedMatchesSaved && typed.length < 16;
		const savedAuthActive = !!env.hasToken || (savedToken && !clear);
		const hasToken =
			savedAuthActive ||
			(!clear && !!typed && !typedMatchesSaved && typed.length >= 16);
		const savedAuth = env.hasToken
			? 'token (env GROM_TOKEN — file ignored)'
			: savedToken
				? 'token in file'
				: 'off';
		const auth = env.hasToken
			? 'token (env GROM_TOKEN — file ignored)'
			: clear
				? 'off (saved token clears on save)'
				: badToken
					? savedToken
						? 'token draft too short (saved token unchanged)'
						: 'token (too short — not saved)'
					: typed && !typedMatchesSaved
						? 'token (new, unsaved)'
						: savedToken
							? 'token in file'
							: 'off';
		return {
			env,
			host,
			hostValid,
			fileHost,
			savedHost,
			savedPort,
			savedAuth,
			portRaw,
			portNum,
			portValid,
			draftPort,
			typed,
			clear,
			savedToken,
			savedTokenValue,
			typedMatchesSaved,
			badToken,
			hasToken,
			auth,
			mcpOn: !!mcpEl?.checked,
		};
	};
	const tokenNote = () => pane.querySelector('#cfg-serve-token-err');
	const syncTokenState = () => {
		const input = document.getElementById('cfg-serve-token');
		const status = document.getElementById('cfg-token-status');
		const d = readNetworkDraft();
		const v = d.typed;
		const copyBtn = document.getElementById('cfg-serve-token-copy');
		const revertBtn = document.getElementById('cfg-serve-token-revert');
		const clearWrap = document.getElementById('cfg-serve-token-clear-wrap');
		const showBtn = document.getElementById('cfg-serve-token-show');
		const err = tokenNote();
		if (copyBtn) copyBtn.classList.toggle('is-hidden', !v);
		if (revertBtn) revertBtn.classList.toggle('is-hidden', !v && !d.clear);
		if (showBtn) {
			showBtn.classList.toggle('is-invisible', !v);
			showBtn.disabled = !v;
		}
		if (clearWrap)
			clearWrap.classList.toggle('is-hidden', !d.savedToken || !!v);
		if (input) {
			if (!input.value.trim()) {
				input.placeholder = d.savedToken
					? 'Saved — type new'
					: 'No auth — add token';
				input.title = d.savedToken
					? 'Saved — enter a new token to replace it'
					: 'Empty = no auth — prefer GROM_TOKEN env';
			}
			input.classList.toggle('is-error', d.badToken);
			if (d.badToken) {
				input.setAttribute('aria-invalid', 'true');
				input.setAttribute('aria-errormessage', 'cfg-serve-token-err');
			} else {
				input.removeAttribute('aria-invalid');
				input.removeAttribute('aria-errormessage');
			}
		}
		if (d.badToken) {
			setFieldNote(
				err,
				'API token must be at least 16 characters.',
				true,
			);
			ensureNetworkFeedbackVisible(input, err);
		} else setFieldNote(err, '', false);
		if (status) {
			const pill = status.querySelector('[data-bind="tokenPill"]');
			const meta = status.querySelector('[data-bind="tokenMeta"]');
			let pillHtml = '';
			let metaHtml = '';
			if (d.badToken) {
				pillHtml =
					'<span class="pill pill--err">Token too short</span>';
				metaHtml = '';
			} else if (v && !d.typedMatchesSaved) {
				pillHtml =
					'<span class="pill pill--ok">New token entered</span>';
				metaHtml = d.savedToken
					? 'save changes to replace saved token'
					: 'save changes to activate';
			} else if (d.clear) {
				pillHtml =
					'<span class="pill pill--muted">Token will be cleared</span>';
				metaHtml = 'save changes to turn auth off';
			} else if (d.savedToken) {
				pillHtml = '<span class="pill pill--ok">Saved in file</span>';
				metaHtml =
					'env <span class="mono">GROM_TOKEN</span> wins when set — then this input is ignored';
			} else {
				pillHtml = '<span class="pill pill--muted">Not set</span>';
				metaHtml =
					'empty = no auth — prefer <span class="mono">GROM_TOKEN</span> env';
			}
			setNodeHtml(pill, pillHtml);
			setNodeHtml(meta, metaHtml);
		}
		syncNetEffective();
	};
	const announceEffective = (plain) => {
		if (!lastEffectiveAnnounce) {
			lastEffectiveAnnounce = plain;
			return;
		}
		if (plain === lastEffectiveAnnounce) return;
		lastEffectiveAnnounce = plain;
		clearTimeout(effectiveAnnounceTimer);
		effectiveAnnounceTimer = setTimeout(() => {
			const live = document.getElementById('cfg-net-effective-live');
			if (live && live.textContent !== plain) live.textContent = plain;
		}, 500);
	};
	const syncNetEffective = () => {
		const d = readNetworkDraft();
		const savedUrl = `http://${formatNetworkHostForUrl(d.savedHost)}:${d.savedPort}`;
		const envHostPortNote =
			d.env.host || d.env.port ? ' · host/port from env' : '';
		const savedMeta = `auth: ${d.savedAuth}${envHostPortNote} · flags/env win`;
		setNodeText(pane.querySelector('[data-bind="netSavedUrl"]'), savedUrl);
		setNodeText(
			pane.querySelector('[data-bind="netSavedMeta"]'),
			savedMeta,
		);
		const hostPortChanged =
			!d.hostValid ||
			!d.portValid ||
			d.host !== d.savedHost ||
			(d.draftPort || '') !== d.savedPort;
		const draftInvalid = !d.hostValid || !d.portValid || d.badToken;
		const pendingVisible = hostPortChanged || d.auth !== d.savedAuth;
		const draftRow = pane.querySelector('[data-bind="netDraftRow"]');
		if (draftRow) draftRow.classList.toggle('is-hidden', !pendingVisible);
		if (pendingVisible) {
			const draftLabel = draftInvalid
				? 'Draft'
				: hostPortChanged
					? 'After save + restart'
					: 'After save';
			const draftUrl = !d.hostValid
				? 'host invalid'
				: !d.draftPort
					? 'port invalid'
					: `http://${formatNetworkHostForUrl(d.host)}:${d.draftPort}`;
			const applyHint = draftInvalid
				? 'fix the highlighted field to save'
				: hostPortChanged
					? 'token/MCP apply on save · host/port need restart'
					: 'applies on save';
			setNodeText(
				pane.querySelector('[data-bind="netDraftLabel"]'),
				draftLabel,
			);
			setNodeText(
				pane.querySelector('[data-bind="netDraftUrl"]'),
				draftUrl,
			);
			setNodeText(
				pane.querySelector('[data-bind="netDraftMeta"]'),
				`auth: ${d.auth} · ${applyHint}`,
			);
			announceEffective(
				`Running now ${savedUrl} auth ${d.savedAuth}. ${draftLabel}: ${draftUrl} auth ${d.auth}. ${applyHint}.`,
			);
		} else {
			setNodeText(pane.querySelector('[data-bind="netDraftLabel"]'), '');
			setNodeText(pane.querySelector('[data-bind="netDraftUrl"]'), '');
			setNodeText(pane.querySelector('[data-bind="netDraftMeta"]'), '');
			announceEffective(`Running now ${savedUrl} auth ${d.savedAuth}.`);
		}
		const hostEl = document.getElementById('cfg-serve-host');
		const hostErr = document.getElementById('cfg-serve-host-err');
		if (hostEl) {
			hostEl.classList.toggle('is-error', !d.hostValid);
			if (!d.hostValid) {
				hostEl.setAttribute('aria-invalid', 'true');
				hostEl.setAttribute('aria-errormessage', 'cfg-serve-host-err');
			} else {
				hostEl.removeAttribute('aria-invalid');
				hostEl.removeAttribute('aria-errormessage');
			}
		}
		if (hostErr)
			setFieldNote(
				hostErr,
				d.hostValid
					? ''
					: 'Host must be a host or IP only (no http://, path, or port).',
				!d.hostValid,
			);
		if (!d.hostValid) ensureNetworkFeedbackVisible(hostEl, hostErr);
		const endpointEl = document.getElementById('cfg-mcp-endpoint');
		const savedEndpoint = `http://${formatNetworkHostForUrl(d.savedHost)}:${d.savedPort}/api/mcp`;
		if (endpointEl) {
			setNodeText(endpointEl, savedEndpoint);
			endpointEl.classList.remove('is-error');
		}
		const endpointCopy = document.getElementById('cfg-mcp-endpoint-copy');
		if (endpointCopy) endpointCopy.disabled = false;
		const endpointPendingEl = document.getElementById(
			'cfg-mcp-endpoint-pending',
		);
		if (endpointPendingEl) {
			let pendingEndpointText = '';
			if (hostPortChanged) {
				const target = !d.hostValid
					? 'host invalid'
					: !d.draftPort
						? 'port invalid'
						: `http://${formatNetworkHostForUrl(d.host)}:${d.draftPort}/api/mcp`;
				pendingEndpointText = draftInvalid
					? `Draft endpoint: ${target}`
					: `After save + restart: ${target}`;
			} else if (!d.mcpOn) {
				pendingEndpointText =
					'MCP is off — the saved endpoint returns 404 until enabled.';
			}
			setNodeText(endpointPendingEl, pendingEndpointText);
			endpointPendingEl.classList.toggle(
				'is-hidden',
				!pendingEndpointText,
			);
		}
		const mcpCard = pane.querySelector('.config__network-mcp');
		mcpCard?.classList.toggle('is-draft-off', !d.mcpOn);
		const portEl = document.getElementById('cfg-serve-port');
		const portErr = document.getElementById('cfg-serve-port-err');
		if (portEl) {
			portEl.classList.toggle('is-error', !d.portValid);
			if (!d.portValid) {
				portEl.setAttribute('aria-invalid', 'true');
				portEl.setAttribute('aria-errormessage', 'cfg-serve-port-err');
			} else {
				portEl.removeAttribute('aria-invalid');
				portEl.removeAttribute('aria-errormessage');
			}
		}
		if (portErr)
			setFieldNote(
				portErr,
				d.portValid ? '' : 'Port must be 1–65535.',
				!d.portValid,
			);
		if (!d.portValid) ensureNetworkFeedbackVisible(portEl, portErr);
		const riskHost = d.hostValid ? d.host : d.savedHost;
		const nonLoop = !isLoopbackHost(riskHost);
		const lanWarn = document.getElementById('cfg-lan-warn');
		const willClear = d.clear && d.savedToken && !d.env.hasToken;
		const exposeNow = nonLoop && !d.hasToken;
		if (lanWarn) {
			let msg = '';
			if (exposeNow) {
				msg = willClear
					? riskHost === '0.0.0.0'
						? 'Saving will listen on all interfaces with no token — anyone who can reach this machine will be able to use grom. Set a token or GROM_TOKEN, or switch to 127.0.0.1.'
						: `Saving will listen on ${riskHost} with no token — anyone who can reach that address will be able to use grom. Set a token or GROM_TOKEN, or switch to 127.0.0.1.`
					: riskHost === '0.0.0.0'
						? 'Listening on all interfaces with no token — anyone who can reach this machine can use grom. Set a token or GROM_TOKEN, or switch to 127.0.0.1.'
						: `Listening on ${riskHost} with no token — anyone who can reach that address can use grom. Set a token or GROM_TOKEN, or switch to 127.0.0.1.`;
			}
			setFieldNote(lanWarn, msg, true);
			if (msg)
				ensureNetworkFeedbackVisible(document.activeElement, lanWarn);
		}
		const mcpLabel = pane.querySelector('[data-bind="mcpLabel"]');
		setNodeText(mcpLabel, d.mcpOn ? 'Enabled' : 'Disabled');
		const mcpWarn = document.getElementById('cfg-mcp-warn');
		if (mcpWarn) {
			let msg = '';
			if (d.mcpOn && nonLoop && !d.hasToken) {
				msg = willClear
					? riskHost === '0.0.0.0'
						? 'Saving will also expose MCP on all interfaces — set a token first.'
						: `Saving will also expose MCP on ${riskHost} — set a token first.`
					: riskHost === '0.0.0.0'
						? 'MCP would also be exposed on all interfaces — set a token first.'
						: `MCP would also be reachable on ${riskHost} — set a token first.`;
			}
			setFieldNote(mcpWarn, msg, true);
		}
		const testBtn = document.getElementById('cfg-mcp-test');
		if (testBtn) {
			const savedMcp = S.configData?.mcp?.enabled === true;
			const mcpPending = d.mcpOn !== savedMcp;
			const pending = mcpPending || hostPortChanged;
			const label = pending ? 'Test saved MCP' : 'Test MCP';
			setNodeText(testBtn, label);
			testBtn.title = pending
				? mcpPending && hostPortChanged
					? 'Tests the saved server setting — save changes first; host/port also need a restart.'
					: mcpPending
						? 'Tests the saved server setting — save changes first to test a new toggle.'
						: 'Tests the saved server — host/port changes need save and restart.'
				: '';
			const scope = document.getElementById('cfg-mcp-test-scope');
			if (scope) {
				let scopeText = '';
				if (mcpPending && hostPortChanged)
					scopeText =
						'Tests the saved setting — save changes first; host/port also need a restart.';
				else if (mcpPending)
					scopeText =
						'Tests the saved setting — save first to test a new toggle.';
				else if (hostPortChanged)
					scopeText =
						'Tests the saved server — host/port changes need save + restart.';
				scope.textContent = scopeText;
				scope.classList.toggle('is-hidden', !scopeText);
			}
		}
		pruneNetworkValidationErrors();
	};
	const networkDraftMatchesSaved = () => {
		const snap = S.configSnapshot || {};
		const saved = snap.serve || {};
		const hostEl = document.getElementById('cfg-serve-host');
		const portEl = document.getElementById('cfg-serve-port');
		const tokenEl = document.getElementById('cfg-serve-token');
		const clearEl = document.getElementById('cfg-serve-token-clear');
		const mcpEl = document.getElementById('cfg-mcp-enabled');
		if (!hostEl || !portEl || !tokenEl || !mcpEl) return true;
		const parsedHost = parseNetworkHost(hostEl.value);
		if (!parsedHost.ok) return false;
		if (parsedHost.host !== (saved.host || '127.0.0.1')) return false;
		const portRaw = portEl.value.trim();
		const portNum = Number(portRaw);
		if (
			portRaw === '' ||
			!Number.isInteger(portNum) ||
			portNum < 1 ||
			portNum > 65535
		)
			return false;
		if (String(portNum) !== String(saved.port ?? 4747)) return false;
		if (clearEl?.checked) return false;
		const typed = tokenEl.value.trim();
		if (typed && typed !== (saved.token || '')) return false;
		if (!!mcpEl.checked !== (snap.mcp?.enabled === true)) return false;
		return true;
	};
	const syncNetworkDirty = () => {
		if (S.configSection !== 'network') return;
		S.configDirty = !networkDraftMatchesSaved();
		updateConfigSaveBar();
	};
	const showBtn = document.getElementById('cfg-serve-token-show');
	const genBtn = document.getElementById('cfg-serve-token-generate');
	if (genBtn) {
		genBtn.addEventListener('click', async () => {
			const input = document.getElementById('cfg-serve-token');
			const clearCb = document.getElementById('cfg-serve-token-clear');
			if (clearCb) clearCb.checked = false;
			const bytes = new Uint8Array(32);
			crypto.getRandomValues(bytes);
			const hex = [...bytes]
				.map((b) => b.toString(16).padStart(2, '0'))
				.join('');
			if (input) input.value = hex;
			syncTokenState();
			syncNetworkDirty();
			let copied = false;
			try {
				if (navigator.clipboard?.writeText) {
					await navigator.clipboard.writeText(hex);
					copied = true;
				}
			} catch {}
			if (!copied) copied = fallbackCopyText(hex);
			if (document.getElementById('cfg-serve-token')?.value === hex) {
				if (copied) {
					pendingCopyToken = null;
					setFieldNote(
						tokenNote(),
						'Generated and copied — save changes to activate.',
						false,
					);
				} else {
					pendingCopyToken = hex;
					if (input) {
						input.type = 'text';
						input.focus();
						input.select?.();
					}
					if (showBtn) {
						showBtn.textContent = 'Hide';
						showBtn.setAttribute('aria-label', 'Hide token');
					}
					syncTokenState();
					setFieldNote(
						tokenNote(),
						'Generated — clipboard unavailable. Token is shown so you can copy it; it stays visible after save until copied.',
						true,
					);
				}
			}
		});
	}
	if (showBtn) {
		showBtn.addEventListener('click', () => {
			const input = document.getElementById('cfg-serve-token');
			if (!input || !input.value) return;
			const show = input.type === 'password';
			input.type = show ? 'text' : 'password';
			showBtn.textContent = show ? 'Hide' : 'Show';
			showBtn.setAttribute(
				'aria-label',
				show ? 'Hide token' : 'Show token',
			);
		});
	}
	document
		.getElementById('cfg-serve-token')
		?.addEventListener('input', () => {
			const input = document.getElementById('cfg-serve-token');
			const clearCb = document.getElementById('cfg-serve-token-clear');
			if (
				pendingCopyToken &&
				(input?.value.trim() || '') !== pendingCopyToken
			)
				pendingCopyToken = null;
			if (input?.value.trim() && clearCb?.checked)
				clearCb.checked = false;
			syncTokenState();
			syncNetworkDirty();
		});
	document
		.getElementById('cfg-serve-token-clear')
		?.addEventListener('change', () => {
			const clearCb = document.getElementById('cfg-serve-token-clear');
			pendingCopyToken = null;
			if (clearCb?.checked) {
				const input = document.getElementById('cfg-serve-token');
				if (input) {
					input.value = '';
					input.type = 'password';
				}
				if (showBtn) {
					showBtn.textContent = 'Show';
					showBtn.setAttribute('aria-label', 'Show token');
				}
			}
			syncTokenState();
			syncNetworkDirty();
		});
	document.getElementById('cfg-serve-host')?.addEventListener('input', () => {
		syncNetEffective();
		syncNetworkDirty();
	});
	document.getElementById('cfg-serve-port')?.addEventListener('input', () => {
		syncNetEffective();
		syncNetworkDirty();
	});
	for (const id of ['cfg-serve-host', 'cfg-serve-port', 'cfg-serve-token'])
		document
			.getElementById(id)
			?.addEventListener('change', syncNetworkDirty);
	for (const id of ['cfg-serve-host', 'cfg-serve-port', 'cfg-serve-token'])
		document.getElementById(id)?.addEventListener('focus', () => {
			setTimeout(() => {
				ensureNetworkFeedbackVisible(document.getElementById(id));
			}, 80);
		});
	document
		.getElementById('cfg-mcp-enabled')
		?.addEventListener('change', () => {
			const testNote = document.getElementById('cfg-mcp-test-note');
			if (testNote) {
				testNote.textContent = '';
				testNote.classList.remove('is-error', 'is-ok');
			}
			syncNetEffective();
			syncNetworkDirty();
		});
	const tokenCopyBtn = document.getElementById('cfg-serve-token-copy');
	armCopyFeedback(tokenCopyBtn);
	tokenCopyBtn?.addEventListener('click', async () => {
		const input = document.getElementById('cfg-serve-token');
		const val = input?.value || '';
		let ok = await copyWithFeedback(tokenCopyBtn, val);
		if (!ok) {
			ok = fallbackCopyText(val);
			if (ok) flashCopied(tokenCopyBtn);
		}
		if (ok && pendingCopyToken && val.trim() === pendingCopyToken) {
			const token = pendingCopyToken;
			pendingCopyToken = null;
			if ((S.configSnapshot?.serve?.token || '') === token) {
				if (input) {
					input.value = '';
					input.type = 'password';
				}
				if (showBtn) {
					showBtn.textContent = 'Show';
					showBtn.setAttribute('aria-label', 'Show token');
				}
				syncTokenState();
				syncNetworkDirty();
				setFieldNote(tokenNote(), 'Copied to clipboard.', false);
				return;
			}
			setFieldNote(
				tokenNote(),
				'Copied to clipboard — save changes to activate.',
				false,
			);
			return;
		}
		setFieldNote(
			tokenNote(),
			ok
				? 'Copied to clipboard'
				: 'Copy failed — select the field and copy manually',
			!ok,
		);
	});
	document
		.getElementById('cfg-serve-token-revert')
		?.addEventListener('click', () => {
			pendingCopyToken = null;
			const input = document.getElementById('cfg-serve-token');
			if (input) {
				input.value = '';
				input.type = 'password';
			}
			const clearCb = document.getElementById('cfg-serve-token-clear');
			if (clearCb) clearCb.checked = false;
			if (showBtn) {
				showBtn.textContent = 'Show';
				showBtn.setAttribute('aria-label', 'Show token');
			}
			syncTokenState();
			syncNetworkDirty();
			showToast('Token field reset to saved state');
		});
	document
		.getElementById('cfg-mcp-goto-host')
		?.addEventListener('click', () => {
			document.getElementById('cfg-serve-host')?.focus();
			document
				.getElementById('cfg-serve-host')
				?.scrollIntoView({ block: 'center' });
		});
	const endpointCopyBtn = document.getElementById('cfg-mcp-endpoint-copy');
	armCopyFeedback(endpointCopyBtn);
	const endpointStatus = document.getElementById('cfg-mcp-endpoint-status');
	const announceEndpointCopy = (msg) => {
		if (!endpointStatus) return;
		endpointStatus.textContent = '';
		setTimeout(() => {
			if (endpointStatus.isConnected) endpointStatus.textContent = msg;
		}, 30);
	};
	endpointCopyBtn?.addEventListener('click', async () => {
		const endpointEl = document.getElementById('cfg-mcp-endpoint');
		const text = endpointEl?.textContent?.trim() || '';
		if (!text) return;
		let ok = await copyWithFeedback(endpointCopyBtn, text);
		if (!ok) {
			ok = fallbackCopyText(text);
			if (ok) flashCopied(endpointCopyBtn);
		}
		announceEndpointCopy(ok ? 'Endpoint copied' : 'Copy failed');
		if (!ok) showToast('Copy failed — select the endpoint and copy it');
	});
	document
		.getElementById('cfg-mcp-test')
		?.addEventListener('click', async () => {
			const note = document.getElementById('cfg-mcp-test-note');
			const btn = document.getElementById('cfg-mcp-test');
			if (btn) btn.disabled = true;
			if (note) {
				note.classList.remove('is-error', 'is-ok');
				note.textContent = 'Pinging…';
			}
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), 8000);
			try {
				const r = await fetch('/api/mcp', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						jsonrpc: '2.0',
						id: 1,
						method: 'ping',
					}),
					signal: controller.signal,
				});
				const j = await r.json().catch(() => ({}));
				if (note) {
					if (r.ok) {
						note.textContent =
							'MCP reachable — server answered ping';
						note.classList.add('is-ok');
						note.classList.remove('is-error');
					} else if (
						r.status === 404 &&
						/disabled/i.test(String(j.error?.message || ''))
					) {
						note.textContent =
							'MCP is disabled in the saved config — save changes with MCP on, then test again.';
						note.classList.add('is-error');
						note.classList.remove('is-ok');
					} else {
						note.textContent = `MCP test failed: ${String(j.error?.message || j.error || r.status).slice(0, 160)}`;
						note.classList.add('is-error');
						note.classList.remove('is-ok');
					}
				}
			} catch (e) {
				if (note) {
					const timedOut = e?.name === 'AbortError';
					note.textContent = timedOut
						? 'MCP test timed out after 8s — check the server, then try again.'
						: `MCP test failed: ${String(e.message || e).slice(0, 160)}`;
					note.classList.add('is-error');
					note.classList.remove('is-ok');
				}
			} finally {
				clearTimeout(timer);
				if (btn) btn.disabled = false;
			}
		});
	const openRestartConfirm = () =>
		new Promise((resolve) => {
			const modal = document.getElementById('modal');
			const box = document.getElementById('modalBox');
			const saved = S.configData?.serve || {};
			const url = `http://${saved.host || '127.0.0.1'}:${saved.port ?? 4747}`;
			const dirty = !!S.configDirty;
			if (!modal || !box) {
				if (dirty) {
					window.alert(
						'Save or discard unsaved changes before restarting.',
					);
					resolve(false);
				} else resolve(window.confirm(`Restart grom on ${url}?`));
				return;
			}
			const prevFocus =
				document.activeElement instanceof HTMLElement
					? document.activeElement
					: null;
			box.innerHTML = `<div class="pr__bulk-modal config__dirty-modal config__restart-modal" role="dialog" aria-modal="true" aria-labelledby="rst-title" aria-describedby="rst-desc"><h3 class="config__modal-title" id="rst-title">Restart server?</h3><div class="meta" id="rst-desc">Restarts grom on <span class="mono">${esc(url)}</span> (same host and port). Running tasks may be interrupted.</div>${dirty ? '<div class="field-err" role="alert">Unsaved changes are pending — save or discard them before restarting.</div>' : ''}<div class="repo__modal-actions"><button class="btn" id="rst-cancel" type="button">Cancel</button><button class="btn danger" id="rst-confirm" type="button"${dirty ? ' disabled' : ''}>Restart server</button></div></div>`;
			modal.classList.add('open');
			let closed = false;
			const onKey = (e) => {
				if (e.key === 'Escape') {
					e.preventDefault();
					e.stopPropagation();
					done(false);
					return;
				}
				if (e.key !== 'Tab') return;
				const list = [
					...box.querySelectorAll('button:not([disabled])'),
				].filter((el) => el.offsetParent !== null);
				if (!list.length) return;
				const idx = list.indexOf(document.activeElement);
				if (e.shiftKey && idx <= 0) {
					e.preventDefault();
					list[list.length - 1].focus();
				} else if (!e.shiftKey && idx === list.length - 1) {
					e.preventDefault();
					list[0].focus();
				}
			};
			const onBackdrop = (e) => {
				if (e.target === modal) done(false);
			};
			const done = (value) => {
				if (closed) return;
				closed = true;
				modal.classList.remove('open');
				document.removeEventListener('keydown', onKey, true);
				modal.removeEventListener('click', onBackdrop);
				try {
					if (prevFocus && document.contains(prevFocus))
						prevFocus.focus({ preventScroll: true });
				} catch {}
				resolve(value);
			};
			document.addEventListener('keydown', onKey, true);
			modal.addEventListener('click', onBackdrop);
			box.querySelector('#rst-cancel').onclick = () => done(false);
			const confirmBtn = box.querySelector('#rst-confirm');
			if (confirmBtn)
				confirmBtn.onclick = () => {
					if (confirmBtn.disabled) return;
					done(true);
				};
			try {
				box.querySelector('#rst-cancel')?.focus({
					preventScroll: true,
				});
			} catch {}
		});
	const runRestart = async () => {
		const btn = document.getElementById('cfg-server-restart');
		const note = document.getElementById('cfg-server-restart-note');
		const shimmer = document.getElementById('cfg-server-restart-shimmer');
		if (!btn || btn.disabled) return;
		const setBusy = (label) => {
			btn.disabled = true;
			btn.innerHTML = `<span class="spinner spinner--sm" aria-hidden="true"></span> ${label}`;
			shimmer?.classList.remove('is-hidden');
		};
		const setIdle = () => {
			btn.disabled = false;
			btn.textContent = 'Restart server';
			shimmer?.classList.add('is-hidden');
		};
		const say = (text, isError) => {
			if (note) {
				note.textContent = text;
				note.classList.toggle('is-error', !!isError);
			}
		};
		setBusy('Restarting…');
		say('Restarting…');
		const port = S.configData?.serve?.port ?? 4747;
		try {
			const r = await fetch('/api/server/restart', {
				method: 'POST',
			});
			const j = await r.json().catch(() => ({}));
			if (!r.ok) {
				setIdle();
				say(
					r.status === 403
						? `Remote restarts are blocked — open grom at http://127.0.0.1:${port} on the server machine to restart.`
						: `Restart failed: ${String(j.error || r.status).slice(0, 120)}`,
					true,
				);
				return;
			}
			const t0 = Date.now();
			for (;;) {
				const elapsedSec = Math.floor((Date.now() - t0) / 1000);
				say(
					`Waiting for the server to come back…${elapsedSec > 5 ? ` (${elapsedSec}s)` : ''}`,
				);
				await new Promise((resolve) => setTimeout(resolve, 1000));
				try {
					const h = await fetch('/api/health', {
						cache: 'no-store',
					});
					if (h.ok) break;
				} catch {}
				if (Date.now() - t0 > 30000) {
					setIdle();
					say(
						'Server has not come back within 30s — check the server log.',
						true,
					);
					return;
				}
			}
			setIdle();
			say('Server is back.');
			showToast('Server restarted');
		} finally {
			btn.disabled = false;
		}
	};
	const restartBtn = document.getElementById('cfg-server-restart');
	const restartRemote = document.getElementById('cfg-server-restart-remote');
	const localRestart =
		typeof location === 'undefined' || isLoopbackHost(location.hostname);
	const restartPort = S.configData?.serve?.port ?? 4747;
	if (restartBtn && !localRestart) {
		restartBtn.disabled = true;
		restartBtn.title = `Open grom at http://127.0.0.1:${restartPort} on the server machine to restart`;
		if (restartRemote) {
			restartRemote.textContent = `Remote restarts are blocked — open grom at http://127.0.0.1:${restartPort} on the server machine to restart.`;
			restartRemote.classList.remove('is-hidden');
		}
	}
	restartBtn?.addEventListener('click', async () => {
		if (!localRestart || restartBtn.disabled) return;
		const ok = await openRestartConfirm();
		if (ok) await runRestart();
	});
	refreshNetworkExtras = () => {
		const saved = S.configData?.serve || {};
		const hostEl = document.getElementById('cfg-serve-host');
		const portEl = document.getElementById('cfg-serve-port');
		const input = document.getElementById('cfg-serve-token');
		const clearEl = document.getElementById('cfg-serve-token-clear');
		const showBtnEl = document.getElementById('cfg-serve-token-show');
		if (hostEl) hostEl.value = saved.host || '127.0.0.1';
		if (portEl) portEl.value = String(saved.port ?? 4747);
		if (pendingCopyToken && saved.token !== pendingCopyToken)
			pendingCopyToken = null;
		if (pendingCopyToken && saved.token === pendingCopyToken) {
			if (input) {
				input.value = pendingCopyToken;
				input.type = 'text';
				input.classList.remove('is-error');
				input.removeAttribute('aria-invalid');
				input.removeAttribute('aria-errormessage');
			}
			if (clearEl) clearEl.checked = false;
			if (showBtnEl) {
				showBtnEl.textContent = 'Hide';
				showBtnEl.setAttribute('aria-label', 'Hide token');
			}
			syncTokenState();
			setFieldNote(
				tokenNote(),
				'Saved — clipboard unavailable. Copy the token now; Reset field hides it.',
				true,
			);
			return;
		}
		if (input) {
			input.value = '';
			input.type = 'password';
			input.classList.remove('is-error');
			input.removeAttribute('aria-invalid');
			input.removeAttribute('aria-errormessage');
			input.placeholder = saved.token
				? 'Saved — type new'
				: 'No auth — add token';
			input.title = saved.token
				? 'Saved — enter a new token to replace it'
				: 'Empty = no auth — prefer GROM_TOKEN env';
		}
		if (clearEl) clearEl.checked = false;
		if (showBtnEl) {
			showBtnEl.textContent = 'Show';
			showBtnEl.setAttribute('aria-label', 'Show token');
		}
		syncTokenState();
	};
	syncTokenState();
	syncNetworkDirty();
	// deploy environment picker (grom-85): one field set, many targets
	const envPick = pane.querySelector('[data-f="deployEnvPick"]');
	if (envPick && S.configRepo) {
		const uiFor = () =>
			deployEnvUiFor(
				S.configRepo,
				(S.configData.repos || {})[S.configRepo] || {},
				S.configData.defaults || {},
			);
		envPick.addEventListener('change', () => {
			const ui = uiFor();
			ui.vals[ui.sel] = deployEnvReadFields(pane);
			ui.sel = envPick.value;
			ui.error = '';
			deployEnvWriteFields(pane, ui.vals[ui.sel] || { type: 'none' });
			deployEnvRefresh(pane, ui);
		});
		const depSel = pane.querySelector('[data-f="deploy.type"]');
		depSel?.addEventListener('change', () => {
			const ui = uiFor();
			ui.vals[ui.sel] = deployEnvReadFields(pane);
			syncDeployTypeVisibility(pane, ui);
		});
		pane.querySelector('[data-deploy-review]')?.addEventListener(
			'click',
			() => {
				const btn = pane.querySelector('[data-deploy-review]');
				const name = btn?.dataset.deployReview;
				if (!name) return;
				envPick.value = name;
				envPick.dispatchEvent(new Event('change'));
				envPick.focus();
			},
		);
		pane.querySelector('[data-deploy-fields]')?.addEventListener(
			'input',
			() => {
				deployProbeMode(pane);
				uiFor().dirty.add(uiFor().sel);
				markConfigDirty();
			},
		);
		pane.querySelector('[data-deployenv-add]')?.addEventListener(
			'click',
			() => {
				const ui = uiFor();
				ui.showAdd = true;
				ui.showRename = false;
				ui.error = '';
				deployEnvRefresh(pane, ui);
				pane.querySelector('#cfg-deployenv-name')?.focus();
			},
		);
		pane.querySelector('[data-deployenv-cancel]')?.addEventListener(
			'click',
			() => {
				const ui = uiFor();
				ui.showAdd = false;
				ui.error = '';
				deployEnvRefresh(pane, ui);
				envPick.focus();
			},
		);
		const createEnv = () => {
			const ui = uiFor();
			const input = pane.querySelector('#cfg-deployenv-name');
			const name = (input?.value || '').trim();
			if (!DEPLOY_ENV_RE.test(name)) {
				ui.error = `"${name || '(blank)'}" won't work — use letters, numbers, - or _ (up to 32 characters).`;
				deployEnvRefresh(pane, ui);
				pane.querySelector('#cfg-deployenv-name')?.focus();
				return;
			}
			if (name === 'default' || ui.envs.includes(name)) {
				ui.error = `"${name}" already exists — pick another name.`;
				deployEnvRefresh(pane, ui);
				pane.querySelector('#cfg-deployenv-name')?.focus();
				return;
			}
			if (ui.envs.length >= 10) {
				ui.error = 'Ten environments is the cap — delete one first.';
				deployEnvRefresh(pane, ui);
				pane.querySelector('#cfg-deployenv-name')?.focus();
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
		pane.querySelector('[data-deployenv-create]')?.addEventListener(
			'click',
			createEnv,
		);
		pane.querySelector('#cfg-deployenv-name')?.addEventListener(
			'keydown',
			(e) => {
				if (e.key === 'Enter') {
					e.preventDefault();
					createEnv();
				}
			},
		);
		pane.querySelector('[data-deployenv-rename]')?.addEventListener(
			'click',
			() => {
				const ui = uiFor();
				ui.showRename = true;
				ui.showAdd = false;
				ui.error = '';
				deployEnvRefresh(pane, ui);
				const input = pane.querySelector('#cfg-deployenv-rename');
				if (input) {
					input.value = ui.sel === 'default' ? '' : ui.sel;
					input.placeholder =
						ui.sel === 'default' ? 'production' : ui.sel;
					input.focus();
					input.select();
				}
			},
		);
		pane.querySelector('[data-deployenv-renamecancel]')?.addEventListener(
			'click',
			() => {
				const ui = uiFor();
				ui.showRename = false;
				ui.error = '';
				deployEnvRefresh(pane, ui);
				envPick.focus();
			},
		);
		const renameEnv = () => {
			const ui = uiFor();
			const name = (
				pane.querySelector('#cfg-deployenv-rename')?.value || ''
			).trim();
			if (name === ui.sel) {
				ui.showRename = false;
				ui.error = '';
				deployEnvRefresh(pane, ui);
				return;
			}
			if (!DEPLOY_ENV_RE.test(name)) {
				ui.error = `"${name || '(blank)'}" won't work — use letters, numbers, - or _ (up to 32 characters).`;
				deployEnvRefresh(pane, ui);
				pane.querySelector('#cfg-deployenv-rename')?.focus();
				return;
			}
			if (
				name === 'default' ||
				ui.envs.includes(name) ||
				(ui.origByEnv[name] && !ui.deleted.has(name))
			) {
				ui.error = `"${name}" already exists — pick another name.`;
				deployEnvRefresh(pane, ui);
				pane.querySelector('#cfg-deployenv-rename')?.focus();
				return;
			}
			if (ui.sel === 'default') {
				ui.vals.default = deployEnvReadFields(pane);
				ui.envs.push(name);
				ui.vals[name] = { ...ui.vals.default };
				ui.dirty.add(name);
				ui.vals.default = {
					type: 'none',
					host: '',
					dir: '',
					post: '',
					cmd: '',
					statusProbe: '',
					statusProbeGit: false,
				};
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
		pane.querySelector('[data-deployenv-renameapply]')?.addEventListener(
			'click',
			renameEnv,
		);
		pane.querySelector('#cfg-deployenv-rename')?.addEventListener(
			'keydown',
			(e) => {
				if (e.key === 'Enter') {
					e.preventDefault();
					renameEnv();
				}
			},
		);
		pane.querySelector('[data-deployenv-delete]')?.addEventListener(
			'click',
			() => {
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
				envPick.focus({ preventScroll: true });
				showToast(`Removed ${gone} — save to apply`);
			},
		);
	}
	const repoWrap = pane.querySelector('[data-bind="repoWrap"]');
	if (repoWrap) {
		initInheritFields(repoWrap);
		syncRepoValidation(repoWrap);
		ensureRepoDetailBaseline(repoWrap, repoWrap.dataset.repo);
		pane.addEventListener('click', (e) => {
			const toggle = e.target.closest?.('[data-scan-cat-toggle]');
			if (toggle) {
				const row = toggle.closest('tr[data-scan-cat-row]');
				if (!row) return;
				const expanded = row.classList.toggle('is-expanded');
				toggle.setAttribute('aria-expanded', String(expanded));
				toggle.textContent = expanded
					? 'Hide settings'
					: 'Show settings';
				const title =
					row
						.querySelector('.config__category-title')
						?.textContent?.trim() || 'category';
				toggle.setAttribute(
					'aria-label',
					`${expanded ? 'Hide' : 'Show'} ${title} settings`,
				);
				return;
			}
			const reset = e.target.closest?.('[data-reset-inherit]');
			if (!reset) return;
			const el = document.getElementById(
				reset.dataset.resetInherit || '',
			);
			if (!el) return;
			el.value = '';
			syncInheritField(el);
			el.dispatchEvent(
				new Event(el.tagName === 'SELECT' ? 'change' : 'input', {
					bubbles: true,
				}),
			);
			if (el.tagName !== 'SELECT')
				el.dispatchEvent(new Event('change', { bubbles: true }));
			syncInheritField(el);
			el.focus({ preventScroll: true });
		});
		const syncRepoLive = (e) => {
			const t = e.target;
			if (t?.matches?.('[data-inherit-label]')) syncInheritField(t);
			syncRepoValidation(repoWrap);
			const row = t?.closest?.('tr[data-scan-cat-row]');
			const catRow =
				row ||
				t?.closest?.('tr.config__per-repo-sub')?.previousElementSibling;
			if (catRow?.matches?.('tr[data-scan-cat-row]'))
				syncRepoScanRowSummary(catRow);
			reconcileClientValidationErrors();
			syncRepoDetailDirty();
		};
		pane.addEventListener('input', syncRepoLive);
		pane.addEventListener('change', syncRepoLive);
	}
	const bugsSel = pane.querySelector('[data-f="bugs"]');
	const scmSel = pane.querySelector('[data-f="scm"]');
	[bugsSel, scmSel].forEach((sel) => {
		if (sel)
			sel.addEventListener('change', () =>
				sel.classList.toggle('input--inherit', !sel.value),
			);
	});
	const mergeBlockSel = pane.querySelector('[data-f="mergeBlock"]');
	mergeBlockSel?.addEventListener('change', () =>
		syncRepoMergeBlockHint(pane),
	);
	const repoChaperoneSel = pane.querySelector('[data-f="chaperoneEnabled"]');
	repoChaperoneSel?.addEventListener('change', () =>
		syncRepoChaperoneDeps(pane),
	);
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
	pane.addEventListener('input', () => reconcileClientValidationErrors());
	pane.addEventListener('change', () => reconcileClientValidationErrors());
	pane.addEventListener('click', (e) => {
		const jump = e.target.closest?.('[data-validation-target]');
		if (!jump) return;
		const target = document.getElementById(
			jump.dataset.validationTarget || '',
		);
		if (target) focusValidationTarget(target);
	});
	scheduleDockUpdate();
}

function wireScanRows(pane) {
	const summary = pane.querySelector('#cfg-scan-summary');
	const scheds = [
		...pane.querySelectorAll('[data-scan-cat-schedule]:not([data-f])'),
	];
	if (!scheds.length) return;
	const maxPerDay = () => {
		const raw = String(
			pane.querySelector('#cfg-scan-maxPRsPerDay')?.value ?? '',
		).trim();
		if (!/^\d+$/.test(raw)) return null;
		const v = Number(raw);
		return v >= 1 ? v : null;
	};
	const syncAdvancedMarker = () => {
		const advDetails = pane.querySelector('#cfg-scan-advanced');
		const badge = pane.querySelector('#cfg-scan-advanced-err');
		if (!badge) return;
		const invalidAdv = SCAN_NUMERIC_FIELDS.filter((spec) => {
			if (
				spec.id !== 'cfg-scan-maxPRsPerDay' &&
				spec.id !== 'cfg-scan-maxPRsPerTick'
			)
				return false;
			const el = pane.querySelector(`#${spec.id}`);
			return el && !!scanNumericError(el, spec);
		});
		const show = invalidAdv.length > 0 && advDetails && !advDetails.open;
		if (show)
			badge.textContent = `· ${invalidAdv.map((s) => s.label).join(' & ')} invalid`;
		badge.classList.toggle('is-hidden', !show);
	};
	const syncScanSaveCue = (invalidSpecs) => {
		const barStatus = document.getElementById('config-save-status');
		if (!barStatus) return;
		if (invalidSpecs.length) {
			const labels = invalidSpecs.map((s) => s.label).join(', ');
			barStatus.innerHTML = `<b>Validation failed.</b> Fix ${labels} to save.`;
			barStatus.title = barStatus.textContent.trim();
			barStatus.classList.add('is-error');
			barStatus.dataset.scanInvalidCue = '1';
		} else if (barStatus.dataset.scanInvalidCue === '1') {
			barStatus.textContent = '';
			barStatus.title = '';
			barStatus.classList.remove('is-error');
			delete barStatus.dataset.scanInvalidCue;
		}
	};
	const scanOverrideCount = () => {
		const repos = S.configData?.repos;
		if (!repos || typeof repos !== 'object') return 0;
		return Object.values(repos).filter((repo) => repoHasScanOverrides(repo))
			.length;
	};
	const syncNumericErrors = () => {
		for (const spec of SCAN_NUMERIC_FIELDS) {
			const el = pane.querySelector(`#${spec.id}`);
			if (!el) continue;
			const errEl = pane.querySelector(`#${spec.id}-err`);
			const bad = !!scanNumericError(el, spec);
			el.classList.toggle('is-error', bad);
			if (bad) {
				el.setAttribute('aria-invalid', 'true');
				if (errEl?.id) el.setAttribute('aria-errormessage', errEl.id);
				if (errEl) {
					errEl.textContent = `${spec.label} ${scanNumericReason(spec)}`;
					errEl.classList.remove('is-hidden');
					errEl.dataset.validationInline = '1';
				}
			} else {
				el.removeAttribute('aria-invalid');
				el.removeAttribute('aria-errormessage');
				if (errEl) {
					errEl.textContent = '';
					errEl.classList.add('is-hidden');
					delete errEl.dataset.validationInline;
				}
			}
		}
		const invalidSpecs = SCAN_NUMERIC_FIELDS.filter((spec) => {
			const el = pane.querySelector(`#${spec.id}`);
			return el && !!scanNumericError(el, spec);
		});
		syncAdvancedMarker();
		syncScanSaveCue(invalidSpecs);
	};
	const update = () => {
		const enabledEl = pane.querySelector('#cfg-scan-enabled');
		const enabledLabel = pane.querySelector(
			'[data-bind="scanEnabledLabel"]',
		);
		if (enabledEl && enabledLabel) {
			enabledLabel.textContent = enabledEl.checked
				? 'Enabled'
				: 'Disabled';
			enabledLabel.classList.toggle('is-off', !enabledEl.checked);
		}
		for (const sel of scheds) {
			const row = sel.closest('tr');
			const off = sel.value === 'off';
			if (row) row.classList.toggle('is-off', off);
			const k = sel.dataset.scanCatSchedule;
			const act = pane.querySelector(
				`[data-scan-cat-action="${k}"]:not([data-f])`,
			);
			if (act) {
				act.classList.toggle('is-caution', act.value === 'pr');
				const help = off
					? `${SCAN_SELECT_HELP.action} Ignored while this category is off.`
					: SCAN_SELECT_HELP.action;
				act.setAttribute('aria-description', help);
				act.title = help;
			}
		}
		if (summary) {
			const masterOff = enabledEl && !enabledEl.checked;
			const noRepos =
				Array.isArray(S.overview?.repos) &&
				S.overview.repos.length === 0;
			if (masterOff) {
				summary.textContent =
					'Scanning disabled globally — nothing will run. Settings below apply when enabled.';
			} else if (noRepos) {
				summary.innerHTML =
					'Scanning enabled — no repos tracked yet. <a class="config__text-link" href="/config/discovery" data-config-discovery-link>Add or discover a repo</a> first; the policy below still applies.';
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
				const capText = cap && pr > 0 ? ` · ≤${cap} PRs/day` : '';
				const prText = pr
					? ` · ${pr} categor${pr === 1 ? 'y' : 'ies'} open PRs directly`
					: '';
				const sweeps = `${nightly} categor${nightly === 1 ? 'y' : 'ies'} on full-sweep schedule (one chunk per interval)`;
				const changed = `${push} categor${push === 1 ? 'y' : 'ies'} on changed files`;
				const overrideCount = scanOverrideCount();
				const overrideText = overrideCount
					? `${overrideCount} repo override${overrideCount === 1 ? '' : 's'} may change this`
					: 'per-repo overrides may change this';
				const overrideLink = `<a class="config__text-link" href="/config/repos?scan=overrides" data-config-repos-link>${overrideText}</a>`;
				summary.innerHTML = scheds.every((s) => s.value === 'off')
					? 'All categories off — nothing will run'
					: `${changed} · ${sweeps}${capText}${prText}${defectsOff ? ' · billed defects off' : ''} · ${overrideLink}`;
			}
		}
	};
	summary?.addEventListener('click', (e) => {
		if (e.target?.closest?.('a[data-config-repos-link]')) {
			e.preventDefault();
			configNavigate('repos', null, null, {
				push: true,
				focusHeading: true,
				scanScope: 'overrides',
			});
			return;
		}
		if (e.target?.closest?.('a[data-config-discovery-link]')) {
			e.preventDefault();
			configNavigate('discovery', null, null, {
				push: true,
				focusHeading: true,
			});
		}
	});
	scheds.forEach((s) => s.addEventListener('change', update));
	pane.querySelector('#cfg-scan-enabled')?.addEventListener('change', update);
	const keepEl = pane.querySelector('#cfg-scan-keepPromoted');
	const keepNote = pane.querySelector('#cfg-scan-keepPromoted-note');
	const syncKeepNote = () => {
		if (!keepNote) return;
		keepNote.textContent = keepEl?.checked
			? 'Promoted findings stay in the queue alongside their promoted issue.'
			: 'Promoted findings drop out once their promoted issue shows in the queue.';
	};
	keepEl?.addEventListener('change', syncKeepNote);
	syncKeepNote();
	pane.querySelector('#cfg-scan-advanced')?.addEventListener(
		'toggle',
		syncAdvancedMarker,
	);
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
	for (const spec of SCAN_NUMERIC_FIELDS) {
		const el = pane.querySelector(`#${spec.id}`);
		if (!el) continue;
		const onNumeric = () => {
			syncNumericErrors();
			update();
			setTimeout(syncNumericErrors, 0);
		};
		el.addEventListener('input', onNumeric);
		el.addEventListener('change', onNumeric);
	}
	pane.querySelector('#cfg-scan-goto-automation')?.addEventListener(
		'click',
		(e) => {
			e.preventDefault();
			configNavigate('automation', null, 'scan', {
				push: true,
				focusHeading: true,
			});
		},
	);
	syncNumericErrors();
	update();
}

function wireNotifyExtras(pane) {
	if (!pane.querySelector('#cfg-notify-repo-pick')) {
		refreshNotifyExtras = null;
		return;
	}
	ensureNotifyPointerTracking();
	const validateAfterPointer = () => {
		if (notifyPointerDown) {
			notifyPointerValidate = true;
			return;
		}
		showNotifyValidation();
	};
	const notifyTargetValidates = (target) => {
		if (!target) return false;
		if (NOTIFY_VALIDATED_IDS.has(target.id)) return true;
		if (
			target.closest?.('#cfg-notify-headers') &&
			target.tagName === 'INPUT'
		) {
			if (notifyErrorShown()) return true;
			const row = target.closest('.config__header-row');
			const inputs = row?.querySelectorAll('input');
			const key = inputs?.[0]?.value.trim() || '';
			const val = inputs?.[1]?.value.trim() || '';
			return !!(key || val);
		}
		return false;
	};
	const fields = pane.querySelector('#cfg-notify-fields');
	if (fields && !fields.dataset.wired) {
		fields.dataset.wired = '1';
		fields.addEventListener('input', (e) => {
			if (e.target.closest?.('#cfg-notify-headers-show')) return;
			stashNotifyBranch();
			clearNotifyTestNote();
			if (notifyErrorShown()) showNotifyValidation();
			syncNotifyDirty();
		});
		fields.addEventListener('change', (e) => {
			if (e.target.closest?.('#cfg-notify-headers-show')) {
				notifyShowSecrets = !!e.target.checked;
				pane.querySelectorAll(
					'#cfg-notify-headers .config__header-row input:nth-child(2)',
				).forEach((el) => {
					el.type = notifyShowSecrets ? 'text' : 'password';
				});
				return;
			}
			stashNotifyBranch();
			clearNotifyTestNote();
			if (notifyErrorShown() || notifyTargetValidates(e.target))
				validateAfterPointer();
			syncNotifyDirty();
		});
		fields.addEventListener('focusout', (e) => {
			const t = e.target;
			if (!notifyTargetValidates(t)) return;
			stashNotifyBranch();
			validateAfterPointer();
		});
		fields.addEventListener('click', (e) => {
			if (e.target.closest?.('#cfg-notify-headers-add')) {
				e.preventDefault();
				const box = pane.querySelector('#cfg-notify-headers');
				if (!box) return;
				const count =
					box.querySelectorAll('.config__header-row').length + 1;
				const wrap = document.createElement('div');
				wrap.innerHTML = notifyHeaderRowHtml('', '', count);
				const newRow = wrap.firstElementChild;
				if (!newRow) return;
				box.appendChild(newRow);
				clearNotifyTestNote();
				stashNotifyBranch();
				syncNotifyDirty();
				newRow.querySelector('input')?.focus({ preventScroll: true });
				return;
			}
			const remove = e.target.closest?.('.config__header-remove');
			if (remove) {
				e.preventDefault();
				const row = remove.closest('.config__header-row');
				const box = row?.parentElement;
				const before = box
					? [...box.querySelectorAll('.config__header-row')]
					: [];
				const at = row ? before.indexOf(row) : -1;
				row?.remove();
				box?.querySelectorAll('.config__header-row').forEach((r, i) => {
					const idx = i + 1;
					r.querySelector('.config__header-remove')?.setAttribute(
						'aria-label',
						`Remove header ${idx}`,
					);
					const inputs = r.querySelectorAll('input');
					inputs[0]?.setAttribute('aria-label', `Header ${idx} name`);
					inputs[1]?.setAttribute(
						'aria-label',
						`Header ${idx} value or environment variable`,
					);
				});
				if (at >= 0) {
					const left = box
						? [...box.querySelectorAll('.config__header-row')]
						: [];
					const next = left[Math.min(at, left.length - 1)];
					if (next)
						next.querySelector('input')?.focus({
							preventScroll: true,
						});
					else
						pane.querySelector('#cfg-notify-headers-add')?.focus({
							preventScroll: true,
						});
				}
				clearNotifyTestNote();
				stashNotifyBranch();
				if (notifyErrorShown()) showNotifyValidation();
				syncNotifyDirty();
			}
		});
	}
	const testBtn = pane.querySelector('#cfg-notify-test');
	if (testBtn && !testBtn.dataset.wired) {
		testBtn.dataset.wired = '1';
		testBtn.addEventListener('click', async () => {
			const note = pane.querySelector('#cfg-notify-test-note');
			const draft = readNotifyDraft();
			paintNotifyError(draft.error);
			if (draft.error) {
				clearNotifyTestNote();
				focusNotifyField(draft.error);
				return;
			}
			const idleLabel = testBtn.textContent;
			testBtn.dataset.busy = '1';
			testBtn.disabled = true;
			testBtn.textContent = 'Sending…';
			const seq = ++notifyTestSeq;
			if (note) {
				note.textContent = 'Sending test…';
				note.classList.remove('is-ok', 'is-error');
			}
			try {
				const r = await fetch('/api/notify/test', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ notifier: draft.value }),
				});
				const j = await r.json().catch(() => ({}));
				if (note && seq === notifyTestSeq) {
					const via = notifyViaLabel(j.via);
					const detail = clipNotifyDetail(j.detail || '');
					note.textContent = j.ok
						? `Test ok via ${via}${detail ? ` — ${detail}` : ''}`
						: `Test failed (${via}): ${detail || r.status}`;
					note.classList.toggle('is-error', !j.ok);
					note.classList.toggle('is-ok', !!j.ok);
				}
			} catch (e) {
				if (note && seq === notifyTestSeq) {
					note.textContent = `Test failed: ${(e.message || String(e)).slice(0, 120)}`;
					note.classList.add('is-error');
				}
			} finally {
				if (testBtn.isConnected) {
					delete testBtn.dataset.busy;
					testBtn.disabled =
						document.getElementById('cfg-notify-type')?.value ===
						'off';
					testBtn.textContent = idleLabel;
				}
			}
		});
	}
	const pick = pane.querySelector('#cfg-notify-repo-pick');
	const mode = pane.querySelector('#cfg-notify-repo-mode');
	const preview = pane.querySelector('#cfg-notify-repo-preview');
	const summary = pane.querySelector('#cfg-notify-repo-summary');
	const stagedNote = pane.querySelector('#cfg-notify-repo-staged');
	const rawLink = pane.querySelector('#cfg-notify-custom-raw-link');
	const applyBtn = pane.querySelector('#cfg-notify-repo-apply');
	const repos = Object.keys(S.configData.repos || {}).sort();
	pick.innerHTML = repos.length
		? repos
				.map((r) => {
					const v = S.configData.repos?.[r]?.notify;
					const suffix =
						v !== undefined
							? ` — ${notifyValueLabel(v)} override`
							: '';
					return `<option value="${esc(r)}">${esc(r + suffix)}</option>`;
				})
				.join('')
		: '<option value="">No repos configured</option>';
	if (lastNotifyRepo && repos.includes(lastNotifyRepo))
		pick.value = lastNotifyRepo;
	const repoHasOverride = (repo) =>
		!!S.configData.repos?.[repo] &&
		Object.prototype.hasOwnProperty.call(
			S.configData.repos[repo],
			'notify',
		);
	const workingNotify = (repo) =>
		repo && repoHasOverride(repo)
			? S.configData.repos[repo].notify
			: undefined;
	const baselineNotify = (repo) =>
		notifyBaseline?.repos &&
		Object.prototype.hasOwnProperty.call(notifyBaseline.repos, repo)
			? notifyBaseline.repos[repo]
			: undefined;
	const repoStagedDiff = (repo) => {
		if (!notifyBaseline) return false;
		const base = baselineNotify(repo);
		const cur = workingNotify(repo);
		if (base === undefined && cur === undefined) return false;
		if (base === undefined || cur === undefined) return true;
		return !notifySame(cur, base);
	};
	const classifyMode = (working) => {
		if (working === undefined) return 'inherit';
		if (working === 'off' || working === null) return 'off';
		return 'custom';
	};
	const syncExtras = () => {
		if (!document.body.contains(pick)) return;
		repos.forEach((r, i) => {
			const opt = pick.options[i];
			if (!opt) return;
			const label = `${r}${
				repoHasOverride(r)
					? ` — ${notifyValueLabel(S.configData.repos[r].notify)} override${repoStagedDiff(r) ? ' (staged)' : ''}`
					: ''
			}`;
			if (opt.textContent !== label) opt.textContent = label;
		});
		let overrides = 0;
		let stagedCount = 0;
		for (const r of repos) {
			if (repoHasOverride(r)) overrides++;
			if (repoStagedDiff(r)) stagedCount++;
		}
		if (summary) {
			const inheritCount = repos.length - overrides;
			summary.textContent = repos.length
				? `${inheritCount} repo${inheritCount === 1 ? '' : 's'} inherit${inheritCount === 1 ? 's' : ''} · ${overrides} override${overrides === 1 ? '' : 's'}${stagedCount ? ` · ${stagedCount} staged` : ''}`
				: 'No repos configured.';
		}
		const repo = pick.value;
		if (!repo || repos.length === 0) {
			if (mode) mode.disabled = true;
			if (applyBtn) {
				applyBtn.disabled = true;
				applyBtn.textContent = 'Stage override';
			}
			if (preview) preview.textContent = 'No repos configured.';
			if (stagedNote) {
				stagedNote.classList.add('is-hidden');
				stagedNote.textContent = '';
			}
			rawLink?.classList.add('is-hidden');
			return;
		}
		if (mode) mode.disabled = false;
		const draft = readNotifyDraft();
		const globalLabel =
			draft.type === 'custom' && draft.error
				? 'custom'
				: notifyValueLabel(draft.value);
		const globalInvalid = !!draft.error;
		const globalUnsaved = notifyBaseline
			? !notifyEqual(draft.value, notifyBaseline.global)
			: false;
		const working = workingNotify(repo);
		if (mode) {
			const customOpt = mode.querySelector('option[value="custom"]');
			if (
				classifyMode(working) !== 'custom' &&
				mode.value !== 'custom' &&
				customOpt
			)
				customOpt.remove();
		}
		const selectedMode = mode?.value || notifyModeForValue(working);
		if (rawLink)
			rawLink.classList.toggle('is-hidden', working === undefined);
		let sameAsWorking;
		let display;
		const notes = [];
		if (selectedMode === 'custom') {
			sameAsWorking = true;
			const target = notifyTargetLabel(working);
			display = `${notifyValueLabel(working)}${target ? ` → ${target}` : ''}`;
			notes.push('override');
		} else {
			sameAsWorking =
				selectedMode === 'inherit'
					? working === undefined
					: selectedMode === 'off'
						? working === 'off' || working === null
						: working !== undefined &&
							notifySame(working, draft.value);
			display = selectedMode === 'off' ? 'off' : globalLabel;
			if (selectedMode === 'inherit') notes.push('inherits global');
			else if (selectedMode === 'off') notes.push('override');
			else notes.push('copy of global');
			if (selectedMode !== 'off' && globalInvalid)
				notes.push('invalid global');
			else if (selectedMode !== 'off' && globalUnsaved)
				notes.push(`unsaved: ${globalLabel}`);
			if (!sameAsWorking) notes.push('not staged yet');
		}
		const applyLabel =
			selectedMode === 'inherit' && working !== undefined
				? 'Remove override'
				: 'Stage override';
		if (applyBtn) {
			applyBtn.disabled = sameAsWorking;
			if (applyBtn.textContent !== applyLabel)
				applyBtn.textContent = applyLabel;
		}
		if (preview) {
			preview.innerHTML = `${esc(repo)} → ${esc(display)}${
				notes.length
					? ` <span class="config__notify-note">(${esc(notes.join(' · '))})</span>`
					: ''
			}`;
		}
		const repoStaged = repoStagedDiff(repo);
		if (stagedNote) {
			stagedNote.classList.toggle('is-hidden', !repoStaged);
			if (!repoStaged) stagedNote.textContent = '';
			else {
				const actionLabel =
					selectedMode === 'inherit'
						? 'inherit global'
						: selectedMode === 'off'
							? 'off for this repo'
							: 'copy global settings';
				stagedNote.textContent = sameAsWorking
					? `Staged — Save changes to ${working === undefined ? 'remove' : 'write'} repos["${repo}"].notify.`
					: `Staged — Save changes to ${working === undefined ? 'remove' : 'write'} repos["${repo}"].notify; press Stage override to switch to ${actionLabel}.`;
			}
		}
	};
	refreshNotifyExtras = syncExtras;
	const setCustomOption = (show) => {
		if (!mode) return;
		let opt = mode.querySelector('option[value="custom"]');
		if (show) {
			if (!opt) {
				opt = document.createElement('option');
				opt.value = 'custom';
				opt.textContent = 'custom override';
				mode.insertBefore(
					opt,
					mode.querySelector('option[value="mirror"]'),
				);
			}
		} else if (opt) opt.remove();
	};
	const syncModeForPick = () => {
		const repo = pick.value;
		if (!mode) return;
		const working = repo ? workingNotify(repo) : undefined;
		const m = repo ? classifyMode(working) : 'inherit';
		setCustomOption(m === 'custom');
		mode.value = m;
	};
	pick.addEventListener('change', () => {
		lastNotifyRepo = pick.value || null;
		syncModeForPick();
		syncExtras();
		annotateFieldKeys();
	});
	rawLink?.addEventListener('click', (e) => {
		e.preventDefault();
		const repo = pick.value;
		if (!repo) return;
		lastNotifyRepo = repo;
		configNavigate('raw', null, null, {
			push: true,
			rawFocusRepo: repo,
		});
	});
	mode?.addEventListener('change', () => syncExtras());
	applyBtn?.addEventListener('click', () => {
		const repo = pick.value;
		if (!repo) {
			showToast('No repo selected');
			return;
		}
		const m = mode?.value || 'inherit';
		if (m === 'custom') return;
		let next;
		if (m === 'inherit') next = undefined;
		else if (m === 'off') next = 'off';
		else {
			const draft = readNotifyDraft();
			paintNotifyError(draft.error);
			if (draft.error) {
				focusNotifyField(draft.error);
				return;
			}
			next =
				draft.value === null
					? 'off'
					: draft.value == null
						? 'auto'
						: JSON.parse(JSON.stringify(draft.value));
		}
		const cur = workingNotify(repo);
		const unchanged =
			m === 'inherit'
				? cur === undefined
				: m === 'off'
					? cur === 'off' || cur === null
					: cur !== undefined && notifySame(cur, next);
		if (unchanged) {
			syncExtras();
			return;
		}
		S.configData.repos = S.configData.repos || {};
		const repoEntry = { ...(S.configData.repos[repo] || {}) };
		if (m === 'inherit') delete repoEntry.notify;
		else repoEntry.notify = next;
		if (Object.keys(repoEntry).length === 0)
			delete S.configData.repos[repo];
		else S.configData.repos[repo] = repoEntry;
		clearNotifyTestNote();
		syncNotifyDirty();
		annotateFieldKeys();
		const focusTarget =
			stagedNote && !stagedNote.classList.contains('is-hidden')
				? stagedNote
				: preview;
		focusTarget?.focus({ preventScroll: true });
	});
	if (!notifyBaseline) captureNotifyBaseline();
	syncModeForPick();
	syncExtras();
	annotateFieldKeys();
}

function wireDiscoveryValidation(pane) {
	const rootsEl = pane.querySelector('#cfg-scanRoots');
	const rootsNote = pane.querySelector('#cfg-roots-note');
	const hostsEl = pane.querySelector('#cfg-hosts');
	const hostsNote = pane.querySelector('#cfg-hosts-note');
	const addHostBtn = pane.querySelector('#cfg-add-host');
	let summaryTimer = null;
	const updateRoots = (immediate = true) => {
		if (!rootsEl || !rootsNote) return;
		const lines = parseRootLines(rootsEl.value);
		rootsNote.textContent = lines.length
			? `${lines.length} root${lines.length === 1 ? '' : 's'}`
			: 'No roots yet — add one per line, e.g. ~/code';
		const join = pane.querySelector('#cfg-discovery-join');
		if (join) renderDiscoveryJoin(join, rootsEl.value);
		const out = pane.querySelector('#cfg-discovery-output');
		if (!out) return;
		if (summaryTimer) {
			clearTimeout(summaryTimer);
			summaryTimer = null;
		}
		if (immediate) {
			updateDiscoverySummary(out, rootsEl.value);
			return;
		}
		summaryTimer = setTimeout(() => {
			summaryTimer = null;
			if (!pane.isConnected) return;
			const liveOut = pane.querySelector('#cfg-discovery-output');
			if (liveOut) updateDiscoverySummary(liveOut, rootsEl.value);
		}, 350);
	};
	const updateHosts = () => {
		if (!hostsEl || !hostsNote) return;
		const rows = readHostRowsFromDom(hostsEl);
		for (const r of rows) {
			const errEl = r.rowEl.querySelector('[data-host-error]');
			if (errEl) errEl.textContent = '';
			for (const el of [r.hostInput, r.scmInput]) {
				if (!el) continue;
				el.classList.remove('is-error');
				el.removeAttribute('aria-invalid');
				el.removeAttribute('aria-errormessage');
			}
		}
		const checkRows = rows.filter(
			(r) => !r.rowEl.hasAttribute('data-pristine'),
		);
		if (!checkRows.length) {
			hostsNote.textContent = rows.length
				? 'Enter a host name and code host, or remove the row.'
				: 'No host overrides added yet.';
			hostsNote.classList.remove('is-error');
			return;
		}
		const invalid = validateHostRows(checkRows);
		const invalidRows = new Set();
		for (const item of invalid) {
			const rowEl = item.input?.closest('[data-host-row]');
			if (rowEl) invalidRows.add(rowEl);
			const errEl = rowEl?.querySelector('[data-host-error]');
			if (errEl)
				errEl.textContent =
					item.reason.charAt(0).toUpperCase() + item.reason.slice(1);
			if (!item.input) continue;
			item.input.classList.add('is-error');
			item.input.setAttribute('aria-invalid', 'true');
			if (errEl?.id)
				item.input.setAttribute('aria-errormessage', errEl.id);
		}
		const validCount = checkRows.length - invalidRows.size;
		if (invalidRows.size) {
			hostsNote.textContent = `${validCount}/${checkRows.length} valid — fix the highlighted row${invalidRows.size === 1 ? '' : 's'}.`;
		} else {
			hostsNote.textContent = `${checkRows.length} host override${checkRows.length === 1 ? '' : 's'} valid`;
		}
		hostsNote.classList.toggle('is-error', invalidRows.size > 0);
	};
	const onHostsChanged = (e) => {
		const row = e?.target?.closest?.('[data-host-row]');
		if (row && row.hasAttribute('data-pristine'))
			row.removeAttribute('data-pristine');
		markConfigDirty();
		syncHostsDraftFromDom(hostsEl);
		updateHosts();
	};
	if (rootsEl) {
		rootsEl.addEventListener('input', () => updateRoots(false));
		rootsEl.addEventListener('change', () => updateRoots(true));
		rootsEl.addEventListener('blur', () => updateRoots(true));
	}
	if (hostsEl) {
		hostsEl.addEventListener('input', onHostsChanged);
		hostsEl.addEventListener('change', onHostsChanged);
		hostsEl.addEventListener('focusout', (e) => {
			const row = e.target.closest?.('[data-host-row]');
			if (!row || !row.hasAttribute('data-pristine')) return;
			if (e.relatedTarget && row.contains(e.relatedTarget)) return;
			row.removeAttribute('data-pristine');
			updateHosts();
		});
		hostsEl.addEventListener('click', (e) => {
			const removeBtn = e.target.closest('[data-host-remove]');
			if (!removeBtn) return;
			const row = removeBtn.closest('[data-host-row]');
			const before = JSON.stringify(S.configData.hosts || {});
			row?.remove();
			syncHostRowAttributes(hostsEl);
			syncHostsDraftFromDom(hostsEl);
			updateHosts();
			if (before !== JSON.stringify(S.configData.hosts || {}))
				markConfigDirty();
			addHostBtn?.focus();
		});
	}
	if (addHostBtn)
		addHostBtn.addEventListener('click', () => {
			if (!hostsEl) return;
			const defScm =
				pane.querySelector('#cfg-defaults-scm')?.value ||
				S.configData.defaults?.scm ||
				'github';
			const wrap = fragFromHtml(
				hostRowHtml('', defScm, { pristine: true }),
			);
			const rowEl = wrap.querySelector('[data-host-row]') || wrap;
			hostsEl.appendChild(wrap);
			syncHostRowAttributes(hostsEl);
			syncHostsDraftFromDom(hostsEl);
			updateHosts();
			rowEl?.querySelector('[data-host-field="host"]')?.focus();
		});
	const autoDiscoverEl = pane.querySelector('#cfg-defaults-autoDiscover');
	const chaperoneEl = pane.querySelector('#cfg-defaults-chaperoneEnabled');
	const issueSyncModeEl = pane.querySelector('#cfg-defaults-issueSyncMode');
	for (const el of [autoDiscoverEl, chaperoneEl, issueSyncModeEl]) {
		if (el)
			el.addEventListener('change', () =>
				syncDiscoveryDependencies(pane),
			);
	}
	for (const id of ['#cfg-defaults-bugs', '#cfg-defaults-scm']) {
		pane.querySelector(id)?.addEventListener('change', () =>
			updateDiscoveryApplyScope(),
		);
	}
	syncDiscoveryDependencies(pane);
	updateDiscoveryApplyScope();
	updateRoots();
	updateHosts();
}

export function wireApplyAll() {
	const dB = document.getElementById('cfg-defaults-bugs')?.value || 'github';
	const dS = document.getElementById('cfg-defaults-scm')?.value || 'github';
	const plan = describeApplyPlan(dB, dS);
	const { names, explicitChanges, inheriting, defaultsBefore } = plan;
	const repos = S.configData.repos || {};
	const alsoChangingCount = inheriting.filter((r) => r.alsoChanges).length;
	const changeListHtml = explicitChanges.length
		? `<div class="config__apply-list-title">Changes</div><ul class="config__apply-list">${explicitChanges
				.map(
					({ name, parts, alsoInherited }) =>
						`<li><span class="mono">${esc(name)}</span><span class="meta">${esc(parts.join(' · '))}${alsoInherited?.length ? ` · also inherits ${esc(alsoInherited.join(' + '))}` : ''}</span></li>`,
				)
				.join('')}</ul>`
		: `<div class="config__apply-empty meta">${names.length ? 'No explicit overrides change.' : 'No repos configured yet.'}</div>`;
	const inheritHtml = inheriting.length
		? `<div class="config__apply-inherit"><label class="modal-check"><input type="checkbox" id="aa-pin"> Also pin ${inheriting.length} inheriting repo${inheriting.length === 1 ? '' : 's'} to these values${alsoChangingCount ? ` — ${alsoChangingCount} also in Changes` : ''}</label><div class="meta config__apply-hint">Unchecked leaves inheriting repos on the defaults.</div><ul class="config__apply-list config__apply-list--inheriting">${inheriting
				.map(
					({ name, inherited, alsoChanges }) =>
						`<li><span class="mono">${esc(name)}</span><span class="meta">${alsoChanges ? 'also changes · ' : ''}inherits ${esc(inherited.join(' + '))}</span></li>`,
				)
				.join('')}</ul></div>`
		: '';
	const summary = names.length
		? `${names.length} configured repo${names.length === 1 ? '' : 's'} total · ${applyPlanCountText(plan)}`
		: 'No repos configured yet.';
	const hint =
		!explicitChanges.length && inheriting.length
			? `<div class="meta config__apply-hint" id="aa-hint">Nothing changes unless you pin the ${inheriting.length} repo${inheriting.length === 1 ? '' : 's'} with inherited fields.</div>`
			: '';
	const box = document.getElementById('modalBox');
	const modal = document.getElementById('modal');
	const prevFocus =
		document.activeElement instanceof HTMLElement
			? document.activeElement
			: document.getElementById('cfg-apply-all');
	box.innerHTML = `<div class="pr__bulk-modal config__apply-modal" role="dialog" aria-modal="true" aria-labelledby="aa-title"><h3 class="config__modal-title" id="aa-title" tabindex="-1">Apply defaults to repos?</h3><div class="meta">Applies bug tracker <span class="mono">${esc(dB)}</span> and code host <span class="mono">${esc(dS)}</span> to existing overrides. Repos with inherited fields stay on the default unless you pin them. Then click Save changes.</div><div class="config__apply-scope">${esc(summary)}</div><div class="config__apply-note">Per-repo settings such as priority labels are kept.</div>${changeListHtml}${inheritHtml}${hint}<div class="repo__modal-actions"><button type="button" class="btn" id="aa-cancel">Cancel</button><button type="button" class="btn primary" id="aa-apply">Apply to all</button></div></div>`;
	modal.classList.add('open');
	const pinBox = box.querySelector('#aa-pin');
	const applyBtn = box.querySelector('#aa-apply');
	const updateApplyButton = () => {
		const pin = pinBox?.checked === true;
		const count = explicitChanges.length;
		applyBtn.disabled = !(count > 0 || (pin && inheriting.length > 0));
		applyBtn.textContent = pin
			? count
				? `Apply changes + pin ${inheriting.length}`
				: `Pin ${inheriting.length} repo${inheriting.length === 1 ? '' : 's'}`
			: count
				? `Change ${count} override${count === 1 ? '' : 's'}`
				: 'No changes to apply';
	};
	pinBox?.addEventListener('change', updateApplyButton);
	updateApplyButton();
	let closed = false;
	const focusables = () =>
		[
			...box.querySelectorAll(
				'button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), a[href]',
			),
		].filter(
			(el) =>
				el.getAttribute('aria-hidden') !== 'true' &&
				el.offsetParent !== null,
		);
	const cleanup = () => {
		if (closed) return false;
		closed = true;
		modal.classList.remove('open');
		document.removeEventListener('keydown', onKey, true);
		modal.removeEventListener('click', onBackdrop);
		try {
			if (prevFocus && document.contains(prevFocus))
				prevFocus.focus({ preventScroll: true });
		} catch {}
		return true;
	};
	const onKey = (e) => {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			cleanup();
			return;
		}
		if (e.key !== 'Tab') return;
		const list = focusables();
		if (!list.length) return;
		const first = list[0];
		const last = list[list.length - 1];
		const active = document.activeElement;
		const idx = list.indexOf(active);
		if (idx < 0) {
			e.preventDefault();
			(e.shiftKey ? last : first).focus();
			return;
		}
		if (e.shiftKey && active === first) {
			e.preventDefault();
			last.focus();
		} else if (!e.shiftKey && active === last) {
			e.preventDefault();
			first.focus();
		}
	};
	const onBackdrop = (e) => {
		if (e.target === modal) cleanup();
	};
	document.addEventListener('keydown', onKey, true);
	modal.addEventListener('click', onBackdrop);
	document.getElementById('aa-cancel').onclick = () => cleanup();
	applyBtn.onclick = () => {
		const pin = pinBox?.checked === true;
		const prevRepos = JSON.parse(JSON.stringify(repos));
		let changedCount = 0;
		let pinnedCount = 0;
		for (const name of Object.keys(repos)) {
			const cur = repos[name] || {};
			const bExplicit = cur.bugs != null && cur.bugs !== '';
			const sExplicit = cur.scm != null && cur.scm !== '';
			const effBeforeB = bExplicit ? cur.bugs : defaultsBefore.bugs;
			const effBeforeS = sExplicit ? cur.scm : defaultsBefore.scm;
			const next = { ...repos[name] };
			let pinnedThis = false;
			if (pin || bExplicit) {
				if (pin && !bExplicit) pinnedThis = true;
				next.bugs = dB;
			}
			if (pin || sExplicit) {
				if (pin && !sExplicit) pinnedThis = true;
				next.scm = dS;
			}
			repos[name] = next;
			const effAfterB =
				next.bugs != null && next.bugs !== '' ? next.bugs : effBeforeB;
			const effAfterS =
				next.scm != null && next.scm !== '' ? next.scm : effBeforeS;
			if (effAfterB !== effBeforeB || effAfterS !== effBeforeS)
				changedCount++;
			if (pinnedThis) pinnedCount++;
		}
		if (!changedCount && !pinnedCount) {
			cleanup();
			return;
		}
		markConfigDirty();
		cleanup();
		const out = document.getElementById('config-pane-out');
		const resultEl = document.getElementById('cfg-apply-result');
		const renderResult = (msg, withUndo) => {
			if (resultEl)
				resultEl.innerHTML = `<span class="config__apply-result-text">${esc(msg)}</span>${withUndo ? '<button type="button" class="btn btn--slim" id="cfg-apply-undo">Undo</button>' : ''}`;
			else if (out)
				out.innerHTML = `<div class="status-note">${esc(msg)}</div>`;
			updateDiscoveryApplyScope();
		};
		renderResult(
			`Applied default (bug tracker ${dB}, code host ${dS}) — ${changedCount} changed${pinnedCount ? `, ${pinnedCount} pinned` : ''}. Click Save changes.`,
			true,
		);
		const undo = resultEl?.querySelector('#cfg-apply-undo');
		if (undo)
			undo.onclick = () => {
				S.configData.repos = prevRepos;
				markConfigDirty();
				renderResult(
					`Bulk edit undone — ${names.length} repo${names.length === 1 ? '' : 's'} restored.`,
					false,
				);
				document
					.getElementById('cfg-apply-all')
					?.focus({ preventScroll: true });
			};
	};
	box.querySelector('#aa-title')?.focus({ preventScroll: true });
}

function configErrorEntries(pane) {
	if (!pane) return [];
	return [...pane.querySelectorAll('input, select, textarea')]
		.map((el) => ({ el, key: configKeyForEl(el) }))
		.filter((entry) => entry.key);
}

function fieldDisplayLabel(el) {
	if (!el) return '';
	let label = '';
	if (el.id) {
		try {
			const lab = document.querySelector(
				`label[for="${CSS.escape(el.id)}"]`,
			);
			if (lab) {
				const clone = lab.cloneNode(true);
				clone.querySelectorAll('.field-key').forEach((k) => k.remove());
				label = clone.textContent || '';
			}
		} catch {}
	}
	if (!label) label = el.getAttribute?.('aria-label') || '';
	return label
		.replace(/\s+/g, ' ')
		.replace(/\s*\([^)]*\)/g, '')
		.trim();
}

function bestKeyMatch(msg, entries) {
	let best = null;
	for (const entry of entries) {
		const key = entry.key;
		const hit =
			msg === key ||
			msg.startsWith(key + ' ') ||
			msg.startsWith(key + '.') ||
			msg.startsWith(key + ':');
		if (hit && (!best || key.length > best.key.length)) best = entry;
	}
	return best;
}

function findFieldsForError(raw, entries) {
	const msg = String(raw || '').trim();
	const best = bestKeyMatch(msg, entries);
	if (best) return [best];
	const repoMatch = msg.match(/^([^:]+):\s*([A-Za-z0-9_.]+)/);
	if (!repoMatch) return [];
	const repo = repoMatch[1].trim();
	const field = repoMatch[2];
	const exact = entries.filter(
		({ key }) =>
			key === `repos["${repo}"].${field}` ||
			key === `repos["${repo}"].scan.${field}`,
	);
	if (exact.length) return exact;
	const loose = entries.find(
		({ key }) =>
			key.startsWith(`repos["${repo}"]`) && key.endsWith(`.${field}`),
	);
	if (loose) return [loose];
	const fallback = entries.find(({ key }) =>
		key.startsWith(`repos["${repo}"]`),
	);
	return fallback ? [fallback] : [];
}

function withFieldLabel(label, rest) {
	const l = String(label || '').trim();
	const r = String(rest || '').trim();
	if (!l) return r;
	if (!r) return l;
	const lowerR = r.toLowerCase();
	const lowerL = l.toLowerCase();
	if (
		lowerR === lowerL ||
		lowerR.startsWith(lowerL + ' ') ||
		lowerR.startsWith(lowerL + ':') ||
		lowerR.startsWith(lowerL + ',')
	)
		return r;
	return `${l} ${r}`;
}

function humanizeConfigError(raw, pane, entries = null) {
	const msg = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	const list = entries || configErrorEntries(pane);
	const repoMatch = msg.match(/^([^:]+):\s*([A-Za-z0-9_.]+)(.*)$/);
	if (repoMatch) {
		const repo = repoMatch[1].trim();
		const field = repoMatch[2];
		const rest = repoMatch[3] || '';
		const key = `repos["${repo}"].${field}`;
		const hit =
			list.find((e) => e.key === key) ||
			list.find(
				(e) =>
					e.key.startsWith(`repos["${repo}"]`) &&
					e.key.endsWith(`.${field}`),
			) ||
			list.find((e) => e.key.startsWith(`repos["${repo}"]`));
		if (hit) {
			return {
				text: tidyConfigErrorSentence(
					`${repo} — ${withFieldLabel(fieldDisplayLabel(hit.el) || field, rest)}`,
				),
				key,
			};
		}
	}
	const match = bestKeyMatch(msg, list);
	if (match) {
		const rest = msg.slice(match.key.length).trim();
		const label = fieldDisplayLabel(match.el) || match.key.split('.').pop();
		return {
			text: tidyConfigErrorSentence(withFieldLabel(label, rest)),
			key: match.key,
		};
	}
	const offTab = msg.match(
		/^([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+|\[[^\]]+\])+)\s+(.*)$/,
	);
	if (offTab) {
		const key = offTab[1];
		return {
			text: tidyConfigErrorSentence(
				withFieldLabel(configKeyLabelFallback(key), offTab[2]),
			),
			key,
		};
	}
	return { text: msg, key: null };
}

function tidyConfigErrorSentence(sentence) {
	return String(sentence || '')
		.replace(/\s+required when\b/, ' is required when')
		.replace(
			/must be an integer (\d+)-(\d+)/,
			'must be an integer from $1 to $2',
		)
		.trim();
}

function configKeyLabelFallback(key) {
	const known = {
		'defaults.merge.strategy': 'Default merge strategy',
		'defaults.autofixTimeout': 'Autofix timeout',
		'defaults.agent': 'Agent preset',
	};
	if (known[key]) return known[key];
	const last =
		String(key || '')
			.split('.')
			.pop() || key;
	return last
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.replace(/[_-]+/g, ' ')
		.replace(/^./, (c) => c.toUpperCase());
}

function validationBarText(errors, pane) {
	const entries = configErrorEntries(pane);
	const matched = new Set();
	let unmatched = 0;
	for (const err of errors) {
		const hits = findFieldsForError(err, entries);
		if (!hits.length) unmatched++;
		for (const hit of hits) matched.add(hit.el);
	}
	const n = matched.size + unmatched;
	return `<b>Validation failed.</b> Fix ${n} field${n === 1 ? '' : 's'} to save.`;
}

const SCAN_NUMERIC_FIELDS = [
	{
		id: 'cfg-scan-interval',
		key: 'scan.daemon.intervalMinutes',
		min: 5,
		label: 'daemon interval',
	},
	{
		id: 'cfg-scan-chunk',
		key: 'scan.daemon.chunkSize',
		min: 1,
		label: 'chunk size',
	},
	{
		id: 'cfg-scan-max',
		key: 'scan.maxFindingsPerScan',
		min: 1,
		label: 'max findings per tick',
	},
	{
		id: 'cfg-scan-maxPRsPerDay',
		key: 'scan.limits.maxPRsPerDay',
		min: 1,
		label: 'max PRs/day',
	},
	{
		id: 'cfg-scan-maxPRsPerTick',
		key: 'scan.limits.maxPRsPerTick',
		min: 1,
		label: 'max PRs/tick',
	},
];

function scanNumericReason(spec) {
	return `must be a whole number, ${spec.min} or more.`;
}

function scanNumericError(el, spec) {
	const raw = String(el?.value ?? '').trim();
	if (!/^\d+$/.test(raw) || Number(raw) < spec.min)
		return `${spec.key} ${scanNumericReason(spec)}`;
	return '';
}

function scanNumericErrors() {
	const out = [];
	for (const spec of SCAN_NUMERIC_FIELDS) {
		const el = document.getElementById(spec.id);
		if (!el) continue;
		const err = scanNumericError(el, spec);
		if (err) out.push(err);
	}
	return out;
}

const LIVE_FIELD_VALIDATION_IDS = new Set([
	'cfg-defaults-autofixModel',
	'cfg-defaults-prGenerateModel',
	'cfg-defaults-issueGenerateModel',
	'cfg-scan-model',
	'cfg-scan-verifierModel',
	'cfg-scan-verifierEndpoint',
	'cfg-scan-verifierApiKeyEnv',
	'cfg-scan-interval',
	'cfg-scan-chunk',
	'cfg-scan-max',
	'cfg-scan-maxPRsPerDay',
	'cfg-scan-maxPRsPerTick',
]);

function ensureFieldErrorEl(el) {
	if (!el || !el.id) return null;
	let errEl = document.getElementById(`${el.id}-err`);
	if (errEl) return errEl;
	errEl = document.createElement('div');
	errEl.id = `${el.id}-err`;
	errEl.className = 'field-err is-hidden';
	errEl.setAttribute('role', 'alert');
	el.insertAdjacentElement('afterend', errEl);
	return errEl;
}

function markFieldValidationError(el, message = '', errEl = null) {
	if (!el) return;
	const live = LIVE_FIELD_VALIDATION_IDS.has(el.id);
	const already = el.dataset.validationInvalid === '1';
	if (errEl && message) {
		errEl.textContent = message;
		errEl.classList.remove('is-hidden');
		errEl.dataset.validationInline = '1';
	}
	if (already) return;
	el.classList.add('is-error');
	el.setAttribute('aria-invalid', 'true');
	const errId = errEl?.id || 'config-validation-errors';
	el.setAttribute('aria-errormessage', errId);
	if (el.dataset.origDescribedby == null) {
		el.dataset.origDescribedby = el.getAttribute('aria-describedby') || '';
	}
	const desc = (el.getAttribute('aria-describedby') || '')
		.split(/\s+/)
		.filter(Boolean);
	if (!desc.includes(errId)) desc.push(errId);
	el.setAttribute('aria-describedby', desc.join(' '));
	el.dataset.validationInvalid = '1';
	el.addEventListener(
		'input',
		() => {
			if (!live) {
				el.classList.remove('is-error');
				el.removeAttribute('aria-invalid');
				el.removeAttribute('aria-errormessage');
				if (
					errEl?.dataset.validationInline === '1' &&
					errEl.textContent === message
				) {
					errEl.textContent = '';
					errEl.classList.add('is-hidden');
					delete errEl.dataset.validationInline;
				}
			}
			if (el.dataset.origDescribedby != null) {
				if (el.dataset.origDescribedby)
					el.setAttribute(
						'aria-describedby',
						el.dataset.origDescribedby,
					);
				else el.removeAttribute('aria-describedby');
				delete el.dataset.origDescribedby;
			}
			delete el.dataset.validationInvalid;
		},
		{ once: true },
	);
}

function clearValidationErrors(pane) {
	if (!pane) return;
	pane.querySelectorAll('[data-validation-invalid]').forEach((el) => {
		el.classList.remove('is-error');
		el.removeAttribute('aria-invalid');
		el.removeAttribute('aria-errormessage');
		if (el.dataset.origDescribedby != null) {
			if (el.dataset.origDescribedby)
				el.setAttribute('aria-describedby', el.dataset.origDescribedby);
			else el.removeAttribute('aria-describedby');
			delete el.dataset.origDescribedby;
		}
		delete el.dataset.validationInvalid;
	});
	pane.querySelectorAll('.field-err[data-validation-inline]').forEach(
		(errEl) => {
			errEl.textContent = '';
			errEl.classList.add('is-hidden');
			delete errEl.dataset.validationInline;
		},
	);
	clearTemplateSaveErrors();
	document.getElementById('config-validation-errors')?.remove();
}

function collectClientConfigErrors() {
	const specs = [
		[
			'cfg-defaults-autofixModel',
			'defaults.autofixModel',
			'must not contain spaces',
		],
		[
			'cfg-defaults-prGenerateModel',
			'defaults.prGenerateModel',
			'must not contain spaces',
		],
		[
			'cfg-defaults-issueGenerateModel',
			'defaults.issueGenerateModel',
			'must not contain spaces',
		],
		['cfg-scan-model', 'scan.model', 'must not contain spaces'],
		[
			'cfg-scan-verifierModel',
			'scan.verifierModel',
			'must not contain spaces',
		],
		[
			'cfg-scan-verifierEndpoint',
			'scan.verifierEndpoint',
			'must start with https://',
		],
		[
			'cfg-scan-verifierApiKeyEnv',
			'scan.verifierApiKeyEnv',
			'must be an env var name (A-Z, 0-9, _)',
		],
	];
	const errors = [];
	for (const [id, key, reason] of specs) {
		const el = document.getElementById(id);
		if (!el) continue;
		if (
			el.getAttribute('aria-invalid') === 'true' ||
			el.classList.contains('is-error')
		)
			errors.push(`${key} ${reason}`);
	}
	errors.push(...scanNumericErrors());
	const repoPane = document.getElementById('configPane');
	if (repoPane?.querySelector('[data-bind="repoWrap"]')) {
		syncRepoValidation(repoPane);
		for (const id of [
			'cfg-repo-priority',
			'cfg-repo-autofixModel',
			'cfg-repo-autofixTimeout',
			'cfg-repo-maxPRsDay',
			'cfg-repo-maxPRsTick',
		]) {
			const el = document.getElementById(id);
			if (el?.dataset.invalidMessage)
				errors.push(
					`${configKeyForEl(el) || id} ${el.dataset.invalidMessage}`,
				);
		}
	}
	const networkHostEl = document.getElementById('cfg-serve-host');
	if (networkHostEl && !parseNetworkHost(networkHostEl.value).ok)
		errors.push(
			'serve.host must be a host or IP only (no http://, path, or port).',
		);
	const networkPortEl = document.getElementById('cfg-serve-port');
	if (networkPortEl) {
		const raw = networkPortEl.value.trim();
		const p = Number(raw);
		if (raw === '' || !Number.isInteger(p) || p < 1 || p > 65535)
			errors.push('serve.port must be 1–65535.');
	}
	const networkTokenEl = document.getElementById('cfg-serve-token');
	if (networkTokenEl) {
		const v = networkTokenEl.value.trim();
		if (v && v.length < 16)
			errors.push('serve.token must be at least 16 characters.');
	}
	return errors;
}

function parseNetworkHost(raw) {
	const s = String(raw ?? '').trim();
	if (!s) return { ok: true, host: '127.0.0.1', empty: true };
	if (/[\s/?#@]/.test(s) || s.includes('://')) return { ok: false, host: s };
	if (!s.includes(':')) {
		try {
			const u = new URL(`http://${s}`);
			if (
				u.username ||
				u.password ||
				u.port ||
				u.pathname !== '/' ||
				u.search ||
				u.hash ||
				!u.hostname
			)
				return { ok: false, host: s };
			return { ok: true, host: s };
		} catch {
			return { ok: false, host: s };
		}
	}
	let candidate = s;
	if (candidate.startsWith('[') && candidate.endsWith(']'))
		candidate = candidate.slice(1, -1);
	try {
		const rawUrl = new URL(`http://${s}`);
		if (rawUrl.port) return { ok: false, host: s };
	} catch {}
	try {
		const u = new URL(`http://[${candidate}]`);
		if (
			u.username ||
			u.password ||
			u.port ||
			u.pathname !== '/' ||
			u.search ||
			u.hash ||
			!u.hostname
		)
			return { ok: false, host: s };
		return { ok: true, host: candidate };
	} catch {
		return { ok: false, host: s };
	}
}

function formatNetworkHostForUrl(host) {
	const h = String(host || '').trim();
	const bare = h.startsWith('[') && h.endsWith(']') ? h.slice(1, -1) : h;
	return bare.includes(':') ? `[${bare}]` : h;
}

function pruneNetworkValidationErrors() {
	const list = Array.isArray(S.configErrors) ? S.configErrors : [];
	if (
		!list.some((err) =>
			/^serve\.(host|port|token)\b/.test(String(err || '')),
		)
	)
		return;
	const hostEl = document.getElementById('cfg-serve-host');
	const portEl = document.getElementById('cfg-serve-port');
	const tokenEl = document.getElementById('cfg-serve-token');
	const hostValid = !hostEl || parseNetworkHost(hostEl.value).ok;
	const portRaw = portEl?.value.trim() ?? '';
	const portNum = Number(portRaw);
	const portValid =
		!portEl ||
		(portRaw !== '' &&
			Number.isInteger(portNum) &&
			portNum >= 1 &&
			portNum <= 65535);
	const tokenVal = tokenEl?.value.trim() ?? '';
	const tokenValid = !tokenEl || !tokenVal || tokenVal.length >= 16;
	const next = list.filter((err) => {
		const s = String(err || '');
		if (/^serve\.host\b/.test(s)) return !hostValid;
		if (/^serve\.port\b/.test(s)) return !portValid;
		if (/^serve\.token\b/.test(s)) return !tokenValid;
		return true;
	});
	if (next.length === list.length) return;
	S.configErrors = next;
	const pane = document.getElementById('configPane');
	const status = document.getElementById('config-save-status');
	if (status) {
		if (next.length) {
			status.innerHTML = validationBarText(next, pane);
			status.classList.add('is-error');
		} else {
			status.textContent = '';
			status.classList.remove('is-error');
			const details = document.getElementById('config-save-details');
			if (details) {
				details.hidden = true;
				details.open = false;
			}
			const tech = document.getElementById('config-save-technical');
			if (tech) tech.textContent = '';
		}
	}
	const summary = document.getElementById('config-validation-errors');
	if (!next.length) summary?.remove();
	else if (pane) paintValidationSummary(pane, next);
	scheduleDockUpdate();
}

function validationBox(pane) {
	let box = document.getElementById('config-validation-errors');
	if (!box && pane) {
		box = document.createElement('div');
		box.id = 'config-validation-errors';
		box.className = 'config__validation-errors';
		box.setAttribute('role', 'alert');
		box.tabIndex = -1;
		pane.insertBefore(box, pane.firstChild);
	}
	return box;
}

function validationSummaryHtml(pane, errors) {
	const entries = configErrorEntries(pane);
	const items = errors.map((err) => {
		const item = humanizeConfigError(err, pane, entries);
		const target = findFieldsForError(err, entries).find(
			(hit) => hit.el?.id,
		)?.el;
		const inner = `<span>${esc(item.text)}</span>${item.key ? ` <span class="mono config__validation-key">${esc(item.key)}</span>` : ''}`;
		return target
			? `<li><button type="button" class="config__validation-jump" data-validation-target="${esc(target.id)}">${inner}</button></li>`
			: `<li>${inner}</li>`;
	});
	return `<div class="config__validation-title">Validation</div><ul class="config__validation-list">${items.join('')}</ul>`;
}

function paintValidationSummary(pane, errors) {
	const box = document.getElementById('config-validation-errors');
	if (!errors?.length) {
		box?.remove();
		return null;
	}
	const target = validationBox(pane);
	if (target) target.innerHTML = validationSummaryHtml(pane, errors);
	return target;
}

function paintValidationBar(pane, errors) {
	const statusEl = document.getElementById('config-save-status');
	if (!statusEl) return;
	if (errors?.length) {
		statusEl.innerHTML = validationBarText(errors, pane);
		statusEl.title = statusEl.textContent.trim();
		statusEl.classList.add('is-error');
		return;
	}
	statusEl.textContent = '';
	statusEl.title = '';
	statusEl.classList.remove('is-error');
	const details = document.getElementById('config-save-details');
	if (details) {
		details.hidden = true;
		details.open = false;
	}
	const code = document.getElementById('config-save-technical');
	if (code) code.textContent = '';
	scheduleDockUpdate();
}

function revealValidationTarget(el) {
	if (!el) return false;
	const pane = el.closest?.(
		'[data-config-tabpane], [data-automation-tabpane]',
	);
	if (pane) {
		if (pane.hasAttribute('data-config-tabpane')) {
			const tb = pane.dataset.configTabpane;
			if (tb && S.configTab !== tb)
				switchRepoDetailTab(tb, { push: true });
		} else if (pane.hasAttribute('data-automation-tabpane')) {
			const tb = pane.dataset.automationTabpane;
			if (tb && S.automationTab !== tb)
				document
					.querySelector(`[data-automation-tab="${CSS.escape(tb)}"]`)
					?.click();
		}
	}
	return el.isConnected;
}

function focusValidationTarget(el) {
	if (!el) return;
	revealValidationTarget(el);
	try {
		el.focus({ preventScroll: true });
	} catch {
		try {
			el.focus();
		} catch {}
	}
	el.scrollIntoView?.({ block: 'center' });
}

function fieldStillInvalid(el) {
	if (!el) return false;
	return (
		el.getAttribute?.('aria-invalid') === 'true' ||
		el.classList?.contains('is-error') ||
		!!el.dataset?.invalidMessage ||
		el.dataset?.validationInvalid === '1'
	);
}

function reconcileClientValidationErrors() {
	const pane = document.getElementById('configPane');
	if (!pane || !Array.isArray(S.configErrors) || !S.configErrors.length)
		return false;
	const entries = configErrorEntries(pane);
	const next = [];
	let dropped = false;
	for (const raw of S.configErrors) {
		const hits = findFieldsForError(raw, entries);
		const keep =
			!hits.length || hits.some((hit) => fieldStillInvalid(hit.el));
		if (keep) next.push(raw);
		else dropped = true;
	}
	if (!dropped) return false;
	S.configErrors = next;
	paintValidationSummary(pane, next);
	paintValidationBar(pane, next);
	return true;
}

function showValidationErrors(pane, errors, opts = {}) {
	if (!pane || !errors?.length) return;
	const inModal = opts.inModal ?? !!document.querySelector('#modal.open');
	const entries = configErrorEntries(pane);
	const targets = [];
	for (const err of errors) {
		const item = humanizeConfigError(err, pane, entries);
		for (const hit of findFieldsForError(err, entries)) {
			const details = hit.el.closest?.('details');
			if (details) details.open = true;
			const errEl = ensureFieldErrorEl(hit.el);
			markFieldValidationError(hit.el, item.text, errEl);
			if (!targets.includes(hit.el)) targets.push(hit.el);
		}
	}
	const box = paintValidationSummary(pane, errors);
	if (!inModal) {
		const first = targets.find((el) => el.isConnected);
		if (first) focusValidationTarget(first);
		else if (box) {
			box.focus({ preventScroll: true });
			box.scrollIntoView?.({ block: 'center' });
		}
	}
}

export async function saveConfigGlobal(opts = {}) {
	const pane = document.getElementById('configPane');
	const out = opts.outEl || document.getElementById('config-pane-out');
	const setStatus = (msg, err) => {
		if (out)
			out.innerHTML = `<div class="status-note${err ? ' is-err' : ''}">${msg}</div>`;
		setBarStatus(msg, err);
	};
	const setBarLabel = (text) => {
		const label = document.getElementById('config-save-label');
		if (label) label.textContent = text;
	};
	const setBarStatus = (msg, err, technical = '') => {
		const barStatus = document.getElementById('config-save-status');
		if (barStatus) {
			barStatus.innerHTML = msg;
			barStatus.title = barStatus.textContent.trim();
			barStatus.classList.toggle('is-error', !!err);
		}
		const details = document.getElementById('config-save-details');
		const code = document.getElementById('config-save-technical');
		const tech = String(technical || '').trim();
		if (details && code) {
			details.hidden = !tech;
			if (!tech) details.open = false;
			code.textContent = tech;
		}
		scheduleDockUpdate();
	};
	setStatus('Saving…');
	setBarLabel('Unsaved changes');
	S.configErrors = [];
	lastSavePartial = false;
	clearValidationErrors(pane);
	const clientErrors = [
		...collectClientConfigErrors(),
		...collectTemplateLimitErrors(),
	];
	if (document.getElementById('cfg-notify-fields')) {
		const draft = readNotifyDraft();
		paintNotifyError(draft.error);
		if (draft.error) clientErrors.push(`Notify — ${draft.error.message}`);
	}
	if (clientErrors.length) {
		S.configErrors = clientErrors;
		showValidationErrors(pane, clientErrors);
		setBarStatus(validationBarText(clientErrors, pane), true);
		if (out) out.replaceChildren();
		return false;
	}
	if (templatesDirty && templatesLoadError) {
		const error =
			'Templates didn’t load — open Templates and press Retry before saving.';
		S.configErrors = [error];
		setBarStatus(`<b>Validation failed.</b> ${esc(error)}`, true);
		if (out) out.replaceChildren();
		const retry = document.getElementById('cfg-templates-retry');
		if (!document.querySelector('#modal.open') && retry) {
			retry.focus({ preventScroll: true });
			retry.scrollIntoView?.({ block: 'center' });
		}
		return false;
	}
	const rawEl = document.getElementById('cfg-raw');
	const raw = rawEl?.value.trim() || '';
	let payload;
	if (raw) {
		try {
			payload = JSON.parse(raw);
			if (
				!payload ||
				typeof payload !== 'object' ||
				Array.isArray(payload)
			)
				throw new Error('Top-level config must be a JSON object');
			rawJsonInvalid = false;
		} catch (e) {
			const reason = rawJsonErrorText(e, rawEl?.value || raw);
			S.configErrors = [reason];
			rawJsonInvalid = true;
			updateRawEditorStatus();
			const barStatus = document.getElementById('config-save-status');
			if (barStatus) {
				barStatus.textContent = 'Fix the JSON error before saving.';
				barStatus.classList.add('is-error');
			}
			if (out) out.innerHTML = '';
			rawEl?.focus();
			rawEl?.scrollIntoView?.({ block: 'center' });
			return false;
		}
		if (S.configSection === 'raw' && rawEl && !opts.rawConfirmed) {
			const diff = rawConfigDiff(
				payload,
				S.configSnapshot || S.configData || {},
			);
			if (diff.length) {
				renderRawReplaceConfirm(payload);
				if (out) out.innerHTML = '';
				const barStatus = document.getElementById('config-save-status');
				if (barStatus) {
					barStatus.textContent =
						'Confirm the replacement before saving.';
					barStatus.classList.remove('is-error');
				}
				return false;
			}
		}
	} else if (S.configSection === 'raw' && rawEl) {
		rawJsonInvalid = false;
		updateRawEditorStatus();
		return false;
	} else {
		const scanRootsEl = document.getElementById('cfg-scanRoots');
		const scanRoots = scanRootsEl
			? parseRootLines(scanRootsEl.value)
			: S.configData.scanRoots || [];
		const defaults = { ...(S.configData.defaults || {}) };
		const dBugsEl = document.getElementById('cfg-defaults-bugs');
		if (dBugsEl) {
			const v = String(dBugsEl.value || '').toLowerCase();
			if (VALID_BUG_TRACKERS.includes(v)) defaults.bugs = v;
		}
		const dScmEl = document.getElementById('cfg-defaults-scm');
		if (dScmEl) {
			const v = String(dScmEl.value || '').toLowerCase();
			if (HOST_SCM_VALUES.includes(v)) defaults.scm = v;
		}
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
		const dAutonomyEl = document.getElementById('cfg-defaults-autonomy');
		if (dAutonomyEl) defaults.autonomy = dAutonomyEl.value || 'assist';
		const dChaperoneEl = document.getElementById(
			'cfg-defaults-chaperoneEnabled',
		);
		if (dChaperoneEl) {
			const mr = parseInt(
				document.getElementById('cfg-defaults-chaperoneMaxRounds')
					?.value,
				10,
			);
			const st = { enabled: !!dChaperoneEl.checked };
			if (Number.isInteger(mr) && mr >= 1)
				st.maxRounds = Math.min(10, mr);
			const flakes = parseFlakyChecks(
				document.getElementById('cfg-defaults-chaperoneFlakyChecks')
					?.value,
			);
			if (flakes.length) st.flakyChecks = flakes;
			defaults.chaperone = st;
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
			const list = dEnvsEl.value
				.split(/\n+/)
				.map((x) => x.trim())
				.filter(Boolean);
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
		const card = pane ? pane.querySelector('[data-bind="repoWrap"]') : null;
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
			const mergeBlock =
				card.querySelector('[data-f="mergeBlock"]')?.value.trim() || '';
			const mergeRisk =
				card
					.querySelector('[data-f="mergeRisk"]')
					?.value.trim()
					.toLowerCase() || '';
			if (merge || mergeBlock || mergeRisk) {
				const mergeOut = {};
				if (merge) mergeOut.strategy = merge;
				if (mergeBlock === 'true')
					mergeOut.blockOnChangesRequested = true;
				else if (mergeBlock === 'false')
					mergeOut.blockOnChangesRequested = false;
				if (mergeRisk) mergeOut.autoMergeRisk = mergeRisk;
				e.merge = mergeOut;
			}
			const autonomyVal = card
				.querySelector('[data-f="autonomy"]')
				?.value.trim();
			if (autonomyVal) e.autonomy = autonomyVal;
			const stewEnabled = card
				.querySelector('[data-f="chaperoneEnabled"]')
				?.value.trim();
			const stewMax = card
				.querySelector('[data-f="chaperoneMaxRounds"]')
				?.value.trim();
			const stewFlaky = card
				.querySelector('[data-f="chaperoneFlakyChecks"]')
				?.value.trim();
			if (
				stewEnabled === 'true' ||
				stewEnabled === 'false' ||
				stewMax ||
				stewFlaky
			) {
				const st = {};
				if (stewEnabled === 'true') st.enabled = true;
				else if (stewEnabled === 'false') st.enabled = false;
				const n = parseInt(stewMax, 10);
				if (Number.isInteger(n) && n >= 1)
					st.maxRounds = Math.min(10, n);
				const flakes = parseFlakyChecks(stewFlaky);
				if (flakes.length) st.flakyChecks = flakes;
				if (Object.keys(st).length) e.chaperone = st;
			}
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
			const mondayBoard = card
				.querySelector('[data-f="monday.boardId"]')
				?.value.trim();
			const mondayGroup = card
				.querySelector('[data-f="monday.groupId"]')
				?.value.trim();
			const mondayStatusCol = card
				.querySelector('[data-f="monday.statusColumnId"]')
				?.value.trim();
			const mondayPriorityCol = card
				.querySelector('[data-f="monday.priorityColumnId"]')
				?.value.trim();
			const mondayStatusLabelsRaw = card
				.querySelector('[data-f="monday.statusLabels"]')
				?.value.trim();
			if (
				mondayBoard ||
				mondayGroup ||
				mondayStatusCol ||
				mondayPriorityCol ||
				mondayStatusLabelsRaw
			) {
				const m = {};
				if (mondayBoard) m.boardId = mondayBoard;
				if (mondayGroup) m.groupId = mondayGroup;
				if (mondayStatusCol) m.statusColumnId = mondayStatusCol;
				if (mondayPriorityCol) m.priorityColumnId = mondayPriorityCol;
				if (mondayStatusLabelsRaw) {
					try {
						m.statusLabels = JSON.parse(mondayStatusLabelsRaw);
					} catch {
						m.statusLabels = mondayStatusLabelsRaw;
					}
				}
				e.monday = m;
			}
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
			const storedRepo = (S.configData.repos || {})[repo] || {};
			const dui = deployEnvUiFor(
				repo,
				storedRepo,
				S.configData.defaults || {},
			);
			dui.vals[dui.sel] = deployEnvReadFields(card);
			const pruneDeploy = (o) => {
				const p = {};
				if (o.type) p.type = o.type;
				for (const k of ['host', 'dir', 'post', 'cmd', 'statusProbe'])
					if (o[k]) p[k] = o[k];
				if (o.statusProbeGit) p.statusProbeGit = true;
				if (o.auto) p.auto = true;
				return p;
			};
			const defPruned = pruneDeploy(dui.vals.default || {});
			const hadOwnDefault =
				!!storedRepo.deploy &&
				typeof storedRepo.deploy === 'object' &&
				storedRepo.deploy.type &&
				storedRepo.deploy.type !== 'none';
			if (
				defPruned.type &&
				defPruned.type !== 'none' &&
				(hadOwnDefault || dui.dirty.has('default'))
			)
				e.deploy = defPruned;
			if (dui.touched && dui.envs.length) e.environments = [...dui.envs];
			else if (
				!dui.touched &&
				Array.isArray(storedRepo.environments) &&
				storedRepo.environments.length
			)
				e.environments = [...storedRepo.environments];
			const _byEnv = {};
			for (const env of dui.envs) {
				if (dui.dirty.has(env)) {
					const p = pruneDeploy(dui.vals[env] || {});
					if (p.type && p.type !== 'none') _byEnv[env] = p;
				} else if (dui.origByEnv[env]) _byEnv[env] = dui.origByEnv[env];
			}
			for (const [env, val] of Object.entries(dui.origByEnv))
				if (!(env in _byEnv) && !dui.deleted.has(env))
					_byEnv[env] = val;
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
			const pristine = hostsEl.querySelectorAll(
				'[data-host-row][data-pristine]',
			);
			if (pristine.length) {
				pristine.forEach((r) => r.removeAttribute('data-pristine'));
				hostsEl.dispatchEvent(new Event('input', { bubbles: true }));
			}
			const rows = readHostRowsFromDom(hostsEl);
			const invalid = validateHostRows(rows);
			if (invalid.length) {
				const msg = `${invalid
					.slice(0, 3)
					.map((i) => `row ${i.row} ${i.reason}`)
					.join(
						'; ',
					)}${invalid.length > 3 ? ` (+${invalid.length - 3} more)` : ''}`;
				setStatus(`<b>Host overrides:</b> ${esc(msg)}`, true);
				S.configErrors = [msg];
				const firstInput = invalid[0]?.input;
				if (firstInput) {
					firstInput.focus();
					firstInput.scrollIntoView?.({ block: 'center' });
				}
				return false;
			}
			hosts = {};
			for (const r of rows) if (r.host) hosts[r.host] = r.scm;
		}
		let serve = {
			...(S.configData.serve || { host: '127.0.0.1', port: 4747 }),
		};
		const serveHostEl = document.getElementById('cfg-serve-host');
		const servePortEl = document.getElementById('cfg-serve-port');
		const serveTokenEl = document.getElementById('cfg-serve-token');
		if (serveHostEl)
			serve.host =
				parseNetworkHost(serveHostEl.value).host || '127.0.0.1';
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
			const v = Number(scanMaxEl.value);
			if (Number.isInteger(v) && v >= 1) scan.maxFindingsPerScan = v;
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
				const v = Number(scanIntervalEl.value);
				if (Number.isInteger(v) && v >= 5)
					scan.daemon.intervalMinutes = v;
			}
			if (scanChunkEl) {
				const v = Number(scanChunkEl.value);
				if (Number.isInteger(v) && v >= 1) scan.daemon.chunkSize = v;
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
				const v = Number(scanLimitDayEl.value);
				if (Number.isInteger(v) && v >= 1) scan.limits.maxPRsPerDay = v;
			}
			if (scanLimitTickEl) {
				const v = Number(scanLimitTickEl.value);
				if (Number.isInteger(v) && v >= 1)
					scan.limits.maxPRsPerTick = v;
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
			S.configErrors = j.errors || [j.error || 'Validation failed'];
			showValidationErrors(pane, S.configErrors);
			setBarStatus(validationBarText(S.configErrors, pane), true);
			if (out) out.replaceChildren();
			return false;
		}
		const prevAuth = !!S.configSnapshot?.serve?.token;
		if (j.config) S.configData = j.config;
		S.configSnapshot = JSON.parse(JSON.stringify(S.configData));
		const templateSave = await saveTemplatesIfDirty();
		if (!templateSave.ok) {
			lastSavePartial = true;
			S.configDirty = true;
			const summary = templateSave.summary || templateSave.error;
			S.configErrors = [summary];
			showTemplateSaveErrors(
				templateSave.kind || 'all',
				templateSave.error,
			);
			if (out) out.replaceChildren();
			setBarLabel(
				templateSave.savedKinds?.length
					? 'Changes partly saved'
					: 'Config saved',
			);
			setBarStatus(`${esc(summary)}`, true, templateSave.technical || '');
			updateConfigSaveBar();
			if (!document.querySelector('#modal.open')) {
				const firstInvalid = [
					...document.querySelectorAll(
						'#configPane [data-validation-invalid]',
					),
				].find((el) => el.offsetParent !== null);
				if (firstInvalid) {
					firstInvalid.focus({ preventScroll: true });
					firstInvalid.scrollIntoView?.({ block: 'center' });
				}
			}
			return false;
		}
		S.configDirty = false;
		try {
			updateChrome();
		} catch {}
		if (S.configSection === 'notifications' || S.configSection === 'notify')
			resetNotifyTrackingAfterSave();
		refreshNetworkExtras?.();
		try {
			applyTheme(resolveTheme());
		} catch {}
		refreshDiscoveryDom();
		document.getElementById('cfg-apply-result')?.replaceChildren();
		updatePolicyLiveSummary(
			document.querySelector('[data-automation-tabpane="policy"]') ||
				pane,
		);
		const nextAuth = !!S.configData.serve?.token;
		const savedMsg =
			'Changes saved' +
			(prevAuth !== nextAuth
				? ` — auth ${nextAuth ? 'enabled' : 'disabled'} (reload to apply)`
				: '');
		setStatus(savedMsg);
		const repoOut = pane?.querySelector('[data-save-out]');
		if (repoOut) repoOut.textContent = 'Saved';
		updateConfigSaveBar();
		if (S.configSection === 'raw') {
			rawJsonInvalid = false;
			updateRawEditorStatus();
		}
		if (!document.querySelector('#modal.open')) {
			let target = null;
			if (
				lastConfigField &&
				lastConfigField.isConnected &&
				!lastConfigField.disabled &&
				lastConfigField.offsetParent !== null
			)
				target = lastConfigField;
			if (!target)
				target = document.querySelector(
					'#configPane .config-tab.active',
				);
			if (!target) {
				target = document.querySelector(
					'#configPane .config-section-head h1, #configPane .config__repo-detail-name',
				);
				if (target && !target.hasAttribute('tabindex'))
					target.setAttribute('tabindex', '-1');
			}
			if (target) {
				try {
					target.focus({ preventScroll: true });
				} catch {}
			}
		}
		showToast(savedMsg, 2500);
		checkAuth();
		return true;
	} catch (e) {
		S.configErrors = [e.message || String(e)];
		setStatus(`Save failed: ${esc(e.message)}`, true);
		return false;
	}
}
