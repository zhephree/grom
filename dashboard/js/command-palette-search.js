// command-palette-search.js — fuzzy scoring, MRU, and overview-backed entry builders for the command palette (GROM-43).
import { S } from './state.js';
import { isPrSettled } from './overview-store.js';

const RECENT_KEY = 'grom:cmdPaletteRecent';
export const MAX_PER_GROUP = 8;

// focus intent in one place: the `f <repo>` / `focus:<repo>` prefixes
// declare it up front, fuzzy `focus` stays as the fallback. Every
// consumer (repo gating, group reorder, footer disclosure) reads this,
// so a new spelling can't fix one path and miss the others.
export function isFocusQuery(q) {
	const ql = String(q || '').toLowerCase();
	return (
		ql.includes('focus') || ql.startsWith('f ') || ql.startsWith('focus:')
	);
}

// show-all override for Shift+Enter: the cap is a module knob, not a const
// lookup, so the palette can lift it per-render without threading params
// through every builder. Shift+Enter pages it up (8 → 50 → 100 →
// everything); repeated presses keep working, reset on input or reopen.
let listCap = MAX_PER_GROUP;
const CAP_STEPS = [MAX_PER_GROUP, 50, 100, Infinity];
let capStep = 0;
export function setListCap(n) {
	listCap = Number(n) > 0 ? Number(n) : MAX_PER_GROUP;
	capStep = CAP_STEPS.indexOf(listCap);
	if (capStep < 0) capStep = CAP_STEPS.length - 1;
}
export function expandListCap() {
	if (capStep < CAP_STEPS.length - 1) capStep++;
	listCap = CAP_STEPS[capStep];
	return listCap;
}
export function isListExpanded() {
	return capStep > 0;
}
export function resetListCap() {
	capStep = 0;
	listCap = CAP_STEPS[0];
}

let mruMem = [];

export function scoreMatch(q, target) {
	const needle = String(q || '').toLowerCase();
	const hay = String(target || '').toLowerCase();
	if (!needle) return 0;
	if (hay.includes(needle)) {
		let s = 200;
		if (hay.startsWith(needle)) s += 40;
		return s;
	}
	let hi = 0;
	let consec = 0;
	let bestConsec = 0;
	let boundary = 0;
	let lastMatch = -2;
	for (let ni = 0; ni < needle.length; ni++) {
		const found = hay.indexOf(needle[ni], hi);
		if (found === -1) return -1;
		if (found === 0 || '/- _#'.includes(hay[found - 1])) boundary += 20;
		if (found === lastMatch + 1) {
			consec += 1;
			if (consec > bestConsec) bestConsec = consec;
		} else consec = 1;
		lastMatch = found;
		hi = found + 1;
	}
	return needle.length * 10 + boundary + Math.min(bestConsec * 5, 30);
}

export function getMRU() {
	try {
		const raw = localStorage.getItem(RECENT_KEY);
		if (raw) {
			const arr = JSON.parse(raw);
			if (Array.isArray(arr))
				return arr.filter((x) => typeof x === 'string').slice(0, 10);
		}
	} catch {}
	return mruMem.slice(0, 10);
}

export function pushMRU(id) {
	const key = String(id || '');
	if (!key) return;
	mruMem = [key, ...getMRU().filter((x) => x !== key)].slice(0, 10);
	try {
		localStorage.setItem(RECENT_KEY, JSON.stringify(mruMem));
	} catch {}
}

export function rankCommands(commands, q, mru) {
	const out = [];
	for (const c of commands) {
		const base = scoreMatch(q, c.title + ' ' + c.id);
		if (base < 0) continue;
		let s = base;
		if (mru.has(c.id)) s += 15;
		out.push({ ...c, kind: 'cmd', sub: c.sub || '', score: s });
	}
	out.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
	// discovery view stays scannable: same cap as filtered queries, with
	// MRU-boosted commands floating to the top of the slice
	const total = out.length;
	return { items: out.slice(0, listCap), total };
}

export function buildBugEntries(q, mru, goBug) {
	if (!S.overview || !Array.isArray(S.overview.queue)) return null;
	const out = [];
	for (const b of S.overview.queue.slice(0, 300)) {
		if (!b || !b.id) continue;
		const base = scoreMatch(
			q,
			b.id + ' ' + (b.title || '') + ' ' + (b.repo || ''),
		);
		if (base < 0) continue;
		const id = 'go-bug-' + b.id;
		let s = base;
		if (mru.has(id)) s += 15;
		if (S.globalRepo && b.repo === S.globalRepo) s += 25;
		const short = (b.repo || '').split('/')[1] || b.repo || '';
		out.push({
			id,
			kind: 'bug',
			title: b.title || b.id,
			sub: (b.priority || 'none') + ' · ' + b.id + ' · ' + short,
			hint: '',
			score: s,
			run: () => goBug(b),
		});
	}
	out.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
	return { items: out.slice(0, listCap), total: out.length };
}

export function buildPrEntries(q, mru, goPr) {
	if (!S.overview || !Array.isArray(S.overview.repos)) return null;
	const out = [];
	for (const r of S.overview.repos) {
		for (const pr of r.openPRs || []) {
			if (String(pr.state || 'OPEN').toUpperCase() !== 'OPEN') continue;
			if (isPrSettled(r.repo, pr.number)) continue;
			const base = scoreMatch(
				q,
				r.repo + '#' + pr.number + ' ' + (pr.title || ''),
			);
			if (base < 0) continue;
			const id = 'go-pr-' + r.repo + '-' + pr.number;
			let s = base;
			if (mru.has(id)) s += 15;
			if (S.globalRepo && r.repo === S.globalRepo) s += 25;
			out.push({
				id,
				kind: 'pr',
				title: pr.title || '#' + pr.number,
				sub: r.repo + '#' + pr.number + ' · ' + (pr.ci || 'unknown'),
				hint: '',
				score: s,
				run: () => goPr(r.repo, pr.number),
			});
		}
	}
	out.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
	return { items: out.slice(0, listCap), total: out.length };
}

export function buildRepoEntries(q, mru, goRepo, focusRepo) {
	if (!S.overview || !Array.isArray(S.overview.repos)) return null;
	const out = [];
	const seen = new Set();
	// the Focus variant only lists when the query asks for it — otherwise
	// every repo would render twice and double arrow travel. `f <repo>`
	// and `focus:<repo>` declare focus intent up front (no recall of the
	// magic word, no collision with bug titles containing "focus"); fuzzy
	// `focus` stays as the fallback
	const qLower = String(q || '').toLowerCase();
	const wantsFocus = isFocusQuery(q);
	let focusMode = false;
	let focusQuery = q;
	if (qLower.startsWith('f ') || qLower.startsWith('focus:')) {
		focusMode = true;
		const cut = String(q).search(/[\s:]/);
		focusQuery = cut === -1 ? '' : String(q).slice(cut + 1);
	}
	const focused = (repo) =>
		S.globalRepo && repo === S.globalRepo ? '● focused · ' : '';
	for (const r of S.overview.repos) {
		if (!r || !r.repo || seen.has(r.repo)) continue;
		seen.add(r.repo);
		// explicit mode lists focus rows only — the intent is unambiguous,
		// so the go-row duplicate buys nothing
		if (!focusMode) {
			const goId = 'go-repo-' + r.repo;
			if (scoreMatch(q, r.repo) >= 0) {
				let s = scoreMatch(q, r.repo);
				if (mru.has(goId)) s += 15;
				if (S.globalRepo && r.repo === S.globalRepo) s += 100;
				out.push({
					id: goId,
					kind: 'repo',
					title: r.repo,
					sub: focused(r.repo) + 'Open repo · "f <name>" focuses it',
					hint: '',
					score: s,
					run: () => goRepo(r.repo),
				});
			}
		}
		const focusId = 'focus-' + r.repo;
		if (
			wantsFocus &&
			scoreMatch(focusMode ? focusQuery : q, 'focus ' + r.repo) >= 0
		) {
			let s = scoreMatch(focusMode ? focusQuery : q, 'focus ' + r.repo);
			if (mru.has(focusId)) s += 15;
			if (S.globalRepo && r.repo === S.globalRepo) s += 100;
			out.push({
				id: focusId,
				kind: 'repo',
				title: 'Focus ' + r.repo,
				sub: 'Set repo focus',
				hint: '',
				score: s,
				run: () => focusRepo(r.repo),
			});
		}
	}
	out.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
	return { items: out.slice(0, listCap), total: out.length };
}

// v2 seam: future async sources (server search, lifecycle) plug in here.
export function getSources(q, commands, runs) {
	const mru = new Set(getMRU());
	const bugs = buildBugEntries(q, mru, runs.goBug);
	const prs = buildPrEntries(q, mru, runs.goPr);
	const repos = buildRepoEntries(q, mru, runs.goRepo, runs.focusRepo);
	const ranked = rankCommands(commands, q, mru);
	const groups = [
		{
			key: 'commands',
			label: 'Commands',
			items: ranked.items,
			total: ranked.total,
			loading: false,
		},
		{
			key: 'bugs',
			label: 'Bugs',
			items: bugs ? bugs.items : [],
			total: bugs ? bugs.total : 0,
			loading: bugs === null,
		},
		{
			key: 'prs',
			label: 'PRs',
			items: prs ? prs.items : [],
			total: prs ? prs.total : 0,
			loading: prs === null,
		},
		{
			key: 'repos',
			label: 'Repos',
			items: repos ? repos.items : [],
			total: repos ? repos.total : 0,
			loading: repos === null,
		},
	];
	// Recent: the MRU boost already re-sorts every group invisibly — surface
	// the top 3 verbatim so repeat runs are one Enter instead of retyping.
	// Resolves against visible items only; stale ids fall out silently.
	const byId = new Map();
	for (const g of groups) for (const e of g.items) byId.set(e.id, e);
	const recent = [];
	for (const id of mru) {
		if (recent.length >= 3) break;
		const e = byId.get(id);
		if (e) recent.push(e);
	}
	if (recent.length)
		groups.unshift({
			key: 'recent',
			label: 'Recent',
			items: recent,
			total: recent.length,
			loading: false,
		});
	// a focus query is repo intent: pull Repos ahead of Bugs/PRs so the
	// action isn't buried under entity matches (Recent keeps the top spot —
	// it's at most 3 rows and may already hold the target)
	if (isFocusQuery(q)) {
		const ri = groups.findIndex((g) => g.key === 'repos');
		if (ri > 0) {
			const [reposGroup] = groups.splice(ri, 1);
			const at = groups[0] && groups[0].key === 'recent' ? 1 : 0;
			groups.splice(at, 0, reposGroup);
		}
	}
	return groups;
}

export function highlightMatch(text, q) {
	const raw = String(text || '');
	const frag = document.createDocumentFragment();
	const textFrag = (s) => {
		const f = document.createDocumentFragment();
		if (s) f.append(s);
		return f;
	};
	const hl = (s) => {
		const mark = document.createElement('mark');
		mark.className = 'cmd-palette__hl';
		mark.textContent = s;
		return mark;
	};
	const compose = (start, len) => {
		const before = raw.slice(0, start);
		if (before) frag.append(before);
		frag.append(hl(raw.slice(start, start + len)));
		const after = raw.slice(start + len);
		if (after) frag.append(after);
		return frag;
	};
	const needle = String(q || '').toLowerCase();
	if (!needle) return textFrag(raw);
	const lower = raw.toLowerCase();
	const idx = lower.indexOf(needle);
	if (idx !== -1) return compose(idx, needle.length);
	let hi = 0;
	const hits = [];
	for (let ni = 0; ni < needle.length; ni++) {
		const found = lower.indexOf(needle[ni], hi);
		if (found === -1) break;
		hits.push(found);
		hi = found + 1;
	}
	// longest contiguous run only — one calm mark instead of confetti.
	// scattered single-char hits stay plain; the eye lands in one place.
	let bs = -1;
	let bl = 0;
	let cs = -1;
	let cl = 0;
	let pl = -2;
	for (const p of hits) {
		if (p === pl + 1) {
			if (cs === -1) cs = p;
			cl++;
		} else {
			if (cl > bl) {
				bs = cs;
				bl = cl;
			}
			cs = p;
			cl = 1;
		}
		pl = p;
	}
	if (cl > bl) {
		bs = cs;
		bl = cl;
	}
	if (bs === -1) return textFrag(raw);
	return compose(bs, bl);
}
