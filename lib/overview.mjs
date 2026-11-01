import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getBugSourceForRepo } from './bugs/base.mjs';
import { getScmProvider } from './scm/base.mjs';
import { sortBugs } from './priority.mjs';
import { probeDeployedSha } from './deploy.mjs';
import { loadState, saveOverview } from './state.mjs';
import { buildDeployCommands } from './deploy.mjs';
const execFileAsync = promisify(execFile);

async function getMainSha(repoPath) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'rev-parse', '--short', 'origin/main'], { timeout: 3000 });
    return stdout.trim();
  } catch { return null; }
}

export async function buildOverview(matched, config, opts = {}) {
  // matched: [{fullName, path, scm, bugs, enabled}]
  const results = await Promise.all(matched.map(async m => {
    const enabled = m.enabled !== false;
    let pendingBugs = [];
    let openPRs = [];
    if (!enabled) {
      pendingBugs = []; pendingBugs._disabled = true;
      openPRs = []; openPRs._disabled = true;
    } else {
      try {
        const { provider: bugProvider, opts: bugOpts } = getBugSourceForRepo(m.fullName, config);
        pendingBugs = await bugProvider.listBugs(m.fullName, bugOpts);
      } catch (e) { pendingBugs = []; pendingBugs._error = e.message; }
      try {
        const scmName = m.scm || config.defaults?.scm || config.repos?.[m.fullName]?.scm || 'github';
        const provider = getScmProvider(scmName);
        openPRs = await provider.listPRs(m.fullName);
      } catch (e) { openPRs = []; openPRs._error = e.message; }
    }
    const mainSha = m.path ? await getMainSha(m.path) : null;
    let deployedSha = null;
    if (!opts.skipDeployProbe) {
      try { deployedSha = await probeDeployedSha(m.fullName, config); } catch { deployedSha = null; }
    }
    const state = loadState();
    const lastRun = state.lastRun?.[m.fullName] || null;
    const deployConfigured = !!config.repos?.[m.fullName]?.deploy;
    const deployInfo = buildDeployCommands(m.fullName, config);
    return {
      repo: m.fullName,
      path: m.path,
      pendingBugs,
      openPRs,
      mainSha,
      deployedSha,
      lastRun,
      deployConfigured,
      deployInfo,
      source: m.source,
      enabled,
    };
  }));

  const allBugs = results.filter(r => r.enabled !== false).flatMap(r => r.pendingBugs || []);
  const queue = sortBugs(allBugs);
  const overview = { repos: results, queue, generatedAt: new Date().toISOString() };
  // cache — separate file so watchers don't fight over 400KB blob
  try { saveOverview(overview); } catch {}
  return overview;
}
