import fs from 'node:fs';
import { getBugSourceForRepo } from '../bugs/base.mjs';
import { sortBugs } from '../priority.mjs';
import { buildOverview } from '../overview.mjs';
import { collectSignals } from '../inflight.mjs';
import { getMatchedRepos, resolveRepoFilter } from './shared.mjs';

export async function cmdBugs(flags, repoFilter) {
  const { config, matched, detailRepos } = await getMatchedRepos();
  let repos = matched;
  const effectiveRepo = await resolveRepoFilter(repoFilter, config);
  if (effectiveRepo) repos = repos.filter(r => r.fullName === effectiveRepo);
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
          for (const pr of (r.openPRs || [])) {
            flatPRs.push({ ...pr, repo: r.repo });
          }
        }
      } catch {}
    }
    signals = collectSignals({ openPRs: flatPRs });
  } catch {}
  for (const b of sorted) {
    const sec = b.isSecurityVulnerability ? ' SEC' : '';
    const age = b.createdAt ? new Date(b.createdAt).toISOString().slice(0, 10) : '?';
    let suffix = '';
    if (signals.prOpen.has(b.id)) {
      const pr = signals.prOpen.get(b.id);
      suffix = ` [in flight: PR #${pr.number}]`;
    } else if (signals.prMerged.has(b.id)) {
      const pr = signals.prMerged.get(b.id);
      suffix = ` [merged PR #${pr.number}]`;
    } else if (signals.autofix.has(b.id)) {
      suffix = ` [autofix]`;
    } else if (signals.worktrees.has(b.id)) {
      suffix = ` [worktree]`;
    }
    console.log(`[${b.priority || 'none'}${sec}] ${b.repo} ${b.id} — ${b.title} (${b.filePath || ''} ${age})${suffix}`);
    if (b.linkedIssues?.length) console.log(`       issue: ${b.linkedIssues.map(li => li.url || li.issueId).join(', ')}`);
  }
}
