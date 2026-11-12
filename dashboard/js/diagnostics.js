// diagnostics.js — diagnostics banner + add-repo modal (GH #115: split from dashboard/index.html).
import { S } from './state.js';
import { esc } from './utils.js';
import { render } from './app.js';
import { pushUrl } from './router.js';
import { showToast, updateChrome } from './chrome.js';
import { load } from './overview-store.js';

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
	const dismissed = sessionStorage.getItem('grom:diagDismissed') === '1';
	if (dismissed) {
		banner.classList.remove('is-visible');
		return;
	}
	const parts = [];
	let hasIssue = false;

	if (d.detailMode && !d.detailAvailable) {
		hasIssue = true;
		const err = d.detailError
			? ` — ${esc(d.detailError.slice(0, 120))}`
			: '';
		parts.push(
			`<span class="diag-line"><span class="dot dot--fail"></span><span class="diag-strong-err">Detail unavailable — showing discovered repos${esc(err)}.</span> <span class="diag-muted">Install \`detail\` or set <span class="mono code-chip code-chip--err">defaults.bugs=github</span></span></span>`,
		);
	}
	if (d.missingRoots && d.missingRoots.length) {
		hasIssue = true;
		parts.push(
			`<span class="diag-warn">Scan root missing:</span> <span class="mono code-chip code-chip--warn">${esc(d.missingRoots.join(', '))}</span> <a href="#" id="diagEditScan" class="diag-link">Edit in Config →</a>`,
		);
	}
	if (d.gaps && d.gaps.length) {
		hasIssue = true;
		const first = esc(d.gaps[0].fullName);
		const more = d.gaps.length > 1 ? ` +${d.gaps.length - 1} more` : '';
		const reason = esc(d.gaps[0].reason || 'no local checkout found');
		const scanHint =
			d.scanRoots && d.scanRoots.length
				? `Scan roots: ${esc(d.scanRoots.join(', '))}`
				: 'No scan roots configured';
		parts.push(
			`<span class="diag-line diag-line--wrap"><span class="diag-warn-strong">${d.gaps.length} Detail repo${d.gaps.length === 1 ? '' : 's'} without local checkout:</span> <span class="mono code-chip code-chip--warn-strong">${first}${more}</span> <span class="diag-muted">${reason}</span> <span class="diag-faint">· ${scanHint}</span> <span class="diag-faint">may be outside scan roots</span> <button class="btn primary btn--diag" id="diagAddRepo">+ Add repo</button> <a href="#" id="diagViewGaps" class="diag-link">View all →</a></span>`,
		);
	}
	if (d.truncated) {
		hasIssue = true;
		parts.push(
			`<span class="diag-warn">${esc(String(d.truncated.totalDiscovered))} repos discovered, showing ${esc(String(d.truncated.shown))} (maxAutoDiscovered=${esc(String(d.truncated.maxAutoDiscovered))})</span> <span class="diag-muted">— narrow <span class="mono">scanRoots</span> or raise <span class="mono">maxAutoDiscovered</span> in Config</span>`,
		);
	}
	const vh = d.verifierHealth;
	if (vh?.summary?.anyQuotaHit) {
		hasIssue = true;
		const worst = vh.perRepo.find((r) => r.quotaHit) || vh.perRepo[0];
		const model = worst?.lastError?.model || 'verifier';
		const noun =
			worst?.quotaCode === 'rate_limit' ? 'hit rate limit' : 'hit free limit';
		const fbModel = worst?.fallbackModel || 'scan.model';
		const costNote = worst?.fallbackToPaid
			? worst?.fallbackIsGo
				? ' (costing Go)'
				: ' (costing paid usage)'
			: '';
		const count = worst?.fallbackAttempts ?? vh.summary.totalFallbacks;
		parts.push(
			`<span class="diag-line"><span class="dot dot--fail"></span><span class="diag-strong-err">Verifier ${esc(noun)} — ${esc(model)}</span> <span class="diag-muted">· ${esc(String(count))} fallback(s) to <span class="mono code-chip code-chip--warn">${esc(fbModel)}</span> in 24h${esc(costNote)}</span> <a href="#" id="diagEditVerifier" class="diag-link">Edit in Config →</a></span>`,
		);
	} else if (
		vh?.perRepo?.some(
			(r) => r.consecutiveFailures >= 3 || r.fallbackRate > 0.5,
		)
	) {
		hasIssue = true;
		const bad = vh.perRepo.filter(
			(r) => r.consecutiveFailures >= 3 || r.fallbackRate > 0.5,
		);
		parts.push(
			`<span class="diag-warn">Verifier falling back often:</span> <span class="mono code-chip code-chip--warn">${esc(bad.map((b) => `${b.repo} ${Math.round(b.fallbackRate * 100)}%`).join(', '))}</span> <span class="diag-muted">· check scan.log</span> <a href="#" id="diagEditVerifier" class="diag-link">Config →</a>`,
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
		sessionStorage.setItem('grom:diagDismissed', '1');
		banner.classList.remove('is-visible');
	});
	document.getElementById('diagEditScan')?.addEventListener('click', (e) => {
		e.preventDefault();
		S.view = 'config';
		S.configSection = 'scanning';
		pushUrl();
		render();
	});
	document
		.getElementById('diagEditVerifier')
		?.addEventListener('click', (e) => {
			e.preventDefault();
			S.view = 'config';
			S.configSection = 'automation';
			pushUrl();
			render();
		});
	document.getElementById('diagViewGaps')?.addEventListener('click', (e) => {
		e.preventDefault();
		S.view = 'repos';
		pushUrl();
		render();
	});
	document.getElementById('diagAddRepo')?.addEventListener('click', (e) => {
		e.preventDefault();
		openAddRepoModal(d.gaps?.[0]?.fullName || null);
	});
}

export function openAddRepoModal(prefillFullName) {
	const d = S.overview?.diagnostics;
	const defaultBugs = S.overview ? null : null; // will fetch config
	const box = document.getElementById('modalBox');
	const modal = document.getElementById('modal');
	const suggestedPath = prefillFullName ? '' : '';
	// we need config to know defaults.bugs/scm — fetch it
	box.innerHTML = `<div class="modal-pad"><h3 class="modal-title modal-title--tight">Add repo</h3><div class="mono modal-sub">Pin a local checkout so it appears in the queue. Works for Detail gaps or any git checkout.</div><div class="modal-stack">
    <label class="field-col"><span class="field-label">Local path *</span><input id="addRepoPath" class="config-input" placeholder="~/tools/grom" value="${esc(suggestedPath)}" autofocus><div id="addRepoPathHint" class="mono x-misc-03"></div></label>
    <div id="addRepoDetected" class="detect-box is-hidden"></div>
    <label class="field-col"><span class="field-label">Repo name *</span><input id="addRepoFullName" class="config-input" placeholder="owner/repo" value="${esc(prefillFullName || '')}"><div class="mono field-hint">owner/repo for github, or group/subgroup/repo for gitlab/forgejo</div></label>
    <div class="field-grid">
      <label class="field-col field-col--flex"><span class="field-label">Bug source</span><select id="addRepoBugs" class="config-input"><option value="">default</option><option value="detail">detail</option><option value="github">github</option><option value="forgejo">forgejo</option></select></label>
      <label class="field-col field-col--flex"><span class="field-label">SCM</span><select id="addRepoScm" class="config-input"><option value="">auto</option><option value="github">github</option><option value="gitlab">gitlab</option><option value="bitbucket">bitbucket</option><option value="forgejo">forgejo</option></select></label>
    </div>
    <div class="mode-box">
      <label class="modal-check"><input type="radio" name="addRepoMode" value="pin" checked> <span class="strong">Pin explicit path</span> <span class="muted">— repos["owner/repo"].path</span></label>
      <label class="modal-check"><input type="radio" name="addRepoMode" value="scanRoot"> <span class="strong">Add scan root</span> <span class="muted">— scanRoots += parent dir</span></label>
      <div id="addRepoModeHint" class="mono field-hint">Pin is best for one-offs outside scanRoots (like ~/tools/grom).</div>
    </div>
    <div id="addRepoError" class="form-error is-hidden"></div>
  </div><div class="modal-row modal-row--spaced-lg"><button class="btn" id="addRepoCancel">Cancel</button><button class="btn primary" id="addRepoDo" disabled>Add repo</button></div></div>`;
	modal.classList.add('open');
	// close on backdrop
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
			// set hint
			const hintEl = document.getElementById('addRepoPathHint');
			if (d)
				hintEl.textContent = d.scanRoots?.length
					? `Current scan roots: ${d.scanRoots.join(', ')}`
					: 'No scan roots configured';
			// if prefill gap, suggest path hint
			if (prefillFullName && d?.scanRoots) {
				hintEl.textContent += ` · this Detail repo has no local checkout — enter its path`;
			}
			// if prefill path from gap? try to suggest ~/tools/grom style for grom gap
			if (
				prefillFullName === 'zhephree/grom' &&
				!document.getElementById('addRepoPath').value
			) {
				// leave empty, hint will show
			}
		} catch {}
	})();

	const pathInput = document.getElementById('addRepoPath');
	const fullNameInput = document.getElementById('addRepoFullName');
	const bugsSel = document.getElementById('addRepoBugs');
	const scmSel = document.getElementById('addRepoScm');
	const errorEl = document.getElementById('addRepoError');
	const detectedEl = document.getElementById('addRepoDetected');
	const doBtn = document.getElementById('addRepoDo');
	const modeHint = document.getElementById('addRepoModeHint');
	let lastValidated = null;
	let debounce = null;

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
			detectedEl.innerHTML = `<span class="spinner x-repo-01"></span> checking…`;
			try {
				const r = await fetch('/api/repos/validate', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ path: v }),
				});
				const j = await r.json();
				lastValidated = j;
				if (j.ok) {
					let html = `<div class="x-repo-02"><div><span class="x-repo-03">Detected:</span> <span class="mono">${esc(j.fullName || '—')}</span> <span class="x-repo-04">· ${esc(j.scm || '—')} · ${esc(j.host || '—')}</span></div><div class="mono x-repo-05">${esc(j.origin || 'no origin')}</div><div class="mono x-repo-04">${esc(j.path || '')}</div>`;
					if (j.alreadyTracked)
						html += `<div class="x-repo-06">Already tracked — saving will update its path.</div>`;
					if (j.warning)
						html += `<div class="x-repo-07">${esc(j.warning)}</div>`;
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
					detectedEl.innerHTML = `<span class="x-repo-08">${esc(j.error || 'invalid')}</span>`;
					setError(j.error);
					// still allow manual repo name if origin bad
				}
			} catch (e) {
				detectedEl.innerHTML = `<span class="x-repo-08">validate failed: ${esc(e.message)}</span>`;
			}
		}, 350);
	}
	// if prefill path empty, don't validate yet; if prefill fullName, user will type path
	pathInput.focus();

	document.getElementById('addRepoCancel').onclick = () =>
		modal.classList.remove('open');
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
		doBtn.disabled = true;
		doBtn.innerHTML = '<span class="spinner x-repo-01"></span>Saving…';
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
				try {
					const home = await (async () => {
						const r = await fetch('/api/config');
						const jj = await r.json();
						return jj.config;
					})();
				} catch {}
				// keep as user typed (with ~) if it started with ~/
				if (p.startsWith('~/')) storePath = p;
				else {
					// try to make ~/ if under homedir
					const r2 = await fetch('/api/overview');
					const ov = await r2.json().catch(() => ({}));
					const diag = ov.diagnostics;
					// simple: if path starts with /Users, convert to ~ for storage
					const homedir = p.startsWith('/Users/')
						? p.split('/').slice(0, 3).join('/')
						: null;
					if (homedir && p.startsWith(homedir + '/'))
						storePath = '~' + p.slice(homedir.length);
					else storePath = p;
				}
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
				// scanRoot mode — add parent dir to scanRoots
				const expanded = p.replace(/^~/, '');
				// we need to derive parent dir from validated path if available
				const validatedPath =
					lastValidated?.path || p.replace(/^~/, '/tmp');
				const parent =
					validatedPath.split('/').slice(0, -1).join('/') ||
					validatedPath;
				// convert parent back to ~/ if under homedir
				let storeRoot = parent;
				// try to use ~ again
				if (parent.startsWith('/Users/')) {
					const homedir = parent.split('/').slice(0, 3).join('/');
					if (parent === homedir) storeRoot = '~';
					else if (parent.startsWith(homedir + '/'))
						storeRoot = '~' + parent.slice(homedir.length);
				}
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
			sessionStorage.removeItem('grom:diagDismissed');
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
						let storeRootDiag = parentForDiag;
						if (parentForDiag.startsWith('/Users/')) {
							const homedirDiag = parentForDiag
								.split('/')
								.slice(0, 3)
								.join('/');
							if (parentForDiag === homedirDiag)
								storeRootDiag = '~';
							else if (
								parentForDiag.startsWith(homedirDiag + '/')
							)
								storeRootDiag =
									'~' +
									parentForDiag.slice(homedirDiag.length);
						}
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
								pill.className = 'optimistic-pill';
								pill.innerHTML =
									'<span class="spinner x-repo-09"></span>syncing…';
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
			// background refresh — replaces optimistic with real data
			load()
				.then(() => {
					render();
					showToast(`✓ ${fullName} synced`, 1600);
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
