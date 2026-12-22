import fs from 'node:fs';
import readline from 'node:readline/promises';
import { getConfigPath, saveConfig, defaultConfig } from '../config.mjs';
import { detectCandidateScanRoots, buildOnboardingState, previewOnboardingPlan, saveOnboardingPlan } from '../onboarding.mjs';

function legacyInit(flags, existing) {
  const configPath = getConfigPath();
  if (existing && !flags.force) {
    console.log(`Config already exists at ${configPath} — use --force to overwrite`);
    console.log(`Run: grom repos --json to see current matched repos`);
    return;
  }
  const cfg = defaultConfig();
  cfg.scanRoots = detectCandidateScanRoots();
  if (flags.dryRun) {
    console.log(JSON.stringify(cfg, null, 2));
    return;
  }
  saveConfig(cfg);
  if (flags.json) {
    console.log(JSON.stringify(cfg, null, 2));
    return;
  }
  console.log(`Wrote config to ${configPath}`);
  if (cfg.scanRoots.length) console.log(`Detected scan roots: ${cfg.scanRoots.join(', ')}`);
  else console.log(`No common checkout folders detected. Add scan roots in ${configPath} or Config → Discovery.`);
  console.log('Next:');
  console.log('  grom doctor');
  console.log('  grom repos --json');
  console.log('  grom serve    # dashboard at http://127.0.0.1:4747');
}

function statusLabel(c) {
  return c.status === 'ready' ? 'ready' : c.status === 'needs-auth' ? 'needs sign-in' : 'missing';
}

function parseRepoSelection(input, repos, trackedOnly) {
  const raw = String(input || '').trim().toLowerCase();
  if (raw === 'none' || raw === '') return [];
  if (raw === 'all') return repos.map(r => r.fullName);
  const picked = [];
  for (const part of raw.split(/[\s,]+/).filter(Boolean)) {
    const n = parseInt(part, 10);
    if (!Number.isInteger(n) || n < 1 || n > repos.length) return null;
    picked.push(repos[n - 1].fullName);
  }
  return picked;
}

async function interactiveInit(flags) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (question, def = '') => {
    const suffix = def !== '' && def != null ? ` [${def}]` : '';
    const ans = (await rl.question(`${question}${suffix}: `)).trim();
    return ans || (def != null ? String(def) : '');
  };
  try {
    const state = await buildOnboardingState({ cwd: process.cwd() });
    console.log('grom init — set up the queue');
    console.log(`Config: ${state.configPath}${state.configExists ? ' (existing — settings are kept)' : ' (new)'}\n`);
    console.log('Checks (missing tools will not block setup):');
    for (const c of state.checks) {
      console.log(`  ${statusLabel(c).padEnd(12)} ${c.label}${c.command ? `  → ${c.command}` : ''}`);
    }
    console.log('');

    let track = flags.track || null;
    if (!['machine', 'team'].includes(track)) {
      const ans = await ask('Start path — machine (set up this machine) or team (join a team checkout)', state.suggestedTrack || 'machine');
      track = ans === 'team' ? 'team' : 'machine';
    }

    const repos = state.repos;
    let selectedRepos = [];
    if (track === 'team') {
      const teamRepos = repos.filter(r => r.teamConfigured);
      if (!teamRepos.length) {
        console.log('No checkout with shared .grom files found — continuing with machine setup.');
        track = 'machine';
      } else {
        console.log('Team-configured checkouts:');
        teamRepos.forEach((r, i) => console.log(`  ${i + 1}. ${r.fullName}  ${r.path}`));
        const cwdPick = state.cwdRepo?.teamConfigured ? teamRepos.find(r => r.fullName === state.cwdRepo.fullName) : null;
        let pick = cwdPick || teamRepos[0];
        if (!flags.yes) {
          const def = cwdPick ? (teamRepos.indexOf(cwdPick) + 1) : 1;
          const ans = await ask('Choose a checkout', String(def || 1));
          const n = parseInt(ans, 10);
          pick = teamRepos[n - 1] || teamRepos[0];
        }
        selectedRepos = [pick];
        if (pick.conventions?.found) {
          console.log(`Shared files in ${pick.fullName}:`);
          for (const f of pick.conventions.files) console.log(`  - ${f.path} — ${f.summary}`);
        }
        console.log('');
      }
    }

    if (track === 'machine') {
      if (!repos.length) {
        console.log('No local checkouts found yet — you can add scan roots later.');
      } else {
        console.log('Checkouts:');
        repos.forEach((r, i) => console.log(`  ${i + 1}. ${r.fullName}${r.tracked ? ' (tracked)' : ''}${r.teamConfigured ? ' · team .grom files' : ''}  ${r.path}`));
        const trackedIdx = repos.map((r, i) => r.tracked ? String(i + 1) : null).filter(Boolean);
        const defSel = trackedIdx.length ? trackedIdx.join(',') : 'all';
        let names = null;
        if (!flags.yes) {
          const ans = await ask('Repos to track (numbers, all, or none)', defSel);
          names = parseRepoSelection(ans, repos, false);
          while (names == null) {
            console.log('Enter comma-separated numbers, all, or none.');
            names = parseRepoSelection(await ask('Repos to track (numbers, all, or none)', defSel), repos, false);
          }
        } else {
          names = parseRepoSelection(flags.repos || defSel, repos, false) || [];
        }
        selectedRepos = repos.filter(r => names.includes(r.fullName));
      }
    }

    const existingMode = state.config?.defaults?.issueSync?.mode || 'local';
    let storage = flags.storage || null;
    if (!isStorage(storage)) {
      if (flags.yes) storage = existingMode;
      else {
        const ans = await ask('Issue storage — local (this machine), in-repo (per repo), or sidecar (dedicated issue repo)', existingMode);
        storage = ['local', 'in-repo', 'sidecar'].includes(ans) ? ans : 'local';
      }
    }
    let syncRepo = flags.syncRepo || state.config?.defaults?.issueSync?.repo || '';
    if (storage === 'sidecar') {
      while (!/^[^/\s]+\/[^/\s]+$/.test(syncRepo || '') && !flags.yes) {
        syncRepo = await ask('Dedicated issue repo (owner/repo, e.g. acme/grom-issues)', syncRepo || '');
        if (!/^[^/\s]+\/[^/\s]+$/.test(syncRepo || '')) console.log('Enter an owner/repo value.');
      }
    }

    const defaults = state.config?.defaults || {};
    let bugs = flags.bugs || null;
    let scm = flags.scm || null;
    let agent = flags.agent || null;
    if (!flags.yes) {
      if (!bugs) bugs = await ask('Default issue source (github|gitlab|forgejo|detail|grom|monday)', defaults.bugs || 'github');
      if (!scm) scm = await ask('Default code host (github|gitlab|bitbucket|forgejo)', defaults.scm || 'github');
      if (!agent) agent = await ask('Agent CLI', defaults.agent || 'opencode');
    }
    bugs = bugs || defaults.bugs || 'github';
    scm = scm || defaults.scm || 'github';
    agent = agent || defaults.agent || 'opencode';

    const plan = {
      track,
      scanRoots: state.configExists ? state.scanRoots : state.suggestedScanRoots,
      repos: selectedRepos.map(r => ({ fullName: r.fullName, path: r.path })),
      issueStorage: { mode: storage, repo: storage === 'sidecar' ? syncRepo.trim() : null },
      defaults: { bugs, scm, agent },
    };
    const preview = previewOnboardingPlan(plan);
    console.log('\nPreview:');
    if (preview.summary.addedRepos.length) console.log(`  + add ${preview.summary.addedRepos.join(', ')}`);
    if (preview.summary.updatedRepos.length) console.log(`  ~ update ${preview.summary.updatedRepos.join(', ')}`);
    if (preview.summary.preservedRepos.length) console.log(`  = keep ${preview.summary.preservedRepos.length} existing repo${preview.summary.preservedRepos.length === 1 ? '' : 's'} unchanged`);
    console.log(`  scan roots: ${(preview.summary.scanRoots.after || []).join(', ') || '(none)'}`);
    console.log(`  issue storage: ${preview.summary.issueStorage?.mode || storage}${preview.summary.issueStorage?.repo ? ` · ${preview.summary.issueStorage.repo}` : ''}`);
    for (const d of preview.summary.defaults) console.log(`  ${d.key}: ${d.from || '(unset)'} → ${d.to || '(unset)'}`);
    for (const w of preview.warnings) console.log(`  warning: ${w}`);
    if (!preview.ok) {
      console.error('Cannot save — fix these first:');
      for (const e of preview.errors) console.error(`  - ${e}`);
      return;
    }
    if (flags.dryRun) {
      console.log('Dry run — nothing saved.');
      return;
    }
    if (!flags.yes) {
      const confirm = await ask('Save this configuration? (Y/n)', 'y');
      if (!/^y(es)?$/i.test(confirm)) {
        console.log('Not saved.');
        return;
      }
    }
    const saved = saveOnboardingPlan(plan);
    if (!saved.ok) {
      console.error('Save failed:');
      for (const e of saved.errors) console.error(`  - ${e}`);
      return;
    }
    console.log(`\nSaved ${saved.path}`);
    const missing = state.checks.filter(c => c.status !== 'ready');
    if (missing.length) {
      console.log('Missing some optional tools — features that need them stay off until installed:');
      for (const c of missing) console.log(`  - ${c.label}: ${c.command || c.detail}`);
    }
    console.log('Next:');
    console.log('  grom doctor');
    console.log('  grom next');
    console.log('  grom serve    # dashboard at http://127.0.0.1:4747');
  } finally {
    rl.close();
  }
}

function isStorage(v) {
  return ['local', 'in-repo', 'sidecar'].includes(v);
}

export async function cmdInit(flags = {}) {
  const configPath = getConfigPath();
  const existing = fs.existsSync(configPath);

  // Keep the historical non-interactive contract: `--json` prints the config
  // JSON on a fresh/forced init, and an existing config reports without
  // overwriting. The wizard runs on a TTY, or with explicit non-interactive
  // flags (`--yes --track …`) for scripts/tests.
  if (flags.json || (!process.stdin.isTTY && !(flags.yes && flags.track))) {
    legacyInit(flags, existing);
    return;
  }
  await interactiveInit(flags);
}
