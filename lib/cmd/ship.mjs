import fs from 'node:fs';
import { ensureDefaultConfig, getEnvironments } from '../config.mjs';
import { ghPrMerge, ghPrView, extractBugId, extractClosesIssueIds } from '../github.mjs';
import { closesToBugId } from '../scm/base.mjs';
import { buildDeployCommands, mergeDeployResultIntoLastRun, runDeploy } from '../deploy.mjs';
import { greenGate } from './gate.mjs';

export async function cmdShip(repo, pr, flags, strategy) {
  if (!repo || !pr) { console.error('Usage: grom ship <repo> <pr> [--yes] [--dry-run] [--force] [--deploy] [--delete-branch]'); process.exit(1); }
  const config = ensureDefaultConfig();
  let strat = strategy || config.repos?.[repo]?.merge || 'squash';
  if (!['squash', 'merge', 'rebase'].includes(strat)) {
    console.error(`Unknown merge strategy ${strat}`);
    process.exit(1);
  }
  const gate = await greenGate(repo, pr, flags.force);
  if (!gate.ok) {
    if (gate.alreadyMerged) {
      console.log(`PR #${pr} already merged — skipping gate`);
    } else {
      console.error(`ship: green gate failed: ${gate.error}`);
      if (gate.failing?.length) console.error(`Failing: ${gate.failing.join(', ')}`);
      if (!flags.force) process.exit(1);
      console.log('force enabled — continuing despite gate');
    }
  }

  if (gate.alreadyMerged) {
    console.log(`[ship] merge skipped — already merged`);
  } else {
    if (flags.dryRun) {
      const del = flags.deleteBranch ? ' --delete-branch' : '';
      console.log(`[dry-run] gh pr merge ${pr} --repo ${repo} --${strat}${del}`);
    } else {
      if (!flags.yes) {
        console.log(`[ship] will merge PR #${pr} in ${repo} with --${strat}${flags.deleteBranch ? ' --delete-branch' : ''}`);
        console.log('Re-run with --yes to execute.');
        process.exit(0);
      }
      console.log(`[ship] merging ${repo}#${pr} with --${strat} ...`);
      const res = await ghPrMerge(repo, pr, strat, { deleteBranch: flags.deleteBranch });
      console.log(res.stdout || 'Merged.');
      if (res.stderr) console.error(res.stderr);
    }
  }

  let bugId = null;
  try {
    const prInfo = await ghPrView(repo, pr);
    bugId = extractBugId(prInfo.body) || closesToBugId(extractClosesIssueIds(prInfo.body), 'github');
  } catch {}
  if (!bugId) {
    console.log('[ship] no bug id in PR body — skipping close step');
  } else {
    const { closeBugAndIssues, formatCloseResult } = await import('../close.mjs');
    if (flags.dryRun) {
      const preview = await closeBugAndIssues(bugId, 'resolved', { dryRun: true });
      for (const c of preview.commands) console.log(`[dry-run] ${c}`);
    } else {
      if (!flags.yes) {
        const preview = await closeBugAndIssues(bugId, 'resolved', { dryRun: true });
        console.log(`[ship] will close ${bugId} and issues: ${preview.issueIds.join(', ')||'none'}`);
        console.log('Re-run with --yes to execute close step.');
      } else {
        console.log(`[ship] closing bug ${bugId} ...`);
        const result = await closeBugAndIssues(bugId, 'resolved');
        const { out, err } = formatCloseResult(result, 'resolved');
        for (const line of out) console.log(line);
        for (const line of err) console.error(line);
      }
    }
  }

  const wanted = [...new Set((flags.env || []).map(s => String(s).trim()).filter(Boolean))];
  const configuredEnvs = getEnvironments(repo, config);
  const shipEnvs = wanted.length ? wanted : (configuredEnvs || [null]);
  if (configuredEnvs && wanted.length) {
    const unknown = wanted.filter(e => !configuredEnvs.includes(e));
    if (unknown.length) { console.error(`Unknown environment(s) ${unknown.join(', ')} for ${repo} (configured: ${configuredEnvs.join(', ')})`); process.exit(1); }
  }
  const deployTargets = shipEnvs.map(env => ({ env, info: buildDeployCommands(repo, config, env) }));
  const deployInfo = deployTargets.find(t => t.info)?.info || null;
  if (!deployInfo) {
    console.log('[ship] no deploy configured');
  } else if (flags.dryRun) {
    for (const t of deployTargets) {
      if (!t.info) { console.log(`[dry-run] deploy: no target for environment "${t.env}"`); continue; }
      console.log(`[dry-run] deploy${t.env ? ` [${t.env}]` : ''}: ${t.info.sshCmd || t.info.cmd}`);
    }
  } else if (flags.deploy) {
    const missing = deployTargets.filter(t => !t.info);
    if (missing.length) {
      for (const m of missing) console.error(`[ship] no deploy configured for environment "${m.env}"`);
      process.exit(1);
    }
    if (!flags.yes) {
      for (const t of deployTargets) console.log(`[ship] will deploy ${repo}${t.env ? ` [${t.env}]` : ''}: ${t.info.sshCmd || t.info.cmd}`);
      console.log('Re-run with --yes --deploy to execute.');
      process.exit(0);
    }
    console.log(`[ship] deploying ${repo} ...`);
    const { mutateState } = await import('../state.mjs');
    for (const t of deployTargets) {
      const label = t.env ? ` [${t.env}]` : '';
      try {
        const res = await runDeploy(repo, config, { stream: true, env: t.env });
        if (res.stdout) console.log(res.stdout);
        if (res.stderr) console.error(res.stderr);
        mutateState(draft => { mergeDeployResultIntoLastRun(draft, repo, t.env, { at: new Date().toISOString(), deployType: t.info.type, ok: true }); });
        console.log(`Deploy finished for ${repo}${label}`);
      } catch (e) {
        mutateState(draft => { mergeDeployResultIntoLastRun(draft, repo, t.env, { at: new Date().toISOString(), deployType: t.info.type, ok: false, error: e.message }); });
        throw e;
      }
    }
  } else {
    console.log(`[ship] deploy hint: ${deployInfo.sshCmd || deployInfo.cmd}`);
    console.log('Run with --deploy to actually deploy, or grom deploy ' + repo + ' --yes');
  }

  try {
    let prStateForCleanup = null;
    try {
      const info = await ghPrView(repo, pr);
      prStateForCleanup = String(info.state || '').toUpperCase();
    } catch {}
    const isMerged = prStateForCleanup === 'MERGED';
    const { cleanupWorktreeAfterShip } = await import('../clean.mjs');
    const { getWorktreePath: gwp } = await import('../worktree.mjs');
    if (!bugId) {
      console.log('[ship] no bug id in PR body — skipping worktree cleanup (can\'t map PR → worktree)');
    } else if (!isMerged) {
      if (flags.dryRun) {
        const wpath = gwp(repo, bugId);
        if (fs.existsSync(wpath)) {
          console.log(`[dry-run] cleanup: would remove worktree ${wpath} + branch fix/${bugId} if PR were merged (current state: ${prStateForCleanup || 'unknown'})`);
        }
      }
    } else {
      if (flags.dryRun) {
        const wpath = gwp(repo, bugId);
        if (fs.existsSync(wpath)) {
          console.log(`[dry-run] git worktree remove ${wpath}`);
          console.log(`[dry-run] git -C <parent> branch -D fix/${bugId}`);
          console.log(`[dry-run] git worktree prune`);
        } else {
          console.log(`[ship] worktree ${wpath} missing — skip cleanup`);
        }
      } else if (!flags.yes) {
        const wpath = gwp(repo, bugId);
        if (fs.existsSync(wpath)) {
          console.log(`[ship] would clean worktree ${wpath} + branch fix/${bugId} (re-run with --yes to execute)`);
        }
      } else {
        const res = await cleanupWorktreeAfterShip({ repo, bugId, dryRun: false });
        if (res.kept) {
          console.log(`[ship] ${res.message}`);
        } else if (res.removed) {
          console.log(`[ship] worktree cleaned`);
        } else if (res.skipped) {
          if (res.reason && res.reason.includes('no bug id')) console.log(`[ship] ${res.reason}`);
        } else if (res.error) {
          console.error(`[ship] worktree cleanup failed: ${res.error}`);
        }
      }
    }
  } catch (e) {
    console.error(`[ship] worktree cleanup failed: ${e.message}`);
  }
  console.log('[ship] done');
  if (flags.dryRun) console.log('(dry-run — nothing mutated)');
}
