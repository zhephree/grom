export async function cmdClose(bugId, flags, closeState) {
  if (!bugId) { console.error('Usage: devflow close <bug_id> [--yes] [--dry-run]'); process.exit(1); }
  const { closeBugAndIssues, formatCloseResult } = await import('../close.mjs');
  if (flags.dryRun) {
    const res = await closeBugAndIssues(bugId, closeState, { dryRun: true });
    for (const cmd of res.commands) console.log(`[dry-run] ${cmd}`);
    return;
  }
  if (!flags.yes) {
    const preview = await closeBugAndIssues(bugId, closeState, { dryRun: true });
    console.log(`Close ${bugId} (${closeState}) and linked issues: ${preview.issueIds.join(', ') || 'none'}`);
    console.log('Re-run with --yes to execute.');
    process.exit(0);
  }
  const result = await closeBugAndIssues(bugId, closeState);
  const { out, err } = formatCloseResult(result, closeState);
  for (const line of out) console.log(line);
  for (const line of err) console.error(line);
}
