import { detailBugsClose, detailBugShow, detailReposList } from './detail.mjs';
import { ghIssueClose } from './github.mjs';
import { buildOverview } from './overview.mjs';
import { findLocalRepos, matchRepos } from './discover.mjs';
import { ensureDefaultConfig } from './config.mjs';

export async function closeBugAndIssues(bugId, closeState = 'resolved', opts = {}) {
  if (opts.dryRun) {
    // need to resolve bug to know issueIds for dryRun message
    // try to find bug quickly without full overview if possible
    let bug = null, bugRepo = null;
    try {
      const config = ensureDefaultConfig();
      const detailRepos = await detailReposList();
      const localFindings = await findLocalRepos(config.scanRoots);
      const { matched } = matchRepos(detailRepos, localFindings, config);
      try {
        const live = await buildOverview(matched, config, { skipDeployProbe: true });
        for (const r of live.repos) {
          const found = (r.pendingBugs || []).find(b => b.id === bugId);
          if (found) { bug = found; bugRepo = r.repo; break; }
        }
      } catch {}
    } catch {}
    if (!bug) {
      try {
        bug = await detailBugShow(bugId);
        try {
          const dr = await detailReposList();
          const m = dr.find(x => x.id === bug.repoId);
          if (m) bugRepo = m.fullName;
          else bugRepo = bug.repo || null;
        } catch {}
      } catch {}
    }
    const issueIds = bug?.linkedIssues?.map(li => li.issueId?.replace(/^#/, '')).filter(Boolean) || [];
    return {
      dryRun: true,
      bugId,
      closeState,
      bug,
      bugRepo,
      issueIds,
      commands: [
        `detail bugs close ${bugId} --state ${closeState}`,
        ...issueIds.map(iid => `gh issue close ${iid} --repo ${bugRepo || 'REPO'}`)
      ]
    };
  }

  // live path: find bug and linked issues
  let bug = null, bugRepo = null;
  try {
    const config = ensureDefaultConfig();
    const detailRepos = await detailReposList();
    const localFindings = await findLocalRepos(config.scanRoots);
    const { matched } = matchRepos(detailRepos, localFindings, config);
    try {
      const live = await buildOverview(matched, config, { skipDeployProbe: true });
      for (const r of live.repos) {
        const found = (r.pendingBugs || []).find(b => b.id === bugId);
        if (found) { bug = found; bugRepo = r.repo; break; }
      }
    } catch {}
  } catch {}
  if (!bug) {
    try {
      bug = await detailBugShow(bugId);
      const detailRepos = await detailReposList();
      const match = detailRepos.find(r => r.id === bug.repoId);
      if (match) bugRepo = match.fullName;
      else bugRepo = bug.repo || null;
    } catch (e) {
      // if bug not found, still try close by id
    }
  }
  const issueIds = bug?.linkedIssues?.map(li => li.issueId?.replace(/^#/, '')).filter(Boolean) || [];
  let detailResult;
  try {
    detailResult = await detailBugsClose(bugId, closeState);
  } catch (e) {
    const msg = e.stderr?.toString() || e.message || '';
    if (/already closed|already resolved/i.test(msg)) detailResult = { alreadyClosed: true, message: msg };
    else throw e;
  }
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
  return { ok: true, bugId, state: closeState, detailResult, githubResults, bug, bugRepo, issueIds };
}
