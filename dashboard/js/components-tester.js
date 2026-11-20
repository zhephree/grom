// components-tester.js — modal lab for /components (fake, no API)
import { esc, ansiToHtml } from './utils.js';
import { openDrawer, closeDrawer, modalHeaderHtml } from './modal-drawer.js';

const $ = (s) => document.getElementById(s);

function curState() {
	const type = $('ctlType')?.value || 'merge';
	const provider = $('ctlProvider')?.value || '';
	const id = $('ctlId')?.value || '402';
	const repo = $('ctlRepo')?.value || 'zhephree/504comedy';
	const branch = $('ctlBranch')?.value || 'fix/bug_f2c0';
	return { type, provider, id, repo, branch };
}

function updateCurDesc() {
	const s = curState();
	const el = $('curDesc');
	if (el)
		el.textContent = `${s.type} — ${s.provider || '(no pill)'} — ${s.provider ? s.repo + ' · ' : ''}${s.type === 'bugClose' || s.type === 'bugReopen' ? 'bug' : '#'}${s.id}`;
}

function statusText() {
	const sel = $('ctlStatus')?.value || 'Merging…';
	if (sel === 'custom')
		return $('ctlCustom')?.value?.trim() || 'Custom status…';
	return sel;
}

function logText() {
	let t = $('ctlLog')?.value || '';
	if ($('ctlLongLog')?.checked) t = Array(8).fill(t).join('\n');
	return t;
}

function closeModal() {
	closeDrawer({ clear: true });
	const m = $('modal');
	if (m) {
		m.classList.remove('is-drawer');
		m.classList.remove('open');
	}
}

function openModalWith(html) {
	const box = $('modalBox');
	if (!box) return;
	box.innerHTML = html;
	const m = $('modal');
	if (m) {
		m.classList.add('is-drawer');
		m.classList.add('open');
	}
	// wire cancel/close within the freshly injected box
	$('labCancel')?.addEventListener('click', closeModal);
	// also wire the outer overlay click already in HTML, but ensure primary does fake
	$('labDo')?.addEventListener('click', onLabDo);
}

function onLabDo() {
	const btn = $('labDo');
	if (!btn) return;
	btn.disabled = true;
	const orig = btn.textContent;
	btn.textContent = 'Working…';
	const st = statusText();
	const lg = logText();
	let html = ansiToHtml(st);
	if (lg) html += '<br>' + ansiToHtml(lg);
	// show drawer now — hidden until this moment
	openDrawer(html, { log: true });
	// fake completion after a beat: replace with Done if short, keep log if long
	setTimeout(() => {
		const done = document.querySelector('#modalDrawerInner');
		if (!done) return;
		// append a tick for demo
		if (lg && lg.length > 20) {
			done.insertAdjacentHTML(
				'beforeend',
				'<br>' +
					ansiToHtml(
						'✓ Done — drawer expanded downward, box stayed at 6vh',
					),
			);
			done.scrollTop = done.scrollHeight;
		}
		btn.disabled = false;
		btn.textContent = orig;
	}, 900);
}

function buildModal() {
	const type = $('ctlType').value;
	const provider = $('ctlProvider').value;
	const pill = provider ? `provider: ${provider}` : '';
	const repo = esc($('ctlRepo').value || 'zhephree/504comedy');
	const branch = esc($('ctlBranch').value || 'fix/bug_f2c0');
	const id = esc($('ctlId').value || '402');
	const deleteBranch = $('ctlDeleteBranch').checked;
	const bg = $('ctlBg').checked;
	const linked = $('ctlLinked').checked;
	const closeState = $('ctlCloseState').value;
	const draft = $('ctlDraft').value === 'on';
	const blocked = $('ctlBlocked').checked;
	const gen = $('ctlGenerate').checked;

	const hdr = (t) => modalHeaderHtml(t, pill);
	const cancelRow = `<div class="modal-row modal-row--spaced"><button class="btn" id="labCancel">Cancel</button><button class="btn primary" id="labDo">${primaryLabel(type)}</button></div>`;

	let inner = '';
	if (type === 'merge') {
		inner = `${hdr(`Merge PR #${id}?`)}${blocked ? `<div class="meta">Blocked: changes requested — resolve or force</div>` : ''}<div class="mono pr-detail__merge-branch-line">Branch <span class="pr__strong">${branch}</span> → ${repo}</div><div class="meta">This runs <span class="mono">gh pr merge ${id} --repo ${repo} --squash</span></div><pre class="pr-detail__merge-cmd">gh pr merge ${id} --repo ${repo} --squash${deleteBranch ? ' --delete-branch' : ''}</pre><label class="modal-check"><input type="checkbox" ${deleteBranch ? 'checked' : ''} disabled> Delete branch after merge</label><label class="modal-check"><input type="checkbox" ${bg ? 'checked' : ''} disabled> Run in background</label>`;
	} else if (type === 'deploy') {
		const cmd = `ssh pi 'git -C /srv/sideboard pull && sudo systemctl restart sideboard'`;
		inner = `${hdr(`Deploy ${repo}?`)}<div class="mono repo__cmd-box">${esc(cmd)}</div><div class="repo__modal-actions"><button class="btn" disabled>Cancel</button><button class="btn" disabled>Dry run</button><button class="btn primary" disabled>Deploy now</button></div><label class="modal-check"><input type="checkbox" ${bg ? 'checked' : ''} disabled> Run in background</label>`;
	} else if (type === 'closeTrackers') {
		inner = `${hdr(`Close trackers for bug_f2c0?`)}<div class="meta">Runs <span class="mono">detail bugs close bug_f2c0 --state resolved</span> and <span class="mono">gh issue close</span> for linked issues.</div><div style="background:#F3F4F6;border:1px solid var(--border-default);border-radius:8px;padding:8px 10px;display:flex;gap:8px;align-items:center"><span style="width:8px;height:8px;background:#059669;border-radius:999px"></span><span class="mono" style="font-size:11px">idempotent — no-op if already closed</span></div>`;
	} else if (type === 'prClose') {
		inner = `${hdr(`Close PR #${id}?`)}<div class="pr-action-stack"><label class="field-col"><span class="field-label">Reason (optional — posted as a comment before the action)</span><textarea class="config-input pr-action-text" placeholder="Reason"></textarea></label><label class="modal-check"><input type="checkbox" ${deleteBranch ? 'checked' : ''} disabled> Delete branch after close</label><div style="background:var(--surface-muted-background);border:1px solid var(--border-default);border-radius:8px;padding:10px"><label class="modal-check"><input type="checkbox" ${linked ? 'checked' : ''} disabled> Also close linked issue · bug_f2c0</label><div style="display:flex;gap:8px;margin-top:8px"><div style="flex:1;border:1px solid var(--border-default);border-radius:8px;padding:6px 10px;background:var(--surface-background);font-size:12px">${esc(closeState)} ▾</div></div></div></div>`;
	} else if (type === 'prReopen') {
		inner = `${hdr(`Reopen PR #${id}?`)}<div class="pr-action-stack"><label class="field-col"><span class="field-label">Reason (optional)</span><textarea class="config-input pr-action-text" placeholder="Reason"></textarea></label></div>`;
	} else if (type === 'prReview') {
		inner = `${hdr(`Request changes on PR #${id}?`)}<div class="pr-action-stack"><label class="field-col"><span class="field-label">What needs to change? (required)</span><textarea class="config-input pr-action-text" placeholder="What needs to change?"></textarea></label></div>`;
	} else if (type === 'bugClose') {
		inner = `${hdr(`Close bug_f2c0?`)}<div class="meta">Detail → resolved/dismissed + linked gh closes · branch <span class="mono">${branch}</span></div><div class="pr-action-stack"><label class="modal-check"><input type="radio" checked disabled> Resolved (fixed)</label><label class="modal-check"><input type="radio" disabled> Dismissed (won't fix)</label><label class="field-col"><span class="field-label">Reason (optional — posted as a comment before close)</span><textarea class="config-input pr-action-text" placeholder="reason"></textarea></label><label class="modal-check"><input type="checkbox" ${deleteBranch ? 'checked' : ''} disabled> Delete branch ${branch} after close</label><label class="modal-check"><input type="checkbox" ${bg ? 'checked' : ''} disabled> Run in background</label></div>`;
	} else if (type === 'bugReopen') {
		inner = `${hdr(`Reopen bug_f2c0?`)}<div class="pr-action-stack"><label class="field-col"><span class="field-label">Reason (optional — posted as a comment before reopen)</span><textarea class="config-input pr-action-text" placeholder="reason"></textarea></label><label class="modal-check"><input type="checkbox" ${bg ? 'checked' : ''} disabled> Run in background</label></div>`;
	} else if (type === 'createPr') {
		inner = `${hdr(`New PR in ${repo}`)}<div class="meta">Head <span class="mono">${branch}</span> → <span class="mono">main</span></div><div style="display:flex;flex-direction:column;gap:10px;margin-top:8px"><div style="display:flex;gap:8px"><div style="flex:1"><div class="field-label">Head (source)</div><div style="border:1px solid var(--border-default);border-radius:8px;padding:6px 10px;background:var(--surface-background)">${branch} · 2h ago</div></div><div style="flex:1"><div class="field-label">Base (target)</div><div style="border:1px solid var(--border-default);border-radius:8px;padding:6px 10px">main</div></div></div>${gen ? `<div style="display:flex;align-items:center;gap:8px"><span class="field-label" style="flex:1">Title (required)</span><span class="btn btn--slim" style="pointer-events:none">✨ Generate</span></div>` : `<div class="field-label">Title (required)</div>`}<div style="border:1px solid var(--border-default);border-radius:8px;padding:7px 10px">fix: venue “Remove Image” never removed the cover photo (#627)</div><div class="field-label">Description (markdown, optional)</div><div style="border:1px solid var(--border-default);border-radius:8px;padding:9px 12px;min-height:56px;color:var(--text-muted)">Fixes the venue cover photo not being deleted…</div>${draft !== 'off' ? `<label class="modal-check"><input type="checkbox" ${draft === 'on' ? 'checked' : ''} disabled> Draft</label>` : ''}</div>`;
	} else if (type === 'createIssue') {
		inner = `${hdr(`New issue in ${repo}`)}<div style="display:flex;flex-direction:column;gap:10px"><div style="display:flex;gap:8px"><div style="flex:1" class="field-label">Title (required)</div><span class="meta">0 / 240</span>${gen ? `<span class="btn btn--slim" style="pointer-events:none">✨ Generate</span>` : ''}</div><div style="border:1px solid var(--border-default);border-radius:8px;padding:6px 10px;color:var(--text-muted)">Short, specific — e.g. queue flickers on close</div><div class="field-label">Body (markdown, optional)</div><div style="border:1px solid var(--border-default);border-radius:8px;padding:9px 12px;min-height:56px;color:var(--text-muted)">What is wrong, expected vs actual — drop or paste images</div></div>`;
	}
	return `<div class="modal-pad">${inner}${cancelRow}</div>`;
}

function primaryLabel(type) {
	if (type === 'merge') return 'Merge now';
	if (type === 'deploy') return 'Deploy now';
	if (type === 'closeTrackers') return 'Close now';
	if (type === 'prClose') return 'Close';
	if (type === 'prReopen') return 'Reopen';
	if (type === 'prReview') return 'Request changes';
	if (type === 'bugClose') return 'Close';
	if (type === 'bugReopen') return 'Reopen';
	if (type === 'createPr') return 'Create PR';
	if (type === 'createIssue') return 'Create issue';
	return 'Confirm';
}

// wire
updateCurDesc();
['ctlType', 'ctlProvider', 'ctlId', 'ctlRepo', 'ctlBranch'].forEach((id) => {
	$(id)?.addEventListener('change', updateCurDesc);
	$(id)?.addEventListener('input', updateCurDesc);
});
$('btnOpen')?.addEventListener('click', () => {
	const html = buildModal();
	openModalWith(html);
});
$('btnClose')?.addEventListener('click', closeModal);
$('ctlShowDrawer')?.addEventListener('click', () => {
	openDrawer(ansiToHtml(statusText() + '\n' + logText()), { log: true });
	const m = $('modal');
	if (m && !m.classList.contains('open')) {
		m.classList.add('is-drawer');
		m.classList.add('open');
		if (!$('modalBox').innerHTML.trim())
			$('modalBox').innerHTML =
				`<div class="modal-pad">${modalHeaderHtml('Drawer preview', $('ctlProvider').value ? `provider: ${$('ctlProvider').value}` : '')}<div class="meta">No modal — just the drawer</div><div class="modal-row modal-row--spaced"><button class="btn" id="labCancel">Cancel</button><button class="btn primary" id="labDo">Done</button></div></div>`;
		$('labCancel')?.addEventListener('click', closeModal);
	}
});
$('ctlHideDrawer')?.addEventListener('click', () =>
	closeDrawer({ clear: true }),
);

// overlay + esc
$('modal')?.addEventListener('click', (e) => {
	if (e.target.id === 'modal') closeModal();
});
window.addEventListener('keydown', (e) => {
	if (e.key === 'Escape') {
		const m = $('modal');
		if (m && m.classList.contains('open')) closeModal();
	}
});

// theme toggle (header) — light/dark only for the lab
function updateThemeButton() {
	const t = document.documentElement.dataset.theme;
	const btn = $('themeToggle');
	if (!btn) return;
	const isDark = t === 'dark';
	btn.textContent = isDark ? '☀' : '☾';
	btn.title = `Switch to ${isDark ? 'light' : 'dark'} (currently ${t})`;
	btn.setAttribute(
		'aria-label',
		`Switch to ${isDark ? 'light' : 'dark'} mode`,
	);
}
function toggleTheme() {
	const cur =
		document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
	const next = cur === 'dark' ? 'light' : 'dark';
	document.documentElement.dataset.theme = next;
	document.documentElement.style.colorScheme = next;
	updateThemeButton();
}
$('themeToggle')?.addEventListener('click', toggleTheme);
updateThemeButton();

// animation tweaks — live CSS variables for the drawer
function applyDrawerTweaks() {
	const h = $('ctlHeightMs')?.value || '260';
	const tr = $('ctlTransformMs')?.value || '300';
	const o = $('ctlOpacityMs')?.value || '160';
	const dist = $('ctlTranslatePx')?.value || '19';
	const easing = $('ctlEasing')?.value || 'cubic-bezier(0.2, 0.8, 0.2, 1)';
	document.documentElement.style.setProperty(
		'--drawer-max-height-duration',
		h + 'ms',
	);
	document.documentElement.style.setProperty(
		'--drawer-transform-duration',
		tr + 'ms',
	);
	document.documentElement.style.setProperty(
		'--drawer-opacity-duration',
		o + 'ms',
	);
	document.documentElement.style.setProperty(
		'--drawer-translate',
		`-${dist}px`,
	);
	document.documentElement.style.setProperty('--drawer-easing', easing);
	const vH = $('valHeight');
	if (vH) vH.textContent = h + 'ms';
	const vT = $('valTransform');
	if (vT) vT.textContent = tr + 'ms';
	const vO = $('valOpacity');
	if (vO) vO.textContent = o + 'ms';
	const vD = $('valTranslate');
	if (vD) vD.textContent = dist + 'px';
	const vE = $('valEasing');
	if (vE) vE.textContent = easing;
}
['ctlHeightMs', 'ctlTransformMs', 'ctlOpacityMs', 'ctlTranslatePx'].forEach(
	(id) => {
		$(id)?.addEventListener('input', applyDrawerTweaks);
	},
);
$('ctlEasing')?.addEventListener('change', applyDrawerTweaks);
$('ctlAnimReset')?.addEventListener('click', () => {
	const h = $('ctlHeightMs');
	if (h) h.value = '260';
	const tr = $('ctlTransformMs');
	if (tr) tr.value = '300';
	const o = $('ctlOpacityMs');
	if (o) o.value = '160';
	const d = $('ctlTranslatePx');
	if (d) d.value = '19';
	const e = $('ctlEasing');
	if (e) e.value = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
	applyDrawerTweaks();
});
applyDrawerTweaks();
