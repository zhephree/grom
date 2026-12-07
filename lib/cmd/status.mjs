import { buildOverview } from '../overview.mjs';
import { getMatchedRepos } from './shared.mjs';

export async function cmdStatus(flags, probe) {
  const { config, matched, gaps, detailRepos } = await getMatchedRepos();
  const overview = await buildOverview(matched, config, { skipDeployProbe: !probe, baseline: { detailMode: config?.defaults?.bugs === 'detail' }, detailRepos });
  if (gaps.length) overview.gaps = gaps;
  const greenPRs = [];
  for (const r of overview.repos) {
    for (const pr of (r.openPRs || [])) {
      if (pr.ci === 'pass' && String(pr.state || 'OPEN').toUpperCase() === 'OPEN') {
        greenPRs.push(`${r.repo}#${pr.number}`);
      }
    }
  }
  overview.greenPRs = greenPRs;
  if (flags.json) {
    console.log(JSON.stringify(overview, null, 2));
  } else {
    console.log(`Overview — ${overview.generatedAt}`);
    console.log(`Repos: ${overview.repos.length}  Queue: ${overview.queue.length} pending bugs`);
    if (gaps.length) {
      console.log(`\nGaps (no local checkout):`);
      for (const g of gaps) console.log(`  - ${g.fullName}: ${g.reason}`);
    }
    console.log('');
    for (const r of overview.repos) {
      const bugCount = r.pendingBugs.length;
      const prCount = r.openPRs.length;
      const deploy = r.deployConfigured ? `deploy:${config.repos[r.repo]?.deploy?.type || 'configured'}` : 'no deploy';
      const envNote = r.deployEnvironments
        ? ` [${r.deployEnvironments.map(e => `${e}:${r.deployedTags?.[e] || r.deployedShas?.[e] || (r.lastRun?.byEnv?.[e]?.ok ? 'ok' : 'unknown')}`).join(' ')}]`
        : '';
      console.log(`${r.repo} — ${bugCount} bugs, ${prCount} PRs, main ${r.mainSha || '?'} → deployed ${r.deployedTag || r.deployedSha || (r.lastRun ? `last run ${r.lastRun.at}` : 'unknown')}${envNote} [${deploy}]`);
    }
    if (overview.queue.length) {
      console.log(`\nNext up:`);
      for (let i = 0; i < Math.min(5, overview.queue.length); i++) {
        const b = overview.queue[i];
        const sec = b.isSecurityVulnerability ? ' SEC' : '';
        console.log(`  [${b.priority || 'none'}${sec}] ${b.repo} — ${b.title} (${b.id})`);
      }
    }
    if (greenPRs.length) {
      console.log(`\n${greenPRs.length} PRs green, unmerged: ${greenPRs.join(', ')}`);
    }
  }
}
