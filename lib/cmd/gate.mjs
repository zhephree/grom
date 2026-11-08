import { ghPrView, deriveCi } from '../github.mjs';
import { reviewGateBlocked } from '../scm/base.mjs';

// Pure check shared by CLI greenGate and the dashboard merge path in
// lib/server.mjs. Opt-in: only blocks when the flag is on, the decision is
// CHANGES_REQUESTED (case-insensitive), and force isn't set.
export { reviewGateBlocked };

export async function greenGate(repo, prNumber, force, opts = {}) {
  if (force) return { ok: true, skipped: true };
  // opts.blockOnChangesRequested overrides config (tests); otherwise read the
  // repo's merge config so `devflow merge` and `devflow ship` gate identically.
  let block = opts.blockOnChangesRequested;
  if (block == null) {
    try {
      const { getMergeConfig, ensureDefaultConfig } = await import('../config.mjs');
      const cfg = opts.config || ensureDefaultConfig();
      block = getMergeConfig(repo, cfg).blockOnChangesRequested;
    } catch { block = false; }
  }
  try {
    const prInfo = await ghPrView(repo, prNumber);
    const stateUpper = String(prInfo.state || '').toUpperCase();
    if (stateUpper === 'MERGED') return { ok: true, alreadyMerged: true, state: prInfo.state };
    if (stateUpper === 'CLOSED') return { ok: false, error: `PR #${prNumber} is already closed (${prInfo.state}).`, state: prInfo.state, retryable: false };
    if (prInfo.isDraft) return { ok: false, error: `PR #${prNumber} is a draft — mark ready for review first (gh pr ready ${prNumber} --repo ${repo}) or use --force to override.`, state: prInfo.state, retryable: false };
    if (reviewGateBlocked(prInfo.reviewDecision, { blockOnChangesRequested: block, force })) {
      return { ok: false, code: 'CHANGES_REQUESTED', error: `PR #${prNumber} has requested changes — resolve the review or use --force to override.`, state: prInfo.state, reviewDecision: 'CHANGES_REQUESTED', retryable: false };
    }
    const ci = deriveCi(prInfo.statusCheckRollup);
    if (ci !== 'pass' && ci !== 'unknown') {
      const failing = (prInfo.statusCheckRollup || [])
        .filter(r => {
          const s = (r.conclusion || r.state || '').toUpperCase();
          return s === 'FAILURE' || s === 'FAILED' || s === 'ERROR' || s === 'TIMED_OUT' || s === 'STARTUP_FAILURE' || s === 'STALE' || s === 'CANCELLED';
        })
        .map(r => r.name || r.workflowName || 'unknown')
        .filter(Boolean);
      const pending = ci === 'pending' ? (prInfo.statusCheckRollup || [])
        .filter(r => {
          const s = (r.conclusion || r.state || '').toUpperCase();
          return s === 'PENDING' || s === 'IN_PROGRESS' || s === 'QUEUED' || s === 'WAITING' || s === 'ACTION_REQUIRED';
        })
        .map(r => r.name || r.workflowName || 'unknown') : [];
      const details = failing.length ? `Failing: ${failing.join(', ')}` : pending.length ? `Pending: ${pending.join(', ')}` : `CI ${ci}`;
      return { ok: false, error: `CI is ${ci} — not green. ${details}. Use --force to override.`, ci, failing, pending, state: prInfo.state };
    }
    return { ok: true, ci };
  } catch (e) {
    return { ok: false, error: `green gate fetch failed: ${e.message}`, fetchError: true };
  }
}
