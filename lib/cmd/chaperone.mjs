export async function cmdChaperone(repoArg, prArg, thirdArg, flags = {}) {
  let sub = 'start';
  let repo = repoArg;
  let pr = prArg;
  if (repoArg === 'stop') { sub = 'stop'; repo = prArg; pr = thirdArg; }
  if (!repo || !pr) {
    console.error('Usage: grom chaperone <repo> <pr> [--max-rounds N] [--json] | grom chaperone stop <repo> <pr>');
    process.exit(1);
  }
  const { startChaperoneTask, stopChaperoneTask } = await import('../chaperone.mjs');
  if (sub === 'stop') {
    const r = await stopChaperoneTask({ repo, pr });
    if (flags.json) console.log(JSON.stringify(r, null, 2));
    else console.log(r.stopped ? `Chaperone stopped for ${repo}#${pr}` : `No active chaperone for ${repo}#${pr}`);
    return;
  }
  if (flags.dryRun) {
    console.log(`[dry-run] chaperone ${repo}#${pr}${flags.maxRounds ? ` (max rounds ${flags.maxRounds})` : ''}`);
    return;
  }
  const r = await startChaperoneTask({ repo, pr, maxRounds: flags.maxRounds, trigger: 'cli' });
  if (flags.json) { console.log(JSON.stringify(r, null, 2)); return; }
  if (r.alreadyRunning) { console.log(`Chaperone already running for ${repo}#${pr} (task ${r.taskId})`); return; }
  console.log(`Chaperone started for ${repo}#${pr} (task ${r.taskId})`);
  console.log(`  stop with: grom chaperone stop ${repo} ${pr}`);
}
