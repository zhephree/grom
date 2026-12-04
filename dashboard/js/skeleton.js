// skeleton.js — shared loading shells (B track, whisper-quiet).
// Neutral washes only; file view keeps its own file-skel. All shells are
// aria-hidden so screen readers keep the Loading… live text.
import { S } from './state.js';

function rows(n, cls) {
	let h = '';
	for (let i = 0; i < n; i++) {
		h += `<div class="${cls}" aria-hidden="true"><span class="skel-box skel-box--repo"></span><span class="skel-box skel-box--id"></span><span class="skel-box skel-box--title"></span><span class="skel-box skel-box--pill"></span><span class="skel-box skel-box--meta skel-box--sm"></span></div>`;
	}
	return h;
}

export function skeletonFor(view) {
	if (view === 'prs') {
		return `<div class="list-wrap"><div class="list-card"><div class="skel-wrap" role="status" aria-label="Loading PRs"><span class="skel-live">Loading…</span>${rows(6, 'skel-row')}</div></div></div>`;
	}
	if (view === 'bug' || view === 'pr') {
		return `<div class="skel-detail" role="status" aria-label="Loading"><span class="skel-live">Loading…</span><span class="skel-box skel-box--title"></span><span class="skel-box skel-box--meta skel-box--sm"></span><div class="skel-card" aria-hidden="true"><span class="skel-box skel-box--title"></span><span class="skel-box skel-box--meta skel-box--sm"></span><span class="skel-box skel-box--pill"></span></div></div>`;
	}
	if (view === 'config') {
		// IDs must match the real layout: renderConfigRail/Section and the
		// error path below all look up #configRail/#configPane afterwards.
		return `<div class="config-wrap"><div class="config-rail" id="configRail" role="tablist" aria-label="Config sections" aria-hidden="true"></div><div class="config-pane" id="configPane"><div class="skel-card" role="status" aria-label="Loading config"><span class="skel-live">Loading config…</span><span class="skel-box skel-box--title"></span><span class="skel-box skel-box--meta skel-box--sm"></span></div></div></div>`;
	}
	return `<div class="list-wrap queue-wrap"><div class="list-card"><div class="skel-wrap" role="status" aria-label="Loading queue"><span class="skel-live">Loading…</span>${rows(7, 'skel-row')}</div></div></div>`;
}

export function skeletonHoldActive() {
	try {
		return Date.now() < Number(S._skeletonUntil || 0);
	} catch {
		return false;
	}
}
