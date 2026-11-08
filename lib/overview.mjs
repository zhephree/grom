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

function mapScanFindingToBug(f) {
  return {
    id: f.id,
    repo: f.repo,
    title: `[scan:${f.category}] ${f.summary}`,
    body: f.summary + "\n\nEvidence: " + f.evidence,
    summary: f.summary,
    priority: 'none',
    isSecurityVulnerability: false,
    createdAt: f.createdAt ? new Date(f.createdAt).getTime() : Date.now(),
    url: '',
    filePath: f.file,
    source: 'scan',
    category: f.category,
    confidence: f.confidence,
    fingerprint: f.fingerprint,
    status: f.status,
    raw: f,
  };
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
        pendingBugs = await bugProvider.listBugs(m.fullName, { ...bugOpts, config, host: m.host || null, repoPath: m.path || null });
      } catch (e) { pendingBugs = []; pendingBugs._error = e.message; }
      // merge staged scan findings (local bugs) — keepPromoted shows promoted too (hybrid for Detail)
      // pr-open is hidden from queue (visible only via openPRs)
      // action:pr findings are never queued — they go straight to PR (staged is just the wait-queue for throttle/retry, not a queue item)
      let stagedScans = [];
      let prOpenScans = [];
      try {
        const { getScanConfig } = await import('./config.mjs');
        const scanCfg = getScanConfig(m.fullName, config);
        if (scanCfg && scanCfg.enabled) {
          const { readFindings } = await import('./scan/store.mjs');
          const all = readFindings(m.fullName);
          if (scanCfg.keepPromoted) {
            stagedScans = all.filter(f => f.status === 'staged' || f.status === 'promoted');
          } else {
            stagedScans = all.filter(f => f.status === 'staged');
          }
          prOpenScans = all.filter(f => f.status === 'pr-open');
          for (const f of stagedScans) {
            const catCfg = scanCfg.categories?.[f.category];
            // when action:pr the finding is a PR backlog item, not a queue bug — never show staged in the queue
            if (catCfg?.action === 'pr') continue;
            pendingBugs.push(mapScanFindingToBug(f));
          }
          // pr-open intentionally not pushed to pendingBugs (hidden from queue)
        }
      } catch {}
      try {
        const scmName = m.scm || config.defaults?.scm || config.repos?.[m.fullName]?.scm || 'github';
        const provider = getScmProvider(scmName);
        openPRs = await provider.listPRs(m.fullName, { config, host: m.host || null, repoPath: m.path || null });
      } catch (e) { openPRs = []; openPRs._error = e.message; }
      // auto-close scan findings whose PR is merged or closed without merge
      try {
        const findingsForAutoClose = [...stagedScans, ...prOpenScans];
        if (findingsForAutoClose.length && openPRs.length) {
          const { updateFindingStatus } = await import('./scan/store.mjs');
          for (const f of findingsForAutoClose) {
            const pr = openPRs.find(p => {
              const head = p.headRefName || p.branch || p.head_branch || '';
              return head === `fix/${f.id}` || head === f.id;
            });
            if (!pr) continue;
            const stateUpper = String(pr.state || '').toUpperCase();
            if (stateUpper === 'MERGED') {
              try {
                updateFindingStatus(m.fullName, f.id, 'fixed', { fixedAt: new Date().toISOString(), fixedByPR: pr.number || pr.id });
                // also remove from pendingBugs for this overview so it drops out immediately (staged case)
                pendingBugs = pendingBugs.filter(b => b.id !== f.id);
              } catch {}
              // also update history fingerprint to fixed
              try {
                const { readHistory } = await import('./scan/store.mjs');
                const hist = readHistory(m.fullName);
                if (hist.fingerprints[f.fingerprint]) {
                  hist.fingerprints[f.fingerprint].status = 'fixed';
                  hist.fingerprints[f.fingerprint].lastSeen = new Date().toISOString();
                  const { getScanPaths } = await import('./scan/store.mjs');
                  const fs = await import('node:fs');
                  const { historyPath } = getScanPaths(m.fullName);
                  try {
                    const data = JSON.stringify(hist, null, 2) + '\n';
                    const tmp = historyPath + '.tmp.' + process.pid;
                    fs.writeFileSync(tmp, data);
                    fs.renameSync(tmp, historyPath);
                  } catch {}
                }
              } catch {}
            } else if (f.status === 'pr-open' && stateUpper === 'CLOSED') {
              // closed without merge -> back to staged
              try {
                updateFindingStatus(m.fullName, f.id, 'staged', { closedWithoutMergeAt: new Date().toISOString(), lastManualClosePr: pr.number || pr.id, reason: 'closed-without-merge' });
                // remove stale skippedDueToManualPR if any
                // also update history back to staged
                try {
                  const { readHistory } = await import('./scan/store.mjs');
                  const hist = readHistory(m.fullName);
                  if (hist.fingerprints[f.fingerprint]) {
                    hist.fingerprints[f.fingerprint].status = 'staged';
                    hist.fingerprints[f.fingerprint].lastSeen = new Date().toISOString();
                    const { getScanPaths } = await import('./scan/store.mjs');
                    const fs = await import('node:fs');
                    const { historyPath } = getScanPaths(m.fullName);
                    const data = JSON.stringify(hist, null, 2) + '\n';
                    const tmp = historyPath + '.tmp.' + process.pid;
                    fs.writeFileSync(tmp, data);
                    fs.renameSync(tmp, historyPath);
                  }
                } catch {}
              } catch {}
            }
          }
        }
      } catch {}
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
      scm: m.scm || config.defaults?.scm || config.repos?.[m.fullName]?.scm || 'github',
      host: m.host || null,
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
  const baseline = opts.baseline || { detailMode: config?.defaults?.bugs === 'detail' };
  if (opts.detailRepos && !baseline.detailReposCount) baseline.detailReposCount = opts.detailRepos.length;
  const overview = { repos: results, queue, generatedAt: new Date().toISOString(), baseline };
  // cache — separate file so watchers don't fight over 400KB blob
  try { saveOverview(overview, { baseline, detailRepos: opts.detailRepos }); } catch {}
  return overview;
}
