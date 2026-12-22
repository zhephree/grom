// diagnostics.js — diagnostics banner + add-repo modal (GH #115: split from dashboard/index.html).
import { S } from './state.js';
import { esc } from './utils.js';
import { render } from './app.js';
import { pushUrl } from './router.js';
import { showToast, updateChrome } from './chrome.js';
import { load } from './overview-store.js';

const DIAG_CONDS = ['detail', 'roots', 'gaps', 'truncated'];

// Payload signature: fixed key order, arrays in payload order. When it
// changes, new data arrived and any dismissal is stale — the banner
// re-surfaces instead of staying buried until tab close.
export function diagSignature(d) {
	if (!d) return '';
	return JSON.stringify({
		a:
			d.detailMode && !d.detailAvailable
				? [
						d.detailErrorSummary || d.detailError || 1,
						d.detailFallback || '',
						d.detailCachedAt || 0,
					]
				: 0,
		m: d.missingRoots || [],
		g: (d.gaps || []).map((g) => `${g.fullName}\n${g.reason || ''}`),
		t: d.truncated ? [d.truncated.totalDiscovered, d.truncated.shown] : 0,
		s: d.suppressed || 0,
	});
}

function diagDismissed(cond) {
	try {
		return sessionStorage.getItem(`grom:diagDismissed:${cond}`) === '1';
	} catch {
		return false;
	}
}

// One-time migration: the old all-or-nothing key becomes all four
// per-condition keys so a previous dismissal is still respected.
function migrateDiagDismissal() {
	try {
		if (sessionStorage.getItem('grom:diagDismissed') === '1') {
			for (const c of DIAG_CONDS)
				sessionStorage.setItem(`grom:diagDismissed:${c}`, '1');
			sessionStorage.removeItem('grom:diagDismissed');
		}
	} catch {}
}

function clearDiagDismissals() {
	try {
		for (const c of DIAG_CONDS)
			sessionStorage.removeItem(`grom:diagDismissed:${c}`);
		sessionStorage.removeItem('grom:diagDismissed');
	} catch {}
}

// "checked Xm ago" for gap headers — the trust signal the banner's one
// sentence can't carry: when the scan ran is how you tell a fresh gap
// from a stale one.
export function diagCheckedAgo(iso, now = Date.now()) {
	const t = Date.parse(iso);
	if (Number.isNaN(t)) return '';
	const s = Math.max(0, Math.floor((now - t) / 1000));
	if (s < 60) return 'just now';
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m ago`;
	return `${Math.floor(m / 60)}h ago`;
}

function detailDiagHtml(d) {
	const summary = d.detailErrorSummary
		? esc(d.detailErrorSummary)
		: d.detailError
			? esc(String(d.detailError).slice(0, 120).replace(/\s+/g, ' '))
			: '';
	if (d.detailFallback === 'cached' && d.detailErrorKind === 'api') {
		const ago = d.detailCachedAt
			? ` · data from ${esc(diagCheckedAgo(d.detailCachedAt))}`
			: '';
		return `<span class="diag-line diag-line--wrap"><span class="dot dot--warn"></span><span class="diag-warn">Detail temporarily unavailable — showing last known repos${ago}</span><span class="diag-muted">${summary ? `${summary} · ` : ''}Retrying automatically</span></span>`;
	}
	if (d.detailErrorKind === 'api') {
		const showing =
			d.detailFallback === 'discovered'
				? ' — showing discovered repos'
				: '';
		return `<span class="diag-line diag-line--wrap"><span class="dot dot--warn"></span><span class="diag-warn">Detail temporarily unavailable${showing}</span><span class="diag-muted">${summary ? `${summary} · ` : ''}Retrying automatically</span></span>`;
	}
	const showing =
		d.detailFallback === 'cached' ? 'last known repos' : 'discovered repos';
	const err = summary ? ` — ${summary}` : '';
	const install =
		d.detailErrorKind === 'missing-cli' || !d.detailErrorKind
			? ' <span class="diag-muted">Install `detail` or set <span class="mono code-chip code-chip--err">defaults.bugs=github</span></span>'
			: '';
	return `<span class="diag-line"><span class="dot dot--fail"></span><span class="diag-strong-err">Detail unavailable — showing ${showing}${err}.</span>${install}</span>`;
}

export function renderDiagnosticsBanner() {
	const banner = document.getElementById('diagnosticsBanner');
	if (!banner || !S.overview) {
		if (banner) banner.classList.remove('is-visible');
		return;
	}
	const d = S.overview.diagnostics;
	if (!d) {
		banner.classList.remove('is-visible');
		return;
	}
	migrateDiagDismissal();
	// new data revokes old dismissals — silencing a missing root must not
	// also bury a gap that appears on the next poll.
	const sig = diagSignature(d);
	let sigChanged = false;
	try {
		if (sessionStorage.getItem('grom:diagSig') !== sig) {
			sessionStorage.setItem('grom:diagSig', sig);
			clearDiagDismissals();
			sigChanged = true;
		}
	} catch {}
	const parts = [];
	const shown = [];
	let hasIssue = false;

	if (d.detailMode && !d.detailAvailable && !diagDismissed('detail')) {
		hasIssue = true;
		shown.push('detail');
		parts.push(detailDiagHtml(d));
	}
	if (d.missingRoots && d.missingRoots.length && !diagDismissed('roots')) {
		hasIssue = true;
		shown.push('roots');
		parts.push(
			`<span class="diag-warn">Scan root missing:</span> <span class="mono code-chip code-chip--warn">${esc(d.missingRoots.join(', '))}</span> <a href="#" id="diagEditScan" class="diag-link">Edit in Config →</a>`,
		);
	}
	if (d.gaps && d.gaps.length && !diagDismissed('gaps')) {
		hasIssue = true;
		shown.push('gaps');
		const first = esc(d.gaps[0].fullName);
		const more = d.gaps.length > 1 ? ` +${d.gaps.length - 1} more` : '';
		const reason = esc(d.gaps[0].reason || 'no local checkout found');
		// one sentence: count + worst + single CTA. roots dump, hedges,
		// and the per-gap repair live in the repos view behind View all.
		parts.push(
			`<span class="diag-line diag-line--wrap"><span class="diag-warn-strong">${d.gaps.length} Detail repo${d.gaps.length === 1 ? '' : 's'} without local checkout:</span> <span class="mono code-chip code-chip--warn-strong">${first}${more}</span> <span class="diag-muted">${reason}</span> <a href="#" id="diagViewGaps" class="diag-link">View all →</a></span>`,
		);
	}
	if (d.suppressed > 0 && !diagDismissed('gaps')) {
		// the backstop speaking up: a transient miss was hidden *and*
		// the checkout it hid for was found. silence here is what made
		// the phantom warning unanswerable — so this counts as an issue
		// for show/hide even when it is the only part rendered.
		hasIssue = true;
		shown.push('gaps');
		parts.push(
			`<span class="diag-line"><span class="diag-muted">${esc(String(d.suppressed))} transient miss${d.suppressed === 1 ? '' : 'es'} hidden — checkout found on disk</span></span>`,
		);
	}
	if (d.truncated && !diagDismissed('truncated')) {
		hasIssue = true;
		shown.push('truncated');
		parts.push(
			`<span class="diag-warn">${esc(String(d.truncated.totalDiscovered))} repos discovered, showing ${esc(String(d.truncated.shown))} (auto-discover limit ${esc(String(d.truncated.maxAutoDiscovered))})</span> <span class="diag-muted">— narrow <span class="mono">scanRoots</span> or raise the limit in Config</span>`,
		);
	}
	if (!hasIssue) {
		banner.classList.remove('is-visible');
		return;
	}
	banner.innerHTML =
		parts.join('<span class="diag-sep">·</span>') +
		` <button class="btn btn--diag" id="diagDismiss">Dismiss</button>`;
	banner.classList.add('is-visible');
	document.getElementById('diagDismiss')?.addEventListener('click', () => {
		try {
			for (const c of shown)
				sessionStorage.setItem(`grom:diagDismissed:${c}`, '1');
			sessionStorage.removeItem('grom:diagDismissed');
		} catch {}
		banner.classList.remove('is-visible');
	});
	document.getElementById('diagEditScan')?.addEventListener('click', (e) => {
		e.preventDefault();
		S.view = 'config';
		S.configSection = 'discovery';
		pushUrl();
		render();
	});
	document.getElementById('diagViewGaps')?.addEventListener('click', (e) => {
		e.preventDefault();
		S.view = 'repos';
		pushUrl();
		render();
	});
}

// homedir sniffing without a homedir endpoint: macOS (/Users/<u>) and
// linux (/home/<u>) both keep the user as the third path segment.
function homeDirOf(p) {
	if (typeof p !== 'string') return null;
	const m = /^\/(Users|home)\/[^/]+/.exec(p);
	return m ? m[0] : null;
}

function withHomeTilde(p) {
	const home = homeDirOf(p);
	if (home && (p === home || p.startsWith(home + '/')))
		return '~' + p.slice(home.length);
	return p;
}

export function openAddRepoModal(prefillFullName, opts = {}) {
	const d = S.overview?.diagnostics;
	const bulkQueue = (opts && opts.bulkQueue) || [];
	const bulkTotal = (opts && opts.bulkTotal) || 0;
	const bulkDone = (opts && opts.bulkDone) || 0;
	const box = document.getElementById('modalBox');
	const modal = document.getElementById('modal');
	// we need config to know defaults.bugs/scm — fetch it, then name the
	// effective defaults in the placeholder options (fetched-then-ignored
	// was the old bug: the selects never said what "" means).
	box.innerHTML = `<div class="modal-pad"><h3 class="modal-title modal-title--tight">Add repo${bulkTotal > 1 ? ` <span class="mono">gap ${bulkDone + 1} of ${bulkTotal}</span>` : ''}</h3><div class="mono modal-sub">Pin a local checkout so it appears in the queue. Works for Detail gaps or any git checkout.</div><div class="modal-stack">
    <label class="field-col"><span class="field-label">Local path *</span><input id="addRepoPath" class="config-input" placeholder="~/tools/grom" value="" autofocus><div id="addRepoPathHint" class="mono shared__muted-note"></div></label>
    <div id="addRepoDetected" class="detect-box is-hidden"></div>
    <label class="field-col"><span class="field-label">Repo name *</span><input id="addRepoFullName" class="config-input" placeholder="owner/repo" value="${esc(prefillFullName || '')}"><div class="mono field-hint">owner/repo for github, or group/subgroup/repo for gitlab/forgejo</div></label>
    <button class="btn btn--clear" id="addRepoCustomize" aria-expanded="false">Customize bug source / SCM</button>
    <div class="field-grid is-hidden" id="addRepoProviders">
      <label class="field-col field-col--flex"><span class="field-label">Bug source</span><select id="addRepoBugs" class="config-input"><option value="">default</option><option value="detail">detail</option><option value="github">github</option><option value="gitlab">gitlab</option><option value="forgejo">forgejo</option><option value="monday">monday</option></select></label>
      <label class="field-col field-col--flex"><span class="field-label">SCM</span><select id="addRepoScm" class="config-input"><option value="">auto</option><option value="github">github</option><option value="gitlab">gitlab</option><option value="bitbucket">bitbucket</option><option value="forgejo">forgejo</option></select></label>
    </div>
    <div class="mode-box">
      <label class="modal-check"><input type="radio" name="addRepoMode" value="pin" checked> <span class="strong">Pin explicit path</span> <span class="muted">— repos["owner/repo"].path</span></label>
      <label class="modal-check"><input type="radio" name="addRepoMode" value="scanRoot" disabled> <span class="strong">Add scan root</span> <span class="muted">— scanRoots += parent dir</span></label>
      <div id="addRepoModeHint" class="mono field-hint">Pin is best for one-offs outside scanRoots (like ~/tools/grom).</div>
    </div>
    <div id="addRepoError" class="form-error is-hidden"></div>
  </div><div class="modal-row modal-row--spaced-lg"><button class="btn" id="addRepoCancel">Cancel</button>${bulkQueue.length ? '<button class="btn" id="addRepoStop">Stop</button>' : ''}<button class="btn primary" id="addRepoDo" disabled>Add repo</button></div></div>`;
	modal.classList.add('open');
	// return focus where it came from — keyboard users opened this from a
	// gap row, the banner, or the repos header, not from nowhere.
	const opener =
		document.activeElement instanceof HTMLElement
			? document.activeElement
			: null;
	const closeModal = () => {
		modal.classList.remove('open');
		document.removeEventListener('keydown', onModalKey);
		if (opener && document.contains(opener))
			opener.focus({ preventScroll: true });
	};
	function onModalKey(e) {
		if (e.key === 'Escape' && modal.classList.contains('open'))
			closeModal();
	}
	document.addEventListener('keydown', onModalKey);
	// fetch defaults for selects
	(async () => {
		try {
			const rc = await fetch('/api/config');
			const j = await rc.json();
			const cfg = j.config || {};
			const defBugs = cfg.defaults?.bugs || 'github';
			const defScm = cfg.defaults?.scm || 'github';
			document.getElementById('addRepoBugs').value = '';
			document.getElementById('addRepoScm').value = '';
			// name the effective defaults so "" is a choice, not a mystery
			document.querySelector(
				'#addRepoBugs option[value=""]',
			).textContent = `default (${defBugs})`;
			document.querySelector('#addRepoScm option[value=""]').textContent =
				`auto (${defScm})`;
			const hintEl = document.getElementById('addRepoPathHint');
			if (d)
				hintEl.textContent = d.scanRoots?.length
					? `Current scan roots: ${d.scanRoots.join(', ')}`
					: 'No scan roots configured';
			// if prefill gap, suggest path hint
			if (prefillFullName && d?.scanRoots) {
				hintEl.textContent += ` · this Detail repo has no local checkout — enter its path`;
			}
		} catch {
			// config unreachable: say the defaults are unknown instead of
			// leaving bare labels that pretend certainty
			const b = document.querySelector('#addRepoBugs option[value=""]');
			const s = document.querySelector('#addRepoScm option[value=""]');
			if (b) b.textContent = 'default (?)';
			if (s) s.textContent = 'auto (?)';
		}
	})();

	const pathInput = document.getElementById('addRepoPath');
	const fullNameInput = document.getElementById('addRepoFullName');
	const bugsSel = document.getElementById('addRepoBugs');
	const scmSel = document.getElementById('addRepoScm');
	const errorEl = document.getElementById('addRepoError');
	const detectedEl = document.getElementById('addRepoDetected');
	const doBtn = document.getElementById('addRepoDo');
	const modeHint = document.getElementById('addRepoModeHint');
	const providersBox = document.getElementById('addRepoProviders');
	const customizeBtn = document.getElementById('addRepoCustomize');
	let lastValidated = null;
	let debounce = null;

	function revealProviders() {
		if (!providersBox) return;
		providersBox.classList.remove('is-hidden');
		if (customizeBtn) customizeBtn.setAttribute('aria-expanded', 'true');
	}
	// provider taxonomy stays folded until validation succeeds or the user
	// explicitly asks — path + name + mode come first.
	if (customizeBtn)
		customizeBtn.addEventListener('click', () => {
			const hidden = providersBox.classList.toggle('is-hidden');
			customizeBtn.setAttribute('aria-expanded', String(!hidden));
		});

	function updateModeHint() {
		const mode = document.querySelector(
			'input[name="addRepoMode"]:checked',
		)?.value;
		if (mode === 'scanRoot') {
			modeHint.textContent =
				'Will add parent dir to scanRoots — other repos there will be auto-discovered too.';
		} else {
			modeHint.textContent =
				'Pin is best for one-offs outside scanRoots (like ~/tools/grom).';
		}
	}
	document
		.querySelectorAll('input[name="addRepoMode"]')
		.forEach((r) => r.addEventListener('change', updateModeHint));

	function setError(msg) {
		if (!msg) {
			errorEl.classList.add('is-hidden');
			errorEl.textContent = '';
			return;
		}
		errorEl.textContent = msg;
		errorEl.classList.remove('is-hidden');
	}
	function updateDoBtn() {
		const ok = pathInput.value.trim() && fullNameInput.value.trim();
		doBtn.disabled = !ok;
	}
	pathInput.addEventListener('input', () => {
		updateDoBtn();
		scheduleValidate();
	});
	fullNameInput.addEventListener('input', updateDoBtn);

	function scheduleValidate() {
		clearTimeout(debounce);
		const v = pathInput.value.trim();
		if (!v) {
			detectedEl.classList.add('is-hidden');
			return;
		}
		debounce = setTimeout(async () => {
			detectedEl.classList.remove('is-hidden');
			detectedEl.innerHTML = `<span class="spinner repo__spinner--sm"></span> checking…`;
			try {
				const r = await fetch('/api/repos/validate', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ path: v }),
				});
				const j = await r.json();
				lastValidated = j;
				if (j.ok) {
					let html = `<div class="repo__detect-result"><div><span class="repo__detect-label">Detected:</span> <span class="mono">${esc(j.fullName || '—')}</span> <span class="repo__muted">· ${esc(j.scm || '—')} · ${esc(j.host || '—')}</span></div><div class="mono repo__origin">${esc(j.origin || 'no origin')}</div><div class="mono repo__muted">${esc(j.path || '')}</div>`;
					if (j.alreadyTracked)
						html += `<div class="repo__tracked-note">Already tracked — saving will update its path.</div>`;
					if (j.warning)
						html += `<div class="repo__warn-note">${esc(j.warning)}</div>`;
					html += `</div>`;
					detectedEl.innerHTML = html;
					if (
						j.fullName &&
						(!fullNameInput.value.trim() ||
							fullNameInput.dataset.auto === '1')
					) {
						fullNameInput.value = j.fullName;
						fullNameInput.dataset.auto = '1';
						updateDoBtn();
					}
					if (j.scm && !scmSel.value) scmSel.value = j.scm;
					// taxonomy unlocks on proof: a validated checkout is
					// what the provider selects describe. scanRoot mode
					// needs a validated parent dir — no /tmp fiction.
					revealProviders();
					document.querySelector(
						'input[name="addRepoMode"][value="scanRoot"]',
					).disabled = false;
					// auto-select mode: if parent dir not in scanRoots, default to pin
					const parent = j.path
						? j.path.split('/').slice(0, -1).join('/')
						: '';
					const d2 = S.overview?.diagnostics;
					const inRoot = d2?.scanRootsResolved?.some(
						(r) => j.path.startsWith(r + '/') || j.path === r,
					);
					if (!inRoot) {
						document.querySelector(
							'input[name="addRepoMode"][value="pin"]',
						).checked = true;
					} else {
						document.querySelector(
							'input[name="addRepoMode"][value="scanRoot"]',
						).checked = true;
					}
					updateModeHint();
					setError(null);
				} else {
					detectedEl.innerHTML = `<span class="repo__error-text">${esc(j.error || 'invalid')}</span>`;
					setError(j.error);
					// still allow manual repo name if origin bad
				}
			} catch (e) {
				detectedEl.innerHTML = `<span class="repo__error-text">validate failed: ${esc(e.message)}</span>`;
			}
		}, 350);
	}
	// if prefill path empty, don't validate yet; if prefill fullName, user will type path
	pathInput.focus();

	document.getElementById('addRepoCancel').onclick = () => closeModal();
	document.getElementById('addRepoStop')?.addEventListener('click', () => {
		closeModal();
		showToast('Stopped — pinned so far stay pinned', 1600);
	});
	doBtn.onclick = async () => {
		const p = pathInput.value.trim();
		const fullName = fullNameInput.value.trim();
		if (!p || !fullName) {
			setError('Path and repo name required');
			return;
		}
		// validate fullName shape lightly
		const parts = fullName.split('/').filter(Boolean);
		if (parts.length < 2) {
			setError('Repo name must be owner/repo (or group/sub/repo)');
			return;
		}
		const mode =
			document.querySelector('input[name="addRepoMode"]:checked')
				?.value || 'pin';
		// no fabricated parents: scanRoot needs a validated checkout
		if (mode === 'scanRoot' && !lastValidated?.path) {
			setError('Validate the path first — enter a local checkout above');
			return;
		}
		doBtn.disabled = true;
		doBtn.innerHTML =
			'<span class="spinner repo__spinner--sm"></span>Saving…';
		setError(null);
		try {
			const rc = await fetch('/api/config');
			const j = await rc.json();
			const cfg = j.config || {};
			cfg.repos = cfg.repos || {};
			let storePathForOptimistic = lastValidated?.path || p;
			if (mode === 'pin') {
				cfg.repos[fullName] = cfg.repos[fullName] || {};
				// store path as ~/... if under homedir for portability
				let storePath = p;
				// keep as user typed (with ~) if it started with ~/
				if (p.startsWith('~/')) storePath = p;
				else storePath = withHomeTilde(p);
				cfg.repos[fullName].path = storePath;
				storePathForOptimistic = storePath;
				if (bugsSel.value) cfg.repos[fullName].bugs = bugsSel.value;
				else delete cfg.repos[fullName].bugs;
				if (scmSel.value) cfg.repos[fullName].scm = scmSel.value;
				else delete cfg.repos[fullName].scm;
				// ensure enabled not forgotten
				if (cfg.repos[fullName].enabled === false)
					delete cfg.repos[fullName].enabled;
			} else {
				// scanRoot mode — parent dir comes from the validated path;
				// the do-button guard above guarantees lastValidated (no
				// /tmp fiction when validation hasn't returned).
				const validatedPath = lastValidated.path;
				const parent =
					validatedPath.split('/').slice(0, -1).join('/') ||
					validatedPath;
				// convert parent back to ~/ if under homedir
				const storeRoot = withHomeTilde(parent) || parent;
				cfg.scanRoots = cfg.scanRoots || [];
				if (!cfg.scanRoots.includes(storeRoot))
					cfg.scanRoots.push(storeRoot);
				// also ensure repos entry not needed — but if user wants both, pin will also track; scanRoot alone is enough for discovered
			}
			const r = await fetch('/api/config', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(cfg),
			});
			const jr = await r.json();
			if (!r.ok) throw new Error((jr.errors || [jr.error]).join(', '));
			modal.classList.remove('open');
			showToast(`Added ${fullName} — syncing…`);
			clearDiagDismissals();
			// optimistic: update UI instantly so it doesn't look broken while load() fetches Detail+GitHub
			const optimisticPath =
				storePathForOptimistic || lastValidated?.path || p;
			try {
				if (S.overview) {
					if (S.overview.diagnostics?.gaps)
						S.overview.diagnostics.gaps =
							S.overview.diagnostics.gaps.filter(
								(g) => g.fullName !== fullName,
							);
					if (S.overview.diagnostics)
						S.overview.diagnostics.localFindingsCount =
							(S.overview.diagnostics.localFindingsCount || 0) +
							1;
					if (!S.overview.repos.some((rr) => rr.repo === fullName)) {
						S.overview.repos.push({
							repo: fullName,
							path: optimisticPath,
							pendingBugs: [],
							openPRs: [],
							source: 'config',
							enabled: true,
							mainSha: null,
							deployedSha: null,
							lastRun: null,
							deployConfigured: false,
							deployInfo: null,
							deployInfos: {},
							_optimistic: true,
						});
						S.overview.repos.sort((a, b) =>
							a.repo.localeCompare(b.repo),
						);
					}
					// if we added a scanRoot, also optimistically add it to diagnostics
					if (mode === 'scanRoot') {
						const parentForDiag =
							optimisticPath.split('/').slice(0, -1).join('/') ||
							optimisticPath;
						const storeRootDiag =
							withHomeTilde(parentForDiag) || parentForDiag;
						if (
							S.overview.diagnostics &&
							!S.overview.diagnostics.scanRoots.includes(
								storeRootDiag,
							)
						) {
							S.overview.diagnostics.scanRoots.push(
								storeRootDiag,
							);
						}
					}
					renderDiagnosticsBanner();
					render();
					setTimeout(() => {
						const row = document.querySelector(
							`[data-repo-row="${CSS.escape(fullName)}"]`,
						);
						if (row) {
							row.classList.add('row-flash');
							row.scrollIntoView({
								behavior: 'smooth',
								block: 'center',
							});
							if (!row.querySelector('.optimistic-pill')) {
								const pill = document.createElement('span');
								pill.className = 'optimistic-pill';
								pill.innerHTML =
									'<span class="spinner repo__spinner--xs"></span>syncing…';
								// insert after repo name mono
								const target = row.querySelector('.mono');
								if (target)
									target.insertAdjacentElement(
										'afterend',
										pill,
									);
								else row.appendChild(pill);
							}
						}
					}, 80);
				}
			} catch {}
			// background refresh — replaces optimistic with real data.
			// in bulk mode the next gap opens once this one lands.
			load()
				.then(() => {
					render();
					if (bulkQueue.length) {
						const [next, ...later] = bulkQueue;
						showToast(
							`✓ ${fullName} synced — gap ${bulkDone + 1} of ${bulkTotal}`,
							1600,
						);
						openAddRepoModal(next, {
							bulkQueue: later,
							bulkTotal,
							bulkDone: bulkDone + 1,
						});
					} else {
						showToast(
							bulkTotal > 1
								? `✓ all ${bulkTotal} gaps pinned`
								: `✓ ${fullName} synced`,
							1600,
						);
					}
				})
				.catch(() => {
					showToast('Sync failed — refresh to retry', 2500);
				});
		} catch (e) {
			setError(e.message);
			doBtn.disabled = false;
			doBtn.textContent = 'Add repo';
		}
	};
}
