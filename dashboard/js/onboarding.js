// onboarding.js — multi-step dashboard setup flow backed by /api/onboarding.
// Steps follow the Paper onboarding artboards: Start → Checks → Repositories
// (or Team setup) → Review → Complete, with focused chrome (no global nav).
import { $app } from './state.js';
import { ensureView, clone } from './template.js';
import { skeletonFor } from './skeleton.js';
import { showAuthBanner } from './auth.js';
import { showToast } from './chrome.js';
import {
	el,
	primaryButton,
	textButton,
	prettyConfigPath,
	prettyScanRoots,
	storageReviewTitle,
} from './onboarding-ui.js';
import {
	renderSide,
	renderStart,
	renderChecks,
	renderRepositories,
	renderTeamSetup,
	renderReview,
	renderComplete,
} from './onboarding-steps.js';

let flow = null;
let _previewTimer = null;

function labelsFor(track) {
	return track === 'team'
		? ['Start', 'Checks', 'Team setup', 'Review']
		: ['Start', 'Checks', 'Repositories', 'Review'];
}

function pickTeamRepo(state) {
	if (state.cwdRepo?.teamConfigured) return state.cwdRepo.fullName;
	const team = state.teamRepos || [];
	if (team.length) return team[0];
	const withFiles = (state.repos || []).find((r) => r.teamConfigured);
	if (withFiles) return withFiles.fullName;
	return state.cwdRepo?.fullName || state.repos?.[0]?.fullName || null;
}

function makeFlow(state) {
	const tracked = (state.repos || [])
		.filter((r) => r.tracked)
		.map((r) => r.fullName);
	const allNames = (state.repos || []).map((r) => r.fullName);
	const selectedRepos = new Set(tracked.length ? tracked : allNames);
	const issueSync = state.config?.defaults?.issueSync || {
		mode: 'local',
		repo: null,
	};
	const roots = state.configExists
		? state.scanRoots?.length
			? state.scanRoots
			: state.suggestedScanRoots || []
		: state.suggestedScanRoots?.length
			? state.suggestedScanRoots
			: state.scanRoots || [];
	const track = state.cwdRepo?.teamConfigured ? 'team' : 'machine';
	return {
		state,
		root: null,
		step: 1,
		track,
		selectedRepos,
		scanRoots: [...roots],
		addFolderOpen: false,
		rescanning: false,
		repoFilter: '',
		issueStorage: {
			mode: issueSync.mode || 'local',
			repo: issueSync.repo || '',
		},
		teamRepo: pickTeamRepo(state),
		checks: state.checks || [],
		checksSig: null,
		sharedOpen: new Set(),
		rechecking: false,
		preview: null,
		previewLoading: false,
		previewSeq: 0,
		saving: false,
		saveError: null,
		saved: null,
		completeTracked: null,
		bannerDismissed: false,
	};
}

function repoByName(state, name) {
	return (state.repos || []).find((r) => r.fullName === name) || null;
}

function buildPlan(f) {
	const defaults = f.state.config?.defaults || {};
	const plan = {
		track: f.track,
		scanRoots: f.scanRoots,
		defaults: {
			bugs: defaults.bugs || null,
			scm: defaults.scm || null,
			agent: typeof defaults.agent === 'string' ? defaults.agent : null,
		},
	};
	if (f.track === 'team') {
		const repo = repoByName(f.state, f.teamRepo);
		plan.repos = repo ? [{ fullName: repo.fullName, path: repo.path }] : [];
		plan.issueStorage = {
			mode: f.issueStorage.mode,
			repo:
				f.issueStorage.mode === 'sidecar'
					? String(f.issueStorage.repo || '').trim()
					: null,
		};
	} else {
		plan.repos = [...f.selectedRepos].map((name) => {
			const repo = repoByName(f.state, name);
			return { fullName: name, path: repo?.path || null };
		});
	}
	return plan;
}

function planRepos(f) {
	const names = new Set(f.selectedRepos);
	if (f.track === 'team' && f.teamRepo) names.add(f.teamRepo);
	return [...names].map((name) => repoByName(f.state, name)).filter(Boolean);
}

function planProviders(f) {
	const defaults = f.state.config?.defaults || {};
	const repos = planRepos(f);
	const bugs = new Set();
	const scm = new Set();
	if (!repos.length) {
		bugs.add(defaults.bugs || 'github');
		scm.add(defaults.scm || 'github');
	} else {
		for (const repo of repos) {
			bugs.add(repo.bugs || defaults.bugs || 'github');
			scm.add(repo.scm || defaults.scm || 'github');
		}
	}
	return { bugs: [...bugs].sort(), scm: [...scm].sort() };
}

function providerSig(providers) {
	return `${providers.bugs.join(',')}|${providers.scm.join(',')}`;
}

async function refreshChecksIfNeeded(
	f,
	{ force = false, notify = false } = {},
) {
	if (!f) return;
	const providers = planProviders(f);
	const sig = providerSig(providers);
	if (!force && f.checksSig === sig) return;
	try {
		const res = await fetch('/api/onboarding/checks', {
			method: 'POST',
			credentials: 'same-origin',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ providers }),
		});
		const j = await res.json().catch(() => ({}));
		if (!res.ok)
			throw new Error(j?.error || `check failed (${res.status})`);
		if (Array.isArray(j.checks)) {
			f.state.checks = j.checks;
			f.checks = j.checks;
			f.checksSig = sig;
		}
	} catch (e) {
		if (notify) showToast(e.message || 'Re-check failed', 2500);
	}
}

function stepNode(f, actions) {
	if (f.step === 1) return renderStart({ state: f.state, plan: f, actions });
	if (f.step === 2) return renderChecks({ state: f.state, plan: f, actions });
	if (f.step === 3) {
		if (f.track === 'team')
			return renderTeamSetup({ state: f.state, plan: f, actions });
		return renderRepositories({ state: f.state, plan: f, actions });
	}
	if (f.step === 4) return renderReview({ state: f.state, plan: f, actions });
	return renderComplete({ state: f.state, plan: f, actions });
}

function contextFor(f) {
	if (f.step === 1) return 'START';
	if (f.step === 5) return 'SETUP COMPLETE';
	return f.track === 'team' ? 'TEAM CHECKOUT' : 'THIS MACHINE';
}

function renderShell(f) {
	const root = f.root;
	root.dataset.step = String(f.step);
	root.dataset.track = f.track;
	const context = contextFor(f);
	const contextEl = root.querySelector('#onbContext');
	if (contextEl) contextEl.textContent = context;
	const mobileContext = root.querySelector('#onbMobileContext');
	if (mobileContext) mobileContext.textContent = context;
	const exitBtn = root.querySelector('#onbExit');
	if (exitBtn) {
		exitBtn.classList.toggle('is-hidden', f.step === 5);
	}
	const sideHost = root.querySelector('#onbSide');
	sideHost.replaceChildren(renderSide({ step: f.step, track: f.track }));
	const mobileStep = root.querySelector('#onbMobileStep');
	const labels = labelsFor(f.track);
	if (mobileStep) {
		mobileStep.textContent =
			f.step === 5
				? 'Setup complete'
				: `Step ${f.step} of 4 · ${labels[f.step - 1]}`;
	}
	const barsHost = root.querySelector('#onbBars');
	if (barsHost) {
		barsHost.replaceChildren();
		for (let i = 1; i <= 4; i++) {
			const bar = el('span', 'onb-mobile-progress__bar');
			if (f.step === 5 || i < f.step) bar.classList.add('is-complete');
			else if (i === f.step) bar.classList.add('is-current');
			barsHost.append(bar);
		}
	}
}

function makeActions(f) {
	const actions = {
		setTrack(value) {
			f.track = value;
			if (value === 'team') {
				if (!f.teamRepo) f.teamRepo = pickTeamRepo(f.state);
			}
			renderFlow();
		},
		continue() {
			if (f.step === 1) goStep(2);
			else if (f.step === 2) goStep(3);
			else if (f.step === 3) goStep(4);
		},
		back() {
			if (f.step > 1 && f.step <= 4) goStep(f.step - 1);
		},
		skipSetup() {
			window.location.href = '/';
		},
		recheck() {
			void doRecheck();
		},
		toggleAddFolder() {
			f.addFolderOpen = !f.addFolderOpen;
			renderFlow();
		},
		cancelAddFolder() {
			f.addFolderOpen = false;
			renderFlow();
		},
		addFolder(path) {
			void addScanRoot(path);
		},
		previewChanged() {
			invalidatePreview();
		},
		rerender() {
			renderFlow();
		},
		setTeamRepo(name) {
			f.teamRepo = name;
			invalidatePreview();
			renderFlow();
		},
		switchToMachine() {
			f.track = 'machine';
			f.step = 3;
			renderFlow();
			window.scrollTo(0, 0);
		},
		goStep(n) {
			goStep(n);
		},
		openDiff() {
			void openDiffModal();
		},
		save() {
			void doSave();
		},
		restart() {
			flow = makeFlow(f.state);
			flow.root = f.root;
			f = flow;
			renderFlow();
			window.scrollTo(0, 0);
		},
		dismissBanner() {
			f.bannerDismissed = true;
			renderFlow();
		},
	};
	return actions;
}

function renderFlow() {
	if (!flow || !flow.root) return;
	renderShell(flow);
	const main = flow.root.querySelector('#onbStep');
	const actions = makeActions(flow);
	main.replaceChildren(stepNode(flow, actions));
}

function goStep(n) {
	if (!flow) return;
	flow.step = n;
	if (n === 2 || n === 4) {
		const f = flow;
		void refreshChecksIfNeeded(f).then(() => {
			if (f === flow && f.step === n) renderFlow();
		});
	}
	if (n === 4) {
		flow.previewLoading = true;
		void refreshPreview();
	}
	renderFlow();
	window.scrollTo(0, 0);
}

function invalidatePreview() {
	flow.preview = null;
	flow.previewLoading = false;
	flow.saveError = null;
	clearTimeout(_previewTimer);
	_previewTimer = setTimeout(() => {
		if (flow && flow.step === 4) void refreshPreview();
	}, 150);
}

async function refreshPreview() {
	if (!flow) return;
	const seq = ++flow.previewSeq;
	const f = flow;
	f.previewLoading = true;
	try {
		const res = await fetch('/api/onboarding/preview', {
			method: 'POST',
			credentials: 'same-origin',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ plan: buildPlan(f) }),
		});
		let data = await res.json().catch(() => null);
		if (!res.ok)
			data = {
				ok: false,
				errors: [data?.error || `preview failed (${res.status})`],
			};
		if (seq !== f.previewSeq) return;
		f.preview = data;
	} catch (e) {
		if (seq !== f.previewSeq) return;
		f.preview = { ok: false, errors: [e.message || 'preview failed'] };
	}
	if (seq !== f.previewSeq) return;
	f.previewLoading = false;
	if (f === flow && f.step === 4) renderFlow();
}

async function doRecheck() {
	if (!flow || flow.rechecking) return;
	const f = flow;
	f.rechecking = true;
	const lastStep = f.step;
	renderFlow();
	await refreshChecksIfNeeded(f, { force: true, notify: true });
	f.rechecking = false;
	if (f === flow && f.step === lastStep) renderFlow();
}

async function addScanRoot(value) {
	if (!flow) return;
	const f = flow;
	const root = String(value || '').trim();
	if (!root) return;
	const roots = [];
	for (const r of [...f.scanRoots, root]) {
		if (r && !roots.includes(r)) roots.push(r);
	}
	f.addFolderOpen = false;
	f.rescanning = true;
	renderFlow();
	try {
		const qs = roots
			.map((r) => `scanRoot=${encodeURIComponent(r)}`)
			.join('&');
		const res = await fetch(`/api/onboarding?${qs}`, {
			credentials: 'same-origin',
		});
		const j = await res.json().catch(() => ({}));
		if (!res.ok) throw new Error(j?.error || `scan failed (${res.status})`);
		f.state.repos = j.repos || f.state.repos;
		f.state.checks = j.checks || f.state.checks;
		f.checks = f.state.checks;
		f.state.teamRepos = j.teamRepos || f.state.teamRepos;
		f.state.scanRoots = j.scanRoots || roots;
		f.scanRoots = roots;
		if (!f.teamRepo) f.teamRepo = pickTeamRepo(f.state);
		f.preview = null;
	} catch (e) {
		showToast(e.message || 'Could not scan folder', 3000);
	}
	f.rescanning = false;
	if (f === flow) renderFlow();
}

async function doSave() {
	if (!flow || flow.saving) return;
	const f = flow;
	f.saving = true;
	f.saveError = null;
	renderFlow();
	try {
		const res = await fetch('/api/onboarding/save', {
			method: 'POST',
			credentials: 'same-origin',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ plan: buildPlan(f) }),
		});
		const j = await res.json().catch(() => ({}));
		if (!res.ok || !j.ok) {
			if (
				res.status === 400 &&
				Array.isArray(j.errors) &&
				j.errors.length
			) {
				f.preview = { ok: false, errors: j.errors, summary: j.summary };
			} else {
				f.saveError =
					j.error ||
					j.errors?.join(' · ') ||
					`Save failed (${res.status})`;
			}
			f.saving = false;
			renderFlow();
			return;
		}
		f.saved = {
			path: j.path,
			summary: j.summary || {},
			warnings: j.warnings || [],
		};
		const names = [];
		for (const n of f.saved.summary.selectedRepos || []) {
			if (!names.includes(n)) names.push(n);
		}
		for (const n of f.saved.summary.preservedRepos || []) {
			if (!names.includes(n)) names.push(n);
		}
		f.completeTracked = names;
		f.bannerDismissed = false;
		f.saving = false;
		f.step = 5;
		renderFlow();
		window.scrollTo(0, 0);
	} catch (e) {
		f.saveError = e.message || 'Save failed';
		f.saving = false;
		renderFlow();
	}
}

function openModal(title, bodyNodes, actionNodes) {
	const modal = flow?.root?.querySelector('#onbModal');
	if (!modal) return;
	modal.querySelector('#onbModalTitle').textContent = title;
	const body = modal.querySelector('#onbModalBody');
	body.replaceChildren();
	for (const n of bodyNodes) body.append(n);
	const acts = modal.querySelector('#onbModalActions');
	acts.replaceChildren();
	for (const n of actionNodes) acts.append(n);
	modal.hidden = false;
	modal.classList.add('is-open');
	const box = modal.querySelector('.onb-modal__box');
	requestAnimationFrame(() => {
		try {
			box?.focus();
		} catch {}
	});
}

function closeModal() {
	const modal = flow?.root?.querySelector('#onbModal');
	if (!modal) return;
	modal.classList.remove('is-open');
	modal.hidden = true;
}

function openConfirmExit() {
	const body = el('p', 'onb-modal__text');
	body.textContent =
		"Your choices aren't saved yet. You can come back and run grom init later.";
	openModal(
		'Leave setup?',
		[body],
		[
			primaryButton('Keep setting up', closeModal),
			textButton('Exit without saving', () => {
				window.location.href = '/';
			}),
		],
	);
}

function summaryList(summary) {
	const list = el('div', 'onb-diff');
	const row = (label, value) => {
		const r = el('div', 'onb-diff__row');
		r.append(el('div', 'onb-diff__label', label));
		const v = el('div', 'onb-diff__value');
		if (typeof value === 'string') v.textContent = value;
		else v.append(value);
		r.append(v);
		list.append(r);
	};
	if (summary.addedRepos?.length)
		row('Add repos', summary.addedRepos.join(' · '));
	if (summary.updatedRepos?.length)
		row('Update repos', summary.updatedRepos.join(' · '));
	if (summary.preservedRepos?.length)
		row(
			'Keep unchanged',
			`${summary.preservedRepos.length} existing repo${summary.preservedRepos.length === 1 ? '' : 's'}`,
		);
	if (summary.scanRoots) {
		const before = prettyScanRoots(summary.scanRoots.before);
		const after = prettyScanRoots(summary.scanRoots.after);
		row('Scan roots', before === after ? after : `${before} → ${after}`);
	}
	if (summary.issueStorage?.mode) {
		const info = storageReviewTitle(summary.issueStorage);
		const text =
			summary.issueStorage.mode === 'sidecar'
				? `${info.title} · ${info.repo || 'Not configured'}`
				: info.title;
		row('Issue storage', text);
	}
	for (const d of summary.defaults || []) {
		row(d.key, `${d.from || '(unset)'} → ${d.to || '(unset)'}`);
	}
	return list;
}

async function openDiffModal() {
	if (!flow) return;
	const f = flow;
	if (!f.preview?.summary) {
		await refreshPreview();
	}
	if (f !== flow) return;
	const summary = f.preview?.summary || {};
	const intro = el('p', 'onb-modal__text');
	intro.append(document.createTextNode('Writes '));
	intro.append(
		el('code', 'onb-inline-code', prettyConfigPath(f.state.configPath)),
	);
	intro.append(document.createTextNode('.'));
	openModal(
		'Preview config changes',
		[intro, summaryList(summary)],
		[primaryButton('Close', closeModal)],
	);
}

function bindRoot(f) {
	const root = f.root;
	root.querySelector('#onbExit')?.addEventListener('click', () => {
		if (!flow) return;
		if (flow.step === 1) {
			window.location.href = '/';
			return;
		}
		openConfirmExit();
	});
	const modal = root.querySelector('#onbModal');
	modal?.addEventListener('click', (e) => {
		if (e.target === modal) closeModal();
	});
	root.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && modal && !modal.hidden) {
			e.preventDefault();
			closeModal();
		}
	});
}

async function boot() {
	$app.innerHTML = skeletonFor('config');
	let state;
	try {
		await ensureView('onboarding');
		const res = await fetch('/api/onboarding', {
			credentials: 'same-origin',
		});
		if (res.status === 401) showAuthBanner(true);
		state = await res.json().catch(() => ({}));
		if (!res.ok)
			throw new Error(state?.error || `setup failed (${res.status})`);
	} catch (e) {
		const wrap = el('div', 'onb-load-error');
		wrap.append(el('p', null, e.message || 'Failed to load setup.'));
		wrap.append(
			primaryButton('Retry', () => {
				void renderOnboarding();
			}),
		);
		$app.replaceChildren(wrap);
		return;
	}
	clearTimeout(_previewTimer);
	const root = clone('onboarding-view').firstElementChild;
	flow = makeFlow(state);
	flow.root = root;
	$app.replaceChildren(root);
	bindRoot(flow);
	renderFlow();
	try {
		document.title = 'grom — Setup';
	} catch {}
}

export async function renderOnboarding() {
	await boot();
}
