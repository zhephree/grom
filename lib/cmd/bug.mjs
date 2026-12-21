import fs from 'node:fs';
import { ensureDefaultConfig } from '../config.mjs';
import { getBugSource, getBugSourceForRepo, inferSourceFromBugId, listBugSources } from '../bugs/base.mjs';
import { sortBugs } from '../priority.mjs';
import { buildOverview } from '../overview.mjs';
import { collectSignals } from '../inflight.mjs';
import { getMatchedRepos, resolveRepoFilter, resolveRepoArg } from './shared.mjs';
import { parseKeyedId, buildKeyTable, ambiguousBugError } from '../repo-keys.mjs';

function usage() {
	console.error('Usage:');
	console.error('  grom bug list [--repo <owner/repo>|all] [--where <src>] [--json]  # defaults to CWD repo; use "all" to see every repo');
	console.error('  grom bug show <id> [--repo <owner/repo>] [--where <src>] [--json]');
	console.error('  grom bug create [<repo>] --title "..." [--body "..."] [--label <l>] [--where <src>] [--also-create-on-tracker] [--json] [--dry-run]  # repo defaults to CWD when omitted');
	console.error('  grom bug update [<repo>] <id> [--title "..."] [--body "..."] [--label <l>] [--where <src>] [--json] [--dry-run]  # repo defaults to CWD when omitted');
	console.error('  grom bug comment <id> --body "msg" [--agent <name>] [--repo <owner/repo>] [--where <src>] [--json] [--dry-run]');
	console.error('  grom bug comments <id> [--repo <owner/repo>] [--where <src>] [--json]');
	console.error('  grom bug close <id> [--repo <owner/repo>] [--where <src>] [--state resolved|dismissed] [-m "reason"] [--delete-branch [<branch>]] [--json] [--dry-run] [--yes]');
	console.error('  grom bug reopen <id> [--repo <owner/repo>] [--where <src>] [-m "reason"] [--json] [--dry-run] [--yes]');
	console.error('  grom bug bulk-close <id...> [--repo <owner/repo>] [--where <src>] [--state resolved|dismissed] [-m "reason"] [--delete-branch [<branch>]] [--json] [--dry-run] [--yes]');
	console.error('  grom bug bulk-reopen <id...> [--repo <owner/repo>] [--where <src>] [-m "reason"] [--json] [--dry-run] [--yes]');
	console.error('  grom bug promote [<repo>] <id> [--close-local] [--json] [--dry-run]  # repo defaults to CWD when omitted');
	console.error('  --where: detail|github|gitlab|forgejo|grom|monday|scan (default: from id prefix or repo config)');
	process.exit(1);
}

function normalizeWhere(v) {
	if (!v) return null;
	const lower = String(v).toLowerCase();
	if (lower === 'gitea') return 'forgejo';
	if (listBugSources().includes(lower) || lower === 'scan') return lower;
	throw new Error(`unknown --where "${v}" (expected ${[...listBugSources(), 'scan'].join('|')})`);
}

function parseLabels(flags) {
	const raw = flags.labels || [];
	if (!raw.length) return [];
	// already split by shared parser, but also handle single label string remnants
	return raw;
}

async function resolveProviderForCreate(repo, where, config) {
	if (where) {
		const src = normalizeWhere(where);
		if (src === 'scan') throw new Error('--where scan cannot create bugs');
		return { provider: getBugSource(src, { config, repo }), sourceName: src };
	}
	return getBugSourceForRepo(repo, config);
}

function inferProviderForId(bugId, repoHint, where, config) {
	if (where) {
		const src = normalizeWhere(where);
		return { provider: getBugSource(src, { config, repo: repoHint }), sourceName: src };
	}
	const inferred = inferSourceFromBugId(bugId, null);
	if (inferred) {
		return { provider: getBugSource(inferred, { config, repo: repoHint }), sourceName: inferred };
	}
	if (repoHint) return getBugSourceForRepo(repoHint, config);
	const fallback = config?.defaults?.bugs || 'github';
	return { provider: getBugSource(fallback, { config, repo: repoHint }), sourceName: normalizeWhere(fallback) || fallback };
}

// grom-54: keyed (MBED-GH-12) / qualified (o/repo#gh-12) refs pin the repo.
// CLI pinning resolves explicit config keys only — a keyed id with an unknown
// key errors instead of guessing (derived chips are a dashboard concern).
function expandBugIdArg(bugId, repoFilter, config) {
	const parsed = parseKeyedId(String(bugId || ''));
	if (parsed.kind === 'qualified') {
		return { bugId: parsed.bareId, repo: repoFilter || parsed.repo };
	}
	if (parsed.kind === 'keyed') {
		const pinned = buildKeyTable(Object.keys(config?.repos || {}), config).byKey.get(parsed.key) || null;
		if (pinned) return { bugId: parsed.bareId, repo: repoFilter || pinned };
		const e = new Error(`unknown repo key "${parsed.key}" in ${bugId} — set repos[repo].key or use owner/repo#${parsed.bareId}`);
		e.code = 'BAD_KEY';
		return { error: e };
	}
	return { bugId: String(bugId), repo: repoFilter };
}

// exit-on-error variant for single-id commands
function expandBugIdArgOrExit(bugId, repoFilter, config) {
	const r = expandBugIdArg(bugId, repoFilter, config);
	if (r.error) { console.error(r.error.message); process.exit(1); }
	return { bugId: r.bugId, repoFilter: r.repo };
}

async function findBugRepo(bugId, config, matched) {
	// brute-force search across matched repos (like lib/close.mjs resolveBugAndRepo fast path)
	// grom-54: collect every hit — a bare id multi-homed across repos is an error
	const hits = [];
	for (const m of matched) {
		try {
			const { provider } = getBugSourceForRepo(m.fullName, config);
			const b = await provider.getBug(m.fullName, bugId);
			if (b) hits.push({ bug: b, repo: m.fullName });
		} catch {}
	}
	if (hits.length === 1) return hits[0];
	if (hits.length > 1) throw ambiguousBugError(bugId, hits.map(h => h.repo));
	return { bug: null, repo: null };
}

export async function cmdBug(positionals, flags, repoFilter, closeState) {
	const sub = positionals[0];
	const knownSubs = new Set(['list', 'show', 'create', 'update', 'comment', 'comments', 'close', 'reopen', 'bulk-close', 'bulk-reopen', 'promote']);
	let effectiveSub = sub;
	let args = positionals.slice(1);
	if (!sub) {
		effectiveSub = 'list';
		args = [];
	} else if (!knownSubs.has(sub)) {
		if (parseKeyedId(sub).kind !== 'unknown') {
			// grom-54: bare, keyed (MBED-gh-12), and qualified (o/repo#gh-12) ids
			effectiveSub = 'show';
			args = [sub, ...positionals.slice(1)];
		} else {
			console.error(`unknown bug subcommand "${sub}"`);
			usage();
		}
	}
	// normalize dash forms
	if (effectiveSub === 'bulk-close') effectiveSub = 'bulk-close';
	if (effectiveSub === 'bulk-reopen') effectiveSub = 'bulk-reopen';

	switch (effectiveSub) {
		case 'list': return cmdBugList(flags, repoFilter, args);
		case 'show': return cmdBugShow(args[0], flags, repoFilter);
		case 'create': return cmdBugCreate(args[0], flags, repoFilter);
		case 'update': {
			// optional repo: a first arg without '/' is the id, not owner/repo
			// (grom-54: qualified ids contain '/' — detect by form, not just '/')
			let [repo, id] = args;
			if (repo && (!repo.includes('/') || parseKeyedId(repo).kind === 'qualified')) { id = repo; repo = null; }
			return cmdBugUpdate(repo, id, flags, repoFilter);
		}
		case 'comment': return cmdBugComment(args[0], flags, repoFilter);
		case 'comments': return cmdBugComments(args[0], flags, repoFilter);
		case 'close': return cmdBugClose(args[0], flags, repoFilter, closeState);
		case 'reopen': return cmdBugReopen(args[0], flags, repoFilter);
		case 'bulk-close': return cmdBugBulkClose(args, flags, repoFilter, closeState);
		case 'bulk-reopen': return cmdBugBulkReopen(args, flags, repoFilter);
		case 'promote': {
			let [repo, id] = args;
			if (repo && (!repo.includes('/') || parseKeyedId(repo).kind === 'qualified')) { id = repo; repo = null; }
			return cmdBugPromote(repo, id, flags, repoFilter);
		}
		default: usage();
	}
}

async function cmdBugList(flags, repoFilter, _args) {
	const { config, matched, detailRepos } = await getMatchedRepos();
	let repos = matched;
	const where = normalizeWhere(flags.where);
	const effectiveRepo = await resolveRepoFilter(repoFilter, config);
	if (effectiveRepo) repos = repos.filter(r => r.fullName === effectiveRepo);
	if (where) {
		// when --where grom|scan, list only those via that provider directly
		if (where === 'scan') {
			const all = [];
			for (const m of repos) {
				try {
					const { readFindings } = await import('../scan/store.mjs');
					const { getScanConfig } = await import('../config.mjs');
					const { meetsMinSeverity } = await import('../scan/risk.mjs');
					const scanCfg = getScanConfig(m.fullName, config);
					const findings = readFindings(m.fullName).filter(f => ((f.status || 'open') === 'open' || f.status === 'staged') && meetsMinSeverity(f.severity, scanCfg.categories?.[f.category]?.minSeverity));
					for (const f of findings) all.push({ id: f.id, repo: m.fullName, title: f.summary || f.file || f.id, body: f.summary || '', priority: 'none', createdAt: f.createdAt ? new Date(f.createdAt).getTime() : Date.now(), labels: [], status: f.status, source: 'scan', filePath: f.file || '', summary: f.summary || '' });
				} catch {}
			}
			if (flags.json) { console.log(JSON.stringify(all, null, 2)); return; }
			if (!all.length) { console.log('No pending bugs.'); return; }
			for (const b of all) console.log(`[scan] ${b.repo} ${b.id} — ${b.title} (${b.filePath || ''})`);
			return;
		}
		// for a concrete where, list via that provider only
		const all = [];
		for (const m of repos) {
			try {
				const provider = getBugSource(where, { config, repo: m.fullName });
				const bugs = await provider.listBugs(m.fullName, {});
				all.push(...bugs);
			} catch (e) {
				console.error(`bugs list failed for ${m.fullName} (${where}): ${e.message}`);
			}
		}
		const sorted = sortBugs(all);
		if (flags.json) { console.log(JSON.stringify(sorted, null, 2)); return; }
		if (!sorted.length) { console.log('No pending bugs.'); return; }
		for (const b of sorted) console.log(`[${b.priority || 'none'}] ${b.repo} ${b.id} — ${b.title}`);
		return;
	}
	// default: like original bugs.mjs — per-repo primary provider
	const all = [];
	for (const m of repos) {
		try {
			const { provider, opts } = getBugSourceForRepo(m.fullName, config);
			const bugs = await provider.listBugs(m.fullName, opts);
			all.push(...bugs);
		} catch (e) {
			console.error(`bugs list failed for ${m.fullName}: ${e.message}`);
		}
	}
	// also union supplementary SCM issues handled by overview, but for CLI we mimic that only when includeScmIssues is on?
	// Keep simple: just primary. Agents can pass --where to get supplementary explicitly.
	const sorted = sortBugs(all);
	if (flags.json) {
		console.log(JSON.stringify(sorted, null, 2));
		return;
	}
	if (!sorted.length) {
		console.log('No pending bugs.');
		return;
	}
	let signals = { prOpen: new Map(), prMerged: new Map(), worktrees: new Set(), autofix: new Set() };
	try {
		const withPath = repos.filter(m => m.path && fs.existsSync(m.path));
		let flatPRs = [];
		if (withPath.length) {
			try {
				const overview = await buildOverview(withPath, config, { skipDeployProbe: true, baseline: { detailMode: config?.defaults?.bugs === 'detail' }, detailRepos });
				for (const r of overview.repos || []) {
					for (const pr of (r.openPRs || [])) flatPRs.push({ ...pr, repo: r.repo });
				}
			} catch {}
		}
		signals = collectSignals({ openPRs: flatPRs });
	} catch {}
	for (const b of sorted) {
		const sec = b.isSecurityVulnerability ? ' SEC' : '';
		const age = b.createdAt ? new Date(b.createdAt).toISOString().slice(0, 10) : '?';
		let suffix = '';
		if (signals.prOpen.has(b.id)) suffix = ` [in flight: PR #${signals.prOpen.get(b.id).number}]`;
		else if (signals.prMerged.has(b.id)) suffix = ` [merged PR #${signals.prMerged.get(b.id).number}]`;
		else if (signals.autofix.has(b.id)) suffix = ` [autofix]`;
		else if (signals.worktrees.has(b.id)) suffix = ` [worktree]`;
		console.log(`[${b.priority || 'none'}${sec}] ${b.repo} ${b.id} — ${b.title} (${b.filePath || ''} ${age})${suffix}`);
		if (b.linkedIssues?.length) console.log(`       issue: ${b.linkedIssues.map(li => li.url || li.issueId).join(', ')}`);
	}
}

async function cmdBugShow(bugId, flags, repoFilter) {
	if (!bugId) usage();
	const config = ensureDefaultConfig();
	{
		const expanded = expandBugIdArgOrExit(bugId, repoFilter, config);
		bugId = expanded.bugId;
		repoFilter = expanded.repoFilter;
	}
	const where = flags.where ? normalizeWhere(flags.where) : null;
	const repoHint = await resolveRepoFilter(repoFilter, config);
	if (flags.json) {
		// json path: fetch and print raw
	}
	let provider, sourceName;
	try {
		if (where) {
			const src = where;
			if (src === 'scan') {
				// scan show: read findings
				const reposToScan = repoHint ? [repoHint] : Object.keys(config.repos || {});
				// try cache dirs fallback like close.mjs
				let found = null, foundRepo = repoHint;
				if (repoHint) {
					try {
						const { readFindings } = await import('../scan/store.mjs');
						found = readFindings(repoHint).find(f => f.id === bugId) || null;
					} catch {}
				}
				if (!found) {
					// scan matched repos
					const { findLocalRepos } = await import('../discover.mjs');
					const localFindings = await findLocalRepos(config.scanRoots, config).catch(() => []);
					for (const m of localFindings) {
						try {
							const { readFindings } = await import('../scan/store.mjs');
							const f = readFindings(m.fullName).find(x => x.id === bugId);
							if (f) { found = f; foundRepo = m.fullName; break; }
						} catch {}
					}
				}
				if (!found) throw new Error(`scan bug ${bugId} not found`);
				const out = { id: bugId, repo: foundRepo, title: found.summary || found.file, body: found.summary, source: 'scan', raw: found };
				if (flags.json) { console.log(JSON.stringify(out, null, 2)); return; }
				console.log(`${out.repo} ${out.id} — ${out.title}`);
				console.log(JSON.stringify(found, null, 2));
				return;
			}
			provider = getBugSource(src, { config, repo: repoHint });
			sourceName = src;
		} else {
			const res = inferProviderForId(bugId, repoHint, null, config);
			provider = res.provider; sourceName = res.sourceName;
		}
	} catch (e) { console.error(e.message); process.exit(1); }

	// try direct fetch; if repoHint missing and provider is repo-bound, brute force search
	let bug = null, bugRepo = repoHint;
	try {
		if (sourceName === 'detail') bug = await provider.getBug(bugId);
		else if (sourceName === 'scan') bug = null;
		else {
			if (bugRepo) bug = await provider.getBug(bugRepo, bugId);
			else {
				// need repo discovery
				const { matched } = await getMatchedRepos().catch(() => ({ matched: [] }));
				const found = await findBugRepo(bugId, config, matched);
				if (found.bug) { bug = found.bug; bugRepo = found.repo; }
				else throw new Error(`cannot determine repo for ${bugId} — pass --repo <owner/repo>`);
			}
		}
	} catch (e) {
		// fallback brute force across matched repos for grom/github/forgejo
		if (!bug && sourceName !== 'detail') {
			try {
				const { matched } = await getMatchedRepos().catch(() => ({ matched: [] }));
				const found = await findBugRepo(bugId, config, matched);
				if (found.bug) { bug = found.bug; bugRepo = found.repo; }
			} catch {}
		}
		if (!bug) { console.error(e.message || String(e)); process.exit(1); }
	}

	if (flags.json) console.log(JSON.stringify(bug, null, 2));
	else {
		console.log(`${bug.repo || bugRepo || ''} ${bug.id} — ${bug.title || ''}`);
		if (bug.body) console.log(bug.body.slice(0, 2000));
		if (bug.labels?.length) console.log(`labels: ${bug.labels.map(l => typeof l === 'string' ? l : l.name).join(', ')}`);
		if (bug.url) console.log(bug.url);
	}
}

async function cmdBugCreate(repo, flags, repoFilter) {
	const config = ensureDefaultConfig();
	repo = await resolveRepoArg(repo || repoFilter, config);
	if (!repo) usage();
	const title = String(flags.title || '').trim();
	if (!title) { console.error('create needs --title "..."'); process.exit(1); }
	if (title.length > 240) { console.error('title must be 1..240 chars'); process.exit(1); }
	const body = String(flags.body || '').trim();
	const labels = parseLabels(flags);
	if (!config.repos?.[repo]) console.error(`warning: repo ${repo} not in config.repos — will still create via provider, but add it to config for tracking`);
	const { provider, sourceName } = await resolveProviderForCreate(repo, flags.where, config);
	if (flags.dryRun) {
		console.log(`[dry-run] create ${sourceName} bug in ${repo} — title: ${JSON.stringify(title)}${labels.length ? ' labels: ' + labels.join(',') : ''}`);
		if (flags.alsoCreateOnTracker) console.log(`[dry-run] also create on tracker`);
		return;
	}
	const data = { title, body: body || title, labels };
	try {
		const created = await provider.createBug(repo, data, { config });
		if (flags.json) {
			console.log(JSON.stringify(created, null, 2));
			return;
		}
		console.log(`Created ${created.id} in ${repo}${created.url ? ' — ' + created.url : ''}`);
		if (flags.alsoCreateOnTracker && sourceName === 'grom') {
			try {
				const { provider: tracker, sourceName: trackerName } = getBugSourceForRepo(repo, config);
				if (trackerName !== 'grom') {
					const promoted = await tracker.createBug(repo, data, { config });
					const { getIssueStore } = await import('../issues/store.mjs');
					try { getIssueStore(repo).updateIssue(created.id, { promotedTo: { source: trackerName, id: promoted.id, url: promoted.url || null } }); } catch {}
					console.log(`Also created on tracker ${trackerName}: ${promoted.id}${promoted.url ? ' — ' + promoted.url : ''}`);
				}
			} catch (e) {
				console.error(`warning: also-create-on-tracker failed: ${e.message}`);
			}
		}
	} catch (e) {
		console.error(`create failed: ${e.message}`);
		if (e.stderr) console.error(e.stderr.toString().slice(0, 800));
		process.exit(1);
	}
}

async function cmdBugUpdate(repo, bugId, flags, repoFilter) {
	const config = ensureDefaultConfig();
	{
		const expanded = expandBugIdArgOrExit(bugId, repoFilter, config);
		bugId = expanded.bugId;
		repoFilter = expanded.repoFilter;
	}
	repo = await resolveRepoArg(repo || repoFilter, config);
	if (!repo || !bugId) usage();
	const patch = {};
	if (flags.title != null) patch.title = String(flags.title).trim();
	if (String(flags.body || '').trim()) patch.body = String(flags.body).trim();
	const labels = parseLabels(flags);
	if (labels.length) patch.labels = labels;
	if (!Object.keys(patch).length) { console.error('update needs --title, --body, or --label'); process.exit(1); }
	let provider, sourceName;
	if (flags.where) {
		const src = normalizeWhere(flags.where);
		provider = getBugSource(src, { config, repo });
		sourceName = src;
	} else {
		const res = inferProviderForId(bugId, repo, null, config);
		provider = res.provider; sourceName = res.sourceName;
	}
	if (sourceName !== 'grom') {
		// only grom implements updateBug today
		try {
			const res = await provider.updateBug(repo, bugId, patch, { config });
			if (flags.json) console.log(JSON.stringify(res, null, 2));
			else console.log(`Updated ${bugId} in ${repo}`);
			return;
		} catch (e) {
			if (e.code === 'NOT_IMPLEMENTED') console.error(`${sourceName} provider does not implement updateBug — only grom supports update`);
			else console.error(e.message);
			process.exit(1);
		}
	}
	if (flags.dryRun) { console.log(`[dry-run] update ${bugId} in ${repo} — patch: ${JSON.stringify(patch)}`); return; }
	try {
		const updated = await provider.updateBug(repo, bugId, patch, { config });
		if (flags.json) console.log(JSON.stringify(updated, null, 2));
		else console.log(`Updated ${bugId} in ${repo}`);
	} catch (e) {
		console.error(`update failed: ${e.message}`);
		process.exit(1);
	}
}

async function cmdBugComment(bugId, flags, repoFilter) {
	if (!bugId) usage();
	const body = String(flags.body || '').trim();
	if (!body) { console.error('comment needs --body/-m "msg"'); process.exit(1); }
	const config = ensureDefaultConfig();
	{
		const expanded = expandBugIdArgOrExit(bugId, repoFilter, config);
		bugId = expanded.bugId;
		repoFilter = expanded.repoFilter;
	}
	let repoHint = await resolveRepoFilter(repoFilter, config);
	const where = flags.where ? normalizeWhere(flags.where) : null;
	const { normalizeAgentName, formatAgentComment, resolveCommentAuthor } = await import('../issues/author.mjs');
	const agentName = normalizeAgentName(flags.agent);
	if (flags.dryRun) {
		console.log(`[dry-run] comment on ${bugId}${repoHint ? ' in ' + repoHint : ''}: ${JSON.stringify(body.slice(0, 120))}${agentName ? ` (agent: ${agentName})` : ''}`);
		return;
	}
	try {
		if (!where && !repoHint) {
			const { matched } = await getMatchedRepos().catch(() => ({ matched: [] }));
			const found = await findBugRepo(bugId, config, matched);
			if (found.repo) repoHint = found.repo;
		}
		let res;
		if (!where) {
			const { commentOnBug } = await import('../bugs/base.mjs');
			res = await commentOnBug({ repo: repoHint, bugId, body, agent: agentName, config });
		} else {
			const provider = getBugSource(where, { config, repo: repoHint });
			if (where === 'scan') { console.error('scan findings have no conversation'); process.exit(1); }
			if (where === 'grom') {
				const { author } = await resolveCommentAuthor(repoHint, { agent: agentName, config });
				res = await provider.commentBug(repoHint, bugId, body, { config, author, agent: agentName || undefined });
			} else {
				const posted = formatAgentComment(body, agentName);
				res = where === 'detail'
					? await provider.commentBug(bugId, posted, { config, agent: agentName || undefined })
					: await provider.commentBug(repoHint, bugId, posted, { config, agent: agentName || undefined });
			}
		}
		if (flags.json) console.log(JSON.stringify(res, null, 2));
		else console.log(`Commented on ${bugId}`);
	} catch (e) {
		console.error(`comment failed: ${e.message}`);
		process.exit(1);
	}
}

async function cmdBugComments(bugId, flags, repoFilter) {
	if (!bugId) usage();
	const config = ensureDefaultConfig();
	{
		const expanded = expandBugIdArgOrExit(bugId, repoFilter, config);
		bugId = expanded.bugId;
		repoFilter = expanded.repoFilter;
	}
	const repoHint = await resolveRepoFilter(repoFilter, config);
	try {
		const { listBugComments } = await import('../bugs/base.mjs');
		const out = await listBugComments({ repo: repoHint, bugId, config });
		if (out.source === 'scan') {
			if (flags.json) console.log(JSON.stringify({ bugId, repo: repoHint, source: 'scan', comments: [] }, null, 2));
			else console.log('scan findings have no conversation');
			return;
		}
		const cap = 100;
		const sliced = (out.comments || []).slice(0, cap);
		if (flags.json) {
			console.log(JSON.stringify({ bugId, repo: repoHint, source: out.source, comments: sliced, more: (out.comments || []).length > cap ? (out.comments || []).length - cap : 0 }, null, 2));
			return;
		}
		if (!sliced.length) { console.log('no comments yet'); return; }
		for (const c of sliced) {
			const when = c.createdAt ? new Date(c.createdAt).toISOString().slice(0, 16) : '';
			console.log(`- ${c.author || 'unknown'} ${when}\n  ${String(c.body || '').slice(0, 500).replace(/\n/g, '\n  ')}`);
		}
		if ((out.comments || []).length > cap) console.log(`… +${(out.comments || []).length - cap} more`);
	} catch (e) {
		console.error(e.message);
		process.exit(1);
	}
}

async function cmdBugClose(bugId, flags, repoFilter, closeState) {
	if (!bugId) usage();
	const config = ensureDefaultConfig();
	{
		const expanded = expandBugIdArgOrExit(bugId, repoFilter, config);
		bugId = expanded.bugId;
		repoFilter = expanded.repoFilter;
	}
	repoFilter = await resolveRepoFilter(repoFilter, config);
	const state = closeState === 'dismissed' ? 'dismissed' : 'resolved';
	const comment = String(flags.body || '').trim() || null;
	const deleteBranch = flags.deleteBranch || false;
	const where = flags.where ? normalizeWhere(flags.where) : null;
	// where=grom/scan/github override: direct provider path for those sources
	if (where && where !== 'detail' && where !== 'scan' && where !== 'grom') {
		// still go through closeBugAndIssues for cross-source linked handling? For explicit where we go direct
	}
	if (where === 'grom' || where === 'scan' || (bugId.startsWith('grom-') && !where) || (bugId.startsWith('scan-') && !where)) {
		// use closeBugAndIssues fast path (handles grom/scan correctly) but ensure repo hint
		const { closeBugAndIssues, formatCloseResult } = await import('../close.mjs');
		const opts = { repo: repoFilter || undefined, comment: comment || undefined, deleteBranch: deleteBranch || undefined };
		if (flags.dryRun) {
			const res = await closeBugAndIssues(bugId, state, { ...opts, dryRun: true });
			for (const cmd of res.commands) console.log(`[dry-run] ${cmd}`);
			return;
		}
		if (!flags.yes) {
			const preview = await closeBugAndIssues(bugId, state, { ...opts, dryRun: true });
			console.log(`Close ${bugId} (${state}) and linked issues: ${preview.issueIds?.join(', ') || preview.bugRepo || 'none'}`);
			console.log('Re-run with --yes to execute.');
			process.exit(0);
		}
		const result = await closeBugAndIssues(bugId, state, opts);
		if (flags.json) { console.log(JSON.stringify(result, null, 2)); return; }
		const { out, err } = formatCloseResult(result, state);
		for (const line of out) console.log(line);
		for (const line of err) console.error(line);
		return;
	}
	const { closeBugAndIssues, formatCloseResult } = await import('../close.mjs');
	const opts = {};
	if (repoFilter) opts.repo = repoFilter;
	if (comment) opts.comment = comment;
	if (deleteBranch) opts.deleteBranch = deleteBranch;
	// if --where detail/github/forgejo explicitly, force repo's provider to that source via temporary config override
	if (where && where !== 'scan' && where !== 'grom') {
		const cfg = ensureDefaultConfig();
		// infer repo if needed, then validate that provider exists
		if (repoFilter) {
			const { provider } = await import('../bugs/base.mjs').then(m => ({ provider: m.getBugSource(where, { config: cfg, repo: repoFilter }) }));
			opts.config = cfg;
			// closeBugAndIssues will infer source from prefix; to force, we temporarily treat bugId as that source
			// easiest: directly call provider.closeBug for --where cases (bypass linked-issue dance)
			if (where === 'github' || where === 'gitlab' || where === 'forgejo' || where === 'monday' || where === 'detail') {
				if (flags.dryRun) {
					const r = await provider.closeBug(repoFilter || bugId, bugId, { dryRun: true, state });
					console.log(`[dry-run] ${r.cmd || `close ${bugId} via ${where}`}`);
					return;
				}
				if (!flags.yes) {
					const r = await provider.closeBug(repoFilter || bugId, bugId, { dryRun: true, state });
					console.log(`Close ${bugId} via ${where} — ${r.cmd || ''}`);
					console.log('Re-run with --yes to execute.');
					process.exit(0);
				}
				const r = await provider.closeBug(repoFilter || bugId, bugId, { state, config: cfg });
				if (flags.json) console.log(JSON.stringify(r, null, 2));
				else console.log(`Closed ${bugId} via ${where}`);
				return;
			}
		}
		opts.config = ensureDefaultConfig();
	}
	if (flags.dryRun) {
		const res = await closeBugAndIssues(bugId, state, { ...opts, dryRun: true });
		for (const cmd of res.commands) console.log(`[dry-run] ${cmd}`);
		return;
	}
	if (!flags.yes) {
		const preview = await closeBugAndIssues(bugId, state, { ...opts, dryRun: true });
		console.log(`Close ${bugId} (${state}) and linked issues: ${preview.issueIds?.join(', ') || preview.bugRepo || 'none'}`);
		console.log('Re-run with --yes to execute.');
		process.exit(0);
	}
	const result = await closeBugAndIssues(bugId, state, opts);
	if (flags.json) { console.log(JSON.stringify(result, null, 2)); return; }
	const { out, err } = formatCloseResult(result, state);
	for (const line of out) console.log(line);
	for (const line of err) console.error(line);
}

async function cmdBugReopen(bugId, flags, repoFilter) {
	if (!bugId) usage();
	const config = ensureDefaultConfig();
	{
		const expanded = expandBugIdArgOrExit(bugId, repoFilter, config);
		bugId = expanded.bugId;
		repoFilter = expanded.repoFilter;
	}
	repoFilter = await resolveRepoFilter(repoFilter, config);
	const comment = String(flags.body || '').trim() || null;
	const where = flags.where ? normalizeWhere(flags.where) : null;
	if (where) {
		const cfg = ensureDefaultConfig();
		const repoHint = repoFilter || null;
		const provider = getBugSource(where, { config: cfg, repo: repoHint });
		if (flags.dryRun) {
			const r = await provider.reopenBug(repoHint || bugId, bugId, { dryRun: true }).catch(() => ({ cmd: `reopen ${bugId} via ${where}` }));
			console.log(`[dry-run] ${r.cmd || `reopen ${bugId} via ${where}`}`);
			return;
		}
		if (!flags.yes) {
			const r = await provider.reopenBug(repoHint || bugId, bugId, { dryRun: true }).catch(() => ({ cmd: `reopen ${bugId} via ${where}` }));
			console.log(`Reopen ${bugId} via ${where} — ${r.cmd || ''}`);
			console.log('Re-run with --yes to execute.');
			process.exit(0);
		}
		const r = where === 'detail' ? await provider.reopenBug(bugId) : await provider.reopenBug(repoHint || 'o/r', bugId);
		if (flags.json) console.log(JSON.stringify(r, null, 2));
		else console.log(`Reopened ${bugId} via ${where}`);
		return;
	}
	const { reopenBugAndIssues } = await import('../close.mjs');
	const opts = {};
	if (repoFilter) opts.repo = repoFilter;
	if (comment) opts.comment = comment;
	if (flags.dryRun) {
		const res = await reopenBugAndIssues(bugId, { ...opts, dryRun: true });
		console.log(`[dry-run] reopen ${bugId}${opts.repo ? ' in ' + opts.repo : ''}`);
		if (res.commands) for (const c of res.commands) console.log(`[dry-run] ${c}`);
		return;
	}
	if (!flags.yes) {
		console.log(`Reopen ${bugId}${opts.repo ? ' in ' + opts.repo : ''} ... use --yes to confirm`);
		process.exit(0);
	}
	const result = await reopenBugAndIssues(bugId, opts);
	if (flags.json) console.log(JSON.stringify(result, null, 2));
	else {
		if (result.alreadyOpen) console.log(`${bugId} already open.`);
		else console.log(`Reopened ${bugId}`);
	}
}

async function cmdBugBulkClose(ids, flags, repoFilter, closeState) {
	if (!ids.length) usage();
	if (ids.length > 50) { console.error('too many ids — max 50 per bulk request'); process.exit(1); }
	const config = ensureDefaultConfig();
	repoFilter = await resolveRepoFilter(repoFilter, config);
	const state = closeState === 'dismissed' ? 'dismissed' : 'resolved';
	const comment = String(flags.body || '').trim() || null;
	const deleteBranch = flags.deleteBranch || false;
	if (!repoFilter) {
		// require a repo when ids have no prefix or ambiguous; but allow when all have prefix and provider infer works without repo
		// (grom-54: keyed/qualified forms are also self-locating)
		const needRepo = ids.some(id => parseKeyedId(id).kind === 'unknown');
		if (needRepo) { console.error('bulk-close needs a repo — pass --repo <owner/repo> or run from inside the repo checkout'); process.exit(1); }
	}
	if (flags.dryRun) {
		const { closeBugAndIssues } = await import('../close.mjs');
		for (const rawId of ids) {
			const expanded = expandBugIdArgOrExit(rawId, repoFilter, config);
			const res = await closeBugAndIssues(expanded.bugId, state, { repo: expanded.repoFilter || undefined, comment: comment || undefined, deleteBranch: deleteBranch || undefined, dryRun: true });
			for (const cmd of res.commands) console.log(`[dry-run] ${rawId}: ${cmd}`);
		}
		return;
	}
	if (!flags.yes) {
		console.error(`Bulk close ${ids.length} bugs ... use --yes to confirm`);
		for (const id of ids) console.log(`  ${id}`);
		console.log('Re-run with --yes to execute.');
		process.exit(0);
	}
	const { closeBugAndIssues } = await import('../close.mjs');
	const results = [];
	for (const rawId of ids) {
		const expanded = expandBugIdArgOrExit(rawId, repoFilter, config);
		const id = expanded.bugId;
		const itemRepo = expanded.repoFilter || undefined;
		try {
			const r = await closeBugAndIssues(id, state, { repo: itemRepo, comment: comment || undefined, deleteBranch: deleteBranch || undefined });
			results.push({ ok: true, bugId: id, repo: r.bugRepo || itemRepo || null, alreadyClosed: !!(r.detailResult?.alreadyClosed || r.githubResult?.alreadyClosed || r.gitlabResult?.alreadyClosed || r.forgejoResult?.alreadyClosed), ...(r.warning ? { warning: r.warning } : {}) });
		} catch (e) {
			results.push({ ok: false, bugId: id, repo: itemRepo || null, error: e.message || String(e), code: e.code || 'PROVIDER_ERROR', ...(e.repos ? { repos: e.repos } : {}) });
		}
	}
	const okCount = results.filter(r => r.ok).length;
	if (flags.json) console.log(JSON.stringify({ ok: okCount === results.length, results, summary: { total: results.length, succeeded: okCount, failed: results.length - okCount } }, null, 2));
	else {
		for (const r of results) {
			if (r.ok) console.log(`${r.bugId}: closed${r.alreadyClosed ? ' (already closed)' : ''}${r.warning ? ' warning: ' + r.warning : ''}`);
			else console.error(`${r.bugId}: failed — ${r.error}`);
		}
		console.log(`\nBulk close: ${okCount} succeeded, ${results.length - okCount} failed of ${results.length}`);
		if (okCount !== results.length) process.exit(1);
	}
}

async function cmdBugBulkReopen(ids, flags, repoFilter) {
	if (!ids.length) usage();
	if (ids.length > 50) { console.error('too many ids — max 50 per bulk request'); process.exit(1); }
	const config = ensureDefaultConfig();
	repoFilter = await resolveRepoFilter(repoFilter, config);
	const comment = String(flags.body || '').trim() || null;
	if (!repoFilter) {
		const needRepo = ids.some(id => parseKeyedId(id).kind === 'unknown');
		if (needRepo) { console.error('bulk-reopen needs a repo — pass --repo <owner/repo> or run from inside the repo checkout'); process.exit(1); }
	}
	if (flags.dryRun) {
		console.log(`[dry-run] bulk reopen ${ids.length} bugs`);
		for (const id of ids) console.log(`[dry-run] reopen ${id}${repoFilter ? ' in ' + repoFilter : ''}`);
		return;
	}
	if (!flags.yes) {
		console.error(`Bulk reopen ${ids.length} bugs ... use --yes to confirm`);
		for (const id of ids) console.log(`  ${id}`);
		console.log('Re-run with --yes to execute.');
		process.exit(0);
	}
	const { reopenBugAndIssues } = await import('../close.mjs');
	const results = [];
	for (const rawId of ids) {
		const expanded = expandBugIdArgOrExit(rawId, repoFilter, config);
		const id = expanded.bugId;
		const itemRepo = expanded.repoFilter || undefined;
		try {
			const r = await reopenBugAndIssues(id, { repo: itemRepo, comment: comment || undefined });
			results.push({ ok: true, bugId: id, repo: r.bugRepo || itemRepo || null, alreadyOpen: !!r.alreadyOpen });
		} catch (e) {
			results.push({ ok: false, bugId: id, repo: itemRepo || null, error: e.message || String(e), code: e.code || 'PROVIDER_ERROR', ...(e.repos ? { repos: e.repos } : {}) });
		}
	}
	const okCount = results.filter(r => r.ok).length;
	if (flags.json) console.log(JSON.stringify({ ok: okCount === results.length, results, summary: { total: results.length, succeeded: okCount, failed: results.length - okCount } }, null, 2));
	else {
		for (const r of results) {
			if (r.ok) console.log(`${r.bugId}: reopened${r.alreadyOpen ? ' (already open)' : ''}`);
			else console.error(`${r.bugId}: failed — ${r.error}`);
		}
		console.log(`\nBulk reopen: ${okCount} succeeded, ${results.length - okCount} failed of ${results.length}`);
		if (okCount !== results.length) process.exit(1);
	}
}

async function cmdBugPromote(repo, bugId, flags, repoFilter) {
	const config = ensureDefaultConfig();
	repo = await resolveRepoArg(repo || repoFilter, config);
	if (!repo || !bugId) usage();
	if (!config.repos?.[repo]) { console.error(`unknown repo ${repo} — add it to ${repo} config first`); process.exit(1); }
	const { getIssueStore } = await import('../issues/store.mjs');
	let cur;
	try { cur = getIssueStore(repo).getIssue(bugId); } catch (e) { console.error(e.message); process.exit(1); }
	if (cur.promotedTo) { console.error(`already promoted to ${cur.promotedTo.source} ${cur.promotedTo.id}`); if (!flags.json) process.exit(1); console.log(JSON.stringify({ error: 'already promoted', existing: cur.promotedTo }, null, 2)); process.exit(1); }
	if (flags.dryRun) { console.log(`[dry-run] promote ${bugId} in ${repo} to tracker`); return; }
	if (!flags.yes && !flags.json) {
		console.log(`Promote ${bugId} in ${repo} — title: ${JSON.stringify(cur.title)}`);
		console.log('Re-run with --yes to execute.');
		process.exit(0);
	}
	try {
		const { getBugSourceForRepo } = await import('../bugs/base.mjs');
		const { provider, sourceName } = getBugSourceForRepo(repo, config);
		if (sourceName === 'grom') { console.error(`repo ${repo} tracker is grom — nothing to promote to`); process.exit(1); }
		const created = await provider.createBug(repo, { title: cur.title, body: cur.body, labels: cur.labels, prompt: cur.prompt, contextBundle: cur.contextBundle }, { config });
		const updated = getIssueStore(repo).updateIssue(bugId, { promotedTo: { source: sourceName, id: created.id, url: created.url || null } });
		if (flags.closeLocal) getIssueStore(repo).closeIssue(bugId, { state: 'resolved', reason: 'promoted' });
		if (flags.json) console.log(JSON.stringify({ issue: updated, promoted: { id: created.id, url: created.url || null, source: sourceName } }, null, 2));
		else console.log(`Promoted ${bugId} → ${sourceName} ${created.id}${created.url ? ' — ' + created.url : ''}`);
	} catch (e) {
		console.error(`promote failed: ${e.message}`);
		process.exit(1);
	}
}
