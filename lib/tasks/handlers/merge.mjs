import { ensureDefaultConfig, getMergeConfig } from '../../config.mjs';
import { ghPrMerge } from '../../github.mjs';
import { reviewGateBlocked, isTransientMergeError, prLinkedBugId } from '../../scm/base.mjs';

// GitHub semantics: a merged PR with a closing keyword (Closes/Fixes grom-9,
// Closes #123) auto-resolves the linked bug. Merge stays ok:true even when
// the follow-up close fails — the failure surfaces as closeWarning.
export async function autoCloseLinkedBug({ repo, pr }, inject = {}) {
	try {
		let provider = inject.provider || null;
		if (!provider) {
			const { resolveScmForRepo } = await import('./close.mjs');
			({ provider } = await resolveScmForRepo(repo));
		}
		let view = null;
		try { view = await provider.getPR(repo, String(pr)); } catch { return null; }
		const v = Array.isArray(view) ? view[0] : view;
		let bugId = null;
		try {
			bugId = typeof provider.prLinkedBugId === 'function' ? provider.prLinkedBugId(v) : prLinkedBugId(v, provider);
		} catch { bugId = null; }
		if (!bugId) return null;
		if (typeof inject.closeFn === 'function') {
			const closeResult = await inject.closeFn(bugId, 'resolved', { repo });
			return { linkedBugId: bugId, closeResult };
		}
		const { closeBugAndIssues } = await import('../../close.mjs');
		const closeResult = await closeBugAndIssues(bugId, 'resolved', { repo });
		return { linkedBugId: bugId, closeResult };
	} catch (e) {
		return { linkedBugId: null, closeWarning: `linked bug auto-close failed: ${String(e.message || e).slice(0, 300)}` };
	}
}

// Shared with lib/server.mjs (which imports attemptSingleMerge) and
// lib/tasks/run.mjs (background merge workers). Verbatim move of the
// server's merge gate + 504-unicorn re-check — both callers share the
// same CI/conflict/review behavior.
export async function attemptSingleMerge({ repo, pr, strategy, force, deleteBranch, auto }) {
  const config = ensureDefaultConfig();
  const strat = strategy || getMergeConfig(repo, config).strategy;
  const wantAuto = !!auto;
  if (!force) {
    try {
      const { ghPrView, deriveCi, rollupState } = await import('../../github.mjs');
      const prInfo = await ghPrView(repo, pr);
      const stateUpper = String(prInfo.state || '').toUpperCase();
      if (stateUpper === 'MERGED') {
        return { ok: true, alreadyMerged: true, state: prInfo.state, strategy: strat, repo, pr };
      }
      if (stateUpper === 'CLOSED') {
        return { ok: false, error: `PR #${pr} is already closed (${prInfo.state}).`, state: prInfo.state, retryable: false, repo, pr };
      }
      if (prInfo.isDraft) {
        return { ok: false, error: `PR #${pr} is a draft — mark ready for review first (gh pr ready ${pr} --repo ${repo}) or use force to override.`, state: prInfo.state, retryable: false, repo, pr };
      }
      // opt-in CHANGES_REQUESTED gate (defaults.merge / repos[repo].merge blockOnChangesRequested)
      if (reviewGateBlocked(prInfo.reviewDecision, { blockOnChangesRequested: getMergeConfig(repo, config).blockOnChangesRequested, force })) {
        return { ok: false, code: 'CHANGES_REQUESTED', error: `PR #${pr} has requested changes — resolve the review or use force to override.`, state: prInfo.state, reviewDecision: 'CHANGES_REQUESTED', retryable: false, repo, pr };
      }
      const ci = deriveCi(prInfo.statusCheckRollup);
      if (String(prInfo.mergeable || '').toUpperCase() === 'CONFLICTING') {
        return { ok: false, error: `PR #${pr} has merge conflicts — resolve before merge. Use force to override.`, state: prInfo.state, mergeable: prInfo.mergeable, ci, repo, pr, retryable: false };
      }
      if (ci !== 'pass' && ci !== 'unknown') {
        const failing = (prInfo.statusCheckRollup || [])
          .filter(r => {
            const s = rollupState(r);
            return s === 'FAILURE' || s === 'FAILED' || s === 'ERROR' || s === 'TIMED_OUT' || s === 'STARTUP_FAILURE' || s === 'STALE' || s === 'CANCELLED';
          })
          .map(r => r.name || r.workflowName || 'unknown')
          .filter(Boolean);
        const pending = ci === 'pending' ? (prInfo.statusCheckRollup || [])
          .filter(r => {
            const s = rollupState(r);
            return s === 'PENDING' || s === 'IN_PROGRESS' || s === 'QUEUED' || s === 'WAITING' || s === 'ACTION_REQUIRED';
          })
          .map(r => r.name || r.workflowName || 'unknown') : [];
        // "merge when green": pending CI + auto flag queues GitHub-native
        // auto-merge instead of failing — GitHub merges the moment checks pass.
        // Failing CI still errors (auto-merge would never succeed).
        if (!(wantAuto && ci === 'pending')) {
          const details = failing.length ? `Failing: ${failing.join(', ')}` : pending.length ? `Pending: ${pending.join(', ')}` : `CI ${ci}`;
          // pending CI is transient — a later retry may find it green
          return { ok: false, error: `CI is ${ci} — not green. ${details}. Use force to override.`, ci, failing, pending, state: prInfo.state, repo, pr, retryable: ci === 'pending' };
        }
      }
    } catch (gateErr) {
      if (gateErr && gateErr._sent) throw gateErr;
    }
  } else {
    // force=true: still check for already merged/closed to return friendly
    try {
      const { ghPrView } = await import('../../github.mjs');
      const prInfo = await ghPrView(repo, pr);
      const stateUpper = String(prInfo.state || '').toUpperCase();
      if (stateUpper === 'MERGED') return { ok: true, alreadyMerged: true, state: prInfo.state, strategy: strat, repo, pr };
      if (stateUpper === 'CLOSED') return { ok: false, error: `PR #${pr} is already closed (${prInfo.state}).`, state: prInfo.state, retryable: false, repo, pr };
    } catch {}
  }
  try {
    const result = await ghPrMerge(repo, pr, strat, { deleteBranch: !!deleteBranch, auto: wantAuto });
    if (wantAuto) {
      // when CI was pending the --auto flag queues rather than merges;
      // surface that so the client can show a waiting state. When CI was
      // already green GitHub merges immediately (no queue).
      try {
        const { ghPrView } = await import('../../github.mjs');
        const after = await ghPrView(repo, pr);
        if (String(after?.state || '').toUpperCase() !== 'MERGED' && (after?.autoMergeRequest || after?.autoMergeEnabled)) {
          return { ok: true, autoQueued: true, strategy: strat, result, repo, pr };
        }
      } catch {}
    }
    return { ok: true, strategy: strat, result, repo, pr };
  } catch (e) {
    const out = (e.stdout || '').toString();
    const errStr = (e.stderr || '').toString();
    const raw = (out + '\n' + errStr).trim() || (e.message || String(e));
    const isTransient = isTransientMergeError(raw);
    try {
      const { ghPrView } = await import('../../github.mjs');
      const prInfo = await ghPrView(repo, pr);
      if (String(prInfo.state||'').toUpperCase() === 'MERGED') {
        return { ok: true, alreadyMerged: true, state: prInfo.state, strategy: strat, warning: isTransient ? 'GitHub returned a transient error but PR is now merged — treating as success.' : undefined, repo, pr };
      }
      if (String(prInfo.state||'').toUpperCase() === 'CLOSED') {
        return { ok: false, error: `PR #${pr} is already closed (${prInfo.state}).`, state: prInfo.state, retryable: false, repo, pr };
      }
    } catch {}
    // prefer parsed detail message if present (e.g. draft)
    let parsedFriendly = null;
    try { const j = JSON.parse(out); if (j?.details?.message) parsedFriendly = j.details.message; else if (j?.message) parsedFriendly = j.message; } catch {}
    if (!parsedFriendly && /is a draft/i.test(e.message || '')) parsedFriendly = e.message;
    if (parsedFriendly) {
      const stripped = parsedFriendly.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      return { ok: false, error: stripped.slice(0, 900), raw: raw.slice(0, 3000), retryable: false, repo, pr };
    }
    const stripped = raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    const friendly = isTransient
      ? `GitHub hiccup (transient) — GitHub didn't respond properly. The PR may have still merged. Refresh the page and check https://github.com/${repo}/pull/${pr} ; if it's still open, retry in a few seconds.`
      : stripped.slice(0, 900) || 'Merge failed';
    return { ok: false, error: friendly, raw: raw.slice(0, 3000), retryable: isTransient || /timeout/i.test(raw), repo, pr };
  }
}
