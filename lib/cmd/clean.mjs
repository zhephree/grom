export async function cmdClean(flags) {
  const { planClean, formatPlan, executeClean } = await import('../clean.mjs');
  const plan = await planClean({ force: flags.force });
  const { lines, wtRemove, wtKeep, jobsRemove, jobsKeep } = formatPlan(plan);
  let sessions = [];
  try {
    const { listAgentSessions } = await import('../sessions.mjs');
    sessions = (await listAgentSessions({})).sessions;
  } catch {}
  const gromSessions = sessions.filter((s) => s.grom);
  if (flags.json) {
    console.log(JSON.stringify({ worktrees: plan.worktrees, jobs: plan.jobs, sessions: gromSessions, summary: { wtRemove, wtKeep, jobsRemove, jobsKeep, sessions: gromSessions.length } }, null, 2));
    return;
  }
  for (const l of lines) console.log(l);
  const byAgent = {};
  for (const s of sessions) byAgent[s.agent] = (byAgent[s.agent] || 0) + 1;
  const agentSummary = Object.entries(byAgent).map(([a, n]) => `${a}:${n}`).join(' ') || 'none';
  console.log(`\nSessions — ${sessions.length} total (${agentSummary}; ${gromSessions.length} grom-created)`);
  for (const s of gromSessions.slice(0, 20)) console.log(`  [GROM:${s.agent}] ${s.id} — ${s.title || 'untitled'}`);
  if (wtRemove === 0 && jobsRemove === 0 && gromSessions.length === 0) {
    console.log('\nNothing to clean.');
    return;
  }
  if (flags.dryRun) {
    console.log('\n(dry-run — nothing removed)');
    return;
  }
  if (!flags.yes) {
    console.log(`\nRe-run with --yes to delete ${wtRemove} worktree(s), ${jobsRemove} job(s) and ${gromSessions.length} session(s).${plan.jobs.some(j=>j.decision==='keep:error') ? ' (error jobs kept; use --force to prune them)' : ''}`);
    return;
  }
  const res = await executeClean(plan);
  let sessionsRemoved = 0;
  try {
    const { cleanupGromSessions } = await import('../sessions.mjs');
    const cr = await cleanupGromSessions({});
    sessionsRemoved = cr.removed.length;
    if (cr.failed.length) console.log(`Sessions: ${sessionsRemoved} removed, ${cr.failed.length} failed`);
  } catch (e) {
    console.log(`Sessions cleanup failed: ${e.message || e}`);
  }
  console.log(`\nCleaned: worktrees ${res.removedW} removed, jobs ${res.removedJ} removed, sessions ${sessionsRemoved} removed.`);
  console.log(`Remaining: worktrees ${wtKeep} kept / jobs ${jobsKeep} kept.`);
}
