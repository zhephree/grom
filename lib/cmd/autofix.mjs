export async function cmdAutofix(bugId, flags, repoFilter) {
  if (flags.next) {
    const { startBatchAutofix } = await import('../autofix/batch.mjs');
    const filters = repoFilter ? { repos: [repoFilter] } : {};
    const res = await startBatchAutofix({
      filters,
      limit: flags.nextCount != null ? flags.nextCount : undefined,
      concurrency: flags.concurrency != null ? flags.concurrency : undefined,
      autonomy: flags.autonomy || undefined,
      dryRun: !!flags.dryRun,
    });
    if (flags.json) { console.log(JSON.stringify(res, null, 2)); return; }
    if (res.dryRun) {
      console.log(`[dry-run] would start ${res.wouldStart.length} autofix${res.wouldStart.length === 1 ? '' : 'es'}`);
      for (const w of res.wouldStart) console.log(`  ${w.bugId} (${w.repo})${w.autonomy ? ` [${w.autonomy}]` : ''}`);
    } else {
      for (const s of res.started) {
        if (s.ok) console.log(`Autofix started for ${s.bugId} (${s.repo}, pid ${s.pid})`);
        else console.log(`Autofix failed for ${s.bugId} (${s.repo}): ${s.error}`);
      }
      if (!res.started.length) console.log('nothing to autofix');
    }
    for (const k of res.skipped || []) console.log(`  skipped ${k.bugId} (${k.repo}): ${k.reason}`);
    return;
  }
  if (!bugId) { console.error('Usage: grom autofix <bug_id> | grom autofix --next [N]'); process.exit(1); }
  const { startAutofix } = await import('../autofix.mjs');
  const opts = flags.autonomy ? { autonomy: flags.autonomy } : {};
  if (flags.dryRun) {
    const res = await startAutofix(bugId, { dryRun: true, ...opts });
    console.log(`[dry-run] autofix for ${bugId}`);
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  const res = await startAutofix(bugId, opts);
  if (res.alreadyRunning) {
    console.log(`Autofix already running for ${bugId} (pid ${res.pid})`);
    console.log(`  log: ${res.logPath}`);
    if (flags.json) console.log(JSON.stringify(res, null, 2));
    return;
  }
  console.log(`Autofix started for ${bugId} (pid ${res.pid})`);
  console.log(`  repo: ${res.repo}`);
  console.log(`  worktree: ${res.worktreePath}`);
  console.log(`  log: ${res.logPath}`);
  console.log(`  grom jobs / grom logs ${bugId}`);
  if (flags.json) console.log(JSON.stringify(res, null, 2));
}
