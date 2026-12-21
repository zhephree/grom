import { buildOverview } from './overview.mjs';
import { findLocalRepos, matchRepos, getTrackedRepos } from './discover.mjs';
import { ensureDefaultConfig } from './config.mjs';
import { getBugSource, getBugSourceForRepo, getSupplementaryBugSourcesForRepo, inferSourceFromBugId } from './bugs/base.mjs';
import { parseKeyedId, buildKeyTable, ambiguousBugError, holdersOfBugInOverview } from './repo-keys.mjs';

// grom-54: keyed (MBED-GH-12) / qualified (o/repo#gh-12) refs normalize to a
// bare id + pinned repo before the prefix fast paths route by source. An
// unknown key without --repo falls through to resolveBugAndRepo, which
// re-checks derived keys against the discovered repo list.
function expandKeyIdArg(bugId, opts) {
	const parsedId = parseKeyedId(String(bugId || ''));
	if (parsedId.kind === 'qualified') {
		return { bugId: parsedId.bareId, repo: opts.repo || parsedId.repo };
	}
	if (parsedId.kind === 'keyed') {
		let config = opts.config || null;
		if (!config) { try { config = ensureDefaultConfig(); } catch {} }
		const pinned = config ? buildKeyTable(Object.keys(config.repos || {}), config).byKey.get(parsedId.key) : null;
		if (pinned || opts.repo) return { bugId: parsedId.bareId, repo: opts.repo || pinned };
	}
	return { bugId: String(bugId), repo: opts.repo };
}

// grom-54: resolve a keyed/qualified ref inside its pinned repo. The id
// prefix routes to the bug's own provider (GH #117 parity). Scan ids resolve
// from the local findings store.
async function resolveKeyedInRepo(parsedId, repoFullName, config, matched) {
	const bareId = parsedId.bareId;
	let b = null;
	if (bareId.startsWith('scan-')) {
		try {
			const { readFindings } = await import('./scan/store.mjs');
			const f = readFindings(repoFullName).find(x => x.id === bareId);
			if (f) b = { id: f.id, repo: repoFullName, title: `[scan:${f.category}] ${f.summary}`, summary: f.summary, source: 'scan', raw: f };
		} catch {}
	} else {
		const src = inferSourceFromBugId(bareId, null);
		const provider = src ? getBugSource(src, { config, repo: repoFullName }) : getBugSourceForRepo(repoFullName, config).provider;
		b = await provider.getBug(repoFullName, bareId).catch(() => null);
	}
	if (!b) {
		const e = new Error(`bug ${bareId} not found in ${repoFullName} (from ${parsedId.raw || bareId})`);
		e.code = 'NOT_FOUND';
		throw e;
	}
	if (!b.repo) b.repo = repoFullName;
	return { bug: b, bugRepo: repoFullName, config, matched };
}

// Post `comment` before a close/reopen so the provider timeline reads
// reason-then-state-change (same order as PR close). Best-effort per target:
// failures throw — the caller decides whether to fail loud (primary) or
// swallow (linked issues).
async function postCommentFor(sourceName, { repo, bugId, comment, config }) {
  const body = String(comment || '').trim();
  if (!body) return null;
  if (sourceName === 'scan') return null; // scan findings have no conversation — skip silently
  // provider path (stubbable in tests) when the repo maps to a known source
  if (repo) {
    try {
      const { provider, sourceName: mapped } = getBugSourceForRepo(repo, config || null);
      if (mapped === sourceName && typeof provider.commentBug === 'function') {
        return sourceName === 'detail'
          ? await provider.commentBug(bugId, body, { config })
          : await provider.commentBug(repo, bugId, body, { config });
      }
    } catch {}
  }
  if (sourceName === 'github') {
    const { githubIssueComment } = await import('./bugs/github.mjs');
    return githubIssueComment(repo, bugId, body, { config });
  }
  if (sourceName === 'forgejo') {
    const { forgejoIssueComment } = await import('./bugs/forgejo.mjs');
    return forgejoIssueComment(repo, bugId, body, { config });
  }
  if (sourceName === 'gitlab') {
    const { gitlabIssueComment } = await import('./bugs/gitlab.mjs');
    return gitlabIssueComment(repo, bugId, body, { config });
  }
  if (sourceName === 'monday') {
    const { mondayIssueComment } = await import('./bugs/monday.mjs');
    return mondayIssueComment(repo, bugId, body, { config });
  }
  if (sourceName === 'detail') {
    const { detailBugsComment } = await import('./bugs/detail.mjs');
    return detailBugsComment(bugId, body);
  }
  return null;
}

// Delete `branch` in `repo` after a bug close — routed through the repo's
// own SCM provider (github/gitlab/forgejo/bitbucket), so a linked-PR branch
// is deleted with the right API/credentials. Providers swallow 403/404/422 +
// protected-branch to {warning} themselves (github via swallowBranchDeleteError,
// bitbucket/forgejo response-code based); anything else throws and fails loud.
async function deleteBranchAfterClose(repo, branch, opts = {}) {
  if (!repo || !branch) return null;
  const { resolveScmForRepo } = await import('./tasks/handlers/close.mjs');
  const { provider } = await resolveScmForRepo(repo);
  if (typeof provider.deleteBranch === 'function') {
    return provider.deleteBranch(repo, branch, opts);
  }
  const { ghDeleteBranch } = await import('./scm/github.mjs');
  return ghDeleteBranch(repo, branch, opts);
}

// grom-94: after a branch delete on close, also remove the local worktree
// best-effort — never fails the close, dirty worktrees are kept.
async function cleanupWorktreeBestEffort(repo, bugId, branchName) {
  try {
    let wtBugId = bugId;
    if (typeof branchName === 'string' && branchName.startsWith('fix/')) wtBugId = branchName.slice(4);
    const { removeWorktreeForBug } = await import('./clean.mjs');
    return await removeWorktreeForBug(repo, wtBugId);
  } catch {
    return null;
  }
}
// Dry-run command preview for a branch delete, without discovery I/O.
async function branchDeleteDryCmd(repo, branch, config) {
  const scm = config?.repos?.[repo]?.scm || config?.defaults?.scm || 'github';
  try {
    const { getScmForRepo } = await import('./scm/base.mjs');
    const provider = getScmForRepo(repo, config);
    if (typeof provider.deleteBranch === 'function') {
      const r = await provider.deleteBranch(repo, branch, { dryRun: true });
      if (r?.cmd) return r.cmd;
    }
  } catch {}
  return `gh api --method DELETE repos/${repo}/git/refs/heads/${branch}`;
}

async function resolveBugAndRepo(bugId, configOverride) {
  let bug = null, bugRepo = null;
  let config = configOverride || null;
  if (!config) {
    try { config = ensureDefaultConfig(); } catch { config = { scanRoots: [], repos: {}, defaults: { bugs: 'github', scm: 'github' } }; }
  }
  const parsedId = parseKeyedId(String(bugId));
  // build matched list hybrid
  let matched = [];
  let detailReposForBaseline = [];
  try {
    const localFindings = await findLocalRepos(config.scanRoots, config);
    if (config.defaults?.bugs === 'detail') {
      try {
        const { detailReposList } = await import('./bugs/detail.mjs');
        const detailRepos = await detailReposList();
        detailReposForBaseline = detailRepos;
        const res = matchRepos(detailRepos, localFindings, config);
        matched = res.matched;
      } catch {}
    }
    if (!matched.length) {
      const res = getTrackedRepos(localFindings, config);
      matched = res.matched;
    }
    // grom-54: keyed refs pin before any fan-out — derived keys resolve from
    // the discovered set; an unknown key is a hard error (never guess)
    if (parsedId.kind === 'keyed') {
      const pinnedRepo = buildKeyTable(matched.map(m => m.fullName), config).byKey.get(parsedId.key) || null;
      if (pinnedRepo) return await resolveKeyedInRepo(parsedId, pinnedRepo, config, matched);
      const e = new Error(`unknown repo key "${parsedId.key}" in ${bugId} — set repos[repo].key or use owner/repo#${parsedId.bareId}`);
      e.code = 'BAD_KEY';
      throw e;
    }
    if (parsedId.kind === 'qualified') {
      return await resolveKeyedInRepo(parsedId, parsedId.repo, config, matched);
    }
    try {
      const live = await buildOverview(matched, config, { skipDeployProbe: true, baseline: { detailMode: config?.defaults?.bugs === 'detail' }, detailRepos: detailReposForBaseline });
      // grom-54: collect every repo holding the id — multiple are an error
      const holders = holdersOfBugInOverview(live, bugId);
      if (holders.length === 1) {
        const r = (live.repos || []).find(x => x.repo === holders[0]);
        const found = (r?.pendingBugs || []).find(b => b.id === bugId);
        if (found) { bug = found; bugRepo = holders[0]; }
      } else if (holders.length > 1) {
        throw ambiguousBugError(bugId, holders);
      }
    } catch (e) {
      if (e?.code === 'AMBIGUOUS') throw e;
    }
    if (!bug) {
      // try per-repo provider fetch (primary, then GH #117 supplementary SCM source)
      // grom-54: collect all hits — first-match-wins dies here too
      const hits = [];
      for (const m of matched) {
        const { provider } = getBugSourceForRepo(m.fullName, config);
        try {
          const b = await provider.getBug(m.fullName, bugId);
          if (b) hits.push({ bug: b, repo: m.fullName });
        } catch {}
        try {
          const supp = getSupplementaryBugSourcesForRepo(m.fullName, config, { host: m.host || null, path: m.path || null });
          for (const s of supp) {
            try {
              const b = await s.provider.getBug(m.fullName, bugId);
              if (b) hits.push({ bug: b, repo: m.fullName });
            } catch {}
          }
        } catch {}
      }
      const hitRepos = [...new Set(hits.map(h => h.repo))];
      if (hits.length && hitRepos.length === 1) { bug = hits[0].bug; bugRepo = hitRepos[0]; }
      else if (hitRepos.length > 1) throw ambiguousBugError(bugId, hitRepos);
    }
  } catch (e) {
    // keyed/ambiguity verdicts are definitive — never swallow them into the
    // detail brute-force below
    if (e?.code === 'AMBIGUOUS' || e?.code === 'BAD_KEY' || e?.code === 'NOT_FOUND') throw e;
  }
  if (!bug) {
    // last resort: try detail direct if config prefers detail, else try github brute force
    try {
      if (config.defaults?.bugs === 'detail') {
        const { detailBugShow, detailReposList } = await import('./bugs/detail.mjs');
        bug = await detailBugShow(bugId);
        const dr = await detailReposList();
        const mm = dr.find(x => x.id === bug.repoId);
        bugRepo = mm?.fullName || bug.repo || bug.fullName || null;
      }
    } catch {}
    if (!bug && bugId.startsWith('gh-')) {
      // try to find repo by scanning? keep bugRepo null for now
      // caller will need repo; try to brute force via matched if available
      // if still null, we can't determine repo — leave as null
    }
  }
  return { bug, bugRepo, config, matched };
}

export async function pruneClosedBugFromCache(bugId) {
  // Drop a just-closed bug from the cached overview so the queue reflects
  // the close instantly, without waiting for the next slow live rebuild
  // (buildOverview fans out listBugs+listPRs per repo). Queue length is
  // unaffected by the saveOverview shrink guards (they watch repos, not bugs).
  if (!bugId) return false;
  try {
    const { loadOverview, saveOverview } = await import('./state.mjs');
    const ov = loadOverview();
    if (!ov || !Array.isArray(ov.repos)) return false;
    let changed = false;
    for (const r of ov.repos) {
      const bugs = r.pendingBugs || [];
      const next = bugs.filter(b => b && b.id !== bugId);
      if (next.length !== bugs.length) {
        r.pendingBugs = next;
        changed = true;
      }
    }
    if (Array.isArray(ov.queue)) {
      const nextQ = ov.queue.filter(b => b && b.id !== bugId);
      if (nextQ.length !== ov.queue.length) {
        ov.queue = nextQ;
        changed = true;
      }
    }
    if (!changed) return false;
    try { saveOverview(ov, { baseline: ov.baseline }); } catch {}
    return true;
  } catch { return false; }
}

export async function closeBugAndIssues(bugId, closeState = 'resolved', opts = {}) {
  // grom-54: normalize keyed/qualified refs up front so the scan fast path
  // and the --repo source routing see the bare id
  {
    const expanded = expandKeyIdArg(bugId, opts);
    bugId = expanded.bugId;
    opts = { ...opts, repo: expanded.repo };
  }
  // fast path: scan findings are local-only — no need for discovery/overview.
  // The old code called resolveBugAndRepo() (findLocalRepos + buildOverview +
  // gh/detail per-repo) before even checking isScan, so "Mark fixed" waited
  // ~N*listBugs+listPRs. Short-circuit on prefix and do only local file I/O.
  if (String(bugId).startsWith('scan-')) {
    let fastConfig = null;
    try { fastConfig = ensureDefaultConfig(); } catch { fastConfig = { repos: {} }; }
    if (opts.dryRun) {
      const hint = opts.repo || null;
      return { dryRun: true, bugId, closeState, bug: null, bugRepo: hint, issueIds: [], source: 'scan', commands: [`grom scan dismiss ${bugId} --repo ${hint || 'REPO'} --reason ${closeState}`] };
    }
    let repoForScan = opts.repo || null;
    // validate hint — it must actually contain the finding
    if (repoForScan) {
      try {
        const { readFindings } = await import('./scan/store.mjs');
        if (!readFindings(repoForScan).some(f => f.id === bugId)) repoForScan = null;
      } catch { repoForScan = null; }
    }
    if (!repoForScan) {
      try {
        const { readFindings } = await import('./scan/store.mjs');
        for (const r of Object.keys(fastConfig.repos || {})) {
          try { if (readFindings(r).some(f => f.id === bugId)) { repoForScan = r; break; } } catch {}
        }
      } catch {}
    }
    if (!repoForScan) {
      // last resort: scan cache dirs (covers auto-discovered repos not in config)
      try {
        const fs = await import('node:fs');
        const { getXdgCacheHomeExported } = await import('./config.mjs');
        const { readFindings } = await import('./scan/store.mjs');
        const base = (getXdgCacheHomeExported() + '/grom/scan');
        if (fs.existsSync(base)) {
          for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
            if (!ent.isDirectory()) continue;
            const fullName = ent.name.replaceAll('__', '/');
            try { if (readFindings(fullName).some(f => f.id === bugId)) { repoForScan = fullName; break; } } catch {}
          }
        }
      } catch {}
    }
    if (!repoForScan) throw new Error(`cannot determine repo for scan bug ${bugId}`);
    const state = closeState === 'resolved' ? 'fixed' : 'dismissed';
    const { updateFindingStatus } = await import('./scan/store.mjs');
    const res = updateFindingStatus(repoForScan, bugId, state, { closedAt: new Date().toISOString(), closeState });
    try { await pruneClosedBugFromCache(bugId); } catch {}
    return { ok: true, bugId, state: closeState, source: 'scan', scanResult: res, bug: res, bugRepo: repoForScan, issueIds: [] };
  }

  // Fast path: dashboard already knows the repo (bug.repo). The old code ran
  // resolveBugAndRepo() first — findLocalRepos + buildOverview (listBugs +
  // listPRs for every repo) — before closing, so even a single gh/scan close
  // waited on the whole queue rebuild. When a repo hint is present and the
  // source is directly inferable, skip discovery and fetch at most one bug.
  let bug = null;
  let bugRepo = null;
  let config = opts.config || null;
  let usedFastPath = false;
  if (opts.repo && !String(bugId).startsWith('scan-')) {
    try {
      if (!config) config = ensureDefaultConfig();
    } catch { config = { repos: {}, defaults: { bugs: 'github', scm: 'github' } }; }
    let hintedSource = null;
    try { hintedSource = getBugSourceForRepo(opts.repo, config).sourceName; } catch {}
    if (!hintedSource) hintedSource = inferSourceFromBugId(bugId, config?.defaults?.bugs || 'github');
    // GH #117: the id prefix wins over the repo primary — an SCM-imported
    // gh-/gl-/forgejo- issue in a detail-primary repo must route to its own
    // source, not the detail close path.
    const effectiveSource = inferSourceFromBugId(bugId, null) || hintedSource;
    // local-only sources skip discovery entirely — a grom-N close must never
    // touch detail or buildOverview (grom-45: slow Close modal on PR view).
    const hintedIsDirect = effectiveSource === 'github' || effectiveSource === 'gitlab' || effectiveSource === 'forgejo' || effectiveSource === 'grom' || effectiveSource === 'monday';
    if (hintedIsDirect) {
      bugRepo = opts.repo;
      // best-effort single fetch for reporting/linking — never blocks the close
      try {
        const provider = getBugSource(effectiveSource, { config, repo: opts.repo });
        if (typeof provider.getBug === 'function') bug = await provider.getBug(opts.repo, bugId).catch(() => null);
      } catch {}
      usedFastPath = true;
    } else if (effectiveSource === 'detail' || String(bugId).startsWith('bug_')) {
      // detail: one provider getBug gives linkedIssues without the full overview scan
      try {
        const { provider } = getBugSourceForRepo(opts.repo, config);
        if (typeof provider.getBug === 'function') {
          const db = await provider.getBug(bugId).catch(() => null);
          if (db) {
            bug = db;
            bugRepo = opts.repo;
            usedFastPath = true;
          }
        }
      } catch {}
    }
  }
  if (!usedFastPath) {
    const resolved = await resolveBugAndRepo(bugId, opts.config);
    bug = resolved.bug;
    bugRepo = resolved.bugRepo;
    config = resolved.config;
  }
  // repo hint (dashboard /api/close passes { repo }) — used when discovery can't map the bug to a repo
  const repoHint = bugRepo || opts.repo || null;

  // determine source — the id prefix wins over the repo primary (GH #117:
  // a gh-/gl-/forgejo- issue in a detail-primary repo closes via github/gitlab/forgejo)
  let sourceName = 'detail';
  const prefixSource = inferSourceFromBugId(bugId, null);
  if (prefixSource) {
    sourceName = prefixSource;
  } else if (bugRepo) {
    try { sourceName = getBugSourceForRepo(bugRepo, config).sourceName; } catch { sourceName = inferSourceFromBugId(bugId, 'detail'); }
  } else {
    sourceName = inferSourceFromBugId(bugId, (config?.defaults?.bugs || 'github'));
  }

  // scan bugs are local-only — close means dismiss/fixed in scan store
  const isScan = String(bugId).startsWith('scan-') || bug?.source === 'scan' || sourceName === 'scan';
  if (isScan) {
    if (opts.dryRun) {
      return { dryRun: true, bugId, closeState, bug, bugRepo, issueIds: [], source: 'scan', commands: [`grom scan dismiss ${bugId} --repo ${bugRepo||'REPO'} --reason ${closeState}`] };
    }
    // resolve repo if not found
    let repoForScan = bugRepo;
    if (!repoForScan) {
      // try to find repo by scanning scan stores
      try {
        const cfg = config || (await import('./config.mjs').then(m=>m.loadConfig()));
        for (const r of Object.keys(cfg.repos||{})) {
          try {
            const { readFindings } = await import('./scan/store.mjs');
            if (readFindings(r).some(f=> f.id===bugId)) { repoForScan = r; break; }
          } catch {}
        }
      } catch {}
    }
    if (!repoForScan) throw new Error(`cannot determine repo for scan bug ${bugId}`);
    const state = closeState === 'resolved' ? 'fixed' : 'dismissed';
    const { updateFindingStatus } = await import('./scan/store.mjs');
    const res = updateFindingStatus(repoForScan, bugId, state, { closedAt: new Date().toISOString(), closeState });
    try { await pruneClosedBugFromCache(bugId); } catch {}
    return { ok: true, bugId, state: closeState, source: 'scan', scanResult: res, bug, bugRepo: repoForScan, issueIds: [] };
  }

  if (opts.dryRun) {
    const issueIds = bug?.linkedIssues?.map(li => li.issueId?.replace(/^#/, '')).filter(Boolean) || [];
    const commentCmds = opts.comment ? [`# comment posted before close: ${String(opts.comment).slice(0, 80)}`] : [];
    const branchNameDry = opts.deleteBranch && (typeof opts.deleteBranch === 'string' ? opts.deleteBranch : opts.branch);
    const branchCmd = branchNameDry
      ? [await branchDeleteDryCmd(repoHint || 'REPO', branchNameDry, config)]
      : [];
    if (sourceName === 'github') {
      const num = String(bugId).replace(/^gh-/, '');
      const repoForCmd = repoHint || 'REPO';
      return {
        dryRun: true,
        bugId,
        closeState,
        bug,
        bugRepo,
        issueIds: [num],
        source: 'github',
        commands: [...commentCmds, `gh issue close ${num} --repo ${repoForCmd}`, ...branchCmd]
      };
    }
    if (sourceName === 'forgejo') {
      const num = String(bugId).replace(/^forgejo-/, '');
      const repoForCmd = repoHint || 'REPO';
      return {
        dryRun: true,
        bugId,
        closeState,
        bug,
        bugRepo,
        issueIds: [],
        source: 'forgejo',
        commands: [...commentCmds, `PATCH /api/v1/repos/${repoForCmd}/issues/${num} {"state":"closed"}`, ...branchCmd]
      };
    }
    if (sourceName === 'gitlab') {
      const num = String(bugId).replace(/^gl-/, '');
      const repoForCmd = repoHint || 'REPO';
      const cmds = opts.comment ? [`glab issue note ${num} --repo ${repoForCmd} --message ${JSON.stringify(String(opts.comment))}`] : [];
      return {
        dryRun: true,
        bugId,
        closeState,
        bug,
        bugRepo,
        issueIds: [num],
        source: 'gitlab',
        commands: [...cmds, `glab issue close ${num} --repo ${repoForCmd}`, ...branchCmd]
      };
    }
    if (sourceName === 'grom') {
      const repoForCmd = repoHint || 'REPO';
      return {
        dryRun: true,
        bugId,
        closeState,
        bug,
        bugRepo: repoForCmd,
        issueIds: [],
        source: 'grom',
        commands: [...commentCmds, `grom bug close ${bugId} --repo ${repoForCmd} --where grom --state ${closeState}`, ...branchCmd]
      };
    }
    if (sourceName === 'monday') {
      return {
        dryRun: true,
        bugId,
        closeState,
        bug,
        bugRepo,
        issueIds: [],
        source: 'monday',
        commands: [...commentCmds, `monday item ${String(bugId).replace(/^monday-/, '')}: set status ${closeState}`, ...branchCmd]
      };
    }
    return {
      dryRun: true,
      bugId,
      closeState,
      bug,
      bugRepo,
      issueIds,
      source: 'detail',
      commands: [
        ...commentCmds,
        `detail bugs close ${bugId} --state ${closeState}`,
        ...issueIds.map(iid => `gh issue close ${iid} --repo ${bugRepo || 'REPO'}`),
        ...branchCmd
      ]
    };
  }

  const branchName = typeof opts.deleteBranch === 'string' ? opts.deleteBranch : (opts.branch || null);
  const wantDeleteBranch = !!(opts.deleteBranch && branchName);

  if (sourceName === 'github') {
    // github direct close — comment posted before close so the timeline reads reason-then-close
    const repo = repoHint;
    if (!repo) throw new Error(`cannot determine repo for github bug ${bugId} — set repos.${bugId} or ensure local checkout`);
    if (opts.comment && !bug?.state?.match?.(/closed/i)) {
      try { await postCommentFor('github', { repo, bugId, comment: opts.comment, config }); }
      catch (e) { throw new Error(`comment before close failed: ${e.message || e}`); }
    }
    const { githubProvider } = await import('./bugs/github.mjs');
    let githubResult;
    try {
      githubResult = await githubProvider.closeBug(repo, bugId);
    } catch (e) {
      const msg = e.message || String(e);
      if (/already closed/i.test(msg)) githubResult = { alreadyClosed: true, message: msg };
      else throw e;
    }
    let warning = null;
    let worktree = null;
    if (wantDeleteBranch && !githubResult?.alreadyClosed) {
      try {
        const r = await deleteBranchAfterClose(repo, branchName, { config });
        if (r?.warning) warning = r.warning;
        worktree = await cleanupWorktreeBestEffort(repo, bugId, branchName);
      } catch (e) { throw e; }
    }
    try { await pruneClosedBugFromCache(bugId); } catch {}
    return { ok: true, bugId, state: closeState, source: 'github', githubResult, bug, bugRepo: repo, issueIds: [], ...(warning ? { warning } : {}), ...(worktree?.removed ? { worktree } : {}) };
  }

  if (sourceName === 'forgejo') {
    // forgejo direct close — comment posted before close
    const repo = repoHint;
    if (!repo) throw new Error(`cannot determine repo for forgejo bug ${bugId} — set repos.${bugId} or ensure local checkout`);
    if (opts.comment) {
      try { await postCommentFor('forgejo', { repo, bugId, comment: opts.comment, config }); }
      catch (e) { throw new Error(`comment before close failed: ${e.message || e}`); }
    }
    const { forgejoProvider } = await import('./bugs/forgejo.mjs');
    let forgejoResult;
    try {
      forgejoResult = await forgejoProvider.closeBug(repo, bugId);
    } catch (e) {
      const msg = e.message || String(e);
      if (/already closed/i.test(msg)) forgejoResult = { alreadyClosed: true, message: msg };
      else throw e;
    }
    let warning = null;
    let worktree = null;
    if (wantDeleteBranch && !forgejoResult?.alreadyClosed) {
      try {
        const r = await deleteBranchAfterClose(repo, branchName, { config });
        if (r?.warning) warning = r.warning;
        worktree = await cleanupWorktreeBestEffort(repo, bugId, branchName);
      } catch (e) { throw e; }
    }
    try { await pruneClosedBugFromCache(bugId); } catch {}
    return { ok: true, bugId, state: closeState, source: 'forgejo', forgejoResult, bug, bugRepo: repo, issueIds: [], ...(warning ? { warning } : {}), ...(worktree?.removed ? { worktree } : {}) };
  }

  if (sourceName === 'gitlab') {
    // gitlab direct close — comment posted before close
    const repo = repoHint;
    if (!repo) throw new Error(`cannot determine repo for gitlab bug ${bugId} — set repos.${bugId} or ensure local checkout`);
    if (opts.comment) {
      try { await postCommentFor('gitlab', { repo, bugId, comment: opts.comment, config }); }
      catch (e) { throw new Error(`comment before close failed: ${e.message || e}`); }
    }
    const { gitlabProvider } = await import('./bugs/gitlab.mjs');
    let gitlabResult;
    try {
      gitlabResult = await gitlabProvider.closeBug(repo, bugId, { state: closeState });
    } catch (e) {
      const msg = e.message || String(e);
      if (/already closed/i.test(msg)) gitlabResult = { alreadyClosed: true, message: msg };
      else throw e;
    }
    let warning = null;
    let worktree = null;
    if (wantDeleteBranch && !gitlabResult?.alreadyClosed) {
      try {
        const r = await deleteBranchAfterClose(repo, branchName, { config });
        if (r?.warning) warning = r.warning;
        worktree = await cleanupWorktreeBestEffort(repo, bugId, branchName);
      } catch (e) { throw e; }
    }
    try { await pruneClosedBugFromCache(bugId); } catch {}
    return { ok: true, bugId, state: closeState, source: 'gitlab', gitlabResult, bug, bugRepo: repo, issueIds: [], ...(warning ? { warning } : {}), ...(worktree?.removed ? { worktree } : {}) };
  }

  if (sourceName === 'grom') {
    const repo = repoHint;
    if (!repo) throw new Error(`cannot determine repo for grom bug ${bugId} — pass --repo <owner/repo>`);
    if (opts.comment) {
      try { await postCommentFor('grom', { repo, bugId, comment: opts.comment, config }); }
      catch (e) { throw new Error(`comment before close failed: ${e.message || e}`); }
    }
    const { gromProvider } = await import('./bugs/grom.mjs');
    let gromResult;
    try {
      gromResult = await gromProvider.closeBug(repo, bugId, { state: closeState, config });
    } catch (e) {
      const msg = e.message || String(e);
      if (/already closed/i.test(msg)) gromResult = { alreadyClosed: true, message: msg };
      else throw e;
    }
    let warning = null;
    let worktree = null;
    if (wantDeleteBranch && !gromResult?.alreadyClosed) {
      try {
        const r = await deleteBranchAfterClose(repo, branchName, { config });
        if (r?.warning) warning = r.warning;
        worktree = await cleanupWorktreeBestEffort(repo, bugId, branchName);
      } catch (e) { throw e; }
    }
    try { await pruneClosedBugFromCache(bugId); } catch {}
    return { ok: true, bugId, state: closeState, source: 'grom', gromResult, bug, bugRepo: repo, issueIds: [], ...(warning ? { warning } : {}), ...(worktree?.removed ? { worktree } : {}) };
  }

  if (sourceName === 'monday') {
    const repo = repoHint;
    if (!repo) throw new Error(`cannot determine repo for monday bug ${bugId} — pass --repo <owner/repo>`);
    if (opts.comment) {
      try { await postCommentFor('monday', { repo, bugId, comment: opts.comment, config }); }
      catch (e) { throw new Error(`comment before close failed: ${e.message || e}`); }
    }
    const { mondayProvider } = await import('./bugs/monday.mjs');
    let mondayResult;
    try {
      mondayResult = await mondayProvider.closeBug(repo, bugId, { state: closeState, config });
    } catch (e) {
      const msg = e.message || String(e);
      if (/already closed/i.test(msg)) mondayResult = { alreadyClosed: true, message: msg };
      else throw e;
    }
    let warning = null;
    let worktree = null;
    if (wantDeleteBranch && !mondayResult?.alreadyClosed) {
      try {
        const r = await deleteBranchAfterClose(repo, branchName, { config });
        if (r?.warning) warning = r.warning;
        worktree = await cleanupWorktreeBestEffort(repo, bugId, branchName);
      } catch (e) { throw e; }
    }
    try { await pruneClosedBugFromCache(bugId); } catch {}
    return { ok: true, bugId, state: closeState, source: 'monday', mondayResult, bug, bugRepo: repo, issueIds: [], ...(warning ? { warning } : {}), ...(worktree?.removed ? { worktree } : {}) };
  }

  // detail path: close detail bug + linked github issues — comment posted before close
  if (opts.comment) {
    try { await postCommentFor('detail', { repo: bugRepo, bugId, comment: opts.comment, config }); }
    catch (e) { throw new Error(`comment before close failed: ${e.message || e}`); }
  }
  const { detailProvider } = await import('./bugs/detail.mjs');
  let detailResult;
  try {
    detailResult = await detailProvider.closeBug(bugId, closeState);
  } catch (e) {
    const msg = e.stderr?.toString() || e.message || '';
    if (/already closed|already resolved/i.test(msg)) detailResult = { alreadyClosed: true, message: msg };
    else throw e;
  }
  const { ghIssueClose } = await import('./scm/github.mjs');
  const { githubIssueComment } = await import('./bugs/github.mjs');
  const issueIds = bug?.linkedIssues?.map(li => li.issueId?.replace(/^#/, '')).filter(Boolean) || [];
  const githubResults = [];
  for (const iid of issueIds) {
    if (!bugRepo) { githubResults.push({ iid, ok: false, error: 'repo unknown' }); continue; }
    try {
      // same reason lands on the linked issue before it closes
      if (opts.comment && !detailResult?.alreadyClosed) {
        try { await githubIssueComment(bugRepo, iid, String(opts.comment)); } catch {}
      }
      const r = await ghIssueClose(bugRepo, iid);
      githubResults.push({ iid, ok: true, alreadyClosed: !!r.alreadyClosed });
    } catch (e) {
      githubResults.push({ iid, ok: false, error: e.message });
    }
  }
  let warning = null;
  let worktree = null;
  if (wantDeleteBranch && !detailResult?.alreadyClosed) {
    try {
      const r = await deleteBranchAfterClose(bugRepo, branchName, { config });
      if (r?.warning) warning = r.warning;
      worktree = await cleanupWorktreeBestEffort(bugRepo, bugId, branchName);
    } catch (e) { throw e; }
  }
  try { await pruneClosedBugFromCache(bugId); } catch {}
  return { ok: true, bugId, state: closeState, source: 'detail', detailResult, githubResults, bug, bugRepo, issueIds, ...(warning ? { warning } : {}), ...(worktree?.removed ? { worktree } : {}) };
}

export async function reopenBugAndIssues(bugId, opts = {}) {
  // grom-54: normalize keyed/qualified refs up front (see close path)
  {
    const expanded = expandKeyIdArg(bugId, opts);
    bugId = expanded.bugId;
    opts = { ...opts, repo: expanded.repo };
  }
  const comment = String(opts.comment || '').trim() || null;
  // scan fast path — local-only, no discovery
  if (String(bugId).startsWith('scan-')) {
    let fastConfig = null;
    try { fastConfig = ensureDefaultConfig(); } catch { fastConfig = { repos: {} }; }
    let repoForScan = opts.repo || null;
    if (repoForScan) {
      try {
        const { readFindings } = await import('./scan/store.mjs');
        if (!readFindings(repoForScan).some(f => f.id === bugId)) repoForScan = null;
      } catch { repoForScan = null; }
    }
    if (!repoForScan) {
      try {
        const { readFindings } = await import('./scan/store.mjs');
        for (const r of Object.keys(fastConfig.repos || {})) {
          try { if (readFindings(r).some(f => f.id === bugId)) { repoForScan = r; break; } } catch {}
        }
      } catch {}
    }
    if (!repoForScan) {
      try {
        const fs = await import('node:fs');
        const { getXdgCacheHomeExported } = await import('./config.mjs');
        const { readFindings } = await import('./scan/store.mjs');
        const base = (getXdgCacheHomeExported() + '/grom/scan');
        if (fs.existsSync(base)) {
          for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
            if (!ent.isDirectory()) continue;
            const fullName = ent.name.replaceAll('__', '/');
            try { if (readFindings(fullName).some(f => f.id === bugId)) { repoForScan = fullName; break; } } catch {}
          }
        }
      } catch {}
    }
    if (!repoForScan) throw new Error(`cannot determine repo for scan bug ${bugId}`);
    if (opts.dryRun) {
      return { dryRun: true, bugId, bugRepo: repoForScan, source: 'scan', commands: [`grom scan reopen ${bugId} --repo ${repoForScan}`] };
    }
    const { updateFindingStatus } = await import('./scan/store.mjs');
    // reopen returns the finding to the active queue state. Scan has no
    // 'open' status — the queue only lists staged/promoted — so reopen must
    // write 'staged' (writing 'open' orphaned the finding: invisible in the
    // queue and unresolvable by direct URL).
    const res = updateFindingStatus(repoForScan, bugId, 'staged');
    return { ok: true, bugId, source: 'scan', scanResult: res, bugRepo: repoForScan };
  }

  // resolve bug + repo (fast path on hint, full scan otherwise)
  let bug = null;
  let bugRepo = null;
  let config = opts.config || null;
  if (opts.repo) {
    try {
      if (!config) config = ensureDefaultConfig();
    } catch { config = { repos: {}, defaults: { bugs: 'github', scm: 'github' } }; }
    let hintedSource = null;
    try { hintedSource = getBugSourceForRepo(opts.repo, config).sourceName; } catch {}
    if (!hintedSource) hintedSource = inferSourceFromBugId(bugId, config?.defaults?.bugs || 'github');
    // GH #117: id prefix wins over the repo primary (see close path)
    const effectiveSource = inferSourceFromBugId(bugId, null) || hintedSource;
    bugRepo = opts.repo;
    try {
      if (effectiveSource === 'detail') {
        const { provider } = getBugSourceForRepo(opts.repo, config);
        if (typeof provider.getBug === 'function') {
          bug = await provider.getBug(bugId).catch(() => null);
        }
      } else {
        const provider = getBugSource(effectiveSource, { config, repo: opts.repo });
        if (typeof provider.getBug === 'function') {
          bug = await provider.getBug(opts.repo, bugId).catch(() => null);
        }
      }
    } catch {}
  }
  if (!bug && !bugRepo) {
    const resolved = await resolveBugAndRepo(bugId, opts.config);
    bug = resolved.bug;
    bugRepo = resolved.bugRepo;
    config = resolved.config;
  }
  const repoHint = bugRepo || opts.repo || null;

  let sourceName = 'detail';
  const reopenPrefix = inferSourceFromBugId(bugId, null);
  if (reopenPrefix) {
    sourceName = reopenPrefix;
  } else if (bugRepo) {
    try { sourceName = getBugSourceForRepo(bugRepo, config).sourceName; } catch { sourceName = inferSourceFromBugId(bugId, 'detail'); }
  } else {
    sourceName = inferSourceFromBugId(bugId, (config?.defaults?.bugs || 'github'));
  }

  if (opts.dryRun) {
    return { dryRun: true, bugId, bugRepo: repoHint, source: sourceName, commands: [`reopen ${bugId} in ${repoHint || 'REPO'}`] };
  }

  if (sourceName === 'github') {
    const repo = repoHint;
    if (!repo) throw new Error(`cannot determine repo for github bug ${bugId}`);
    if (comment) {
      try { await postCommentFor('github', { repo, bugId, comment, config }); }
      catch (e) { throw new Error(`comment before reopen failed: ${e.message || e}`); }
    }
    const { githubProvider } = await import('./bugs/github.mjs');
    const r = await githubProvider.reopenBug(repo, bugId);
    return { ok: true, bugId, source: 'github', bugRepo: repo, alreadyOpen: !!r.alreadyOpen, githubResult: r, bug };
  }

  if (sourceName === 'forgejo') {
    const repo = repoHint;
    if (!repo) throw new Error(`cannot determine repo for forgejo bug ${bugId}`);
    if (comment) {
      try { await postCommentFor('forgejo', { repo, bugId, comment, config }); }
      catch (e) { throw new Error(`comment before reopen failed: ${e.message || e}`); }
    }
    const { forgejoProvider } = await import('./bugs/forgejo.mjs');
    const r = await forgejoProvider.reopenBug(repo, bugId);
    return { ok: true, bugId, source: 'forgejo', bugRepo: repo, forgejoResult: r, bug };
  }

  if (sourceName === 'gitlab') {
    const repo = repoHint;
    if (!repo) throw new Error(`cannot determine repo for gitlab bug ${bugId}`);
    if (comment) {
      try { await postCommentFor('gitlab', { repo, bugId, comment, config }); }
      catch (e) { throw new Error(`comment before reopen failed: ${e.message || e}`); }
    }
    const { gitlabProvider } = await import('./bugs/gitlab.mjs');
    const r = await gitlabProvider.reopenBug(repo, bugId);
    return { ok: true, bugId, source: 'gitlab', bugRepo: repo, alreadyOpen: !!r.alreadyOpen, gitlabResult: r, bug };
  }

  if (sourceName === 'grom') {
    const repo = repoHint;
    if (!repo) throw new Error(`cannot determine repo for grom bug ${bugId}`);
    if (comment) {
      try { await postCommentFor('grom', { repo, bugId, comment, config }); }
      catch (e) { throw new Error(`comment before reopen failed: ${e.message || e}`); }
    }
    const { gromProvider } = await import('./bugs/grom.mjs');
    const r = await gromProvider.reopenBug(repo, bugId, { config });
    return { ok: true, bugId, source: 'grom', bugRepo: repo, gromResult: r, bug };
  }

  if (sourceName === 'monday') {
    const repo = repoHint;
    if (!repo) throw new Error(`cannot determine repo for monday bug ${bugId}`);
    if (comment) {
      try { await postCommentFor('monday', { repo, bugId, comment, config }); }
      catch (e) { throw new Error(`comment before reopen failed: ${e.message || e}`); }
    }
    const { mondayProvider } = await import('./bugs/monday.mjs');
    const r = await mondayProvider.reopenBug(repo, bugId, { config });
    return { ok: true, bugId, source: 'monday', bugRepo: repo, alreadyOpen: !!r.alreadyOpen, mondayResult: r, bug };
  }

  // detail path
  if (comment) {
    try { await postCommentFor('detail', { repo: bugRepo, bugId, comment, config }); }
    catch (e) { throw new Error(`comment before reopen failed: ${e.message || e}`); }
  }
  const { detailProvider } = await import('./bugs/detail.mjs');
  let detailResult;
  try {
    detailResult = await detailProvider.reopenBug(bugId);
  } catch (e) {
    if (e.code === 'UNSUPPORTED') throw e;
    const msg = (e.stderr?.toString() || e.message || '').toString();
    const { isUnknownCommandError } = await import('./bugs/detail.mjs');
    if (isUnknownCommandError(msg)) {
      const err = new Error(`detail CLI too old — update detail (${msg.slice(0, 160)})`);
      err.code = 'UNSUPPORTED';
      throw err;
    }
    if (/already open|not closed/i.test(msg)) return { ok: true, bugId, source: 'detail', bugRepo, alreadyOpen: true, bug };
    throw e;
  }
  if (detailResult?.alreadyOpen) return { ok: true, bugId, source: 'detail', bugRepo, alreadyOpen: true, detailResult, bug };
  // linked github issues reopen alongside the detail bug (best-effort each)
  const { ghIssueReopen } = await import('./scm/github.mjs');
  const issueIds = bug?.linkedIssues?.map(li => li.issueId?.replace(/^#/, '')).filter(Boolean) || [];
  const githubResults = [];
  for (const iid of issueIds) {
    if (!bugRepo) { githubResults.push({ iid, ok: false, error: 'repo unknown' }); continue; }
    try {
      const r = await ghIssueReopen(bugRepo, iid);
      githubResults.push({ iid, ok: true, alreadyOpen: !!r.alreadyOpen });
    } catch (e) {
      githubResults.push({ iid, ok: false, error: e.message });
    }
  }
  return { ok: true, bugId, source: 'detail', bugRepo, detailResult, githubResults, issueIds, bug };
}

// Source-aware reporting for closeBugAndIssues results. The helper returns a
// different shape per source (detail: detailResult + githubResults, github:
// githubResult, forgejo: forgejoResult, scan: scanResult), so callers must
// branch on result.source instead of assuming the detail shape. Returns
// console lines split by stream.
export function formatCloseResult(result, closeState = 'resolved') {
  const out = [];
  const err = [];
  const bugId = result.bugId;
  if (result.source === 'forgejo') {
    if (result.forgejoResult?.alreadyClosed) out.push(`Forgejo: ${bugId} already ${closeState}`);
    else out.push(`Forgejo: closed ${bugId} → ${closeState}`);
    if (result.warning) out.push(`warning: ${result.warning}`);
  } else if (result.source === 'github') {
    if (result.githubResult?.alreadyClosed) out.push(`GitHub: ${bugId} already closed`);
    else out.push(`GitHub: closed ${bugId} in ${result.bugRepo}`);
    if (result.warning) out.push(`warning: ${result.warning}`);
  } else if (result.source === 'gitlab') {
    if (result.gitlabResult?.alreadyClosed) out.push(`GitLab: ${bugId} already ${closeState}`);
    else out.push(`GitLab: closed ${bugId} in ${result.bugRepo} → ${closeState}`);
    if (result.warning) out.push(`warning: ${result.warning}`);
  } else if (result.source === 'scan') {
    out.push(`Scan: ${bugId} → ${result.scanResult?.status || closeState}`);
  } else if (result.source === 'grom') {
    if (result.gromResult?.alreadyClosed) out.push(`Grom: ${bugId} already ${closeState}`);
    else out.push(`Grom: closed ${bugId} in ${result.bugRepo} → ${closeState}`);
    if (result.warning) out.push(`warning: ${result.warning}`);
  } else if (result.source === 'monday') {
    if (result.mondayResult?.alreadyClosed) out.push(`Monday: ${bugId} already ${closeState}`);
    else out.push(`Monday: closed ${bugId} in ${result.bugRepo} → ${closeState}`);
    if (result.warning) out.push(`warning: ${result.warning}`);
  } else {
    if (result.detailResult?.alreadyClosed) out.push(`Detail: ${bugId} already ${closeState}`);
    else out.push(`Detail: closed ${bugId} → ${closeState}`);
    for (const gr of result.githubResults || []) {
      if (gr.ok && gr.alreadyClosed) out.push(`GitHub: #${gr.iid} already closed`);
      else if (gr.ok) out.push(`GitHub: closed #${gr.iid} in ${result.bugRepo}`);
      else err.push(`GitHub close #${gr.iid} failed: ${gr.error}`);
    }
    if (result.warning) out.push(`warning: ${result.warning}`);
  }
  return { out, err };
}
