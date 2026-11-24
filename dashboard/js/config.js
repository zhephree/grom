// config.js — config views (rail, sections, save) (GH #115: split from dashboard/index.html).
import { S, $app } from './state.js';
import { esc, mdToHtml, normalizeMergeConfigClient } from './utils.js';
import {
	THEME_KEY,
	resolveTheme,
	resolveSource,
	themeCaption,
	applyTheme,
} from './theme.js';
import {
	resolvePalette,
	resolvePaletteSource,
	paletteCaption,
	paletteLabel,
	applyPalette,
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
import { updateChrome, showToast } from './chrome.js';
import { load } from './overview-store.js';
import {
	SCAN_CATEGORIES,
	SCAN_CATEGORY_KEYS,
	SEVERITY_LEVELS,
} from './scan-categories.js';
import { checkAuth } from './auth.js';
import { scheduleDockUpdate } from './bottom-dock.js';

export function cfgLabel(t) {
	return `<label class="config-label">${t}</label>`;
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
	]);
	pane.querySelectorAll('input, select, textarea').forEach((el) => {
		if (el.id && skip.has(el.id)) return;
		const key = configKeyForEl(el);
		if (!key) return;
		const lab = el.previousElementSibling;
		if (
			!lab ||
			!lab.classList ||
			!lab.classList.contains('config-label') ||
			lab.querySelector('.field-key')
		)
			return;
		const b = document.createElement('button');
		b.type = 'button';
		b.className = 'field-key';
		b.title = 'Copy config key';
		b.dataset.key = key;
		b.innerHTML = `<span>${esc(key)}</span><span aria-hidden="true">⧉</span>`;
		b.addEventListener('click', async (e) => {
			e.stopPropagation();
			try {
				await navigator.clipboard.writeText(key);
				showToast('Copied ' + key);
			} catch {
				showToast('Copy failed');
			}
		});
		lab.appendChild(b);
	});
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
	$app.innerHTML = `<div class="config-wrap"><div class="config-rail" id="configRail" role="tablist" aria-label="Config sections"></div><div class="config-pane" id="configPane"><div class="meta">Loading config…</div></div></div>`;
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
	const railItem = (id, label) =>
		`<div class="config-rail-item ${S.configSection === id && !S.configRepo ? 'active' : ''}" data-config-section="${id}" role="tab" aria-selected="${S.configSection === id && !S.configRepo}" tabindex="0">${label}</div>`;
	let h = `<div class="config-rail-group">Source</div>`;
	h += railItem('discovery', 'Discovery');
	h += `<div class="config-rail-group">Intelligence</div>`;
	h += railItem('automation', 'Automation');
	h += railItem('scanning', 'Scanning');
	h += `<div class="config-rail-group">Platform</div>`;
	h += railItem('notifications', 'Notifications');
	h += railItem('network', 'Network');
	h += `<div class="config-rail-group">Display</div>`;
	h += railItem('appearance', 'Appearance');
	h += `<div class="config-rail-group">System</div>`;
	{
		const activeTasks = (S.tasksCache || []).filter(
			(t) => t.status === 'running' || t.status === 'queued',
		).length;
		const badge = `<span class="rail-count${activeTasks ? '' : ' is-dim'}">${activeTasks}</span>`;
		const isTasks = S.view === 'tasks';
		h += `<div class="config-rail-item ${isTasks ? 'active' : ''}" data-config-tasks role="tab" aria-selected="${isTasks}" tabindex="0">Tasks ${badge}</div>`;
		const isShell = S.configSection === 'shell' && S.view !== 'tasks';
		h += `<div class="config-rail-item ${isShell ? 'active' : ''}" data-config-shell role="tab" aria-selected="${isShell}" tabindex="0">Shell log</div>`;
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
		h += `<div class="config-rail-item ${active ? 'active' : ''}" data-config-section="repos" data-config-repo="${esc(repo)}" role="tab" aria-selected="${active}" tabindex="0" title="${esc(repo)}"><span class="config__repo-name config__repo-name--ellipsis">${esc(repo)}</span></div>`;
	}
	const total = S.overview
		? S.overview.repos.length
		: Object.keys(S.configData.repos || {}).length;
	const listActive = S.configSection === 'repos' && !S.configRepo;
	if (total > 5)
		h += `<div class="config-rail-item ${listActive ? 'active' : ''}" data-config-section="repos" role="tab" aria-selected="${listActive}" tabindex="0">More… →</div>`;
	else
		h += `<div class="config-rail-item ${listActive ? 'active' : ''}" data-config-section="repos" role="tab" aria-selected="${listActive}" tabindex="0">All repos →</div>`;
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
		(S.configSection === 'shell' ? '' : cfgAdvancedHtml()) +
		`<div id="config-pane-out"></div>`;
	updateConfigSaveBar();
	wireConfigSection();
	if (S.configSection === 'shell') wireShellLog();
	else stopShellPoll();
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
	return `<div class="config-section-head"><h2>Discovery</h2><div class="meta">Scan roots · hosts · defaults</div></div><div class="config-card"><h4>Scan roots</h4><div class="meta">one per line · depth 4</div>${cfgLabel('scanRoots')}<textarea id="cfg-scanRoots" class="config-input config__textarea--tall">${esc((S.configData.scanRoots || []).join('\n'))}</textarea></div>
  <div class="config-card config__card--spaced"><h4>Hosts</h4><div class="meta">host = scm</div>${cfgLabel('hosts')}<textarea id="cfg-hosts" placeholder="gitlab.myco.com=gitlab&#10;codeberg.org=forgejo" class="config-input config__textarea--tall">${esc(hostsLines)}</textarea></div>
  <div class="config-card config-card--divided config__card--spaced"><h4>Defaults</h4><div class="config__grid--2col"><div>${cfgLabel('bugs source')}<select id="cfg-defaults-bugs" class="config-input"><option value="github" ${dBugs === 'github' ? 'selected' : ''}>github (issues)</option><option value="gitlab" ${dBugs === 'gitlab' ? 'selected' : ''}>gitlab (issues)</option><option value="detail" ${dBugs === 'detail' ? 'selected' : ''}>detail</option><option value="forgejo" ${dBugs === 'forgejo' ? 'selected' : ''}>forgejo</option></select></div><div>${cfgLabel('scm')}<select id="cfg-defaults-scm" class="config-input"><option value="github" ${dScm === 'github' ? 'selected' : ''}>github</option><option value="gitlab" ${dScm === 'gitlab' ? 'selected' : ''}>gitlab</option><option value="bitbucket" ${dScm === 'bitbucket' ? 'selected' : ''}>bitbucket</option><option value="forgejo" ${dScm === 'forgejo' ? 'selected' : ''}>forgejo</option></select></div></div><div class="config__grid--2col-spaced"><div class="config__toggle-row"><label class="switch"><input type="checkbox" id="cfg-defaults-autoDiscover" aria-label="Auto-discover repos" ${dAuto ? 'checked' : ''}><span class="switch-slider"></span></label><span class="config__toggle-label">${dAuto ? 'autoDiscover on' : 'autoDiscover off'}</span></div><div>${cfgLabel('maxAutoDiscovered')}<input id="cfg-defaults-max" type="number" min="0" value="${esc(String(dMax))}" class="config-input"></div></div><div class="config__toggle-row"><label class="switch"><input type="checkbox" id="cfg-defaults-mergeBlock" aria-label="Block merge on changes requested" ${dMergeBlock ? 'checked' : ''}><span class="switch-slider"></span></label><span class="config__toggle-label">block merge on changes-requested</span></div><div class="config__grid--2col-spaced"><div>${cfgLabel('auto-merge risk')}<select id="cfg-defaults-autoMergeRisk" class="config-input"><option value="off" ${dAutoMergeRisk === 'off' ? 'selected' : ''}>off</option><option value="low" ${dAutoMergeRisk === 'low' ? 'selected' : ''}>low only</option><option value="medium" ${dAutoMergeRisk === 'medium' ? 'selected' : ''}>low + medium</option><option value="high" ${dAutoMergeRisk === 'high' ? 'selected' : ''}>all risks</option></select></div><div class="meta config__hint">queues auto-merge when risk is at/below threshold (pending → green, bitbucket unsupported)</div></div><div class="config__toggle-row"><label class="switch"><input type="checkbox" id="cfg-defaults-includeScmIssues" aria-label="Include SCM issues" ${dIncludeScm ? 'checked' : ''}><span class="switch-slider"></span></label><span class="config__toggle-label">include SCM issues</span></div><div class="meta config__hint">opt-in — also pulls orphan github/gitlab/forgejo issues when bugs != scm (mirrors suppressed)</div><div class="config__toggle-row"><label class="switch"><input type="checkbox" id="cfg-defaults-includeGromIssues" aria-label="Include grom issues" ${dIncludeGrom ? 'checked' : ''}><span class="switch-slider"></span></label><span class="config__toggle-label">include grom issues</span></div><div class="meta config__hint">on — unions local grom issues into every queue unless primary is grom</div><div class="config__grid--2col-spaced"><div>${cfgLabel('issueSync mode')}<select id="cfg-defaults-issueSyncMode" class="config-input"><option value="local" ${dSyncMode === 'local' ? 'selected' : ''}>local</option><option value="sidecar" ${dSyncMode === 'sidecar' ? 'selected' : ''}>sidecar</option><option value="in-repo" ${dSyncMode === 'in-repo' ? 'selected' : ''}>in-repo</option></select></div><div>${cfgLabel('sync repo')}<input id="cfg-defaults-issueSyncRepo" value="${esc(dSyncRepo)}" placeholder="acme/grom-issues" class="config-input"></div><div>${cfgLabel('interval (min)')}<input id="cfg-defaults-issueSyncInterval" type="number" min="5" value="${esc(String(dSyncInterval))}" class="config-input"></div></div><div class="repo__section--spaced"><button class="btn btn--edge" id="cfg-apply-all">Apply to all repos</button></div></div>
  <div class="config-card config__card--spaced${(scan.ignorePatterns || []).length ? '' : ' is-empty'}"><h4>Ignore</h4>${cfgLabel('scan.ignorePatterns')}<textarea id="cfg-scan-ignore" class="config-input config__textarea--ignore">${esc((scan.ignorePatterns || []).join('\n'))}</textarea></div>`;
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
	return `<div class="config-section-head"><h2>◈ Automation</h2><div class="meta">Agents, models, verifiers in one hub.</div></div>
  <div class="config-tabs" role="tablist" aria-label="Automation">${autoTab('agents', 'Agents')}${autoTab('templates', 'Templates')}${autoTab('scan', 'Scan &amp; verify')}</div><div data-automation-tabpane="agents"${at === 'agents' ? '' : ' class="is-hidden"'}><div class="config__automation-stack"><div class="config-card config-card--divided"><h4>Autofix agent</h4><div>${cfgLabel('preset')}<select id="cfg-agent-preset" class="config-input">${agentOpts}</select></div><div>${cfgLabel('command')}<input id="cfg-agent-command" value="${esc(curAgent.command)}" class="config-input"></div><div class="repo__section--spaced">${cfgLabel('args (one per line)')}<textarea id="cfg-agent-args" class="config-input config__textarea--args">${esc((curAgent.args || ['{prompt}']).join('\n'))}</textarea></div><div class="repo__section--spaced">${cfgLabel('cwd (blank = inherit grom’s cwd)')}<input id="cfg-agent-cwd" value="${esc(curAgent.cwd || '')}" placeholder="{worktree}" class="config-input"></div><div class="mono config__code-note">Placeholders:<br>${ph}</div><div class="config__grid--2col"><div>${cfgLabel('autofix model (blank = agent default)')}<input id="cfg-defaults-autofixModel" value="${esc(dAutofixModel)}" placeholder="anthropic/claude-haiku-4.5 or leave blank" class="config-input"></div><div>${cfgLabel('autofix timeout')}<input id="cfg-defaults-autofixTimeout" value="${esc(dAutofixTimeout)}" placeholder="15m" class="config-input"></div></div><div class="config__grid--2col"><div>${cfgLabel('pr generate model (blank = autofix)')}<input id="cfg-defaults-prGenerateModel" value="${esc(dPrGenerateModel)}" placeholder="inherit autofix model" class="config-input input--inherit"></div><div>${cfgLabel('issue generate model (blank = autofix)')}<input id="cfg-defaults-issueGenerateModel" value="${esc(dIssueGenerateModel)}" placeholder="inherit autofix model" class="config-input input--inherit"></div></div></div><div class="config-card config-card--divided"><h4>Agent skill</h4><div class="meta config__code-note">Installs the grom skill for your chosen autofix agent.</div><div><button class="btn primary btn--slim" id="cfg-skill-install">Install skill</button> <span class="meta" id="cfg-skill-note"></span></div></div></div></div>
  <div data-automation-tabpane="templates"${at === 'templates' ? '' : ' class="is-hidden"'}><div class="config__automation-stack"><div class="config-card config-card--divided"><h4>Generation templates</h4><div class="meta config__code-note">Markdown — shapes what the model writes when you hit Generate.</div><div>${cfgLabel('pr template')}<textarea id="cfg-tpl-pr" rows="8" class="config-input" placeholder="Leave blank for default — Summary / Changes / Testing"></textarea><div class="markdown config__tpl-preview" id="cfg-tpl-pr-preview" aria-label="PR template preview"></div></div><div>${cfgLabel('issue template')}<textarea id="cfg-tpl-issues" rows="8" class="config-input" placeholder="Leave blank — Description / Expected / Repro"></textarea><div class="markdown config__tpl-preview" id="cfg-tpl-issues-preview" aria-label="Issue template preview"></div></div><div class="meta config__code-note">Available context — already sent to the model, so templates only shape the body:<br><span class="config__placeholder-item"><span class="pr__strong">PR template</span> repo, head → base, last 5 commits, stat, diff (first 2000 chars), repo conventions (AGENTS.md), auto-closes footer</span><span class="config__placeholder-item"><span class="pr__strong">Issue template</span> repo, title, repo conventions (AGENTS.md)</span></div><div><button class="btn primary btn--slim" id="cfg-tpl-save">Save templates</button> <span class="meta" id="cfg-tpl-note"></span></div></div></div></div>
  <div data-automation-tabpane="scan"${at === 'scan' ? '' : ' class="is-hidden"'}><div class="config__automation-grid"><div class="config-card config-card--divided"><h4>Scan agent</h4><div>${cfgLabel('preset')}<select id="cfg-scan-preset" class="config-input">${scanPresetOpts}</select></div><div>${cfgLabel('command')}<input id="cfg-scan-command" value="${esc(scanAgentCmd)}" class="config-input"></div><div class="repo__section--spaced">${cfgLabel('args (one per line)')}<textarea id="cfg-scan-args" class="config-input config__textarea--short">${esc(scanAgentArgs)}</textarea></div><div class="mono config__code-note">Placeholders:<br>${scanPh}</div><div class="repo__section--spaced">${cfgLabel('scan model (dashed = inherit agent default)')}<input id="cfg-scan-model" value="${esc(scan.model || '')}" placeholder="agent default" class="config-input input--inherit"></div></div>
  <div class="config-card config-card--divided"><h4>Verifier</h4><div class="config__grid--2col"><div>${cfgLabel('model')}<input id="cfg-scan-verifierModel" value="${esc(scan.verifierModel || '')}" placeholder="leave blank to disable" class="config-input"></div><div>${cfgLabel('batch')}<select id="cfg-scan-verifierBatch" class="config-input"><option value="true" ${scan.verifierBatch !== false ? 'selected' : ''}>batch 5 (default)</option><option value="false" ${scan.verifierBatch === false ? 'selected' : ''}>per-candidate (still batch 5)</option></select></div></div><div class="config__grid--2col"><div>${cfgLabel('endpoint (blank = auto)')}<input id="cfg-scan-verifierEndpoint" value="${esc(scan.verifierEndpoint || '')}" placeholder="auto — e.g. https://openrouter.ai/api/alpha/decisions" class="config-input input--inherit"></div><div>${cfgLabel('key env (blank = auto)')}<input id="cfg-scan-verifierApiKeyEnv" value="${esc(scan.verifierApiKeyEnv || '')}" placeholder="auto — e.g. OPENROUTER_API_KEY" class="config-input input--inherit"></div></div><div class="meta config__field-note">leave blank to disable. Any gateway: set endpoint + key env + model. Leave blank for auto (<span class="mono">TYPESAFE_API_KEY</span> → <span class="mono">api.typesafe.ai</span>, else <span class="mono">OPENCODE_API_KEY</span> → <span class="mono">opencode.ai/inference/systemone</span>).</div></div></div></div>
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
		const action = v.action || d.action;
		return `<tr><td class="config__table-cell"><span class="mono config__category-name">${esc(k)}</span><div class="meta config__category-desc">${esc(meta.desc)}</div></td><td class="config__table-cell--center"><label class="switch"><input type="checkbox" data-scan-cat-enabled="${esc(k)}" aria-label="Enable scan category ${esc(k)}" ${v.enabled ? 'checked' : ''}><span class="switch-slider"></span></label></td><td class="config__table-cell"><select data-scan-cat-schedule="${esc(k)}" class="config-input config__table-select"><option value="diff-and-full" ${v.schedule === 'diff-and-full' ? 'selected' : ''}>diff + full</option><option value="full-only" ${v.schedule === 'full-only' ? 'selected' : ''}>full only</option><option value="diff-only" ${v.schedule === 'diff-only' ? 'selected' : ''}>diff only</option><option value="off" ${v.schedule === 'off' ? 'selected' : ''}>off</option></select></td><td class="config__table-cell"><select data-scan-cat-action="${esc(k)}" class="config-input config__table-select"><option value="pr" ${action === 'pr' ? 'selected' : ''}>pr</option><option value="issue" ${action === 'issue' ? 'selected' : ''}>issue</option></select></td></tr>`;
	}
	const catRows = SCAN_CATEGORIES.map((c) =>
		catRow(c.key, { label: c.label, desc: c.desc }),
	).join('');
	const extraCats = Object.keys(cats)
		.filter((k) => !SCAN_CATEGORY_KEYS.includes(k))
		.map((k) => {
			const v = cats[k];
			const action = v.action || 'issue';
			return `<tr><td class="config__table-cell"><span class="mono config__table-key">${esc(k)}</span></td><td class="config__table-cell--center"><label class="switch"><input type="checkbox" data-scan-cat-enabled="${esc(k)}" aria-label="Enable scan category ${esc(k)}" ${v.enabled ? 'checked' : ''}><span class="switch-slider"></span></label></td><td class="config__table-cell"><select data-scan-cat-schedule="${esc(k)}" class="config-input config__table-select"><option value="diff-and-full" ${v.schedule === 'diff-and-full' ? 'selected' : ''}>diff + full</option><option value="full-only" ${v.schedule === 'full-only' ? 'selected' : ''}>full only</option><option value="diff-only" ${v.schedule === 'diff-only' ? 'selected' : ''}>diff only</option><option value="off" ${v.schedule === 'off' ? 'selected' : ''}>off</option></select></td><td class="config__table-cell"><select data-scan-cat-action="${esc(k)}" class="config-input config__table-select"><option value="pr" ${action === 'pr' ? 'selected' : ''}>pr</option><option value="issue" ${action === 'issue' ? 'selected' : ''}>issue</option></select></td></tr>`;
		})
		.join('');
	function advRow(k, labelHtml) {
		const v = cats[k] || {};
		const minConf =
			v.minConfidence || CAT_DEFAULTS[k]?.minConfidence || 'medium';
		const minSev = v.minSeverity || '';
		const minSevOpts = [['', 'none'], ...SEVERITY_LEVELS.map((s) => [s, s])]
			.map(
				([val, text]) =>
					`<option value="${val}" ${minSev === val ? 'selected' : ''}>${text}</option>`,
			)
			.join('');
		const vModel = v.verifierModel || '';
		const vBatch = v.verifierBatch !== false;
		return `<tr><td class="config__table-cell">${labelHtml}</td><td class="config__table-cell"><select data-scan-cat-minconf="${esc(k)}" class="config-input config__table-select"><option value="high" ${minConf === 'high' ? 'selected' : ''}>high</option><option value="medium" ${minConf === 'medium' ? 'selected' : ''}>medium</option><option value="low" ${minConf === 'low' ? 'selected' : ''}>low</option></select></td><td class="config__table-cell"><select data-scan-cat-minsev="${esc(k)}" class="config-input config__table-select">${minSevOpts}</select></td><td class="config__table-cell"><input data-scan-cat-verifier="${esc(k)}" value="${esc(vModel)}" placeholder="inherit (global ${esc(scan.verifierModel || 'off')})" class="config-input config__table-input"></td><td class="config__table-cell"><select data-scan-cat-vbatch="${esc(k)}" class="config-input config__table-input"><option value="true" ${vBatch ? 'selected' : ''}>batch 5</option><option value="false" ${!vBatch ? 'selected' : ''}>per-candidate</option></select></td></tr>`;
	}
	const advRows = [
		...SCAN_CATEGORIES.map((c) => [
			c.key,
			`<span class="mono config__category-name">${esc(c.key)}</span>`,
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
  <div class="config-section-head"><h2>Scanning</h2><label class="switch"><input type="checkbox" id="cfg-scan-enabled" aria-label="Enable scan" ${scan.enabled ? 'checked' : ''}><span class="switch-slider"></span></label><span class="config__toggle-label">${scan.enabled ? 'Enabled' : 'Disabled'}</span></div>
  <div class="config-card config-card--divided config__card--spaced"><div class="meta config__card-desc">Progressive, chunked scan staged locally — promote to GitHub/Forgejo, autofix, or dismiss. Daemon runs inside <span class="mono">serve</span> (30s check, respects interval).</div>
    <div class="config__toggle-row"><label class="switch"><input type="checkbox" id="cfg-scan-keepPromoted" aria-label="Keep promoted findings in queue" ${scan.keepPromoted ? 'checked' : ''}><span class="switch-slider"></span></label><span class="config__toggle-label">Keep promoted in queue</span><span class="meta config__toggle-note">Detail repos keep GitHub promotions visible until closed/merged</span></div>
    <div class="config-cols-3"><div>${cfgLabel('daemon interval (min)')}<input id="cfg-scan-interval" type="number" min="5" value="${esc(String(scan.daemon?.intervalMinutes || 60))}" class="config-input"></div><div>${cfgLabel('chunk size (files)')}<input id="cfg-scan-chunk" type="number" min="1" value="${esc(String(scan.daemon?.chunkSize || 50))}" class="config-input"></div><div>${cfgLabel('max per tick')}<input id="cfg-scan-max" type="number" min="1" value="${esc(String(scan.maxFindingsPerScan || 5))}" class="config-input"></div></div>
    <div class="config__section--spaced"><h4 class="config__table-title">Categories</h4><table class="config__table"><thead><tr class="config__table-head-row"><th class="config__table-head">Category</th><th class="config__table-head--center">On</th><th class="config__table-head">Schedule</th><th class="config__table-head">Action</th></tr></thead><tbody>${catRows}${extraCats}</tbody></table><div class="meta config__table-note">diff = changed files (push/PR), full = chunked full scan. Doc drift is cheap; dead code conservatively flags unused exports. Action pr opens a PR directly, issue stages to inbox.</div></div>
  </div>
  <details class="config-card config__card--spaced" id="cfg-scan-advanced"><summary>Advanced — limits & per-category overrides</summary><div class="config__grid--2col-spaced"><div>${cfgLabel('max PRs/day')}<input id="cfg-scan-maxPRsPerDay" type="number" min="1" value="${esc(String(limits.maxPRsPerDay || 3))}" class="config-input"></div><div>${cfgLabel('max PRs/tick')}<input id="cfg-scan-maxPRsPerTick" type="number" min="1" value="${esc(String(limits.maxPRsPerTick || 2))}" class="config-input"></div></div><div class="meta config__field-note">per-repo UTC counters in <span class="mono">scan/&lt;repo&gt;/pr-state.json</span></div>
  <div class="config__section--spaced"><table class="config__table"><thead><tr class="config__table-head-row"><th class="config__table-head">Category</th><th class="config__table-head">Min conf</th><th class="config__table-head">Min sev</th><th class="config__table-head">Verifier</th><th class="config__table-head">Batch</th></tr></thead><tbody>${advRows}</tbody></table><div class="meta config__table-note">Min confidence gates staging. Min sev drops findings below the severity floor (none = keep all). Verifier empty = inherit Automation hub global.</div></div></details>`;
}

export function cfgNetworkHtml() {
	const serve = S.configData.serve || { host: '127.0.0.1', port: 4747 };
	const hosts = S.configData.hosts || {};
	const hostsLines = Object.entries(hosts)
		.map(([h, s]) => `${h}=${s}`)
		.join('\n');
	const tokenMasked = serve.token ? '••••••••••••••••' : '';
	const tokenHasValue = !!serve.token;
	const mcp = S.configData.mcp || { enabled: false };
	const mcpOn = mcp.enabled === true;
	return `<div class="config-section-head"><h2>Network</h2></div><div class="config-card config-card--divided"><div class="config__grid--2col"><div>${cfgLabel('serve.host')}<input id="cfg-serve-host" value="${esc(serve.host || '127.0.0.1')}" placeholder="127.0.0.1" class="config-input"><div class="meta config__hint">Use <span class="mono">127.0.0.1</span> (loopback) or <span class="mono">0.0.0.0</span> via proxy. Flag <span class="mono">--host</span> / <span class="mono">GROM_HOST</span> overrides.</div></div><div>${cfgLabel('serve.port')}<input id="cfg-serve-port" type="number" min="1" max="65535" value="${esc(String(serve.port || 4747))}" class="config-input"><div class="meta config__hint"><span class="mono">GROM_PORT</span> / <span class="mono">--port</span> overrides.</div></div></div><div class="config__card--spaced">${cfgLabel('serve.token')} <div class="repo__status-row"><input id="cfg-serve-token" type="password" value="" placeholder="${tokenHasValue ? tokenMasked + ' (saved) — enter new to replace' : 'leave empty to disable — prefer GROM_TOKEN env (≥16 chars)'}" class="config-input config__token-input" autocomplete="off"><button class="btn config__token-generate" id="cfg-serve-token-generate" type="button">Generate</button>${tokenHasValue ? `<label class="config__token-clear"><input type="checkbox" id="cfg-serve-token-clear"> clear</label>` : ''}</div><div class="meta config__hint">${tokenHasValue ? '<span class="config__token-set">● token set in file</span> — env <span class="mono">GROM_TOKEN</span> wins if set. Check clear + save to remove. <span class="mono">Generate</span> fills a 64-hex token — save to persist.' : 'Opt-in auth for VPS: all <span class="mono">/api/*</span> + dashboard require bearer or cookie except <span class="mono">/api/health</span>. <span class="mono">Generate</span> creates 64-hex (same as <span class="mono">openssl rand -hex 32</span>). Prefer <span class="mono">GROM_TOKEN</span> env over file.'} Direct loopback without proxy headers still bypasses.</div></div></div><div class="config-card config__card--spaced"><h4>MCP server</h4><div class="config__toggle-row"><label class="switch"><input type="checkbox" id="cfg-mcp-enabled" aria-label="Enable MCP server" ${mcpOn ? 'checked' : ''}><span class="switch-slider"></span></label><span class="config__toggle-label">${mcpOn ? 'Enabled' : 'Disabled'}</span></div><div class="meta config__hint">When off, agents use the CLI instead.</div></div>`;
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
	return `<div class="config-section-head"><h2>Notifications</h2></div><div class="config-card config-card--divided"><div class="meta config__notify-desc">Global <span class="mono">notify</span>. Per-repo <span class="mono">repos[repo].notify</span> overrides. Precedence <span class="mono">repos[repo].notify ?? config.notify ?? "auto"</span>. Failures → <span class="mono">~/.cache/grom/notify.log</span>.</div><div class="mono config__code-note">Placeholders:<br>${notifyPlaceholders}</div>${cfgLabel('type')}<select id="cfg-notify-type" class="config-input"><option value="auto" ${notifyType === 'auto' ? 'selected' : ''}>auto — osascript → notify-send → noop</option><option value="off" ${notifyType === 'off' ? 'selected' : ''}>off — disabled</option><option value="command" ${notifyType === 'command' ? 'selected' : ''}>command — shell (bash -c)</option><option value="exec" ${notifyType === 'exec' ? 'selected' : ''}>exec — direct binary</option><option value="webhook" ${notifyType === 'webhook' ? 'selected' : ''}>webhook — HTTP POST</option><option value="script" ${notifyType === 'script' ? 'selected' : ''}>script — file</option><option value="custom" ${showRaw ? 'selected' : ''}>custom — raw JSON</option></select><div id="cfg-notify-hints" class="meta pr__spaced-block"></div><div id="cfg-notify-fields"></div></div><div class="config-card config__card--spaced"><h4>Per-repo notify</h4><div class="meta config__card-hint">Edit a repo → <span class="mono">notify</span> to override. Current global shown below — leave per-repo blank to inherit.</div><div class="mono config__notify-current">Current global: <span class="pr__strong">${esc(typeof n === 'string' ? n : n == null ? 'null' : JSON.stringify(n))}</span></div></div>`;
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
		const cmd = document.getElementById('cfg-notify-cmd')?.value || '';
		return { type: 'command', cmd };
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
		return { type: 'exec', command, ...(args.length ? { args } : {}) };
	}
	if (t === 'webhook') {
		const url =
			document.getElementById('cfg-notify-webhook-url')?.value.trim() ||
			'';
		const method =
			document
				.getElementById('cfg-notify-webhook-method')
				?.value.trim() || 'POST';
		const body =
			document.getElementById('cfg-notify-webhook-body')?.value || '';
		let headers = null;
		try {
			const h = document
				.getElementById('cfg-notify-webhook-headers')
				?.value.trim();
			if (h) headers = JSON.parse(h);
		} catch {}
		const out = { type: 'webhook', url };
		if (method && method !== 'POST') out.method = method;
		if (headers) out.headers = headers;
		if (body) out.body = body;
		return out;
	}
	if (t === 'script') {
		const p =
			document.getElementById('cfg-notify-script-path')?.value.trim() ||
			'';
		return { type: 'script', path: p };
	}
	return 'auto';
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
	let html = '';
	let hint = '';
	if (curType === 'auto')
		hint =
			'Probes <span class="mono">osascript</span> then <span class="mono">notify-send</span>, else no-op. Works on macOS and Linux.';
	else if (curType === 'off') hint = 'No notifications.';
	else if (curType === 'command') {
		const cmd = isObj && n.type === 'command' ? n.cmd || '' : '';
		html = `${cfgLabel('cmd (bash -c, placeholders allowed)')}<input id="cfg-notify-cmd" value="${esc(cmd)}" placeholder="notify-send '{title}' '{message}'" class="config-input"><div class="meta config__hint">Shell — prefer <span class="mono">exec</span> to avoid injection.</div>`;
		hint =
			"Example: <span class=\"mono\">notify-send '{title}' '{message}'</span> or <span class=\"mono\">curl -X POST ... '{repo}'</span>";
	} else if (curType === 'exec') {
		const command = isObj && n.type === 'exec' ? n.command || '' : '';
		const args =
			isObj && n.type === 'exec' && Array.isArray(n.args)
				? n.args.join('\n')
				: '';
		html = `${cfgLabel('command')}<input id="cfg-notify-exec-cmd" value="${esc(command)}" placeholder="/usr/bin/notify-send" class="config-input"><div class="repo__section--spaced">${cfgLabel('args (one per line, placeholders allowed)')}<textarea id="cfg-notify-exec-args" placeholder="{title}&#10;{message}" class="config-input config__textarea--short">${esc(args)}</textarea></div>`;
		hint = 'Direct exec via <span class="mono">execFile</span>, no shell.';
	} else if (curType === 'webhook') {
		const url = isObj && n.type === 'webhook' ? n.url || '' : '';
		const method =
			isObj && n.type === 'webhook' ? n.method || 'POST' : 'POST';
		const body = isObj && n.type === 'webhook' ? n.body || '' : '';
		const headers =
			isObj && n.type === 'webhook' && n.headers
				? JSON.stringify(n.headers, null, 2)
				: '';
		html = `${cfgLabel('url')}<input id="cfg-notify-webhook-url" value="${esc(url)}" placeholder="https://hooks.example.com/..." class="config-input"><div class="config__webhook-grid"><div>${cfgLabel('method')}<input id="cfg-notify-webhook-method" value="${esc(method)}" class="config-input"></div><div>${cfgLabel('headers (JSON)')}<textarea id="cfg-notify-webhook-headers" placeholder='{"Authorization":"Bearer ..."}' class="config-input config__textarea--short">${esc(headers)}</textarea></div></div><div class="repo__section--spaced">${cfgLabel('body (placeholders allowed, blank = JSON payload)')}<textarea id="cfg-notify-webhook-body" placeholder='{"text":"{title}: {message}"}' class="config-input config__textarea--short">${esc(body)}</textarea></div>`;
		hint =
			'5s timeout, failures → notify.log. Use <span class="mono">Authorization</span> via env-substituted wrapper, not plain config.';
	} else if (curType === 'script') {
		const p = isObj && n.type === 'script' ? n.path || '' : '';
		html = `${cfgLabel('path')}<input id="cfg-notify-script-path" value="${esc(p)}" placeholder="~/bin/hook.sh" class="config-input"><div class="meta config__hint">Executed with no args. Placeholders expanded in path.</div>`;
	} else if (curType === 'custom') {
		const raw =
			isObj && !['command', 'exec', 'webhook', 'script'].includes(n.type)
				? JSON.stringify(n, null, 2)
				: typeof n === 'string' && !['auto', 'off'].includes(n)
					? JSON.stringify(n, null, 2)
					: '';
		html = `${cfgLabel('raw JSON')}<textarea id="cfg-notify-raw" class="config-input config__raw-json">${esc(raw)}</textarea>`;
	}
	container.innerHTML = html;
	if (hints) hints.innerHTML = hint;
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
		['arrival', 'Arrivals', 'new-version banner appears'],
		['task', 'Tasks done', 'autofix and background tasks finish'],
	];
	const kindRows = kinds
		.map(
			([k, name, desc]) =>
				`<li class="sounds-row"><label class="switch"><input type="checkbox" id="cfg-sounds-${k}" ${p[k] ? 'checked' : ''} aria-label="Play sound for ${k}"><span class="switch-slider"></span></label><span class="sounds-row__text"><span class="sounds-row__name">${esc(name)}</span><span class="sounds-row__desc">${esc(desc)}</span></span><button class="btn btn--slim" data-sounds-preview="${k}" type="button">Preview</button></li>`,
		)
		.join('');
	const packSeg = ['subtle', 'playful']
		.map(
			(v) =>
				`<button class="theme-opt${p.pack === v ? ' active' : ''}" data-sounds-pack="${v}" role="tab" aria-selected="${p.pack === v}">${v === 'subtle' ? 'Subtle' : 'Playful'}</button>`,
		)
		.join('');
	return (
		`<div class="config-card theme-card sounds-card"><div class="sounds-head"><h4>Sounds</h4><label class="switch"><input type="checkbox" id="cfg-sounds-enabled" ${p.enabled ? 'checked' : ''} aria-label="Enable UI sounds"><span class="switch-slider"></span></label></div><div class="meta theme-caption" id="sounds-caption">${p.enabled ? 'On — subtle synthesized alerts (no audio files)' : 'Off — enable for subtle synthesized alerts'}</div>` +
		`<div class="theme-seg" role="tablist" aria-label="Sound pack">${packSeg}</div>` +
		`<div>${cfgLabel('Volume')}<input id="cfg-sounds-volume" class="sounds-volume" type="range" min="0" max="1" step="0.05" value="${esc(String(p.volume))}" aria-label="Sound volume"></div>` +
		`<div class="meta">Saves as the shared default and this browser override. Silent when the tab is hidden; reduced-motion stays silent unless enabled here.</div>` +
		`</div>` +
		`<div class="config-card theme-card sounds-card"><h4>Sound events</h4><ul class="sounds-list">${kindRows}</ul></div>`
	);
}

export function cfgAppearanceHtml() {
	const resolved = resolveTheme();
	const source = resolveSource();
	const opts = ['light', 'dark']
		.map((v) => {
			const active = resolved === v;
			const label = v === 'light' ? 'Light' : 'Dark';
			return `<button class="theme-opt${active ? ' active' : ''}" data-theme-opt="${v}" role="tab" aria-selected="${active}">${label}</button>`;
		})
		.join('');
	const showFollow = source !== 'system';
	const palette = resolvePalette();
	const paletteSource = resolvePaletteSource();
	const paletteOpts = ['classic', 'violet', 'ocean', 'ember']
		.map((v) => {
			const active = palette === v;
			const label = paletteLabel(v);
			return `<button class="theme-opt${active ? ' active' : ''}" data-palette-opt="${v}" role="tab" aria-selected="${active}">${esc(label)}</button>`;
		})
		.join('');
	const paletteFollow = paletteSource === 'local';
	const showNavStats = S.configData?.ui?.showNavStats !== false;
	return (
		`<div class="config-section-head"><h2>Appearance</h2><div class="meta">Theme · palette · sounds · queue stats · shared defaults</div></div>` +
		`<div class="config-card theme-card"><h4>Theme</h4><div class="theme-seg" role="tablist" aria-label="Theme">${opts}</div>` +
		`<div class="meta theme-caption" id="theme-caption">${esc(themeCaption())}</div>` +
		`<div class="meta">Unset means following the OS (Settings → Appearance). Picking a theme saves it as the shared default.</div>` +
		(showFollow
			? `<div><button class="btn" id="theme-follow">Follow system</button></div>`
			: '') +
		`</div>` +
		`<div class="config-card theme-card"><h4>Priority palette</h4><div class="theme-seg" role="tablist" aria-label="Priority palette">${paletteOpts}</div>` +
		`<div class="meta theme-caption" id="palette-caption">${esc(paletteCaption())}</div>` +
		`<div class="palette-preview" aria-label="Palette preview: P1, P2, P3, none, SEC"><span class="badge p1">P1</span><span class="badge p2">P2</span><span class="badge p3">P3</span><span class="badge none">none</span><span class="badge sec">SEC</span></div>` +
		`<div class="meta">Classic is the current traffic-light. Violet is lavender → deep purple, Ocean is cyan → indigo, Ember is amber → crimson. SEC stays red-ish per palette, none stays neutral.</div>` +
		(paletteFollow
			? `<div><button class="btn" id="palette-follow">Follow config</button></div>`
			: '') +
		`</div>` +
		cfgSoundsHtml() +
		`<div class="config-card theme-card"><h4>Queue stats</h4><label class="switch"><input type="checkbox" id="cfg-show-navstats" ${showNavStats ? 'checked' : ''} aria-label="Show queue stats on every page"><span class="switch-slider"></span></label><div class="meta theme-caption">Show the queue summary strip on every page (desktop). Off keeps it on Queue only.</div>` +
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
	const dep = v.deploy || {};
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
	return `<div class="config__repo-detail-head"><button class="btn config__repo-nav-btn" id="cfg-back-repos">← Repos</button><span class="mono config__repo-detail-name">${esc(repo)}</span><button class="btn btn--review config__repo-nav-btn" data-save-repo="${esc(repo)}">Save</button></div><div class="config-tabs" role="tablist"><div class="config-tab${t === 'overview' ? ' active' : ''}" data-config-tab="overview" role="tab" aria-selected="${t === 'overview'}" tabindex="0">Overview</div><div class="config-tab${t === 'deploy' ? ' active' : ''}" data-config-tab="deploy" role="tab" aria-selected="${t === 'deploy'}" tabindex="0">Deploy</div><div class="config-tab${t === 'automation' ? ' active' : ''}" data-config-tab="automation" role="tab" aria-selected="${t === 'automation'}" tabindex="0">Automation</div><div class="config-tab${t === 'scan' ? ' active' : ''}" data-config-tab="scan" role="tab" aria-selected="${t === 'scan'}" tabindex="0">Scan</div></div><div data-repo="${esc(repo)}"><div data-config-tabpane="overview"${t === 'overview' ? '' : ' class="is-hidden"'}><div class="config-overview"><div class="config-overview-col"><div class="config-card">${cfgLabel('Local path override')}<input data-f="path" value="${esc(v.path || '')}" class="config-input">${cfgLabel('reference key')}<input data-f="key" value="${esc(v.key || '')}" placeholder="derived from repo name" class="config-input"><div class="meta config__field-note">Canonical issue refs — GROM-g-12 style (grom-54). Empty = derived display key; repos without one fall back to owner/repo#id. 2-5 chars, uppercase, unique.</div><div class="config__grid--2col-spaced"><div>${cfgLabel('merge strategy')}<select data-f="merge" class="config-input"><option value="" ${!_mStrat ? 'selected' : ''}>squash (default)</option><option value="squash" ${_mStrat === 'squash' ? 'selected' : ''}>squash</option><option value="merge" ${_mStrat === 'merge' ? 'selected' : ''}>merge</option><option value="rebase" ${_mStrat === 'rebase' ? 'selected' : ''}>rebase</option></select></div><div>${cfgLabel('merge gate')}<label class="modal-check"><input type="checkbox" data-f="mergeBlock" ${_mBlock ? 'checked' : ''}> block on changes-requested</label></div><div>${cfgLabel('auto-merge risk')}<select data-f="mergeRisk" class="config-input"><option value="" ${!_mRisk || _mRisk === 'off' ? 'selected' : ''}>off (default)</option><option value="low" ${_mRisk === 'low' ? 'selected' : ''}>low only</option><option value="medium" ${_mRisk === 'medium' ? 'selected' : ''}>low + medium</option><option value="high" ${_mRisk === 'high' ? 'selected' : ''}>all risks</option></select></div></div></div><div class="config-card"><div class="config__repo-select-grid"><div>${cfgLabel('bugs source')}<select data-f="bugs" class="config-input${bugsVal ? '' : ' input--inherit'}"><option value="" ${!bugsVal ? 'selected' : ''}>default (${esc(dBugs)})</option><option value="github" ${bugsVal === 'github' ? 'selected' : ''}>github</option><option value="gitlab" ${bugsVal === 'gitlab' ? 'selected' : ''}>gitlab</option><option value="detail" ${bugsVal === 'detail' ? 'selected' : ''}>detail</option><option value="forgejo" ${bugsVal === 'forgejo' ? 'selected' : ''}>forgejo</option></select></div><div>${cfgLabel('scm')}<select data-f="scm" class="config-input${scmVal ? '' : ' input--inherit'}"><option value="" ${!scmVal ? 'selected' : ''}>default (${esc(dScm)})</option><option value="github" ${scmVal === 'github' ? 'selected' : ''}>github</option><option value="gitlab" ${scmVal === 'gitlab' ? 'selected' : ''}>gitlab</option><option value="bitbucket" ${scmVal === 'bitbucket' ? 'selected' : ''}>bitbucket</option><option value="forgejo" ${scmVal === 'forgejo' ? 'selected' : ''}>forgejo</option></select></div></div><div>${cfgLabel('include SCM issues')}<select data-f="includeScmIssues" class="config-input"><option value="" ${scmIssuesVal === '' ? 'selected' : ''}>inherit (global ${dIncludeScmRepo ? 'on' : 'off'})</option><option value="true" ${scmIssuesVal === 'true' ? 'selected' : ''}>on — pulls orphan github/gitlab/forgejo issues</option><option value="false" ${scmIssuesVal === 'false' ? 'selected' : ''}>off</option></select></div><div>${cfgLabel('include grom issues')}<select data-f="includeGromIssues" class="config-input"><option value="" ${gromIssuesVal === '' ? 'selected' : ''}>inherit (global ${dIncludeGromRepo ? 'on' : 'off'})</option><option value="true" ${gromIssuesVal === 'true' ? 'selected' : ''}>on — unions local grom issues</option><option value="false" ${gromIssuesVal === 'false' ? 'selected' : ''}>off</option></select></div><div class="config__grid--2col-spaced"><div>${cfgLabel('issueSync mode')}<select data-f="issueSyncMode" class="config-input"><option value="" ${!syncModeVal ? 'selected' : ''}>inherit (global ${esc(dSyncMode)})</option><option value="local" ${syncModeVal === 'local' ? 'selected' : ''}>local</option><option value="sidecar" ${syncModeVal === 'sidecar' ? 'selected' : ''}>sidecar</option><option value="in-repo" ${syncModeVal === 'in-repo' ? 'selected' : ''}>in-repo</option></select></div><div>${cfgLabel('sync repo')}<input data-f="issueSyncRepo" value="${esc(syncRepoVal)}" placeholder="acme/grom-issues" class="config-input"></div><div>${cfgLabel('interval (min)')}<input data-f="issueSyncInterval" value="${esc(String(syncIntVal))}" type="number" min="5" class="config-input"></div></div></div><div class="config-card"><div class="repo__section--spaced">${cfgLabel('priorityLabels (json, e.g. {"p0":"P1"})')}<input data-f="priorityLabels" value="${esc(prioStr)}" placeholder='{"p0":"P1"}' class="config-input"><div data-prio-error class="mono field-err is-hidden"></div></div><div class="repo__section--spaced">${cfgLabel('notify override (blank = use global)')}<textarea data-f="notify" placeholder='auto or {"type":"webhook","url":"https://..."}' class="config-input config__textarea--short">${esc(v.notify ? (typeof v.notify === 'string' ? v.notify : JSON.stringify(v.notify, null, 2)) : '')}</textarea><div class="meta config__field-note">Leave blank to use global. Examples: <span class="mono">auto</span>, <span class="mono">off</span>, <span class="mono">{"type":"command","cmd":"notify-send '{title}'"}</span>, <span class="mono">{"type":"webhook","url":"https://"}</span></div></div>
</div></div><div class="config-overview-col"><div class="config-card config-card--link" data-goto-tab="automation" role="link" tabindex="0"><h4>Automation</h4>${cfgLabel('autofix model')}<div class="config-input${v.autofixModel ? '' : ' input--inherit'}">${v.autofixModel ? esc(v.autofixModel) : 'inherit (global ' + esc(dflts.autofixModel || 'agent default') + ')'}</div>${cfgLabel('autofix timeout')}<div class="config-input${v.autofixTimeout ? '' : ' input--inherit'}">${v.autofixTimeout ? esc(v.autofixTimeout) : 'inherit (global ' + esc(dflts.autofixTimeout || '15m') + ')'}</div><div class="meta">${autoN === 1 && v.autofixModel ? 'only this field is overridden' : autoN ? 'overridden fields show values — rest inherits the hub' : 'inherits Automation hub'}</div></div><div class="config-card config-card--link input--inherit" data-goto-tab="scan" role="link" tabindex="0"><h4>Scan</h4><div class="meta">${scanN ? scanN + ' override' + (scanN === 1 ? '' : 's') + ' — see Scan tab' : 'inherit'}</div></div><div class="config-card"><h4>Sounds</h4><div class="config__grid--2col-spaced"><div>${cfgLabel('repo sounds')}<select data-f="sounds.enabled" class="config-input"><option value="" ${sndEnabledSel === '' ? 'selected' : ''}>inherit</option><option value="true" ${sndEnabledSel === 'true' ? 'selected' : ''}>on for this repo</option><option value="false" ${sndEnabledSel === 'false' ? 'selected' : ''}>muted for this repo</option></select></div><div>${cfgLabel('pack')}<select data-f="sounds.pack" class="config-input"><option value="" ${!sndPackSel ? 'selected' : ''}>inherit</option><option value="subtle" ${sndPackSel === 'subtle' ? 'selected' : ''}>subtle</option><option value="playful" ${sndPackSel === 'playful' ? 'selected' : ''}>playful</option></select></div></div><div class="meta">Per-repo override — empty inherits the shared Sounds default.</div></div></div></div></div><div data-config-tabpane="deploy"${t === 'deploy' ? '' : ' class="is-hidden"'}><div class="config-card config-card--divided"><div class="config__grid--2col-spaced"><div>${cfgLabel('deploy type')}<select data-f="deploy.type" class="config-input"><option value="none" ${type === 'none' ? 'selected' : ''}>none</option><option value="ssh-pull" ${type === 'ssh-pull' ? 'selected' : ''}>ssh-pull</option><option value="docker" ${type === 'docker' ? 'selected' : ''}>docker</option><option value="script" ${type === 'script' ? 'selected' : ''}>script</option></select></div></div><div class="config__deploy-fields" data-deploy-fields><div class="config__grid--2col"><div>${cfgLabel('host')}<input data-f="deploy.host" value="${esc(dep.host || '')}" class="config-input"></div><div>${cfgLabel('dir')}<input data-f="deploy.dir" value="${esc(dep.dir || '')}" class="config-input"></div></div><div>${cfgLabel('post command')}<input data-f="deploy.post" value="${esc(dep.post || '')}" class="config-input"></div><div>${cfgLabel('cmd (script)')}<input data-f="deploy.cmd" value="${esc(dep.cmd || '')}" class="config-input"></div><div>${cfgLabel('status probe (live check)')}<input data-f="deploy.statusProbe" value="${esc(dep.statusProbe || '')}" class="config-input" placeholder="git rev-parse --short HEAD"><div class="config__deploy-hint">Shell command that prints deployed SHA — for script deploys, leave empty to use lastRun for live count (ssh deploys use git rev-parse automatically)</div></div></div></div></div><div data-config-tabpane="automation"${t === 'automation' ? '' : ' class="is-hidden"'}><div class="config-card"><div class="repo__section--spaced">${cfgLabel('autofix model (fast — blank = use default)')}<input data-f="autofixModel" value="${esc(v.autofixModel || '')}" placeholder="inherit (global ${esc(dflts.autofixModel || 'agent default')})" class="config-input input--inherit"><div class="meta config__field-note">Overrides defaults.autofixModel — use haiku/mini for speed. Wired via withScanModel.</div></div><div class="repo__section--spaced">${cfgLabel('autofix timeout (e.g. 15m, 0 to disable — blank = use default)')}<input data-f="autofixTimeout" value="${esc(v.autofixTimeout || '')}" placeholder="inherit (global ${esc(dflts.autofixTimeout || '15m')})" class="config-input input--inherit"><div class="meta config__field-note">Overrides defaults.autofixTimeout — max run time before auto-kill. Use 0 to disable.</div></div></div></div><div data-config-tabpane="scan"${t === 'scan' ? '' : ' class="is-hidden"'}><div class="config__scan-override"><h4 class="config__scan-override-title">Scan override for this repo</h4>
<div class="config__grid--2col"><div>${cfgLabel('scan enabled')}<select data-f="scan.enabled" class="config-input"><option value="" ${scanEnabledSel == '' ? 'selected' : ''}>inherit (global ${globalScanEnabled})</option><option value="true" ${scanEnabledSel === 'true' ? 'selected' : ''}>enabled</option><option value="false" ${scanEnabledSel === 'false' ? 'selected' : ''}>disabled</option></select></div><div>${cfgLabel('keep promoted')}<select data-f="scan.keepPromoted" class="config-input"><option value="" ${scanKeepSel == '' ? 'selected' : ''}>inherit (global ${globalKeep})</option><option value="true" ${scanKeepSel === 'true' ? 'selected' : ''}>keep in queue</option><option value="false" ${scanKeepSel === 'false' ? 'selected' : ''}>hide after promote</option></select></div></div>
<div class="config__grid--2col-spaced"><div>${cfgLabel('verifier model')}<input data-f="scan.verifierModel" placeholder="inherit (global ${esc(S.configData.scan?.verifierModel || 'off')})" value="${esc(scanV?.verifierModel || '')}" class="config-input"></div><div>${cfgLabel('verifier batch')}<select data-f="scan.verifierBatch" class="config-input"><option value="" ${scanV?.verifierBatch == null ? 'selected' : ''}>inherit (global ${S.configData.scan?.verifierBatch !== false ? 'batch 5' : 'per-candidate'})</option><option value="true" ${String(scanV?.verifierBatch) === 'true' ? 'selected' : ''}>batch 5</option><option value="false" ${String(scanV?.verifierBatch) === 'false' ? 'selected' : ''}>per-candidate (still batch 5)</option></select></div></div>
<div class="config__grid--2col-spaced"><div>${cfgLabel('limits: max PRs/day')}<input data-f="scan.limits.maxPRsPerDay" type="number" min="1" placeholder="inherit (global ${esc(String(S.configData.scan?.limits?.maxPRsPerDay || 3))})" value="${esc(scanV?.limits?.maxPRsPerDay != null ? String(scanV.limits.maxPRsPerDay) : '')}" class="config-input"></div><div>${cfgLabel('max PRs/tick')}<input data-f="scan.limits.maxPRsPerTick" type="number" min="1" placeholder="inherit (global ${esc(String(S.configData.scan?.limits?.maxPRsPerTick || 2))})" value="${esc(scanV?.limits?.maxPRsPerTick != null ? String(scanV.limits.maxPRsPerTick) : '')}" class="config-input"></div></div>
<div class="repo__section--spaced">${cfgLabel('additional ignore patterns (union with global, one per line)')}<textarea data-f="scan.ignorePatterns" class="config-input config__textarea--ignore" placeholder="${esc((S.configData.scan?.ignorePatterns || []).length ? 'global: ' + (S.configData.scan.ignorePatterns || []).join(', ') : 'no global patterns — e.g. vendor/**')}">${esc((scanV?.ignorePatterns || []).join('\n'))}</textarea><div class="meta config__field-note">Added to global ignorePatterns (${(S.configData.scan?.ignorePatterns || []).length} patterns). Empty = no extra. Effective: ${esc([...(S.configData.scan?.ignorePatterns || []), ...(scanV?.ignorePatterns || [])].filter((v, i, a) => a.indexOf(v) === i).join(', ') || 'none')}</div></div>
<div class="repo__section--spaced"><h4 class="config__table-title">Categories (per-repo override)</h4><table class="config__table"><thead><tr class="config__table-head-row"><th class="config__per-repo-head">Category</th><th class="config__per-repo-head--center">Enabled</th><th class="config__per-repo-head">Schedule</th><th class="config__per-repo-head">Action</th><th class="config__per-repo-head">Min conf</th><th class="config__per-repo-head">Min sev</th><th class="config__per-repo-head">Verifier</th><th class="config__per-repo-head">Batch</th></tr></thead><tbody>${(() => {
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
					`<option value="none" ${minSevVal === 'none' ? 'selected' : ''}>none (no floor)</option>`,
					...SEVERITY_LEVELS.map(
						(s) =>
							`<option value="${s}" ${minSevVal === s ? 'selected' : ''}>${s}</option>`,
					),
				].join('');
				return `<tr><td class="config__per-repo-cell"><span class="mono pr__small-text">${esc(k)}</span></td><td class="config__per-repo-cell--center"><select data-scan-cat-enabled="${esc(k)}" data-f="scan.categories.${esc(k)}.enabled" class="config-input config__per-repo-select"><option value="" ${enabledVal === '' ? 'selected' : ''}>inherit (${esc(String(gv.enabled ? 'on' : 'off'))})</option><option value="true" ${enabledVal === 'true' ? 'selected' : ''}>on</option><option value="false" ${enabledVal === 'false' ? 'selected' : ''}>off</option></select></td><td class="config__per-repo-cell"><select data-f="scan.categories.${esc(k)}.schedule" class="config-input config__per-repo-select"><option value="" ${!schedVal ? 'selected' : ''}>inherit (global ${esc(gv.schedule || 'off')})</option><option value="diff-and-full" ${schedVal === 'diff-and-full' ? 'selected' : ''}>diff + full</option><option value="full-only" ${schedVal === 'full-only' ? 'selected' : ''}>full only</option><option value="diff-only" ${schedVal === 'diff-only' ? 'selected' : ''}>diff only</option><option value="off" ${schedVal === 'off' ? 'selected' : ''}>off</option></select></td><td class="config__per-repo-cell"><select data-f="scan.categories.${esc(k)}.action" class="config-input config__per-repo-select"><option value="" ${!actionVal ? 'selected' : ''}>inherit (global ${esc(gv.action || 'issue')})</option><option value="pr" ${actionVal === 'pr' ? 'selected' : ''}>pr</option><option value="issue" ${actionVal === 'issue' ? 'selected' : ''}>issue</option></select></td><td class="config__per-repo-cell"><select data-f="scan.categories.${esc(k)}.minConfidence" class="config-input config__per-repo-select"><option value="" ${!minConfVal ? 'selected' : ''}>inherit (global ${esc(gv.minConfidence || 'medium')})</option><option value="high" ${minConfVal === 'high' ? 'selected' : ''}>high</option><option value="medium" ${minConfVal === 'medium' ? 'selected' : ''}>medium</option><option value="low" ${minConfVal === 'low' ? 'selected' : ''}>low</option></select></td><td class="config__per-repo-cell"><select data-f="scan.categories.${esc(k)}.minSeverity" class="config-input config__per-repo-select">${minSevOpts}</select></td><td class="config__per-repo-cell"><input data-f="scan.categories.${esc(k)}.verifierModel" value="${esc(pv.verifierModel || '')}" placeholder="inherit (${esc(gv.verifierModel || 'off')})" class="config-input config__per-repo-select"></td><td class="config__per-repo-cell"><select data-f="scan.categories.${esc(k)}.verifierBatch" class="config-input config__per-repo-select"><option value="" ${pv.verifierBatch == null ? 'selected' : ''}>inherit (${esc(gv.verifierBatch !== false ? 'batch 5' : 'per-candidate')})</option><option value="true" ${String(pv.verifierBatch) === 'true' ? 'selected' : ''}>batch 5</option><option value="false" ${String(pv.verifierBatch) === 'false' ? 'selected' : ''}>per-candidate</option></select></td></tr>`;
			})
			.join('');
	})()}</tbody></table><div class="meta config__field-note">Inherit uses global Scanning settings. Empty = inherit.</div></div>
<div class="meta config__table-note">Per-repo scan inherits global scan when set to inherit. Use enabled to opt a repo in/out, keep promoted to keep its GitHub promotions visible in Queue (Detail repos).</div>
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
		renderConfigSection();
	};
	bar.querySelector('#config-save-global').onclick = async () => {
		const b = bar.querySelector('#config-save-global');
		if (b.disabled) return;
		b.disabled = true;
		b.textContent = 'Saving…';
		const ok = await saveConfigGlobal();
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
	pane.querySelectorAll('[data-theme-opt]').forEach((btn) => {
		btn.addEventListener('click', () => {
			const v = btn.dataset.themeOpt;
			if (v !== 'light' && v !== 'dark') return;
			S.configData.ui = S.configData.ui || { theme: 'system' };
			S.configData.ui.theme = v;
			try {
				localStorage.setItem(THEME_KEY, 'system');
			} catch {}
			applyTheme(resolveTheme());
			markConfigDirty();
			renderConfigSection();
		});
	});
	document.getElementById('theme-follow')?.addEventListener('click', () => {
		S.configData.ui = S.configData.ui || { theme: 'system' };
		S.configData.ui.theme = 'system';
		try {
			localStorage.setItem(THEME_KEY, 'system');
		} catch {}
		applyTheme(resolveTheme());
		markConfigDirty();
		renderConfigSection();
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
			try {
				localStorage.setItem(PALETTE_KEY, v);
			} catch {}
			applyPalette(v);
			markConfigDirty();
			renderConfigSection();
		});
	});
	document.getElementById('palette-follow')?.addEventListener('click', () => {
		S.configData.ui = S.configData.ui || {
			theme: 'system',
			priorityScheme: 'classic',
		};
		try {
			localStorage.removeItem(PALETTE_KEY);
		} catch {}
		// follow config: if config is still classic default, keep it
		applyPalette(resolvePalette());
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
		});
	document
		.getElementById('cfg-sounds-volume')
		?.addEventListener('change', () => renderConfigSection());
	for (const k of ['success', 'error', 'arrival', 'task']) {
		document
			.getElementById(`cfg-sounds-${k}`)
			?.addEventListener('change', (e) => {
				writeSounds({ [k]: e.target.checked });
			});
	}
	pane.querySelectorAll('[data-sounds-pack]').forEach((btn) => {
		btn.addEventListener('click', () => {
			const v = btn.dataset.soundsPack;
			if (v !== 'subtle' && v !== 'playful') return;
			writeSounds({ pack: v });
			renderConfigSection();
		});
	});
	pane.querySelectorAll('[data-sounds-preview]').forEach((btn) => {
		btn.addEventListener('click', () => {
			try {
				playKind(btn.dataset.soundsPreview);
			} catch {}
		});
	});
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
					if (note)
						note.textContent = bad
							? `Save failed (${bad.status})`
							: 'Saved ✓';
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
				input.type = 'text';
				input.focus();
				input.select();
				markConfigDirty();
			}
			try {
				navigator.clipboard.writeText(hex);
			} catch {}
			genBtn.textContent = 'Copied';
			setTimeout(() => (genBtn.textContent = 'Generate'), 1200);
		});
	}
	const depSel = pane.querySelector('[data-f="deploy.type"]');
	if (depSel) {
		const f = pane.querySelector('[data-deploy-fields]');
		const t = () => {
			if (f) f.classList.toggle('is-faded', depSel.value === 'none');
		};
		depSel.addEventListener('change', t);
		t();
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
			const dtype = card.querySelector('[data-f="deploy.type"]')?.value;
			const host = card
				.querySelector('[data-f="deploy.host"]')
				?.value.trim();
			const dir = card
				.querySelector('[data-f="deploy.dir"]')
				?.value.trim();
			const post = card
				.querySelector('[data-f="deploy.post"]')
				?.value.trim();
			const cmd = card
				.querySelector('[data-f="deploy.cmd"]')
				?.value.trim();
			const statusProbe = card
				.querySelector('[data-f="deploy.statusProbe"]')
				?.value.trim();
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
			if (dtype && dtype !== 'none') {
				e.deploy = { type: dtype };
				if (host) e.deploy.host = host;
				if (dir) e.deploy.dir = dir;
				if (post) e.deploy.post = post;
				if (cmd) e.deploy.cmd = cmd;
				if (statusProbe) e.deploy.statusProbe = statusProbe;
			}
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
				'[data-scan-cat-enabled]:not([data-f])',
			);
			if (catEls.length) {
				scan.categories = { ...(scan.categories || {}) };
				catEls.forEach((el) => {
					const k = el.dataset.scanCatEnabled;
					const enabled = el.checked;
					const sched =
						document.querySelector(
							`[data-scan-cat-schedule="${k}"]:not([data-f])`,
						)?.value ||
						el
							.closest('tr')
							?.querySelector('[data-scan-cat-schedule]')
							?.value ||
						'off';
					const action =
						document.querySelector(`[data-scan-cat-action="${k}"]`)
							?.value || 'pr';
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
				// also capture any extraCats that weren't in the checkbox set but have schedule/action/minConf
				document
					.querySelectorAll('[data-scan-cat-schedule]:not([data-f])')
					.forEach((el) => {
						const k = el.dataset.scanCatSchedule;
						if (!scan.categories[k])
							scan.categories[k] = {
								enabled: true,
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
					'[data-scan-cat-enabled]',
				);
				if (fallbackEls.length && !card) {
					scan.categories = { ...(scan.categories || {}) };
					fallbackEls.forEach((el) => {
						const k = el.dataset.scanCatEnabled;
						if (card && card.contains(el)) return; // skip per-repo rows when saving global but per-repo card present?
						const enabled = el.checked;
						const sched =
							document.querySelector(
								`[data-scan-cat-schedule="${k}"]`,
							)?.value || 'off';
						const action =
							document.querySelector(
								`[data-scan-cat-action="${k}"]`,
							)?.value || 'pr';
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
