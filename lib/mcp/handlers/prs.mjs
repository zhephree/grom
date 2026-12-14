import { ensureDefaultConfig } from '../../config.mjs';
import { resolveRepoArg } from '../../resolve-repo.mjs';
import { getScmForRepo, getScmProvider } from '../../scm/base.mjs';

function cfg(ctx) {
	return ctx?.config || ensureDefaultConfig();
}

async function needRepo(repo, ctx) {
	return resolveRepoArg(repo, cfg(ctx));
}

function needNumber(n) {
	const num = Number(n);
	if (!Number.isInteger(num) || num <= 0) {
		const e = new Error('number must be a positive integer');
		e.code = 'BAD_ARGS';
		throw e;
	}
	return num;
}

function clamp(v, dflt, min, max) {
	const n = v == null ? dflt : Number(v);
	if (!Number.isFinite(n)) return dflt;
	return Math.max(min, Math.min(max, Math.floor(n)));
}

function strip(s) {
	return String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function pickPr(p) {
	if (!p || typeof p !== 'object') return p;
	return {
		number: p.number ?? null,
		title: p.title ?? '',
		body: typeof (p.body ?? p.description) === 'string' ? String(p.body ?? p.description).slice(0, 20000) : '',
		state: p.state ?? null,
		ci: p.ci ?? p.checksState ?? p.reviewDecision ?? null,
		headRefName: p.headRefName || p.branch || p.source_branch || null,
		baseRefName: p.baseRefName || p.base_branch || p.target_branch || null,
		url: p.url ?? null,
		isDraft: p.isDraft ?? null,
		linkedIssueIds: p.linkedIssueIds ?? p.closesIssues ?? [],
	};
}

export async function listPrs(args = {}, ctx = {}) {
	args = { ...args, repo: await needRepo(args.repo, ctx) };
	const limit = clamp(args.limit, 50, 1, 50);
	const state = args.state == null ? 'open' : String(args.state);
	if (state !== 'open' && state !== 'all') {
		const e = new Error('state must be open|all');
		e.code = 'BAD_ARGS';
		throw e;
	}
	const config = cfg(ctx);
	const provider = getScmForRepo(args.repo, config);
	let prs;
	try {
		// openOnly:false asks every provider for closed/merged too (gitlab
		// --all, forgejo state=all, bitbucket --all, github's recent all-state
		// tail). Unset used to mean open-only everywhere except github — now
		// it means the same open+closed mix on all four (callers filter).
		prs = await provider.listPRs(args.repo, { limitOpen: limit, limitRecent: limit, openOnly: state === 'open' });
	} catch (e) {
		if (e?.code) throw e;
		const err = new Error(strip(e?.message || 'listPRs failed').slice(0, 500) || 'listPRs failed');
		err.code = 'PROVIDER_ERROR';
		throw err;
	}
	const all = Array.isArray(prs) ? prs : [];
	const isClosed = (p) => /^(closed|close|merged|declined|superseded)$/i.test(String(p?.state || '').trim());
	let arr;
	if (state === 'open') {
		// providers default to open, but filter anyway so the contract holds
		// even when a provider ignores the flag.
		arr = all.filter((p) => !isClosed(p)).slice(0, limit).map(pickPr);
	} else {
		// interleave open + closed/merged so the closed tail survives the cap:
		// providers return open entries first, so a blind slice would drop
		// every closed PR whenever open PRs reach the limit.
		const open = all.filter((p) => !isClosed(p));
		const shut = all.filter(isClosed);
		const mixed = [];
		for (let i = 0; i < Math.max(open.length, shut.length) && mixed.length < limit; i++) {
			if (i < open.length) mixed.push(open[i]);
			if (mixed.length < limit && i < shut.length) mixed.push(shut[i]);
		}
		arr = mixed.map(pickPr);
	}
	return { repo: args.repo, prs: arr, truncated: all.length > limit };
}

export async function getPr(args = {}, ctx = {}) {
	args = { ...args, repo: await needRepo(args.repo, ctx) };
	const num = needNumber(args.number);
	const includeDiff = args.includeDiff === true;
	const maxDiffLines = clamp(args.maxDiffLines, 200, 1, 500);
	const config = cfg(ctx);
	const provider = getScmForRepo(args.repo, config);
	let pr;
	try {
		pr = await provider.getPR(args.repo, num);
	} catch (e) {
		if (e?.code) throw e;
		const err = new Error(strip(e?.message || 'getPR failed').slice(0, 500) || 'getPR failed');
		err.code = e?.status === 404 ? 'NOT_FOUND' : 'PROVIDER_ERROR';
		throw err;
	}
	const out = { pr: pickPr(Array.isArray(pr) ? pr[0] : pr) };
	if (!includeDiff) return out;
	let diff = null;
	try {
		if (typeof provider.diffPR === 'function') {
			diff = await provider.diffPR(args.repo, num);
		} else {
			const { ghPrDiff } = await import('../../scm/github.mjs');
			diff = await ghPrDiff(args.repo, num);
		}
	} catch (e) {
		if (e && e.code === 'DIFF_TOO_LARGE') return { ...out, diff: null, note: 'diff too large — view the files on GitHub instead' };
		return { ...out, diff: null, note: 'diff not supported for this SCM' };
	}
	const text = String(diff?.diff || diff?.patch || diff || '');
	const lines = text.split('\n');
	const capped = lines.slice(0, maxDiffLines).join('\n').slice(0, 20000);
	return { ...out, diff: capped, truncated: lines.length > maxDiffLines || text.length > 20000 };
}

export async function listPrComments(args = {}, ctx = {}) {
	args = { ...args, repo: await needRepo(args.repo, ctx) };
	const num = needNumber(args.number);
	const limit = clamp(args.limit, 100, 1, 100);
	const config = cfg(ctx);
	const provider = getScmForRepo(args.repo, config);
	let comments;
	try {
		comments = await provider.listComments(args.repo, num, { config });
	} catch (e) {
		if (e?.code) throw e;
		const err = new Error(strip(e?.message || 'listComments failed').slice(0, 500) || 'listComments failed');
		err.code = 'PROVIDER_ERROR';
		throw err;
	}
	const arr = (Array.isArray(comments) ? comments : []).slice(-limit).map((c) => ({
		author: c?.author ?? c?.user ?? null,
		body: typeof c?.body === 'string' ? c.body.slice(0, 20000) : '',
		createdAt: c?.createdAt ?? null,
	}));
	return { repo: args.repo, number: num, comments: arr };
}

export async function commentPr(args = {}, ctx = {}) {
	args = { ...args, repo: await needRepo(args.repo, ctx) };
	const num = needNumber(args.number);
	const body = String(args.body || '');
	if (!body.trim() || body.length > 20000) {
		const e = new Error('body must be 1..20000 chars');
		e.code = 'BAD_ARGS';
		throw e;
	}
	const config = cfg(ctx);
	try {
		const { commentOnPr } = await import('../../scm/base.mjs');
		const out = await commentOnPr({ repo: args.repo, prNum: num, body, agent: args.agent, config });
		return { repo: args.repo, number: num, commented: true, scm: out.scm, agent: out.agent };
	} catch (e) {
		if (e?.code) throw e;
		const err = new Error(strip(e?.message || 'commentPR failed').slice(0, 500) || 'commentPR failed');
		err.code = 'PROVIDER_ERROR';
		throw err;
	}
}

export async function createPr(args = {}, ctx = {}) {
	args = { ...args, repo: await needRepo(args.repo, ctx) };
	const head = String(args.head || '').trim();
	const base = String(args.base || '').trim();
	const title = String(args.title || '').trim();
	if (!head || !base) {
		const e = new Error('head and base are required');
		e.code = 'BAD_ARGS';
		throw e;
	}
	if (head === base) {
		const e = new Error(`head and base must differ (both are "${head}")`);
		e.code = 'BAD_HEAD';
		throw e;
	}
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
	const config = cfg(ctx);
	const { fetchBranchesForRepo, assertBranchUsable } = await import('../../server.mjs');
	const data = await fetchBranchesForRepo(args.repo, { awaitFetch: true });
	assertBranchUsable(data, head, base);
	if (data.source === 'local' && data.path) {
		try {
			const { isAheadOfBase } = await import('../../git/branches.mjs');
			const ahead = await isAheadOfBase(data.path, head, base);
			if (ahead === false) {
				const e = new Error(`${head} has no commits ahead of ${base} — nothing to compare`);
				e.code = 'NO_CHANGES';
				throw e;
			}
		} catch (e) {
			if (e?.code === 'NO_CHANGES') throw e;
		}
	}
	const provider = getScmProvider(data.scm || 'github', { config, repo: args.repo, path: data.path || null });
	if (typeof provider.createPR !== 'function') {
		const e = new Error(`${provider.name} provider does not implement createPR`);
		e.code = 'NOT_IMPLEMENTED';
		throw e;
	}
	try {
		const created = await provider.createPR(args.repo, {
			head,
			base,
			title,
			body: args.body != null ? String(args.body) : undefined,
			draft: args.draft !== false,
		}, { config });
		return {
			ok: true,
			repo: args.repo,
			pr: {
				number: created.number ?? null,
				url: created.url || null,
				title: created.title || title,
				headRefName: created.headRefName || head,
				baseRefName: created.baseRefName || base,
				isDraft: !!created.isDraft,
				...(created.warning ? { warning: created.warning } : {}),
			},
		};
	} catch (e) {
		if (e?.code) throw e;
		const err = new Error(strip(e?.stderr || e?.message).slice(0, 800) || 'create failed');
		err.code = 'PROVIDER_ERROR';
		throw err;
	}
}

export async function reviewPr(args = {}, ctx = {}) {
	args = { ...args, repo: await needRepo(args.repo, ctx) };
	const num = needNumber(args.number);
	const body = String(args.body || '');
	if (!body.trim() || body.length > 20000) {
		const e = new Error('body must be 1..20000 chars');
		e.code = 'BAD_ARGS';
		throw e;
	}
	const config = cfg(ctx);
	const { attemptPrAction } = await import('../../tasks/handlers/close.mjs');
	try {
		const out = await attemptPrAction({ repo: args.repo, pr: num, action: 'review', opts: { body, event: 'COMMENT', config } });
		return { ok: true, repo: args.repo, number: num, reviewed: true, scm: out?.scm || null };
	} catch (e) {
		const err = new Error(strip(e?.message).slice(0, 500) || 'review failed');
		err.code = e?.code || 'PROVIDER_ERROR';
		err.status = e?.status;
		throw err;
	}
}

export async function closePr(args = {}, ctx = {}) {
	args = { ...args, repo: await needRepo(args.repo, ctx) };
	const num = needNumber(args.number);
	if (args.comment != null && String(args.comment).length > 20000) {
		const e = new Error('comment must be at most 20000 chars');
		e.code = 'BAD_ARGS';
		throw e;
	}
	const { attemptPrAction } = await import('../../tasks/handlers/close.mjs');
	try {
		const out = await attemptPrAction({
			repo: args.repo,
			pr: num,
			action: 'close',
			opts: { comment: args.comment != null ? String(args.comment) : undefined, deleteBranch: false },
		});
		return { ok: true, repo: args.repo, number: num, scm: out?.scm || null, bugId: out?.bugId || null };
	} catch (e) {
		const err = new Error(strip(e?.message).slice(0, 500) || 'close failed');
		err.code = e?.code || 'PROVIDER_ERROR';
		err.status = e?.status;
		throw err;
	}
}

export async function reopenPr(args = {}, ctx = {}) {
	args = { ...args, repo: await needRepo(args.repo, ctx) };
	const num = needNumber(args.number);
	if (args.comment != null && String(args.comment).length > 20000) {
		const e = new Error('comment must be at most 20000 chars');
		e.code = 'BAD_ARGS';
		throw e;
	}
	const { attemptPrAction } = await import('../../tasks/handlers/close.mjs');
	try {
		const out = await attemptPrAction({
			repo: args.repo,
			pr: num,
			action: 'reopen',
			opts: { comment: args.comment != null ? String(args.comment) : undefined },
		});
		return { ok: true, repo: args.repo, number: num, scm: out?.scm || null };
	} catch (e) {
		const err = new Error(strip(e?.message).slice(0, 500) || 'reopen failed');
		err.code = e?.code || 'PROVIDER_ERROR';
		err.status = e?.status;
		throw err;
	}
}
