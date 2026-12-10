// overview-notice.js — GROM-GR-111: the auto-refresh stopped raising the banner,
// so the events it used to announce get a toast instead. Departures always count
// (a row folding away is easy to miss, and a PR merging is news). Arrivals only
// count where the user isn't looking — the list that animates the row in already
// said it. No sound, no action buttons.
import { canonicalBugRef } from './utils.js';
import { diffOverview } from './stale-sig.js';

const MAX_ITEMS = 2;
const TOAST_MS = 4000;

function isPrKey(id) {
	return String(id).includes(':');
}

// `owner/repo:123` → `owner/repo#123` — a bare `repo#123` goes ambiguous the
// moment two repos share a short name
function prRef(id) {
	const s = String(id);
	const i = s.lastIndexOf(':');
	if (i < 0) return s;
	return `${s.slice(0, i)}#${s.slice(i + 1)}`;
}

function repoOfBug(ov, id) {
	try {
		for (const r of (ov && ov.repos) || [])
			if ((r.pendingBugs || []).some((b) => b && b.id === id))
				return r.repo;
		const q = ((ov && ov.queue) || []).find((b) => b && b.id === id);
		return q?.repo || null;
	} catch {
		return null;
	}
}

function bugRef(ov, id) {
	const repo = repoOfBug(ov, id);
	return repo ? canonicalBugRef(id, repo) : String(id);
}

// scan findings are ephemeral by design — they churn on every scan, so naming
// them in a toast is noise rather than news
function isScan(id) {
	return /^scan-/i.test(String(id));
}

// pure event list (no DOM), so the wording stays unit-testable
export function buildOverviewEvents({ prev, live, view, bugDiff, prDiff }) {
	const out = [];
	for (const id of bugDiff?.removed || []) {
		if (isScan(id)) continue;
		out.push(`${bugRef(prev, id)} closed`);
	}
	for (const id of prDiff?.removed || []) {
		if (isScan(id)) continue;
		out.push(`${prRef(id)} merged or closed`);
	}
	if (view !== 'queue')
		for (const id of bugDiff?.added || []) {
			if (isScan(id)) continue;
			out.push(`${bugRef(live, id)} opened`);
		}
	if (view !== 'prs')
		for (const id of prDiff?.added || []) {
			if (isScan(id)) continue;
			out.push(`${prRef(id)} opened`);
		}
	return out;
}

// `ours` = we caused it (settle marks) or an op of ours is repainting anyway —
// both already have their own report, so stay quiet.
// chrome.js is DOM-bound at module load, so the toast surface loads lazily —
// that keeps buildOverviewEvents importable from a node test.
export async function notifyOverviewChanges({
	prev,
	live,
	view,
	sel,
	ours,
} = {}) {
	if (ours || !prev || !live) return;
	let events = [];
	try {
		events = buildOverviewEvents({
			prev,
			live,
			view,
			bugDiff: diffOverview(prev, live, 'queue', sel),
			prDiff: diffOverview(prev, live, 'prs', sel),
		});
	} catch {}
	if (!events.length) return;
	const shown = events.slice(0, MAX_ITEMS).join(' · ');
	const rest = events.length - MAX_ITEMS;
	try {
		const { showToast } = await import('./chrome.js');
		showToast(rest > 0 ? `${shown} · +${rest} more` : shown, TOAST_MS);
	} catch {}
}
