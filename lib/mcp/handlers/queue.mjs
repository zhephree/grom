import { ensureDefaultConfig } from '../../config.mjs';

function clampInt(v, dflt, min, max) {
	const n = v == null ? dflt : Number(v);
	if (!Number.isFinite(n)) return dflt;
	return Math.max(min, Math.min(max, Math.floor(n)));
}

function pickBug(b) {
	if (!b || typeof b !== 'object') return null;
	return {
		id: b.id ?? null,
		title: b.title ?? '',
		status: b.status ?? null,
		priority: b.priority ?? 'none',
		url: b.url ?? null,
	};
}

function pickPr(p) {
	if (!p || typeof p !== 'object') return null;
	return {
		number: p.number ?? null,
		title: p.title ?? '',
		state: p.state ?? null,
		ci: p.ci ?? p.checksState ?? null,
		headRefName: p.headRefName || p.branch || p.source_branch || null,
		url: p.url ?? null,
	};
}

export async function queueOverview(args = {}, ctx = {}) {
	const limitPerRepo = clampInt(args.limitPerRepo, 10, 1, 50);
	const includePRs = args.includePRs !== false;
	let overview;
	try {
		const config = ctx.config || ensureDefaultConfig();
		const { buildOverview } = await import('../../overview.mjs');
		const { findLocalRepos, getTrackedRepos, matchRepos } = await import('../../discover.mjs');
		const localFindings = await findLocalRepos(config.scanRoots, config);
		let matched;
		if (config.defaults?.bugs === 'detail') {
			try {
				const { detailReposList } = await import('../../bugs/detail.mjs');
				const detailRepos = await detailReposList();
				matched = matchRepos(detailRepos, localFindings, config).matched;
			} catch {
				matched = getTrackedRepos(localFindings, config).matched;
			}
		} else {
			matched = getTrackedRepos(localFindings, config).matched;
		}
		overview = await buildOverview(matched, config);
	} catch (e) {
		const err = new Error(String(e?.message || 'overview failed').slice(0, 500));
		err.code = 'PROVIDER_ERROR';
		throw err;
	}
	const repos = Array.isArray(overview?.repos) ? overview.repos : [];
	let openBugs = 0;
	let openPRs = 0;
	let truncated = false;
	const out = repos.slice(0, 50).map((r) => {
		const bugs = Array.isArray(r.pendingBugs) ? r.pendingBugs : [];
		const prs = Array.isArray(r.openPRs) ? r.openPRs : [];
		openBugs += bugs.length;
		openPRs += prs.length;
		const topBugs = bugs.slice(0, limitPerRepo).map(pickBug).filter(Boolean);
		const topPRs = includePRs ? prs.slice(0, limitPerRepo).map(pickPr).filter(Boolean) : undefined;
		const trunc = bugs.length > limitPerRepo || (includePRs && prs.length > limitPerRepo);
		if (trunc) truncated = true;
		return {
			repo: r.repo,
			path: r.path || null,
			bugs: r.bugs || null,
			scm: r.scm || null,
			openBugs: bugs.length,
			openPRs: prs.length,
			topBugs,
			...(includePRs ? { topPRs } : {}),
			truncated: trunc,
		};
	});
	if (repos.length > 50) truncated = true;
	return {
		generatedAt: overview?.generatedAt || new Date().toISOString(),
		totals: { repos: repos.length, openBugs, openPRs },
		repos: out,
		totalTruncated: truncated,
	};
}
