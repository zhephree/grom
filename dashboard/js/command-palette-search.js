// command-palette-search.js — fuzzy scoring, MRU, and overview-backed entry builders for the command palette (GROM-43).
import { S } from './state.js';
import { esc } from './utils.js';
import { isPrSettled } from './overview-store.js';

const RECENT_KEY = 'grom:cmdPaletteRecent';
export const MAX_PER_GROUP = 8;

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
	mruMem = [key, ...mruMem.filter((x) => x !== key)].slice(0, 10);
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
	// empty query is the discovery view — show every command so theme/palette
	// toggles aren't cut off by the per-group cap; filtered queries stay capped
	if (!String(q || '').trim()) return out;
	return out.slice(0, MAX_PER_GROUP);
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
	return out.slice(0, MAX_PER_GROUP);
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
	return out.slice(0, MAX_PER_GROUP);
}

export function buildRepoEntries(q, mru, goRepo, focusRepo) {
	if (!S.overview || !Array.isArray(S.overview.repos)) return null;
	const out = [];
	const seen = new Set();
	for (const r of S.overview.repos) {
		if (!r || !r.repo || seen.has(r.repo)) continue;
		seen.add(r.repo);
		const goId = 'go-repo-' + r.repo;
		if (scoreMatch(q, r.repo) >= 0) {
			let s = scoreMatch(q, r.repo);
			if (mru.has(goId)) s += 15;
			if (S.globalRepo && r.repo === S.globalRepo) s += 100;
			out.push({
				id: goId,
				kind: 'repo',
				title: r.repo,
				sub: 'Open repo',
				hint: '',
				score: s,
				run: () => goRepo(r.repo),
			});
		}
		const focusId = 'focus-' + r.repo;
		if (scoreMatch(q, 'focus ' + r.repo) >= 0) {
			let s = scoreMatch(q, 'focus ' + r.repo);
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
	return out.slice(0, MAX_PER_GROUP);
}

// v2 seam: future async sources (server search, lifecycle) plug in here.
export function getSources(q, commands, runs) {
	const mru = new Set(getMRU());
	const bugs = buildBugEntries(q, mru, runs.goBug);
	const prs = buildPrEntries(q, mru, runs.goPr);
	const repos = buildRepoEntries(q, mru, runs.goRepo, runs.focusRepo);
	return [
		{
			key: 'commands',
			label: 'Commands',
			items: rankCommands(commands, q, mru),
			loading: false,
		},
		{
			key: 'bugs',
			label: 'Bugs',
			items: bugs || [],
			loading: bugs === null,
		},
		{ key: 'prs', label: 'PRs', items: prs || [], loading: prs === null },
		{
			key: 'repos',
			label: 'Repos',
			items: repos || [],
			loading: repos === null,
		},
	];
}

export function highlightMatch(text, q) {
	const raw = String(text || '');
	const needle = String(q || '').toLowerCase();
	if (!needle) return esc(raw);
	const lower = raw.toLowerCase();
	const idx = lower.indexOf(needle);
	const hl = (s) => '<mark class="cmd-palette__hl">' + esc(s) + '</mark>';
	if (idx !== -1)
		return (
			esc(raw.slice(0, idx)) +
			hl(raw.slice(idx, idx + needle.length)) +
			esc(raw.slice(idx + needle.length))
		);
	let out = '';
	let hi = 0;
	for (let ni = 0; ni < needle.length; ni++) {
		const found = lower.indexOf(needle[ni], hi);
		if (found === -1) break;
		out += esc(raw.slice(hi, found)) + hl(raw[found]);
		hi = found + 1;
	}
	out += esc(raw.slice(hi));
	return out;
}
