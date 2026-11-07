import fs from 'node:fs';
import { buildOverview } from '../overview.mjs';
import { collectSignals, partitionQueue } from '../inflight.mjs';
import { getMatchedRepos } from './shared.mjs';

export async function cmdNext(flags) {
  const { config, matched, detailRepos } = await getMatchedRepos();
  const withPath = matched.filter(m => m.path && fs.existsSync(m.path));
  if (!withPath.length) {
    const msg = 'No pending bugs in repos with a local checkout.';
    if (flags.json) console.log(JSON.stringify({ bug: null, message: msg, skipped: [] }, null, 2));
    else console.log(msg);
    return;
  }
  let overview;
  try {
    overview = await buildOverview(withPath, config, { skipDeployProbe: true, baseline: { detailMode: config?.defaults?.bugs === 'detail' }, detailRepos });
  } catch (e) {
    overview = { queue: [], repos: [] };
  }
  const sorted = overview.queue || [];
  if (!sorted.length) {
    const msg = 'No pending bugs in repos with a local checkout.';
    if (flags.json) console.log(JSON.stringify({ bug: null, message: msg, skipped: [] }, null, 2));
    else console.log(msg);
    return;
  }
  const flatPRs = [];
  for (const r of overview.repos || []) {
    for (const pr of (r.openPRs || [])) {
      flatPRs.push({ ...pr, repo: r.repo });
    }
  }
  let signals;
  try {
    signals = collectSignals({ openPRs: flatPRs });
  } catch {
    signals = collectSignals({ openPRs: [] });
  }
  const { actionable, skipped } = partitionQueue(sorted, signals);
  const skippedJson = skipped.map(s => {
    const out = { id: s.id, repo: s.repo, reason: s.reason };
    if (s.pr) out.pr = s.pr;
    return out;
  });

  if (!actionable.length) {
    const msg = skipped.length ? `Nothing actionable — ${skipped.length} bugs in flight.` : 'No pending bugs in repos with a local checkout.';
    if (flags.json) {
      console.log(JSON.stringify({ bug: null, message: msg, skipped: skippedJson, repo: null, path: null, issueId: null, issueUrl: null, hint: null, bugUrl: null }, null, 2));
    } else {
      for (const s of skipped) console.log(`skipped: ${s.id} — ${s.reason}`);
      console.log(msg);
    }
    return;
  }

  const next = actionable[0];
  const repoMeta = matched.find(m => m.fullName === next.repo);
  const issueUrl = next.linkedIssues?.[0]?.url || null;
  const issueId = next.linkedIssues?.[0]?.issueId || null;
  const out = {
    repo: next.repo,
    path: repoMeta?.path || null,
    bug: next,
    issueId,
    issueUrl,
    bugUrl: `detail://${next.id}`,
    hint: `devflow worktree ${next.id}`,
    skipped: skippedJson
  };
  if (flags.json) console.log(JSON.stringify(out, null, 2));
  else {
    for (const s of skipped) console.log(`skipped: ${s.id} — ${s.reason}`);
    console.log(`Next: [${next.priority || 'none'}${next.isSecurityVulnerability ? ' SEC' : ''}] ${next.repo} — ${next.title}`);
    console.log(`  bug: ${next.id}`);
    console.log(`  path: ${out.path}`);
    console.log(`  file: ${next.filePath || '?'}`);
    if (issueUrl) console.log(`  issue: ${issueUrl} (${issueId})`);
    console.log(`  run: devflow worktree ${next.id}`);
  }
}
