import { ensureDefaultConfig } from '../config.mjs';
import { ghPrMerge } from '../github.mjs';
import { greenGate } from './gate.mjs';

export async function cmdMerge(repo, prNumber, flags, strategy) {
  if (!repo || !prNumber) { console.error('Usage: devflow merge <repo> <pr> [--yes] [--dry-run] [--force] [--delete-branch]'); process.exit(1); }
  const config = ensureDefaultConfig();
  let strat = strategy || config.repos?.[repo]?.merge || 'squash';
  if (!['squash', 'merge', 'rebase'].includes(strat)) {
    console.error(`Unknown merge strategy ${strat}`);
    process.exit(1);
  }
  const gate = await greenGate(repo, prNumber, flags.force);
  if (!gate.ok) {
    if (gate.alreadyMerged) {
      console.log(`PR #${prNumber} already merged (${gate.state}).`);
      return;
    }
    console.error(gate.error);
    if (gate.failing?.length) console.error(`Failing checks: ${gate.failing.join(', ')}`);
    if (gate.pending?.length) console.error(`Pending checks: ${gate.pending.join(', ')}`);
    process.exit(1);
  }
  if (gate.alreadyMerged) {
    console.log(`PR #${prNumber} already merged.`);
    return;
  }
  if (!flags.yes && !flags.dryRun) {
    console.error(`Merging PR #${prNumber} in ${repo} with --${strat} ... use --yes to confirm`);
    const del = flags.deleteBranch ? ' --delete-branch' : '';
    console.log(`Run: gh pr merge ${prNumber} --repo ${repo} --${strat}${del}`);
    console.log(`Re-run with --yes to execute.`);
    process.exit(0);
  }
  if (flags.dryRun) {
    const del = flags.deleteBranch ? ' --delete-branch' : '';
    console.log(`[dry-run] gh pr merge ${prNumber} --repo ${repo} --${strat}${del}`);
    return;
  }
  const res = await ghPrMerge(repo, prNumber, strat, { deleteBranch: flags.deleteBranch });
  console.log(res.stdout || 'Merged.');
  if (res.stderr) console.error(res.stderr);
}
