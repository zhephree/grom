export async function cmdClean(flags) {
  const { planClean, formatPlan, executeClean } = await import('../clean.mjs');
  const plan = await planClean({ force: flags.force });
  const { lines, wtRemove, wtKeep, jobsRemove, jobsKeep } = formatPlan(plan);
  if (flags.json) {
    console.log(JSON.stringify({ worktrees: plan.worktrees, jobs: plan.jobs, summary: { wtRemove, wtKeep, jobsRemove, jobsKeep } }, null, 2));
    return;
  }
  for (const l of lines) console.log(l);
  if (wtRemove === 0 && jobsRemove === 0) {
    console.log('\nNothing to clean.');
    return;
  }
  if (flags.dryRun) {
    console.log('\n(dry-run — nothing removed)');
    return;
  }
  if (!flags.yes) {
    console.log(`\nRe-run with --yes to delete ${wtRemove} worktree(s) and ${jobsRemove} job(s).${plan.jobs.some(j=>j.decision==='keep:error') ? ' (error jobs kept; use --force to prune them)' : ''}`);
    return;
  }
  const res = await executeClean(plan);
  console.log(`\nCleaned: worktrees ${res.removedW} removed, jobs ${res.removedJ} removed.`);
  console.log(`Remaining: worktrees ${wtKeep} kept / jobs ${jobsKeep} kept.`);
}
