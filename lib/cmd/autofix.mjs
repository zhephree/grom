export async function cmdAutofix(bugId, flags) {
  if (!bugId) { console.error('Usage: devflow autofix <bug_id>'); process.exit(1); }
  const { startAutofix } = await import('../autofix.mjs');
  if (flags.dryRun) {
    const res = await startAutofix(bugId, { dryRun: true });
    console.log(`[dry-run] autofix for ${bugId}`);
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  const res = await startAutofix(bugId);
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
  console.log(`  devflow jobs / devflow logs ${bugId}`);
  if (flags.json) console.log(JSON.stringify(res, null, 2));
}
