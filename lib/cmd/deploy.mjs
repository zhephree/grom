import { ensureDefaultConfig, getConfigPath, getEnvironments } from '../config.mjs';
import { buildDeployCommands, mergeDeployResultIntoLastRun, runDeploy } from '../deploy.mjs';

export function resolveRequestedEnvs(repo, config, flags) {
  const wanted = [...new Set((flags?.env || []).map(s => String(s).trim()).filter(Boolean))];
  const configured = getEnvironments(repo, config);
  if (!wanted.length) return { envs: configured || [null], configured };
  if (configured) {
    const unknown = wanted.filter(e => !configured.includes(e));
    if (unknown.length) throw new Error(`Unknown environment(s) ${unknown.join(', ')} for ${repo} (configured: ${configured.join(', ')})`);
  }
  return { envs: wanted, configured };
}

export async function cmdDeploy(repo, flags) {
  if (!repo) { console.error('Usage: grom deploy <repo> [--yes] [--dry-run] [--env staging]'); process.exit(1); }
  const config = ensureDefaultConfig();
  const { envs } = resolveRequestedEnvs(repo, config, flags);
  const targets = envs.map(env => ({ env, info: buildDeployCommands(repo, config, env) }));
  const missing = targets.filter(t => !t.info);
  if (missing.length && targets.every(t => !t.info)) {
    console.error(`No deploy configured for ${repo}. Add repos["${repo}"].deploy to ${getConfigPath()}`);
    process.exit(1);
  }
  if (missing.length) {
    for (const m of missing) console.error(`No deploy configured for ${repo} environment "${m.env}"`);
    process.exit(1);
  }
  if (flags.dryRun) {
    for (const t of targets) {
      const label = t.env ? `[dry-run:${t.env}]` : '[dry-run]';
      console.log(`${label} ${t.info.sshCmd || t.info.cmd}`);
      console.log(JSON.stringify({ env: t.env, ...t.info }, null, 2));
    }
    return;
  }
  if (!flags.yes) {
    for (const t of targets) console.log(`Deploy ${repo}${t.env ? ` [${t.env}]` : ''}: ${t.info.sshCmd || t.info.cmd}`);
    console.log('Re-run with --yes to execute.');
    process.exit(0);
  }
  const { mutateState } = await import('../state.mjs');
  let failed = 0;
  for (const t of targets) {
    const label = t.env ? ` [${t.env}]` : '';
    console.log(`Deploying ${repo}${label} ...`);
    try {
      const res = await runDeploy(repo, config, { stream: true, env: t.env });
      if (res.stdout) console.log(res.stdout);
      if (res.stderr) console.error(res.stderr);
      mutateState(draft => { mergeDeployResultIntoLastRun(draft, repo, t.env, { ok: true, deployType: t.info.type }); });
      console.log(`Deploy finished for ${repo}${label}`);
    } catch (e) {
      failed++;
      mutateState(draft => { mergeDeployResultIntoLastRun(draft, repo, t.env, { ok: false, deployType: t.info.type, error: e.message }); });
      console.error(`Deploy failed for ${repo}${label}: ${e.message}`);
    }
  }
  if (failed) throw new Error(`Deploy failed for ${failed} environment(s)`);
}
