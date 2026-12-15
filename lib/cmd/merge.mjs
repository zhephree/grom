import { ensureDefaultConfig, getMergeConfig } from '../config.mjs';
import { ghPrMerge } from '../github.mjs';
import { greenGate } from './gate.mjs';

async function deployAfterMerge(repo, config) {
  const { deployMergedRepos } = await import('../deploy.mjs');
  console.log(`Deploying ${repo} …`);
  const dep = await deployMergedRepos([{ repo, merged: true }], config, { stream: true });
  for (const r of dep.results) {
    const label = r.env ? ` [${r.env}]` : '';
    if (r.ok) console.log(`deploy${label} done`);
    else console.error(`deploy${label} failed: ${r.error || r.skipped || 'failed'}`);
  }
  if (!dep.ok) throw new Error(`Deploy failed for ${repo}`);
}

export async function cmdMerge(repo, prNumber, flags, strategy, extraPrs = []) {
  const rawPrs = [prNumber, ...extraPrs].filter(Boolean).flatMap(v => String(v).split(',')).map(s => s.trim()).filter(Boolean);
  if (!repo || !rawPrs.length) { console.error('Usage: grom merge <repo> <pr[,pr2...]> [--yes] [--dry-run] [--force] [--delete-branch] [--deploy]'); process.exit(1); }
  // allow "owner/repo:1" shorthand when repo is actually a pr token? no — keep simple
  const config = ensureDefaultConfig();
  let strat = strategy || getMergeConfig(repo, config).strategy;
  if (!['squash', 'merge', 'rebase'].includes(strat)) {
    console.error(`Unknown merge strategy ${strat}`);
    process.exit(1);
  }
  if (rawPrs.length === 1) {
    const single = rawPrs[0];
    const gate = await greenGate(repo, single, flags.force);
    if (!gate.ok) {
      if (gate.alreadyMerged) {
        console.log(`PR #${single} already merged (${gate.state}).`);
        return;
      }
      console.error(gate.error);
      if (gate.failing?.length) console.error(`Failing checks: ${gate.failing.join(', ')}`);
      if (gate.pending?.length) console.error(`Pending checks: ${gate.pending.join(', ')}`);
      process.exit(1);
    }
    if (gate.alreadyMerged) {
      console.log(`PR #${single} already merged.`);
      return;
    }
    if (!flags.yes && !flags.dryRun) {
      console.error(`Merging PR #${single} in ${repo} with --${strat} ... use --yes to confirm`);
      const del = flags.deleteBranch ? ' --delete-branch' : '';
      console.log(`Run: gh pr merge ${single} --repo ${repo} --${strat}${del}`);
      console.log(`Re-run with --yes to execute.`);
      process.exit(0);
    }
    if (flags.dryRun) {
      const del = flags.deleteBranch ? ' --delete-branch' : '';
      console.log(`[dry-run] gh pr merge ${single} --repo ${repo} --${strat}${del}`);
      return;
    }
    const res = await ghPrMerge(repo, single, strat, { deleteBranch: flags.deleteBranch });
    console.log(res.stdout || 'Merged.');
    if (res.stderr) console.error(res.stderr);
    if (flags.deploy) await deployAfterMerge(repo, config);
    return;
  }
  // bulk
  if (!flags.yes && !flags.dryRun) {
    console.error(`Merging ${rawPrs.length} PRs in ${repo} with --${strat} ... use --yes to confirm`);
    for (const n of rawPrs) console.log(`  gh pr merge ${n} --repo ${repo} --${strat}${flags.deleteBranch?' --delete-branch':''}`);
    console.log(`Re-run with --yes to execute.`);
    process.exit(0);
  }
  if (flags.dryRun) {
    for (const n of rawPrs) {
      const del = flags.deleteBranch ? ' --delete-branch' : '';
      console.log(`[dry-run] gh pr merge ${n} --repo ${repo} --${strat}${del}`);
    }
    return;
  }
  let ok = 0, fail = 0;
  for (const n of rawPrs) {
    const gate = await greenGate(repo, n, flags.force);
    if (!gate.ok) {
      if (gate.alreadyMerged) { console.log(`PR #${n} already merged (${gate.state}) — skipping.`); ok++; continue; }
      console.error(`PR #${n}: ${gate.error}`);
      if (gate.failing?.length) console.error(`  Failing: ${gate.failing.join(', ')}`);
      if (gate.pending?.length) console.error(`  Pending: ${gate.pending.join(', ')}`);
      if (!flags.force) { fail++; continue; }
    }
    if (gate.alreadyMerged) { console.log(`PR #${n} already merged — skipping.`); ok++; continue; }
    try {
      const res = await ghPrMerge(repo, n, strat, { deleteBranch: flags.deleteBranch });
      console.log(`PR #${n}: merged. ${res.stdout||''}`);
      if (res.stderr) console.error(res.stderr);
      ok++;
    } catch (e) {
      const msg = e.stderr ? e.stderr.toString().trim() : e.message;
      console.error(`PR #${n}: merge failed — ${msg}`);
      fail++;
    }
  }
  console.log(`\nBulk merge: ${ok} succeeded, ${fail} failed of ${rawPrs.length}`);
  if (flags.deploy && ok > 0) await deployAfterMerge(repo, config);
  if (fail) process.exit(1);
}
