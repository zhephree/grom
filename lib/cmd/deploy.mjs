import { ensureDefaultConfig, getConfigPath } from '../config.mjs';
import { buildDeployCommands, runDeploy } from '../deploy.mjs';

export async function cmdDeploy(repo, flags) {
  if (!repo) { console.error('Usage: grom deploy <repo> [--yes] [--dry-run]'); process.exit(1); }
  const config = ensureDefaultConfig();
  const info = buildDeployCommands(repo, config);
  if (!info) {
    console.error(`No deploy configured for ${repo}. Add repos["${repo}"].deploy to ${getConfigPath()}`);
    process.exit(1);
  }
  if (flags.dryRun) {
    console.log(`[dry-run] ${info.sshCmd || info.cmd}`);
    console.log(JSON.stringify(info, null, 2));
    return;
  }
  if (!flags.yes) {
    console.log(`Deploy ${repo}: ${info.sshCmd || info.cmd}`);
    console.log('Re-run with --yes to execute.');
    process.exit(0);
  }
  console.log(`Deploying ${repo} ...`);
  const { mutateState } = await import('../state.mjs');
  try {
    const res = await runDeploy(repo, config, { stream: true });
    if (res.stdout) console.log(res.stdout);
    if (res.stderr) console.error(res.stderr);
    mutateState(draft => { draft.lastRun[repo] = { at: new Date().toISOString(), deployType: info.type, ok: true }; });
    console.log(`Deploy finished for ${repo}`);
  } catch (e) {
    mutateState(draft => { draft.lastRun[repo] = { at: new Date().toISOString(), deployType: info.type, ok: false, error: e.message }; });
    throw e;
  }
}
