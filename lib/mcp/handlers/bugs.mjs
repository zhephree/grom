import { ensureDefaultConfig, getIncludeGromIssues } from '../../config.mjs';
import { getBugSourceForRepo, getBugSource, getSupplementaryBugSourcesForRepo, filterSupplementaryBugs, inferSourceFromBugId } from '../../bugs/base.mjs';
import { resolveRepoArg } from '../../resolve-repo.mjs';
import { normalizeStatus } from '../../issues/status.mjs';
import { buildKeyTable, formatKeyedId, parseKeyedId } from '../../repo-keys.mjs';
import { loadOverview } from '../../state.mjs';

// grom-54: canonical reference echo so agents repeat the unambiguous form
// (scan ids stay bare — ephemeral, always shown in per-repo context)
function keyedIdFor(bug, config) {
	if (!bug || !bug.repo || !bug.id) return null;
	if (String(bug.id).startsWith('scan-')) return null;
	try {
		return formatKeyedId(bug.repo, bug.id, buildKeyTable(Object.keys(config?.repos || {}), config));
	} catch {
		return null;
	}
}

// id prefix wins over the repo primary (same rule as close.mjs GH #117:
// a gh-/gl-/grom- id in a detail-primary repo routes to its own source).
function providerForBug(repo, bugId, config, primary) {
	const inferred = inferSourceFromBugId(bugId);
	if (!inferred || inferred === primary?.sourceName) return primary;
	if (inferred === 'scan') return { provider: null, sourceName: 'scan', opts: {} };
	try {
		const provider = getBugSource(inferred, { config, repo });
		return { provider, sourceName: inferred, opts: {} };
	} catch {
		return primary;
	}
}

function cfg(ctx) {
	return ctx?.config || ensureDefaultConfig();
}

async function needRepo(repo, ctx) {
	return resolveRepoArg(repo, cfg(ctx));
}

function needId(id) {
	if (!String(id || '').trim()) {
		const e = new Error('id is required');
		e.code = 'BAD_ARGS';
		throw e;
	}
}

function keyedRepoCandidates(repo, config) {
	const known = new Set(Object.keys(config?.repos || {}));
	known.add(repo);
	try {
		for (const r of loadOverview()?.repos || []) if (r?.repo) known.add(r.repo);
	} catch {}
	return [...known];
}

function normalizeBugId(rawId, repo, config) {
	const raw = String(rawId);
	const parsed = parseKeyedId(raw);
	if (parsed.kind === 'qualified') {
		if (parsed.repo !== repo) {
			const e = new Error(`bug id ${raw} names ${parsed.repo}, not ${repo} — pass repo "${parsed.repo}"`);
			e.code = 'BAD_ARGS';
			throw e;
		}
		return parsed.bareId;
	}
	if (parsed.kind === 'keyed') {
		const pinned = buildKeyTable(keyedRepoCandidates(repo, config), config).byKey.get(parsed.key) || null;
		if (!pinned) {
			const e = new Error(`unknown repo key "${parsed.key}" in ${raw} — set repos[repo].key or use owner/repo#${parsed.bareId}`);
			e.code = 'BAD_KEY';
			throw e;
		}
		if (pinned !== repo) {
			const e = new Error(`bug id ${raw} belongs to ${pinned}, not ${repo} — pass repo "${pinned}"`);
			e.code = 'BAD_ARGS';
			throw e;
		}
		return parsed.bareId;
	}
	return raw;
}

function clamp(v, dflt, min, max) {
	const n = v == null ? dflt : Number(v);
	if (!Number.isFinite(n)) return dflt;
	return Math.max(min, Math.min(max, Math.floor(n)));
}

function isScanId(id) {
	return String(id || '').startsWith('scan-');
}

function scanReadOnly() {
	const e = new Error('scan findings are read-only');
	e.code = 'NOT_IMPLEMENTED';
	throw e;
}

function pickBug(b, config) {
	if (!b || typeof b !== 'object') return b;
	const out = {
		id: b.id ?? null,
		number: b.number ?? null,
		repo: b.repo ?? null,
		title: b.title ?? '',
		body: typeof b.body === 'string' ? b.body.slice(0, 20000) : b.body ?? '',
		status: b.status ?? null,
		claimedByAgent: b.claimedByAgent === true,
		priority: b.priority ?? 'none',
		labels: b.labels ?? [],
		url: b.url ?? null,
		createdAt: b.createdAt ?? b.created_at ?? null,
	};
	// grom-54: canonical reference (KEY-gh-12 / owner/repo#gh-12) so agents
	// echo the unambiguous form
	const keyed = keyedIdFor(b, config);
	if (keyed) out.keyedId = keyed;
	return out;
}

export async function listBugs(args = {}, ctx = {}) {
	args = { ...args, repo: await needRepo(args.repo, ctx) };
	const limit = clamp(args.limit, 50, 1, 50);
	const state = args.state == null ? 'open' : String(args.state);
	if (state !== 'open' && state !== 'all') {
		const e = new Error('state must be open|all');
		e.code = 'BAD_ARGS';
		throw e;
	}
	const config = cfg(ctx);
	const primary = getBugSourceForRepo(args.repo, config);
	const opts = { config, ...(state === 'open' ? { state: 'open' } : {}) };
	let bugs;
	try {
		bugs = await primary.provider.listBugs(args.repo, opts);
	} catch (e) {
		if (e?.code) throw e;
		const err = new Error(String(e?.message || 'listBugs failed').slice(0, 500));
		err.code = 'PROVIDER_ERROR';
		throw err;
	}
	// union to match queue_overview (overview.mjs buildOverview): primary +
	// grom local issues (unless primary is grom) + opt-in supplementary SCM
	// issues. Without this a detail-primary repo with only grom- bugs returns
	// [] here while the queue shows 9.
	let all = Array.isArray(bugs) ? [...bugs] : [];
	const seen = new Set(all.map((b) => String(b?.id || '').toLowerCase()));
	if (primary.sourceName !== 'grom') {
		try {
			if (getIncludeGromIssues(args.repo, config)) {
				const g = getBugSource('grom', { config, repo: args.repo });
				const extra = await g.listBugs({ config });
				for (const b of extra || []) {
					if (b?.id && !seen.has(String(b.id).toLowerCase())) {
						all.push(b);
						seen.add(String(b.id).toLowerCase());
					}
				}
			}
		} catch {}
		try {
			const supp = getSupplementaryBugSourcesForRepo(args.repo, config, {});
			if (supp.length) {
				const sets = await Promise.allSettled(supp.map((s) => s.provider.listBugs({ ...s.opts, config })));
				let secondary = [];
				for (const r of sets) {
					if (r.status === 'fulfilled' && Array.isArray(r.value)) secondary.push(...r.value);
				}
				try {
					const { kept } = filterSupplementaryBugs(all, primary.sourceName, secondary);
					for (const b of kept) {
						if (b?.id && !seen.has(String(b.id).toLowerCase())) {
							all.push(b);
							seen.add(String(b.id).toLowerCase());
						}
					}
				} catch {}
			}
		} catch {}
	}
	if (state === 'open') {
		try {
			const { isActiveStatus } = await import('../../issues/status.mjs');
			all = all.filter((b) => isActiveStatus(b?.status || 'open'));
		} catch {}
	}
	const arr = all.slice(0, limit).map(b => pickBug(b, config));
	return { repo: args.repo, bugs: arr, truncated: all.length > limit, sources: [primary.sourceName, ...(primary.sourceName !== 'grom' ? ['grom'] : [])] };
}

export async function getBug(args = {}, ctx = {}) {
	args = { ...args, repo: await needRepo(args.repo, ctx) };
	needId(args.id);
	const config = cfg(ctx);
	const bugId = normalizeBugId(args.id, args.repo, config);
	if (isScanId(bugId)) {
		return { bug: null, note: 'scan findings have no bug detail — see queue_overview topBugs' };
	}
	const primary = getBugSourceForRepo(args.repo, config);
	const { provider } = providerForBug(args.repo, bugId, config, primary);
	try {
		const bug = await provider.getBug(args.repo, bugId, { config });
		return { bug: pickBug(bug, config) };
	} catch (e) {
		if (e?.code) throw e;
		const msg = String(e?.message || '');
		if (/not found/i.test(msg)) {
			const err = new Error(`bug ${args.id} not found in ${args.repo}`);
			err.code = 'NOT_FOUND';
			throw err;
		}
		const err = new Error(msg.slice(0, 500) || 'getBug failed');
		err.code = 'PROVIDER_ERROR';
		throw err;
	}
}

export async function listBugComments(args = {}, ctx = {}) {
	args = { ...args, repo: await needRepo(args.repo, ctx) };
	needId(args.id);
	const limit = clamp(args.limit, 100, 1, 100);
	const config = cfg(ctx);
	const bugId = normalizeBugId(args.id, args.repo, config);
	if (isScanId(bugId)) {
		return { repo: args.repo, id: bugId, comments: [], note: 'scan findings have no conversation' };
	}
	const primary = getBugSourceForRepo(args.repo, config);
	const { provider } = providerForBug(args.repo, bugId, config, primary);
	let comments;
	try {
		comments = await provider.listComments(args.repo, bugId, { config });
	} catch (e) {
		if (e?.code) throw e;
		const err = new Error(String(e?.message || 'listComments failed').slice(0, 500));
		err.code = 'PROVIDER_ERROR';
		throw err;
	}
	const arr = (Array.isArray(comments) ? comments : []).slice(-limit).map((c) => ({
		author: c?.author ?? null,
		body: typeof c?.body === 'string' ? c.body.slice(0, 20000) : c?.body ?? '',
		createdAt: c?.createdAt ?? null,
	}));
	return { repo: args.repo, id: bugId, comments: arr };
}

export async function createBug(args = {}, ctx = {}) {
	args = { ...args, repo: await needRepo(args.repo, ctx) };
	const title = String(args.title || '').trim();
	if (!title || title.length > 240) {
		const e = new Error('title must be 1..240 chars');
		e.code = 'BAD_TITLE';
		throw e;
	}
	if (args.body != null && String(args.body).length > 20000) {
		const e = new Error('body must be at most 20000 chars');
		e.code = 'BAD_ARGS';
		throw e;
	}
	let status = 'open';
	if (args.status != null) status = normalizeStatus(args.status);
	const config = cfg(ctx);
	const storeOpts = { config, ...(ctx?.dataHome ? { dataHome: ctx.dataHome } : {}) };
	const { provider, sourceName } = getBugSourceForRepo(args.repo, config);
	if (sourceName === 'scan' || isScanId(args.id || '')) scanReadOnly();
	try {
		const bug = await provider.createBug(args.repo, { title, body: args.body != null ? String(args.body) : '', status }, storeOpts);
		return { bug: pickBug(bug, config) };
	} catch (e) {
		// detail-cli has no `bugs create` (v0.2.13: list/show/close/reopen/
		// prioritize only) — loop around and track locally as grom-N with a
		// warning instead of erroring. The queue unions grom issues, so the
		// agent sees it in queue_overview/list_bugs right away.
		if (sourceName === 'detail') {
			let missing = e?.code === 'PROVIDER_MISSING';
			if (!missing) {
				try {
					const { isUnknownCommandError, isExecTimeoutError } = await import('../../bugs/detail.mjs');
					const hay = String(e?.stderr || e?.message || '');
					// grom-110: a timed-out `detail bugs create` probe (spawn
					// storm under full-suite parallelism) falls back to a
					// local grom-N just like a missing subcommand — detail has
					// no `bugs create`, so a kill/timeout can never have
					// created anything remotely.
					missing = isUnknownCommandError(hay) || /unrecognized subcommand/i.test(hay) || e?.timedOut === true || isExecTimeoutError(e);
				} catch {}
			}
			if (missing) {
				try {
					const g = getBugSource('grom', { config, repo: args.repo });
					const issue = await g.createBug(args.repo, { title, body: args.body != null ? String(args.body) : '', status }, storeOpts);
					return { bug: pickBug(issue, config), warning: `detail CLI has no 'bugs create' — tracked locally as ${issue.id} instead` };
				} catch {}
			}
		}
		if (e?.code) throw e;
		const err = new Error(String(e?.message || 'createBug failed').slice(0, 500));
		err.code = 'PROVIDER_ERROR';
		throw err;
	}
}

export async function updateBug(args = {}, ctx = {}) {
	args = { ...args, repo: await needRepo(args.repo, ctx) };
	needId(args.id);
	const config = cfg(ctx);
	const bugId = normalizeBugId(args.id, args.repo, config);
	if (isScanId(bugId)) scanReadOnly();
	const patch = {};
	if (args.title != null) {
		const t = String(args.title).trim();
		if (!t || t.length > 240) {
			const e = new Error('title must be 1..240 chars');
			e.code = 'BAD_TITLE';
			throw e;
		}
		patch.title = t;
	}
	if (args.body != null) {
		if (String(args.body).length > 20000) {
			const e = new Error('body must be at most 20000 chars');
			e.code = 'BAD_ARGS';
			throw e;
		}
		patch.body = String(args.body);
	}
	if (args.status != null) patch.status = normalizeStatus(args.status);
	if (args.agent != null) patch.claimedByAgent = args.agent === true;
	if (!Object.keys(patch).length) {
		const e = new Error('at least one of title, body, status, agent is required');
		e.code = 'BAD_ARGS';
		throw e;
	}
	const primary = getBugSourceForRepo(args.repo, config);
	const { provider } = providerForBug(args.repo, bugId, config, primary);
	try {
		const bug = await provider.updateBug(args.repo, bugId, patch, { config });
		return { bug: pickBug(bug, config) };
	} catch (e) {
		if (e?.code) throw e;
		const err = new Error(String(e?.message || 'updateBug failed').slice(0, 500));
		err.code = 'PROVIDER_ERROR';
		throw err;
	}
}

export async function commentBug(args = {}, ctx = {}) {
	args = { ...args, repo: await needRepo(args.repo, ctx) };
	needId(args.id);
	const config = cfg(ctx);
	const bugId = normalizeBugId(args.id, args.repo, config);
	if (isScanId(bugId)) scanReadOnly();
	const body = String(args.body || '');
	if (!body.trim() || body.length > 20000) {
		const e = new Error('body must be 1..20000 chars');
		e.code = 'BAD_ARGS';
		throw e;
	}
	// note: the scan guard above keeps its "read-only" wording on purpose
	try {
		const { commentOnBug } = await import('../../bugs/base.mjs');
		const out = await commentOnBug({ repo: args.repo, bugId, body, agent: args.agent, config });
		return out.bug ? { bug: pickBug(out.bug, config) } : { ok: true, ...out };
	} catch (e) {
		try {
			const { isUnknownCommandError } = await import('../../bugs/detail.mjs');
			if (isUnknownCommandError(String(e?.stderr || e?.message || '')) || /unrecognized subcommand/i.test(String(e?.stderr || e?.message || ''))) {
				const err = new Error(`detail CLI has no 'bugs comment' — comment on the linked issue or track this in grom instead; tried ${args.id}`);
				err.code = 'NOT_IMPLEMENTED';
				throw err;
			}
		} catch (mapped) {
			if (mapped?.code === 'NOT_IMPLEMENTED') throw mapped;
		}
		if (e?.code) throw e;
		const err = new Error(String(e?.message || 'commentBug failed').slice(0, 500));
		err.code = 'PROVIDER_ERROR';
		throw err;
	}
}

export async function closeBug(args = {}, ctx = {}) {
	args = { ...args, repo: await needRepo(args.repo, ctx) };
	needId(args.id);
	const config = cfg(ctx);
	const bugId = normalizeBugId(args.id, args.repo, config);
	if (isScanId(bugId)) scanReadOnly();
	const state = args.state == null ? 'resolved' : String(args.state);
	if (state !== 'resolved' && state !== 'dismissed') {
		const e = new Error('state must be resolved|dismissed');
		e.code = 'BAD_ARGS';
		throw e;
	}
	if (args.comment != null && String(args.comment).length > 20000) {
		const e = new Error('comment must be at most 20000 chars');
		e.code = 'BAD_ARGS';
		throw e;
	}
	const { closeBugAndIssues } = await import('../../close.mjs');
	const out = await closeBugAndIssues(bugId, state, {
		repo: args.repo,
		comment: args.comment != null ? String(args.comment) : undefined,
		deleteBranch: false,
		config,
	});
	return { ok: true, bugId, state, repo: args.repo, source: out?.source || null, alreadyClosed: !!(out?.detailResult?.alreadyClosed || out?.githubResult?.alreadyClosed || out?.gitlabResult?.alreadyClosed || out?.forgejoResult?.alreadyClosed || out?.gromResult?.alreadyClosed), ...(out?.warning ? { warning: out.warning } : {}) };
}

export async function reopenBug(args = {}, ctx = {}) {
	args = { ...args, repo: await needRepo(args.repo, ctx) };
	needId(args.id);
	const config = cfg(ctx);
	const bugId = normalizeBugId(args.id, args.repo, config);
	if (isScanId(bugId)) scanReadOnly();
	if (args.comment != null && String(args.comment).length > 20000) {
		const e = new Error('comment must be at most 20000 chars');
		e.code = 'BAD_ARGS';
		throw e;
	}
	const { reopenBugAndIssues } = await import('../../close.mjs');
	const out = await reopenBugAndIssues(bugId, {
		repo: args.repo,
		comment: args.comment != null ? String(args.comment) : undefined,
		config,
	});
	return { ok: true, bugId, repo: args.repo, alreadyOpen: !!out?.alreadyOpen };
}
