import { ensureDefaultConfig, getMergeConfig } from '../../config.mjs';
import { reviewGateBlocked, isTransientMergeError, prLinkedBugId, normalizePrState } from '../../scm/base.mjs';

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
//
// Provider-aware: the gate reads provider.getPR and merges via
// provider.mergePR (auto passes through to the provider's queue-when-green
// flag). GitHub behavior is unchanged — same messages, same codes.
function gateFields(view, provider) {
  const v = (Array.isArray(view) ? view[0] : view) || {};
  const state = normalizePrState(v.state);
  const isDraft = !!(
    v.isDraft ?? v.draft ?? v.work_in_progress ?? v.workInProgress ??
    /^(draft|wip)\s*:/i.test(v.title || '')
  );
  let mergeable = v.mergeable ?? v.detailed_merge_status ?? v.merge_status ?? v.mergeable_state ?? null;
  if (typeof mergeable === 'boolean') mergeable = mergeable ? 'MERGEABLE' : 'CONFLICTING';
  const mUp = String(mergeable ?? '').toUpperCase();
  const conflicting = mUp === 'CONFLICTING' || mUp === 'CONFLICT' || mUp === 'CANNOT_BE_MERGED' || v.has_conflicts === true;
  let ci = 'unknown';
  try {
    if (typeof provider?.deriveCi === 'function') ci = provider.deriveCi(v.statusCheckRollup ?? v) || 'unknown';
  } catch { ci = 'unknown'; }
  return { v, state, isDraft, reviewDecision: v.reviewDecision ?? null, mergeable, conflicting, ci };
}

function ciBreakdown(view, ci) {
  const arr = Array.isArray(view?.statusCheckRollup) ? view.statusCheckRollup : [];
  const st = (r) => String(r?.conclusion || r?.status || r?.state || '').toUpperCase();
  const FAIL = new Set(['FAILURE', 'FAILED', 'ERROR', 'TIMED_OUT', 'STARTUP_FAILURE', 'STALE', 'CANCELLED']);
  const PEND = new Set(['PENDING', 'IN_PROGRESS', 'QUEUED', 'WAITING', 'ACTION_REQUIRED', 'RUNNING', 'CREATED']);
  const names = (r) => r?.name || r?.workflowName || r?.job_name || 'unknown';
  const failing = arr.filter((r) => FAIL.has(st(r))).map(names).filter(Boolean);
  const pending = ci === 'pending' ? arr.filter((r) => PEND.has(st(r))).map(names).filter(Boolean) : [];
  return { failing, pending };
}

export async function attemptSingleMerge({ repo, pr, strategy, force, deleteBranch, auto }, inject = {}) {
  const config = ensureDefaultConfig();
  const strat = strategy || getMergeConfig(repo, config).strategy;
  const wantAuto = !!auto;
  let provider = inject.provider || null;
  if (!provider) {
    const { resolveScmForRepo } = await import('./close.mjs');
    ({ provider } = await resolveScmForRepo(repo));
  }
  const scm = String(provider?.name || '').toLowerCase();
  const isGithub = scm === 'github';
  const loadView = async () => {
    const view = await provider.getPR(repo, String(pr));
    return Array.isArray(view) ? view[0] : view;
  };
  if (!force) {
    try {
      const v = await loadView();
      const g = gateFields(v, provider);
      if (g.state === 'MERGED') {
        return { ok: true, alreadyMerged: true, state: v.state, strategy: strat, repo, pr };
      }
      if (g.state === 'CLOSED') {
        return { ok: false, error: `PR #${pr} is already closed (${v.state}).`, state: v.state, retryable: false, repo, pr };
      }
      if (g.isDraft) {
        const hint = isGithub
          ? `PR #${pr} is a draft — mark ready for review first (gh pr ready ${pr} --repo ${repo}) or use force to override.`
          : `PR #${pr} is a draft — mark ready for review first or use force to override.`;
        return { ok: false, error: hint, state: v.state, retryable: false, repo, pr };
      }
      // opt-in CHANGES_REQUESTED gate (defaults.merge / repos[repo].merge blockOnChangesRequested)
      if (reviewGateBlocked(g.reviewDecision, { blockOnChangesRequested: getMergeConfig(repo, config).blockOnChangesRequested, force })) {
        return { ok: false, code: 'CHANGES_REQUESTED', error: `PR #${pr} has requested changes — resolve the review or use force to override.`, state: v.state, reviewDecision: 'CHANGES_REQUESTED', retryable: false, repo, pr };
      }
      if (g.conflicting) {
        return { ok: false, error: `PR #${pr} has merge conflicts — resolve before merge. Use force to override.`, state: v.state, mergeable: g.mergeable, ci: g.ci, repo, pr, retryable: false };
      }
      if (g.ci !== 'pass' && g.ci !== 'unknown') {
        const { failing, pending } = ciBreakdown(v, g.ci);
        // "merge when green": pending CI + auto flag queues provider-native
        // auto-merge instead of failing — the provider merges the moment
        // checks pass. Failing CI still errors (auto-merge would never succeed).
        if (!(wantAuto && g.ci === 'pending')) {
          const details = failing.length ? `Failing: ${failing.join(', ')}` : pending.length ? `Pending: ${pending.join(', ')}` : `CI ${g.ci}`;
          // pending CI is transient — a later retry may find it green
          return { ok: false, error: `CI is ${g.ci} — not green. ${details}. Use force to override.`, ci: g.ci, failing, pending, state: v.state, repo, pr, retryable: g.ci === 'pending' };
        }
      }
    } catch (gateErr) {
      if (gateErr && gateErr._sent) throw gateErr;
    }
  } else {
    // force=true: still check for already merged/closed to return friendly
    try {
      const v = await loadView();
      const stateUpper = normalizePrState(v?.state);
      if (stateUpper === 'MERGED') return { ok: true, alreadyMerged: true, state: v.state, strategy: strat, repo, pr };
      if (stateUpper === 'CLOSED') return { ok: false, error: `PR #${pr} is already closed (${v.state}).`, state: v.state, retryable: false, repo, pr };
    } catch {}
  }
  try {
    const result = await provider.mergePR(repo, String(pr), strat, { deleteBranch: !!deleteBranch, auto: wantAuto });
    if (wantAuto) {
      // when CI was pending the auto flag queues rather than merges;
      // surface that so the client can show a waiting state. When CI was
      // already green the provider merges immediately (no queue).
      try {
        const after = await loadView();
        if (normalizePrState(after?.state) !== 'MERGED' && (isGithub ? (after?.autoMergeRequest || after?.autoMergeEnabled) : true)) {
          return { ok: true, autoQueued: true, strategy: strat, result, repo, pr };
        }
      } catch {}
    }
    return { ok: true, strategy: strat, result, repo, pr };
  } catch (e) {
    // bitbucket has no per-PR queue flag — loud, never silent immediate-merge
    if (e?.code === 'AUTO_MERGE_UNSUPPORTED') {
      return { ok: false, code: 'AUTO_MERGE_UNSUPPORTED', error: e.message, retryable: false, repo, pr };
    }
    const out = (e.stdout || '').toString();
    const errStr = (e.stderr || '').toString();
    const raw = (out + '\n' + errStr).trim() || (e.message || String(e));
    const isTransient = isTransientMergeError(raw);
    try {
      const v = await loadView();
      if (normalizePrState(v?.state) === 'MERGED') {
        return { ok: true, alreadyMerged: true, state: v.state, strategy: strat, warning: isTransient ? 'GitHub returned a transient error but PR is now merged — treating as success.' : undefined, repo, pr };
      }
      if (normalizePrState(v?.state) === 'CLOSED') {
        return { ok: false, error: `PR #${pr} is already closed (${v.state}).`, state: v.state, retryable: false, repo, pr };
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
      ? (isGithub
        ? `GitHub hiccup (transient) — GitHub didn't respond properly. The PR may have still merged. Refresh the page and check https://github.com/${repo}/pull/${pr} ; if it's still open, retry in a few seconds.`
        : `Transient provider hiccup — ${scm || 'scm'} didn't respond properly. The MR may have still merged. Refresh the page and check ${repo}#${pr}; if it's still open, retry in a few seconds.`)
      : stripped.slice(0, 900) || 'Merge failed';
    return { ok: false, error: friendly, raw: raw.slice(0, 3000), retryable: isTransient || /timeout/i.test(raw), repo, pr };
  }
}
