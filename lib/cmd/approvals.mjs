export async function cmdApprovals(repoArg, prArg, flags = {}) {
  if (!repoArg || !prArg) {
    console.error('Usage: grom approvals <repo> <pr> [--json]');
    process.exit(1);
  }
  const repo = repoArg;
  const pr = String(prArg);
  const { ensureDefaultConfig } = await import('../config.mjs');
  const config = ensureDefaultConfig();
  const { resolveScmForRepo } = await import('../tasks/handlers/close.mjs');
  const { provider } = await resolveScmForRepo(repo);
  let view;
  try {
    view = await provider.getPR(repo, pr);
  } catch (e) {
    console.error(`approvals: could not load PR #${pr} in ${repo}: ${e.message || e}`);
    process.exit(1);
  }
  const { runApprover } = await import('../approver.mjs');
  const res = await runApprover({ repo, pr, view, provider, config, forceShadow: !!flags.dryRun, record: !flags.dryRun });
  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  const code = res.code ? ` (${res.code})` : '';
  if (res.skipped && !res.verdict) {
    console.log(`Approvals ${repo}#${pr}: skipped — ${res.skipped}${code}`);
  } else if (res.shadow) {
    console.log(`Approvals ${repo}#${pr}: shadow — verdict ${res.verdict?.verdict || 'unknown'}${res.verdict?.summary ? ` — ${res.verdict.summary}` : ''}`);
  } else if (res.approved) {
    console.log(`Approvals ${repo}#${pr}: approved${res.verdict?.summary ? ` — ${res.verdict.summary}` : ''}`);
  } else {
    console.log(`Approvals ${repo}#${pr}: ${res.verdict?.verdict || 'not approved'}${res.verdict?.summary ? ` — ${res.verdict.summary}` : ''}`);
  }
  for (const f of res.verdict?.findings || []) console.log(`  [${f.severity}] ${f.file}: ${f.issue}`);
  if (res.error) console.error(`approvals: ${res.error}`);
}
