// skeleton.js — shared loading shells (B track, whisper-quiet).
// Neutral washes only, except skel-diff which wears diff colors
// (add green / del red / context neutral) and file-skel which keeps its
// syntax fills. All shells are aria-hidden so screen readers keep the
// Loading… live text.

function rows(n, cls) {
	let h = '';
	for (let i = 0; i < n; i++) {
		h += `<div class="${cls}" aria-hidden="true"><span class="skel-box skel-box--repo"></span><span class="skel-box skel-box--id"></span><span class="skel-box skel-box--title"></span><span class="skel-box skel-box--pill"></span><span class="skel-box skel-box--meta skel-box--sm"></span></div>`;
	}
	return h;
}

function fields(n) {
	let h = '';
	for (let i = 0; i < n; i++) {
		h +=
			'<div class="skel-field" aria-hidden="true"><span class="skel-box skel-box--meta skel-box--sm"></span><span class="skel-box skel-box--input"></span></div>';
	}
	return h;
}

function diffLines() {
	return '<div class="file-skel" aria-hidden="true"><span class="file-skel__line file-skel__line--add"></span><span class="file-skel__line file-skel__line--del"></span><span class="file-skel__line file-skel__line--ctx"></span><span class="file-skel__line file-skel__line--ctx"></span></div>';
}

export function skeletonFor(view) {
	if (view === 'prs') {
		return `<div class="list-wrap"><div class="list-card"><div class="skel-wrap" role="status" aria-label="Loading PRs"><span class="skel-live">Loading…</span>${rows(6, 'skel-row')}</div></div></div>`;
	}
	if (view === 'bug') {
		return `<div class="skel-detail" role="status" aria-label="Loading bug"><span class="skel-live">Loading…</span><span class="skel-box skel-box--title"></span><span class="skel-box skel-box--meta skel-box--sm"></span><span class="skel-box skel-box--pill"></span><div class="skel-card" aria-hidden="true"><span class="skel-box skel-box--title"></span><span class="skel-box skel-box--meta"></span><span class="skel-box skel-box--meta skel-box--sm"></span></div><div class="skel-card" aria-hidden="true"><span class="skel-box skel-box--pill"></span><span class="skel-box skel-box--meta skel-box--sm"></span></div></div>`;
	}
	if (view === 'pr') {
		return `<div class="skel-detail" role="status" aria-label="Loading PR"><span class="skel-live">Loading…</span><span class="skel-box skel-box--repo"></span><span class="skel-box skel-box--title"></span><span class="skel-box skel-box--meta skel-box--sm"></span><div class="skel-card" aria-hidden="true"><span class="skel-box skel-box--pill"></span><span class="skel-box skel-box--meta skel-box--sm"></span>${diffLines()}</div></div>`;
	}
	if (view === 'repo') {
		return `<div class="skel-detail" role="status" aria-label="Loading repo"><span class="skel-live">Loading…</span><span class="skel-box skel-box--title"></span><span class="skel-box skel-box--meta skel-box--sm"></span><div class="skel-card" aria-hidden="true"><span class="skel-box skel-box--pill"></span><span class="skel-box skel-box--title"></span><span class="skel-box skel-box--meta skel-box--sm"></span></div><div class="skel-card" aria-hidden="true"><span class="skel-box skel-box--pill"></span><span class="skel-box skel-box--title"></span></div></div>`;
	}
	if (view === 'config') {
		// IDs must match the real layout: renderConfigRail/Section and the
		// error path below all look up #configRail/#configPane afterwards.
		// The rail is chrome, not content — it stays empty while the pane loads.
		return `<div class="config-wrap"><div class="config-rail" id="configRail" role="tablist" aria-label="Config sections" aria-hidden="true"></div><div class="config-pane" id="configPane"><div class="skel-card" role="status" aria-label="Loading config"><span class="skel-live">Loading config…</span><span class="skel-box skel-box--title"></span>${fields(3)}</div></div></div>`;
	}
	if (view === 'diff') {
		return `<div class="skel-diff" role="status" aria-label="Loading diff"><span class="skel-live">Loading diff…</span>${diffLines()}</div>`;
	}
	if (view === 'inline') {
		return `<div class="skel-inline" role="status" aria-label="Loading"><span class="skel-live">Loading…</span><span class="skel-box skel-box--meta skel-box--sm" aria-hidden="true"></span></div>`;
	}
	return `<div class="list-wrap queue-wrap"><div class="list-card"><div class="skel-wrap" role="status" aria-label="Loading queue"><span class="skel-live">Loading…</span>${rows(7, 'skel-row')}</div></div></div>`;
}
