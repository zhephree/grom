export async function cmdClose(bugId, flags, closeState) {
  if (!bugId) { console.error('Usage: devflow close <bug_id> [--yes] [--dry-run]'); process.exit(1); }
  const { closeBugAndIssues } = await import('../close.mjs');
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
  if (result.source === 'forgejo') {
    if (result.forgejoResult?.alreadyClosed) console.log(`Forgejo: ${bugId} already ${closeState}`);
    else console.log(`Forgejo: closed ${bugId} → ${closeState}`);
  } else if (result.source === 'github') {
    if (result.githubResult?.alreadyClosed) console.log(`GitHub: ${bugId} already ${closeState}`);
    else console.log(`GitHub: closed ${bugId} → ${closeState}`);
  } else if (result.detailResult?.alreadyClosed) console.log(`Detail: ${bugId} already ${closeState}`);
  else console.log(`Detail: closed ${bugId} → ${closeState}`);
  for (const gr of result.githubResults || []) {
    if (gr.ok && gr.alreadyClosed) console.log(`GitHub: #${gr.iid} already closed`);
    else if (gr.ok) console.log(`GitHub: closed #${gr.iid} in ${result.bugRepo}`);
    else console.error(`GitHub close #${gr.iid} failed: ${gr.error}`);
  }
}
