import { DetailBugs, detailProvider } from './detail.mjs';
import { GithubBugs, githubProvider } from './github.mjs';
import { ForgejoBugs, forgejoProvider } from './forgejo.mjs';
import { BugProvider, DEFAULT_PRIORITY_LABELS, PRIORITY_RANK } from './provider.mjs';

export { BugProvider, DEFAULT_PRIORITY_LABELS, PRIORITY_RANK };

const registry = {
	detail: DetailBugs,
	github: GithubBugs,
	forgejo: ForgejoBugs,
};

const singletons = {
	detail: detailProvider,
	github: githubProvider,
	forgejo: forgejoProvider,
};

function normalizeBugs(v) {
	const lower = String(v).toLowerCase();
	if (lower === 'gitea') return 'forgejo';
	return lower;
}

export { normalizeBugs };

function isEmptyCtx(ctx) {
	if (!ctx || typeof ctx !== 'object') return true;
	return ctx.config == null && ctx.repo == null && ctx.priorityLabels == null && ctx.labelFilter == null;
}

export function getBugSource(name, ctx = {}) {
	const key = normalizeBugs(name || 'github');
	const Ctor = registry[key];
	if (!Ctor) throw new Error(`unknown bug source "${name}" (expected ${Object.keys(registry).join('|')})`);
	const sing = singletons[key];
	if (isEmptyCtx(ctx) && sing) return sing;
	const inst = new Ctor(ctx);
	if (sing) {
		try { Object.setPrototypeOf(inst, sing); } catch {}
	}
	return inst;
}

export function getBugSourceForRepo(repo, config, extra = {}) {
	const perRepo = config?.repos?.[repo];
	const defaults = config?.defaults || {};
	const sourceName = normalizeBugs(perRepo?.bugs || defaults.bugs || 'github');
	const ctx = {
		config,
		repo,
		priorityLabels: extra.priorityLabels || perRepo?.priorityLabels,
		labelFilter: extra.labelFilter || perRepo?.issueLabelFilter,
	};
	const provider = getBugSource(sourceName, ctx);
	const opts = {};
	if (ctx.priorityLabels) opts.priorityLabels = ctx.priorityLabels;
	if (ctx.labelFilter) opts.labelFilter = ctx.labelFilter;
	return { provider, sourceName, opts };
}

export function listBugSources() {
	return Object.keys(registry);
}

export function registerBugSource(name, CtorOrInstance) {
	registry[name] = CtorOrInstance;
}

export function inferSourceFromBugId(bugId, fallback) {
	if (String(bugId).startsWith('gh-')) return 'github';
	if (String(bugId).startsWith('forgejo-')) return 'forgejo';
	if (String(bugId).startsWith('scan-')) return 'scan';
	if (String(bugId).startsWith('bug_')) return 'detail';
	return fallback;
}

export async function listBugComments({ repo, bugId, config }) {
	const bId = String(bugId);
	if (bId.startsWith('scan-')) return { source: 'scan', comments: [] };
	let sourceName = null;
	let provider = null;
	if (repo) {
		try {
			const r = getBugSourceForRepo(repo, config);
			sourceName = r.sourceName;
			provider = r.provider;
		} catch {}
	}
	if (!provider) {
		sourceName = inferSourceFromBugId(bId, config?.defaults?.bugs || 'github');
		try { provider = getBugSource(sourceName, { config, repo }); } catch {}
	}
	if (!provider || typeof provider.listComments !== 'function') {
		return { source: sourceName || 'unknown', comments: [] };
	}
	let comments;
	if (sourceName === 'detail') {
		comments = await provider.listComments(bId, { config });
	} else {
		let firstErr = null;
		try {
			comments = await provider.listComments(repo, bId, { config });
		} catch (e) {
			firstErr = e;
			try {
				comments = await provider.listComments(bId, { config });
				firstErr = null;
			} catch (e2) {
				throw firstErr || e2;
			}
		}
		if (firstErr) throw firstErr;
	}
	return { source: sourceName, comments: Array.isArray(comments) ? comments : [] };
}
