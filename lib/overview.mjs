import { execFileLogged as execFileAsync } from './exec.mjs';
import fs from 'node:fs';
import { getBugSourceForRepo, getSupplementaryBugSourcesForRepo, filterSupplementaryBugs, getBugSource } from './bugs/base.mjs';
import { getIncludeGromIssues } from './config.mjs';
import { getScmForRepo, normalizePrState } from './scm/base.mjs';
import { sortBugs } from './priority.mjs';
import { isTerminalStatus } from './issues/status.mjs';
import { probeDeployedSha, probeDeployedShas } from './deploy.mjs';
import { getDeployConfigForEnv, getEnvironments } from './config.mjs';
import { loadState, saveOverview } from './state.mjs';
import { buildDeployCommands } from './deploy.mjs';
import { buildKeyTable } from './repo-keys.mjs';
import { derivePriorityForFinding, isSecurityFinding } from './scan/risk.mjs';
import { guidanceForSummary } from './scan/detectors/a11y.mjs';
import { detailScopeRepos } from './discover.mjs';
import { isApprovalDecisionStale } from './approvals.mjs';

// GROM-44 bitbucket fallback: no queue-when-green flag exists, so a
// qualifying PR that is still pending at creation can never be queued.
// Remember recent deferred attempts (failures) so a broken merge doesn't
// retry on every 60s overview poll. Successes leave OPEN and age out.
const deferredBbAttempts = new Map();
const DEFERRED_BB_TTL_MS = 6 * 60 * 60 * 1000;

async function getMainSha(repoPath) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'rev-parse', '--short', 'origin/main'], { timeout: 3000 });
    return stdout.trim();
  } catch { return null; }
}

/**
 * Drop accepted scan rows whose filed issue is already in the queue —
 * otherwise one bug renders as two rows (the stale staged entry plus the
 * real issue). Findings filed somewhere Grom doesn't list (e.g. a
 * Detail-hybrid target with no queue presence) are kept so they don't
 * vanish without a visible successor.
 */
export function dropAcceptedScanDupes(pendingBugs, stagedScans) {
  const queued = new Set(
    (pendingBugs || []).map(b => `${String(b?.repo || '').toLowerCase()}::${String(b?.id || '').toLowerCase()}`),
  );
  return (stagedScans || []).filter(f => {
    if (String(f?.status || '').toLowerCase() !== 'promoted') return true;
    const target = String(f?.promotedIssueId || '').trim();
    if (!target) return true;
    return !queued.has(`${String(f?.repo || '').toLowerCase()}::${target.toLowerCase()}`);
  });
}

export function mapScanFindingToBug(f) {
  // Triage fields: prefer what the scan stored, fall back to the
  // deterministic a11y guidance so old findings (staged before hints
  // existed) still explain themselves. Fingerprint is untouched.
  const guide = String(f?.category || '') === 'a11y' && f?.summary
    ? (guidanceForSummary(f.summary) || {})
    : {};
  const why = (typeof f?.why === 'string' && f.why.trim()) ? f.why.trim() : (guide.why || '');
  const fixHint = (typeof f?.fixHint === 'string' && f.fixHint.trim()) ? f.fixHint.trim() : (guide.fixHint || '');
  const testHint = (typeof f?.testHint === 'string' && f.testHint.trim()) ? f.testHint.trim() : (guide.testHint || '');
  return {
    id: f.id,
    repo: f.repo,
    title: `[scan:${f.category}] ${f.summary}`,
    body: f.summary + "\n\nEvidence: " + f.evidence,
    summary: f.summary,
    priority: derivePriorityForFinding(f),
    isSecurityVulnerability: isSecurityFinding(f),
    createdAt: f.createdAt ? new Date(f.createdAt).getTime() : Date.now(),
    url: '',
    filePath: f.file,
    source: 'scan',
    category: f.category,
    confidence: f.confidence,
    fingerprint: f.fingerprint,
    status: f.status,
    risk: f.risk || null,
    riskReason: f.riskReason || null,
    riskFactors: f.riskFactors || null,
    riskSource: f.riskSource || null,
    ...(why ? { why } : {}),
    ...(fixHint ? { fixHint } : {}),
    ...(testHint ? { testHint } : {}),
    raw: f,
  };
}

function touchHistoryStatus(historyPath, fingerprint, status) {
  try {
    const hist = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
    if (hist.fingerprints?.[fingerprint]) {
      hist.fingerprints[fingerprint].status = status;
      hist.fingerprints[fingerprint].lastSeen = new Date().toISOString();
      const tmp = historyPath + '.tmp.' + process.pid;
      fs.writeFileSync(tmp, JSON.stringify(hist, null, 2) + '\n');
      fs.renameSync(tmp, historyPath);
    }
  } catch {}
}

// Reconcile scan findings against the fetched PR list: auto-close merged /
// closed-without-merge, backfill PR numbers the monitor never recorded, and
// demote pr-open orphans (no number, old, no matching open head) to staged.
// Extracted so it can be unit-tested without network (buildOverview wires it).
export async function reconcileRepoScans(repoFullName, { stagedScans = [], prOpenScans = [], promotedScans = [], openPRs = [] } = {}) {
  const { updateFindingStatus, reconcilePrOpenOrphans, getScanPaths, canonicalKey } = await import('./scan/store.mjs');
  const fixedIds = [];
  const closedIds = [];
  const backfilledIds = [];
  const findingsForAutoClose = [...stagedScans, ...prOpenScans];
  if (findingsForAutoClose.length && openPRs.length) {
    for (const f of findingsForAutoClose) {
      const pr = openPRs.find(p => {
        const head = p.headRefName || p.branch || p.head_branch || '';
        return head === `fix/${f.id}` || head === f.id;
      });
      if (!pr) continue;
      const stateUpper = String(pr.state || '').toUpperCase();
      // backfill the PR number onto pr-open findings the monitor never
      // filled in (prNumber:null but the head is open on the remote).
      if (f.status === 'pr-open' && !f.prNumber && pr.number != null && stateUpper === 'OPEN') {
        try {
          updateFindingStatus(repoFullName, f.id, 'pr-open', { prNumber: pr.number, prUrl: pr.url || null, prPending: false, prMatchedAt: new Date().toISOString() });
          backfilledIds.push(f.id);
        } catch {}
        continue;
      }
      if (stateUpper === 'MERGED') {
        try {
          updateFindingStatus(repoFullName, f.id, 'fixed', { fixedAt: new Date().toISOString(), fixedByPR: pr.number || pr.id });
          fixedIds.push(f.id);
        } catch {}
        touchHistoryStatus(getScanPaths(repoFullName).historyPath, f.fingerprint, 'fixed');
      } else if (f.status === 'pr-open' && stateUpper === 'CLOSED') {
        // closed without merge -> the user rejected this fix (e.g. "don't
        // delete this file"). Dismiss, don't restage — otherwise the next
        // daemon tick re-opens a twin PR for the same issue. The dismissed
        // gate in stageFindings still allows a genuinely new finding (summary
        // diverged) back in.
        try {
          updateFindingStatus(repoFullName, f.id, 'dismissed', { dismissReason: 'pr-closed-without-merge', closedWithoutMergeAt: new Date().toISOString(), lastManualClosePr: pr.number || pr.id, reason: 'closed-without-merge' });
          closedIds.push(f.id);
        } catch {}
        touchHistoryStatus(getScanPaths(repoFullName).historyPath, f.fingerprint, 'dismissed');
        // also dismiss staged twins of the same canonical issue so a twin
        // staged alongside the pr-open finding can't open a follow-up PR
        // next tick. Distinct canonical keys in the same file are untouched.
        try {
          const closedCanon = canonicalKey(f);
          for (const s of (stagedScans || [])) {
            if (!s || s.id === f.id) continue;
            let twinCanon = '';
            try { twinCanon = canonicalKey(s); } catch {}
            if (twinCanon && closedCanon && twinCanon === closedCanon) {
              try {
                updateFindingStatus(repoFullName, s.id, 'dismissed', { dismissReason: 'pr-closed-without-merge', closedWithoutMergeAt: new Date().toISOString(), lastManualClosePr: pr.number || pr.id, reason: 'closed-without-merge-twin' });
                closedIds.push(s.id);
              } catch {}
              touchHistoryStatus(getScanPaths(repoFullName).historyPath, s.fingerprint, 'dismissed');
            }
          }
        } catch {}
      }
    }
  }
  // promoted findings point at a tracker issue (promotedIssueId, e.g.
  // gh-432), not a fix/ branch — the branch matcher above never fires for
  // them, so they sat in the queue forever after their issue closed. A
  // MERGED PR whose head is fix/<issueId> (the autofix branch convention)
  // or whose closes link resolves to it retires the finding. CLOSED
  // unmerged PRs don't count: the issue stays open.
  const promoted = [...(promotedScans || [])].filter(
    f => f && String(f.status || '').toLowerCase() === 'promoted' && f.promotedIssueId,
  );
  if (promoted.length && openPRs.length) {
    const mergedPRs = openPRs.filter(p => String(p.state || '').toUpperCase() === 'MERGED');
    for (const f of promoted) {
      if (fixedIds.includes(f.id) || closedIds.includes(f.id)) continue;
      const want = String(f.promotedIssueId).toLowerCase();
      const urlNum = String(f.promotedUrl || '').match(/\/(?:issues|pull|merge_requests)\/(\d+)/i)?.[1] || null;
      let hitPr = null;
      for (const pr of mergedPRs) {
        const head = pr.headRefName || pr.branch || pr.head_branch || '';
        if (head === `fix/${f.promotedIssueId}` || head === f.promotedIssueId) { hitPr = pr; break; }
        const linked = new Set();
        if (pr.linkedBugId) linked.add(String(pr.linkedBugId).toLowerCase());
        for (const id of pr.linkedIssueIds || []) linked.add(String(id).toLowerCase());
        if (linked.has(want)) { hitPr = pr; break; }
        if (urlNum && [...linked].some(id => id === urlNum || id.replace(/^(gh|gl|forgejo|grom)-/, '') === urlNum)) { hitPr = pr; break; }
        if (urlNum && pr.number != null && String(pr.number) === urlNum) { hitPr = pr; break; }
      }
      if (!hitPr) continue;
      try {
        updateFindingStatus(repoFullName, f.id, 'fixed', { fixedAt: new Date().toISOString(), fixedByPR: hitPr.number || hitPr.id });
        fixedIds.push(f.id);
      } catch {}
      touchHistoryStatus(getScanPaths(repoFullName).historyPath, f.fingerprint, 'fixed');
    }
  }
  // demote pr-open orphans: no PR number, old, and no matching open head.
  // Now that listPRs actually surfaces all open PRs, a null-number finding
  // with no matching head means the agent never opened the PR.
  let demotedIds = [];
  try {
    demotedIds = reconcilePrOpenOrphans(repoFullName, openPRs);
    if (demotedIds.length) {
      try {
        const { logPath } = getScanPaths(repoFullName);
        fs.appendFileSync(logPath, `[${new Date().toISOString()}] reconcile demoted ${demotedIds.length} pr-open orphan(s) to staged: ${demotedIds.join(', ')}\n`);
      } catch {}
    }
  } catch {}
  return { fixedIds, closedIds, backfilledIds, demotedIds };
}

export async function buildOverview(matched, config, opts = {}) {  // matched: [{fullName, path, scm, bugs, enabled}]
  // grom-54: one key table for the whole overview — collision fallback needs
  // every tracked repo in view, so this can't be built per repo
  const keyTable = buildKeyTable(matched.map(m => m.fullName), config);
  const results = await Promise.all(matched.map(async m => {
    const enabled = m.enabled !== false;
    let pendingBugs = [];
    let openPRs = [];
    // hoisted: the disabled path still reads these after the branch
    let mainShaP = Promise.resolve(null);
    let probesP = Promise.resolve(null);
    const deployEnvironments = getEnvironments(m.fullName, config);
    if (!enabled) {
      pendingBugs = []; pendingBugs._disabled = true;
      openPRs = []; openPRs._disabled = true;
    } else {
      // grom-113 step 5: the bug list, the PR list, the deploy probe and main's
      // head are four independent CLI spawns that used to run back to back.
      // Start the other three now so they overlap the bug fetch; each keeps its
      // own error isolation, so a dead spawn still only costs its own field.
      let scmProvider = null;
      const prsP = (async () => {
        try {
          scmProvider = getScmForRepo(m.fullName, config, { host: m.host || null, path: m.path || null });
          const prs = await scmProvider.listPRs({ config, host: m.host || null, repoPath: m.path || null });
          return { provider: scmProvider, prs };
        } catch (error) { return { provider: scmProvider, error }; }
      })();
      mainShaP = m.path ? getMainSha(m.path) : Promise.resolve(null);
      probesP = opts.skipDeployProbe ? Promise.resolve(null) : (async () => {
        try {
          if (deployEnvironments) {
            const shas = await probeDeployedShas(m.fullName, config, deployEnvironments, { path: m.path });
            return { deployedShas: shas, deployedSha: deployEnvironments.map(e => shas?.[e]).find(Boolean) || null };
          }
          return { deployedShas: null, deployedSha: await probeDeployedSha(m.fullName, config, null, { path: m.path }) };
        } catch { return { deployedShas: null, deployedSha: null }; }
      })();
      try {
        const { provider: bugProvider, opts: bugOpts, sourceName } = getBugSourceForRepo(m.fullName, config);
        pendingBugs = await bugProvider.listBugs({ ...bugOpts, config, host: m.host || null, repoPath: m.path || null });
        for (const b of pendingBugs) {
          try { if (b && typeof b === 'object' && !b.source) b.source = sourceName; } catch {}
        }
        // GH #117: opt-in supplementary SCM issues (e.g. primary detail, orphan gh issues).
        // Runs alongside primary (max not sum via allSettled), dedupes mirrors, never fails the repo.
        if (!opts.skipSecondary) {
          try {
            const supp = getSupplementaryBugSourcesForRepo(m.fullName, config, { host: m.host || null, path: m.path || null, priorityLabels: bugOpts.priorityLabels, labelFilter: bugOpts.labelFilter });
            if (supp.length) {
              const sets = await Promise.allSettled(supp.map(s => s.provider.listBugs({ ...s.opts, config, host: m.host || null, repoPath: m.path || null })));
              let secondaryBugs = [];
              let secErr = null;
              for (let i = 0; i < sets.length; i++) {
                const r = sets[i];
                if (r.status === 'fulfilled' && Array.isArray(r.value)) {
                  const sName = supp[i].sourceName;
                  for (const b of r.value) {
                    try { if (b && typeof b === 'object' && !b.source) b.source = sName; } catch {}
                    secondaryBugs.push(b);
                  }
                } else if (r.status === 'rejected') {
                  if (!secErr) secErr = r.reason;
                }
              }
              try {
                const { kept, suppressed } = filterSupplementaryBugs(pendingBugs, sourceName, secondaryBugs);
                for (const b of kept) pendingBugs.push(b);
                if (suppressed) pendingBugs._secondarySuppressed = (pendingBugs._secondarySuppressed || 0) + suppressed;
              } catch {}
              if (secErr) {
                try { pendingBugs._secondaryError = secErr?.message || String(secErr); } catch {}
              }
            }
          } catch {}
        }
        // grom union: always-visible local issues unless primary is grom
        if (sourceName !== 'grom') {
          try {
            if (getIncludeGromIssues(m.fullName, config)) {
              const g = getBugSource('grom', { config, repo: m.fullName });
              const r = await g.listBugs({ config, repoPath: m.path || null });
              if (Array.isArray(r)) {
                const seen = new Set(pendingBugs.map(b => String(b?.id || '').toLowerCase()));
                for (const b of r) { if (b?.id && !seen.has(String(b.id).toLowerCase())) { pendingBugs.push(b); seen.add(String(b.id).toLowerCase()); } }
              }
            }
          } catch {}
        }
      } catch (e) { pendingBugs = []; pendingBugs._error = e.message; }
      // merge staged scan findings (local bugs) — keepPromoted shows promoted too (hybrid for Detail)
      // pr-open is hidden from queue (visible only via openPRs)
      // action:pr findings are never queued — they go straight to PR (staged is just the wait-queue for throttle/retry, not a queue item)
      let stagedScans = [];
      let prOpenScans = [];
      let promotedScans = [];
      try {
        const { getScanConfig } = await import('./config.mjs');
        const scanCfg = getScanConfig(m.fullName, config);
        if (scanCfg && scanCfg.enabled) {
          const { readFindings } = await import('./scan/store.mjs');
          const { meetsMinSeverity } = await import('./scan/risk.mjs');
          const all = readFindings(m.fullName);
          // 'open' is a legacy status from a reopen bug (reopen wrote 'open'
          // instead of 'staged') — treat as staged so orphaned findings
          // reappear in the queue until their next close/reopen normalizes them.
          if (scanCfg.keepPromoted) {
            stagedScans = all.filter(f => f.status === 'staged' || f.status === 'promoted' || f.status === 'open');
          } else {
            stagedScans = all.filter(f => f.status === 'staged' || f.status === 'open');
          }
          prOpenScans = all.filter(f => f.status === 'pr-open');
          // promoted findings keep their own reconcile input regardless of
          // keepPromoted (which only gates queue display) — a merged fix PR
          // must retire them even when they never show.
          promotedScans = all.filter(f => f.status === 'promoted');
          for (const f of dropAcceptedScanDupes(pendingBugs, stagedScans)) {
            const catCfg = scanCfg.categories?.[f.category];
            // when action:pr the finding is a PR backlog item, not a queue bug — never show staged in the queue
            if (catCfg?.action === 'pr') continue;
            // already-stored finding below a later-added severity floor stays out of the queue
            if (!meetsMinSeverity(f.severity, catCfg?.minSeverity)) continue;
            pendingBugs.push(mapScanFindingToBug(f));
          }
          // pr-open intentionally not pushed to pendingBugs (hidden from queue)
        }
      } catch {}
      try {
        const { provider, prs, error } = await prsP;
        if (error) throw error;
        // openPRs is "all open + recent" (github fetches open 100 + all 30
        // merged) — dashboard filters state==OPEN, auto-close below needs
        // the MERGED/CLOSED tail. Never assume it holds every PR ever.
        openPRs = prs;
        // Effective linked bug: explicit detailBugId first, else first
        // "Closes #n" mapped to gh-N/gl-N/forgejo-N, else a canonical
        // keyed ref (GROM-GR-84) resolved via the repo key table. Attached
        // here so the cached overview (and every dashboard consumer) sees
        // closes-links without re-parsing bodies client-side.
        try {
          for (const pr of openPRs) {
            try {
              if (pr && typeof pr === 'object' && !pr.linkedBugId) pr.linkedBugId = pr.detailBugId || (typeof provider.prLinkedBugId === 'function' ? provider.prLinkedBugId(pr, { config, repo: m.fullName }) : null);
              if (pr && typeof pr === 'object' && !Array.isArray(pr.linkedIssueIds)) pr.linkedIssueIds = [];
            } catch {}
          }
        } catch {}
        try {
          const headToId = (pr) => {
            const h = pr.headRefName || pr.branch || pr.head_branch || '';
            if (String(h).startsWith('fix/scan-')) return String(h).slice(4);
            if (String(h).startsWith('scan-')) return String(h);
            return null;
          };
          let findingsMap = new Map();
          try {
            const { readFindings } = await import('./scan/store.mjs');
            for (const f of readFindings(m.fullName) || []) findingsMap.set(f.id, f);
          } catch {}
          if (!findingsMap.size) {
            for (const f of [...(prOpenScans || []), ...(stagedScans || [])]) findingsMap.set(f.id, f);
          }
          for (const pr of openPRs) {
            try {
              const fid = headToId(pr);
              if (!fid) continue;
              const f = findingsMap.get(fid);
              if (!f || !f.risk) continue;
              pr.risk = f.risk;
              if (f.riskReason) pr.riskReason = f.riskReason;
              if (Array.isArray(f.riskFactors)) pr.riskFactors = f.riskFactors;
              if (f.riskSource) pr.riskSource = f.riskSource;
            } catch {}
          }
        } catch {}
      } catch (e) { openPRs = []; openPRs._error = e.message; }
      // auto-close scan findings whose PR is merged or closed without merge,
      // backfill PR numbers the monitor never recorded, and demote orphans
      try {
        const reconciled = await reconcileRepoScans(m.fullName, { stagedScans, prOpenScans, promotedScans, openPRs });
        if (reconciled.fixedIds.length || reconciled.closedIds.length) {
          const done = new Set([...reconciled.fixedIds, ...reconciled.closedIds]);
          pendingBugs = pendingBugs.filter(b => !done.has(b.id));
        }
        // GROM-44: overview backfill watcher — scan PRs whose number only
        // becomes known here (async monitor) still get auto-merge. Fail-open.
        try {
          const { maybeAutoMergeByRisk } = await import('./tasks/handlers/merge.mjs');
          for (const id of (reconciled.backfilledIds || [])) {
            try {
              const pr = (openPRs || []).find((p) => {
                const h = p.headRefName || p.branch || p.head_branch || '';
                return h === `fix/${id}` || h === id;
              });
              if (!pr) continue;
              await maybeAutoMergeByRisk(m.fullName, pr, config);
            } catch {}
          }
        } catch {}
        // GROM-44 bitbucket fallback: no queue-when-green flag exists, so a
        // qualifying PR that was pending at creation can never be queued.
        // Sweep once per overview: merge immediately when now green. Bounded
        // to bitbucket repos with the threshold on and risk-scored PRs, and
        // only when the cached view already says pass (the helper re-verifies
        // via getPR before merging). Failures are remembered briefly.
        try {
          const { getMergeConfig } = await import('./config.mjs');
          const threshold = String(getMergeConfig(m.fullName, config).autoMergeRisk || 'off').toLowerCase();
          if (threshold && threshold !== 'off') {
            const scmProvider = getScmForRepo(m.fullName, config, { host: m.host || null, path: m.path || null });
            if (scmProvider && String(scmProvider.name || '').toLowerCase() === 'bitbucket') {
              const { isRiskAllowed } = await import('./scan/risk.mjs');
              const now = Date.now();
              for (const [k, ts] of [...deferredBbAttempts.entries()]) {
                if (now - ts > DEFERRED_BB_TTL_MS || deferredBbAttempts.size > 500) deferredBbAttempts.delete(k);
              }
              const { maybeAutoMergeByRisk: maybeAutoMerge } = await import('./tasks/handlers/merge.mjs');
              for (const pr of (openPRs || [])) {
                try {
                  if (!pr || typeof pr !== 'object') continue;
                  if (normalizePrState(pr.state) !== 'OPEN') continue;
                  if (pr.isDraft) continue;
                  if (!pr.risk || !isRiskAllowed(pr.risk, threshold)) continue;
                  let ci = String(pr.ci || '').toLowerCase();
                  if (!ci || ci === 'unknown') {
                    try { ci = String(scmProvider.deriveCi ? scmProvider.deriveCi(pr.statusCheckRollup ?? pr) : 'unknown').toLowerCase(); } catch {}
                  }
                  if (ci !== 'pass') continue;
                  const key = `${m.fullName}#${pr.number ?? pr.id}`;
                  if (deferredBbAttempts.has(key)) continue;
                  deferredBbAttempts.set(key, now);
                  await maybeAutoMerge(m.fullName, pr, config, { provider: scmProvider });
                } catch {}
              }
            }
          }
        } catch {}
      } catch {}
      // Agent claim follows the work: an open PR linked to an agent-claimed
      // in_progress issue moves it to in_review and drops the claim, so the
      // queue stops showing the agent spinner once review starts. Covers PRs
      // created outside the dashboard (CLI/gh directly). Fail-open, patched
      // in place so this same response already shows in_review. Scan
      // findings keep their own lifecycle.
      try {
        const { releaseAgentClaimsOnPrLink } = await import('./issues/pr-link.mjs');
        const scmProvider = getScmForRepo(m.fullName, config, { host: m.host || null, path: m.path || null });
        await releaseAgentClaimsOnPrLink(m.fullName, { bugs: pendingBugs, openPRs, provider: scmProvider, config });
      } catch {}
    }
    let recentlyClosedBugs = [];
    try {
      const { getIssueStore } = await import('./issues/store.mjs');
      const gStore = getIssueStore(m.fullName);
      const all = gStore.listIssues();
      const closed = all.filter(i => isTerminalStatus(i.status || 'open'));
      closed.sort((a,b) => new Date(b.closedAt || b.updatedAt || b.createdAt || 0) - new Date(a.closedAt || a.updatedAt || a.createdAt || 0));
      const toBug = (issue) => ({
        id: issue.id, repo: issue.repo || m.fullName, title: issue.title || '', body: issue.body || '',
        summary: issue.body || '', priority: issue.priority || 'none',
        isSecurityVulnerability: (issue.labels || []).some(l => String(typeof l === 'string' ? l : l.name || '').toLowerCase() === 'security'),
        createdAt: issue.createdAt ? new Date(issue.createdAt).getTime() : Date.now(),
        created_at: issue.createdAt, updatedAt: issue.updatedAt, closedAt: issue.closedAt,
        url: issue.url || '', filePath: '', status: issue.status || 'open',
        labels: issue.labels || [], source: 'grom', raw: issue,
      });
      recentlyClosedBugs = closed.slice(0, 5).map(toBug);
    } catch {}
    const mainSha = await mainShaP;
    let deployedSha = null;
    let deployedShas = null;
    const probed = await probesP;
    if (probed) {
      deployedSha = probed.deployedSha;
      deployedShas = probed.deployedShas;
    }
    const state = loadState();
    const lastRun = state.lastRun?.[m.fullName] || null;
    // release tags: resolve the exact tag on each deployed sha (best-effort,
    // local tags only — no fetch in the poll loop, so a just-pushed tag can
    // lag until the next fetch; absence of a tag is data, never an error)
    let deployedTag = null;
    let deployedTags = null;
    let deployedTagLists = null;
    if (!opts.skipDeployProbe && m.path) {
      try {
        const { resolveTagForSha } = await import('./git/tags.mjs');
        const shas = deployedShas || (deployedSha ? { default: deployedSha } : null);
        if (shas) {
          deployedTags = {};
          deployedTagLists = {};
          for (const [env, sha] of Object.entries(shas)) {
            if (!sha) continue;
            const r = await resolveTagForSha(m.path, sha);
            if (r) {
              deployedTags[env] = r.current;
              deployedTagLists[env] = r.all;
            }
          }
          if (!Object.keys(deployedTags).length) deployedTags = null;
          if (!Object.keys(deployedTagLists).length) deployedTagLists = null;
        }
      } catch { deployedTags = null; deployedTagLists = null; }
    }
    if (deployedSha) {
      try {
        const match = Object.entries(deployedShas || {}).find(([, s]) => s === deployedSha);
        if (match && deployedTags && deployedTags[match[0]]) deployedTag = deployedTags[match[0]];
      } catch {}
    }
    const repoDeployCfg = config.repos?.[m.fullName];
    const deployConfigured = !!(repoDeployCfg?.deploy || (repoDeployCfg?.deployByEnv && Object.keys(repoDeployCfg.deployByEnv).length) || config.defaults?.deploy || (config.defaults?.deployByEnv && Object.keys(config.defaults.deployByEnv).length));
    const deployInfo = buildDeployCommands(m.fullName, config);
    // env-only configs keep `deploy` unset, so the legacy single-target
    // deployInfo is null — the dashboard still needs each env's command to
    // show what a run does (and to stop claiming "no deploy configured").
    const deployInfos = {};
    for (const env of deployEnvironments || []) {
      const info = buildDeployCommands(m.fullName, config, env);
      if (info) deployInfos[env] = info;
    }
    return {
      repo: m.fullName,
      // grom-54: reference key — explicit repos[repo].key or a derived display
      // chip (collision fallback handled by the table build above)
      key: keyTable.byRepo.get(m.fullName) || null,
      path: m.path,
      scm: m.scm || config.defaults?.scm || config.repos?.[m.fullName]?.scm || 'github',
      host: m.host || null,
      pendingBugs,
      recentlyClosedBugs,
      openPRs,
      mainSha,
      deployedSha,
      deployedTag,
      deployedShas,
      deployedTags,
      deployedTagLists,
      deployEnvironments,
      lastRun,
      deployConfigured,
      deployInfo,
      deployInfos,
      source: m.source,
      enabled,
    };
  }));

  try {
    const decisions = loadState().approvals || {};
    for (const r of results) for (const p of r.openPRs || []) {
      const d = decisions[`${r.repo}#${p.number ?? p.id}`];
      if (d) p.approvalDecision = { ...d, stale: isApprovalDecisionStale(d, p) };
    }
  } catch {}
  const allBugs = results.filter(r => r.enabled !== false).flatMap(r => r.pendingBugs || []);
  const queue = sortBugs(allBugs);
  const baseline = opts.baseline || { detailMode: config?.defaults?.bugs === 'detail' };
  if (opts.detailRepos && !baseline.detailReposCount) baseline.detailReposCount = opts.detailRepos.length;
  const overview = { repos: results, queue, generatedAt: new Date().toISOString(), baseline };
  // cache — separate file so watchers don't fight over 400KB blob
  const scopeRepos = opts.detailRepos ? detailScopeRepos(opts.detailRepos, config) : undefined;
  try { saveOverview(overview, { baseline, detailRepos: scopeRepos }); } catch {}
  return overview;
}
