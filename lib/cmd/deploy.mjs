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
  const config = ensureDefaultConfig();
  if (flags.pending) {
    const { loadDeployPending } = await import('../state.mjs');
    const { sweepDeployPending, pendingDeployTargets } = await import('../deploy.mjs');
    const pending = loadDeployPending();
    const repos = repo ? [repo].filter((r) => pending[r]) : Object.keys(pending);
    if (!repos.length) {
      console.log('no pending deploys');
      if (flags.json) console.log(JSON.stringify({ pending: [] }, null, 2));
      return;
    }
    if (flags.dryRun) {
      for (const r of repos) {
        const e = pending[r];
        const targets = pendingDeployTargets(r, config, e);
        const envsLabel = targets.map((t) => t.env || 'default').join(', ') || 'no auto envs';
        console.log(`[dry-run] ${r} (${e.merges} merge${e.merges === 1 ? '' : 's'}) → ${envsLabel}`);
      }
      return;
    }
    if (!flags.yes) {
      for (const r of repos) {
        const e = pending[r];
        const targets = pendingDeployTargets(r, config, e);
        const envsLabel = targets.map((t) => t.env || 'default').join(', ') || 'no auto envs';
        console.log(`${r} pending (${e.merges} merge${e.merges === 1 ? '' : 's'}) → ${envsLabel}`);
      }
      console.log('Re-run with --yes to execute.');
      return;
    }
    const results = await sweepDeployPending(config, { repo: repo || null, force: true });
    if (flags.json) { console.log(JSON.stringify({ results }, null, 2)); }
    else {
      for (const r of results) {
        if (!r.ran) console.log(`${r.repo}: ${r.reason || 'skipped'}`);
        else if (r.ok) console.log(`${r.repo}: deployed ${r.envs.map((e) => e || 'default').join(', ')}`);
        else console.log(`${r.repo}: deploy failed${r.env ? ` [${r.env}]` : ''}: ${r.error}`);
      }
    }
    const failed = results.filter((r) => r.ran && r.ok === false);
    if (failed.length) throw new Error(`Deploy failed for ${failed.length} repo(s)`);
    return;
  }
  if (!repo) { console.error('Usage: grom deploy <repo> [--yes] [--dry-run] [--env staging] [--pending]'); process.exit(1); }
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
