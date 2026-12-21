// batch.mjs — queue drain selection for `grom autofix --next` + POST /api/autofix/batch.
// selection honors the queue's filter shape (see dashboard/js/filters.js), sorts by
// queue order, skips blocked / already-running / over the per-repo concurrency cap.
import { coerceStatus } from '../issues/status.mjs';

export const DEFAULT_BATCH_LIMIT = 5;
export const MAX_BATCH_LIMIT = 20;
export const DEFAULT_CONCURRENCY = 2;
export const MAX_CONCURRENCY = 5;

const PRIORITY_ORDER = { P1: 0, P2: 1, P3: 2, none: 3 };

function inferSource(b) {
	if (b?.source) return String(b.source).toLowerCase();
	const id = String(b?.id || '');
	if (id.startsWith('scan-')) return 'scan';
	if (id.startsWith('gh-')) return 'github';
	if (id.startsWith('gl-')) return 'gitlab';
	if (id.startsWith('forgejo-')) return 'forgejo';
	if (id.startsWith('monday-')) return 'monday';
	if (id.startsWith('bug_')) return 'detail';
	return 'detail';
}

function setOf(v) {
	if (!v) return null;
	if (v instanceof Set) return v;
	if (Array.isArray(v)) return new Set(v.map(String));
	return null;
}

function labelKey(l) {
	if (l == null) return '';
	if (typeof l === 'string') return l.toLowerCase();
	return String(l.key || l.name || l.display || '').toLowerCase();
}

export function applyQueueFilters(queue, filters = {}) {
	let q = [...(queue || [])];
	const prios = setOf(filters.prios);
	if (prios && prios.size) q = q.filter((b) => prios.has(b.priority || 'none'));
	const sources = setOf(filters.sources);
	if (sources && sources.size) q = q.filter((b) => sources.has(inferSource(b)));
	const statuses = setOf(filters.statuses);
	if (statuses && statuses.size) q = q.filter((b) => statuses.has(coerceStatus(b.status || b.state || 'open')));
	const labels = setOf(filters.labels);
	if (labels && labels.size) q = q.filter((b) => (b.labels || []).some((l) => labels.has(labelKey(l))));
	if (filters.secOnly) q = q.filter((b) => b.isSecurityVulnerability);
	if (filters.excludeSec) q = q.filter((b) => !b.isSecurityVulnerability);
	const repos = setOf(filters.repos);
	if (repos && repos.size) q = q.filter((b) => repos.has(b.repo));
	if (filters.search) {
		const s = String(filters.search).toLowerCase();
		q = q.filter((b) =>
			(b.title || '').toLowerCase().includes(s) ||
			(b.filePath || '').toLowerCase().includes(s) ||
			String(b.id).toLowerCase().includes(s),
		);
	}
	return sortQueue(q, filters.sort);
}

export function sortQueue(list, sort) {
	const q = [...list];
	if (sort === 'age_asc') q.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
	else if (sort === 'age_desc') q.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
	else if (sort === 'repo') q.sort((a, b) => a.repo.localeCompare(b.repo) || String(a.priority || '').localeCompare(String(b.priority || '')));
	else if (sort === 'repo_desc') q.sort((a, b) => b.repo.localeCompare(a.repo) || String(a.priority || '').localeCompare(String(b.priority || '')));
	else if (sort === 'title_asc') q.sort((a, b) => (a.title || '').localeCompare(b.title || '') || (a.createdAt || 0) - (b.createdAt || 0));
	else if (sort === 'title_desc') q.sort((a, b) => (b.title || '').localeCompare(a.title || '') || (a.createdAt || 0) - (b.createdAt || 0));
	else if (sort === 'priority_desc') {
		// dashboard's default: highest priority first, security on top, newer first
		q.sort((a, b) => {
			const ao = PRIORITY_ORDER[a.priority] ?? 3;
			const bo = PRIORITY_ORDER[b.priority] ?? 3;
			if (ao !== bo) return ao - bo;
			if (a.isSecurityVulnerability !== b.isSecurityVulnerability) return a.isSecurityVulnerability ? -1 : 1;
			return (b.createdAt || 0) - (a.createdAt || 0);
		});
	} else {
		// 'priority' (dashboard default): P1 first, security ahead, oldest first
		q.sort((a, b) => {
			const ao = PRIORITY_ORDER[a.priority] ?? 3;
			const bo = PRIORITY_ORDER[b.priority] ?? 3;
			if (ao !== bo) return ao - bo;
			if (a.isSecurityVulnerability !== b.isSecurityVulnerability) return a.isSecurityVulnerability ? -1 : 1;
			return (a.createdAt || 0) - (b.createdAt || 0);
		});
	}
	return q;
}

export function clampBatchLimit(v, fallback = DEFAULT_BATCH_LIMIT) {
	const n = Number.parseInt(v, 10);
	if (!Number.isFinite(n) || n < 1) return fallback;
	return Math.min(n, MAX_BATCH_LIMIT);
}

export function clampConcurrency(v, fallback = DEFAULT_CONCURRENCY) {
	const n = Number.parseInt(v, 10);
	if (!Number.isFinite(n) || n < 1) return fallback;
	return Math.min(n, MAX_CONCURRENCY);
}

// pure selection: takes overview + jobs so tests don't need the filesystem.
export function selectAutofixCandidates({ overview, jobs = [], filters = {}, selectedIds = null, limit, concurrency } = {}) {
	const concurrencyCap = clampConcurrency(concurrency ?? DEFAULT_CONCURRENCY);
	const selected = Array.isArray(selectedIds) ? selectedIds.filter(Boolean) : null;
	const queue = overview?.queue || [];
	let list;
	if (selected && selected.length) {
		const byId = new Map(queue.map((b) => [String(b.id), b]));
		list = selected.map((id) => byId.get(String(id))).filter(Boolean);
	} else {
		list = filters && Object.keys(filters).length ? applyQueueFilters(queue, filters) : sortQueue(queue, 'default');
	}
	const lim = clampBatchLimit(limit ?? (selected && selected.length ? selected.length : DEFAULT_BATCH_LIMIT));
	const running = jobs.filter((j) => j.running);
	const runningKeys = new Set(running.map((j) => String(j.bugId)));
	const perRepo = new Map();
	for (const j of running) perRepo.set(j.repo, (perRepo.get(j.repo) || 0) + 1);
	const picked = [];
	const skipped = [];
	for (const b of list) {
		if (picked.length >= lim) break;
		const id = String(b.id);
		if (b.status === 'blocked') { skipped.push({ bugId: id, repo: b.repo, reason: 'blocked' }); continue; }
		if (runningKeys.has(id)) { skipped.push({ bugId: id, repo: b.repo, reason: 'already-running' }); continue; }
		const n = perRepo.get(b.repo) || 0;
		if (n >= concurrencyCap) { skipped.push({ bugId: id, repo: b.repo, reason: 'concurrency-cap' }); continue; }
		picked.push(b);
		perRepo.set(b.repo, n + 1);
	}
	return { picked, skipped, limit: lim, concurrency: concurrencyCap };
}

// Slim queue entries for the drain task payload — only the fields
// selectAutofixCandidates reads. Dedupes by bare id, keeps caller order.
export function resolveSelectedBugs(bugIds, overview) {
  const byId = new Map((overview?.queue || []).map((b) => [String(b.id), b]));
  const seen = new Set();
  const out = [];
  for (const id of bugIds || []) {
    const b = byId.get(String(id));
    if (!b || seen.has(String(b.id))) continue;
    seen.add(String(b.id));
    out.push({
      id: b.id,
      repo: b.repo,
      status: b.status || b.state || 'open',
      priority: b.priority || 'none',
      isSecurityVulnerability: !!b.isSecurityVulnerability,
      createdAt: b.createdAt || 0,
    });
  }
  return out;
}

export async function loadOrBuildOverview(config) {
	const { loadOverview } = await import('../state.mjs');
	const cached = loadOverview();
	if (cached?.queue) return cached;
	const { findLocalRepos, matchRepos, getTrackedRepos } = await import('../discover.mjs');
	const { buildOverview } = await import('../overview.mjs');
	const localFindings = await findLocalRepos(config.scanRoots, config);
	let matched = [];
	if (config.defaults?.bugs === 'detail') {
		try {
			const { detailReposList } = await import('../bugs/detail.mjs');
			const dr = await detailReposList();
			matched = matchRepos(dr, localFindings, config).matched;
		} catch {}
	}
	if (!matched.length) matched = getTrackedRepos(localFindings, config).matched;
	return buildOverview(matched, config, { skipDeployProbe: true });
}

export async function startBatchAutofix(opts = {}) {
	const { ensureDefaultConfig } = await import('../config.mjs');
	const { listJobs, startAutofix } = await import('../autofix.mjs');
	const config = opts.config || ensureDefaultConfig();
	const overview = opts.overview || (await loadOrBuildOverview(config));
	const jobs = opts.jobs || listJobs();
	const selection = selectAutofixCandidates({
		overview,
		jobs,
		filters: opts.filters,
		selectedIds: opts.bugIds,
		limit: opts.limit,
		concurrency: opts.concurrency,
	});
	const { picked, skipped } = selection;
	if (opts.dryRun) {
		return {
			dryRun: true,
			wouldStart: picked.map((b) => ({ bugId: b.id, repo: b.repo, ...(opts.autonomy ? { autonomy: opts.autonomy } : {}) })),
			skipped,
		};
	}
	const started = [];
	for (const b of picked) {
		try {
			const r = await startAutofix(b.id, opts.autonomy ? { autonomy: opts.autonomy } : {});
			started.push({ bugId: b.id, repo: b.repo, ok: true, ...r });
		} catch (e) {
			started.push({ bugId: b.id, repo: b.repo, ok: false, error: e.message || String(e) });
		}
	}
	return { ok: started.every((s) => s.ok), started, skipped, limit: selection.limit, concurrency: selection.concurrency };
}
