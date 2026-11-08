import { buildOverview } from './overview.mjs';
import { findLocalRepos, matchRepos, getTrackedRepos } from './discover.mjs';
import { ensureDefaultConfig } from './config.mjs';
import { getBugSourceForRepo } from './bugs/base.mjs';

async function resolveBugAndRepo(bugId, configOverride) {
  let bug = null, bugRepo = null;
  let config = configOverride || null;
  if (!config) {
    try { config = ensureDefaultConfig(); } catch { config = { scanRoots: [], repos: {}, defaults: { bugs: 'github', scm: 'github' } }; }
  }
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
    try {
      const live = await buildOverview(matched, config, { skipDeployProbe: true, baseline: { detailMode: config?.defaults?.bugs === 'detail' }, detailRepos: detailReposForBaseline });
      for (const r of live.repos) {
        const found = (r.pendingBugs || []).find(b => b.id === bugId);
        if (found) { bug = found; bugRepo = r.repo; break; }
      }
    } catch {}
    if (!bug) {
      // try per-repo provider fetch
      for (const m of matched) {
        const { provider } = getBugSourceForRepo(m.fullName, config);
        try {
          const b = await provider.getBug(m.fullName, bugId);
          if (b) { bug = b; bugRepo = m.fullName; break; }
        } catch {}
      }
    }
  } catch {}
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

function inferSourceFromBugId(bugId, fallback) {
  if (String(bugId).startsWith('gh-')) return 'github';
  if (String(bugId).startsWith('forgejo-')) return 'forgejo';
  return fallback;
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
  // fast path: scan findings are local-only — no need for discovery/overview.
  // The old code called resolveBugAndRepo() (findLocalRepos + buildOverview +
  // gh/detail per-repo) before even checking isScan, so "Mark fixed" waited
  // ~N*listBugs+listPRs. Short-circuit on prefix and do only local file I/O.
  if (String(bugId).startsWith('scan-')) {
    let fastConfig = null;
    try { fastConfig = ensureDefaultConfig(); } catch { fastConfig = { repos: {} }; }
    if (opts.dryRun) {
      const hint = opts.repo || null;
      return { dryRun: true, bugId, closeState, bug: null, bugRepo: hint, issueIds: [], source: 'scan', commands: [`devflow scan dismiss ${bugId} --repo ${hint || 'REPO'} --reason ${closeState}`] };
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
        const base = (getXdgCacheHomeExported() + '/devflow/scan');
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
    const hintedIsDirect = hintedSource === 'github' || hintedSource === 'forgejo'
      || String(bugId).startsWith('gh-') || String(bugId).startsWith('forgejo-');
    if (hintedIsDirect) {
      bugRepo = opts.repo;
      // best-effort single fetch for reporting/linking — never blocks the close
      try {
        const { provider } = getBugSourceForRepo(opts.repo, config);
        if (typeof provider.getBug === 'function') bug = await provider.getBug(opts.repo, bugId).catch(() => null);
      } catch {}
      usedFastPath = true;
    } else if (hintedSource === 'detail' || String(bugId).startsWith('bug_')) {
      // detail: one detailBugShow gives linkedIssues without the full overview scan
      try {
        const { detailBugShow } = await import('./bugs/detail.mjs');
        const db = await detailBugShow(bugId).catch(() => null);
        if (db) {
          bug = db;
          bugRepo = opts.repo;
          usedFastPath = true;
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

  // determine source
  let sourceName = 'detail';
  if (bugRepo) {
    try { sourceName = getBugSourceForRepo(bugRepo, config).sourceName; } catch { sourceName = inferSourceFromBugId(bugId, 'detail'); }
  } else {
    sourceName = inferSourceFromBugId(bugId, (config?.defaults?.bugs || 'github'));
  }

  // scan bugs are local-only — close means dismiss/fixed in scan store
  const isScan = String(bugId).startsWith('scan-') || bug?.source === 'scan' || sourceName === 'scan';
  if (isScan) {
    if (opts.dryRun) {
      return { dryRun: true, bugId, closeState, bug, bugRepo, issueIds: [], source: 'scan', commands: [`devflow scan dismiss ${bugId} --repo ${bugRepo||'REPO'} --reason ${closeState}`] };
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
        commands: [`gh issue close ${num} --repo ${repoForCmd}`]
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
        commands: [`PATCH /api/v1/repos/${repoForCmd}/issues/${num} {"state":"closed"}`]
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
        `detail bugs close ${bugId} --state ${closeState}`,
        ...issueIds.map(iid => `gh issue close ${iid} --repo ${bugRepo || 'REPO'}`)
      ]
    };
  }

  if (sourceName === 'github') {
    // github direct close
    const repo = repoHint;
    if (!repo) throw new Error(`cannot determine repo for github bug ${bugId} — set repos.${bugId} or ensure local checkout`);
    const { githubProvider } = await import('./bugs/github.mjs');
    let githubResult;
    try {
      githubResult = await githubProvider.closeBug(repo, bugId);
    } catch (e) {
      const msg = e.message || String(e);
      if (/already closed/i.test(msg)) githubResult = { alreadyClosed: true, message: msg };
      else throw e;
    }
    try { await pruneClosedBugFromCache(bugId); } catch {}
    return { ok: true, bugId, state: closeState, source: 'github', githubResult, bug, bugRepo: repo, issueIds: [] };
  }

  if (sourceName === 'forgejo') {
    // forgejo direct close
    const repo = repoHint;
    if (!repo) throw new Error(`cannot determine repo for forgejo bug ${bugId} — set repos.${bugId} or ensure local checkout`);
    const { forgejoProvider } = await import('./bugs/forgejo.mjs');
    let forgejoResult;
    try {
      forgejoResult = await forgejoProvider.closeBug(repo, bugId);
    } catch (e) {
      const msg = e.message || String(e);
      if (/already closed/i.test(msg)) forgejoResult = { alreadyClosed: true, message: msg };
      else throw e;
    }
    try { await pruneClosedBugFromCache(bugId); } catch {}
    return { ok: true, bugId, state: closeState, source: 'forgejo', forgejoResult, bug, bugRepo: repo, issueIds: [] };
  }

  // detail path: close detail bug + linked github issues
  const issueIds = bug?.linkedIssues?.map(li => li.issueId?.replace(/^#/, '')).filter(Boolean) || [];
  let detailResult;
  try {
    const { detailBugsClose } = await import('./bugs/detail.mjs');
    detailResult = await detailBugsClose(bugId, closeState);
  } catch (e) {
    const msg = e.stderr?.toString() || e.message || '';
    if (/already closed|already resolved/i.test(msg)) detailResult = { alreadyClosed: true, message: msg };
    else throw e;
  }
  const { ghIssueClose } = await import('./scm/github.mjs');
  const githubResults = [];
  for (const iid of issueIds) {
    if (!bugRepo) { githubResults.push({ iid, ok: false, error: 'repo unknown' }); continue; }
    try {
      const r = await ghIssueClose(bugRepo, iid);
      githubResults.push({ iid, ok: true, alreadyClosed: !!r.alreadyClosed });
    } catch (e) {
      githubResults.push({ iid, ok: false, error: e.message });
    }
  }
  try { await pruneClosedBugFromCache(bugId); } catch {}
  return { ok: true, bugId, state: closeState, source: 'detail', detailResult, githubResults, bug, bugRepo, issueIds };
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
  } else if (result.source === 'github') {
    if (result.githubResult?.alreadyClosed) out.push(`GitHub: ${bugId} already closed`);
    else out.push(`GitHub: closed ${bugId} in ${result.bugRepo}`);
  } else if (result.source === 'scan') {
    out.push(`Scan: ${bugId} → ${result.scanResult?.status || closeState}`);
  } else {
    if (result.detailResult?.alreadyClosed) out.push(`Detail: ${bugId} already ${closeState}`);
    else out.push(`Detail: closed ${bugId} → ${closeState}`);
    for (const gr of result.githubResults || []) {
      if (gr.ok && gr.alreadyClosed) out.push(`GitHub: #${gr.iid} already closed`);
      else if (gr.ok) out.push(`GitHub: closed #${gr.iid} in ${result.bugRepo}`);
      else err.push(`GitHub close #${gr.iid} failed: ${gr.error}`);
    }
  }
  return { out, err };
}
