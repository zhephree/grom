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
			const linkOpts = { repo };
			try { linkOpts.config = ensureDefaultConfig(); } catch {}
			bugId = typeof provider.prLinkedBugId === 'function' ? provider.prLinkedBugId(v, linkOpts) : prLinkedBugId(v, provider, linkOpts);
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

// Best-effort worktree cleanup after a merge closed its linked bug. Never
// touches a worktree a running autofix job still holds; same keep rules as
// ship (dirty / git-refused worktrees stay).
export async function autoCleanupAfterMerge({ repo, bugId }, inject = {}) {
	if (!bugId) return { skipped: true, reason: 'no bug id' };
	try {
		const { isJobRunning } = await import('../../autofix.mjs');
		if (isJobRunning(bugId)) return { skipped: true, reason: 'job running' };
	} catch {}
	try {
		const cleanupFn = inject.cleanupFn || (await import('../../clean.mjs')).cleanupWorktreeAfterShip;
		return await cleanupFn({ repo, bugId, dryRun: false });
	} catch (e) {
		return { error: e.message || String(e) };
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

// GitHub computes mergeability asynchronously: right after a base moves,
// gh can report MERGEABLE (or UNKNOWN) for a PR the merge API then refuses
// as not-mergeable. When the merge itself fails with conflict wording, stamp
// the result CONFLICTING so the list can flip the row immediately instead of
// waiting for GitHub to recompute.
function mergeFailureLooksConflicting(raw) {
	const s = String(raw || '');
	if (/is a draft/i.test(s)) return false;
	return /not mergeable|merge conflict|has conflicts|conflicting|conflicts with/i.test(s);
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

// Shape of a failed merge item stored on a background task: keeps the gate's
// verdict (code, stale-base files/commits, retry hint) so the dashboard can
// flag the PR after a background merge — same fields the blocking
// /api/merge response hands the client.
export function mergeFailureItem(r, repo, pr) {
  const stale = r?.staleBase && typeof r.staleBase === 'object' ? r.staleBase : null;
  return {
    repo,
    pr: String(pr),
    status: 'failed',
    error: r?.error || 'merge failed',
    ...(r?.code ? { code: r.code } : {}),
    ...(r?.raw ? { raw: String(r.raw).slice(0, 3000) } : {}),
    ...(r?.retryable !== undefined ? { retryable: !!r.retryable } : {}),
    ...(stale ? { staleBase: { ...stale, detail: Array.isArray(stale.detail) ? stale.detail.slice(0, 10) : [] } } : {}),
    ...(r?.mergeable ? { mergeable: r.mergeable } : {}),
    ...(r?.ci ? { ci: r.ci } : {}),
    ...(r?.state ? { state: r.state } : {}),
  };
}

// Open PRs in the same repo whose base branch is `head` — deleting the parent
// branch closes them on the host (how a stacked child PR got auto-closed when
// its parent branch merged + deleted). Lookup failure fails open: the caller's
// overview warning still showed, and an unavailable PR list shouldn't block a
// normal merge.
async function openChildPrs(provider, repo, head, selfPr) {
  if (!head || typeof provider?.listPRs !== 'function') return [];
  const prs = await provider.listPRs(repo, { openOnly: true });
  return (Array.isArray(prs) ? prs : [])
    .filter((p) => p && String(p.state || 'OPEN').toUpperCase() === 'OPEN'
      && String(p.number) !== String(selfPr)
      && String(p.baseRefName || '') === head)
    .map((p) => ({ number: p.number ?? null, title: String(p.title || '').slice(0, 160), headRefName: p.headRefName || null, url: p.url || null }));
}

export async function attemptSingleMerge({ repo, pr, strategy, force, deleteBranch, auto, staleBaseReason, allowDeleteParentBranch }, inject = {}) {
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
  let gateView = null;
  if (!force) {
    try {
      const v = await loadView();
      gateView = v;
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
      try {
        const { checkApprovals } = await import('../../approvals.mjs');
        const ap = await checkApprovals({ repo, pr, view: v, provider, config, force: false });
        if (ap && ap.ok === false) return { ok: false, code: ap.code, error: ap.error, approval: ap.decision, state: v.state, retryable: false, repo, pr };
      } catch {}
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
      gateView = v;
      const stateUpper = normalizePrState(v?.state);
      if (stateUpper === 'MERGED') return { ok: true, alreadyMerged: true, state: v.state, strategy: strat, repo, pr };
      if (stateUpper === 'CLOSED') return { ok: false, error: `PR #${pr} is already closed (${v.state}).`, state: v.state, retryable: false, repo, pr };
    } catch {}
  }
  // Stale-base guard: a conflict resolution that took whole old files reverts
  // target-side commits. force alone is not enough to wave it through — the
  // override needs a written reason, because it drops landed commits.
  let staleBaseOverride = null;
  if (!inject.skipStaleBase) {
    const { staleBaseGate } = await import('../../git/stale-base.mjs');
    const stale = await staleBaseGate({
      repo,
      pr,
      base: gateView?.baseRefName,
      head: gateView?.headRefName,
      config,
      repoPath: inject.repoPath,
    });
    if (stale.ok === false) {
      const reason = String(staleBaseReason || '').trim();
      if (!force || reason.length < 10) {
        const needsReason = !!force;
        return {
          ok: false,
          code: needsReason ? 'STALE_BASE_REASON_REQUIRED' : 'STALE_BASE',
          error: needsReason
            ? `${stale.error}\n\nOverriding needs a reason of at least 10 characters — it is kept with the merge.`
            : stale.error,
          state: gateView?.state,
          staleBase: {
            files: stale.files,
            checked: stale.checked,
            base: gateView?.baseRefName || null,
            detail: (stale.flagged || []).slice(0, 20),
          },
          repo,
          pr,
          retryable: false,
        };
      }
      staleBaseOverride = { reason, files: stale.files };
    }
  }
  // Deleting a branch other open PRs target would close those stacked PRs on
  // the host — refuse until the caller explicitly confirms the deletion.
  if (deleteBranch && !allowDeleteParentBranch) {
    try {
      const head = gateView?.headRefName || (await loadView())?.headRefName;
      if (head) {
        const children = await openChildPrs(provider, repo, head, pr);
        if (children.length) {
          const refs = children.slice(0, 5).map((c) => `#${c.number ?? '?'}${c.title ? ` ${c.title}` : ''}`).join(', ');
          return {
            ok: false,
            code: 'DELETE_PARENT_BRANCH',
            error: `Deleting branch ${head} will close ${children.length} open PR${children.length === 1 ? '' : 's'} based on it (${refs}). Merge without deleting the branch, or confirm deleting it (allowDeleteParentBranch: true).`,
            deleteParentBranch: { branch: head, children },
            retryable: false,
            repo,
            pr,
          };
        }
      }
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
          return { ok: true, autoQueued: true, strategy: strat, result, repo, pr, ...(staleBaseOverride ? { staleBaseOverride } : {}) };
        }
      } catch {}
    }
    return { ok: true, strategy: strat, result, repo, pr, ...(staleBaseOverride ? { staleBaseOverride } : {}) };
  } catch (e) {
    // bitbucket has no per-PR queue flag — loud, never silent immediate-merge
    if (e?.code === 'AUTO_MERGE_UNSUPPORTED') {
      return { ok: false, code: 'AUTO_MERGE_UNSUPPORTED', error: e.message, retryable: false, repo, pr };
    }
    const out = (e.stdout || '').toString();
    const errStr = (e.stderr || '').toString();
    const raw = (out + '\n' + errStr).trim() || (e.message || String(e));
    const isTransient = isTransientMergeError(raw);
    let fresh = null;
    try {
      const v = await loadView();
      fresh = v;
      if (normalizePrState(v?.state) === 'MERGED') {
        return { ok: true, alreadyMerged: true, state: v.state, strategy: strat, warning: isTransient ? 'GitHub returned a transient error but PR is now merged — treating as success.' : undefined, repo, pr };
      }
      if (normalizePrState(v?.state) === 'CLOSED') {
        return { ok: false, error: `PR #${pr} is already closed (${v.state}).`, state: v.state, retryable: false, repo, pr };
      }
    } catch {}
    const freshMergeable = fresh?.mergeable ?? fresh?.detailed_merge_status ?? fresh?.merge_status ?? null;
    const looksConflicting = mergeFailureLooksConflicting(raw);
    // prefer the merge API's verdict over a stale pre-merge view: a fresh
    // CONFLICTING view or conflict wording both mean the row is conflicted.
    const conflictStamp = looksConflicting ? { mergeable: 'CONFLICTING' } : (freshMergeable ? { mergeable: freshMergeable } : {});
    // prefer parsed detail message if present (e.g. draft)
    let parsedFriendly = null;
    try { const j = JSON.parse(out); if (j?.details?.message) parsedFriendly = j.details.message; else if (j?.message) parsedFriendly = j.message; } catch {}
    if (!parsedFriendly && /is a draft/i.test(e.message || '')) parsedFriendly = e.message;
    if (parsedFriendly) {
      const stripped = parsedFriendly.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      return { ok: false, error: stripped.slice(0, 900), raw: raw.slice(0, 3000), retryable: false, repo, pr, ...conflictStamp };
    }
    const stripped = raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    const friendly = isTransient
      ? (isGithub
        ? `GitHub hiccup (transient) — GitHub didn't respond properly. The PR may have still merged. Refresh the page and check https://github.com/${repo}/pull/${pr} ; if it's still open, retry in a few seconds.`
        : `Transient provider hiccup — ${scm || 'scm'} didn't respond properly. The MR may have still merged. Refresh the page and check ${repo}#${pr}; if it's still open, retry in a few seconds.`)
      : stripped.slice(0, 900) || 'Merge failed';
    return { ok: false, error: friendly, raw: raw.slice(0, 3000), retryable: isTransient || /timeout/i.test(raw), repo, pr, ...conflictStamp };
  }
}

// GROM-44: policy gate — auto-merge PRs at or below the configured risk
// threshold. Never throws: watchers (server create, daemon backfill) call this
// fire-and-forget and must not turn a 201 or a tick into a 500.
export async function maybeAutoMergeByRisk(repoFullName, pr, config, inject = {}) {
  const repo = String(repoFullName || '');
  const prNum = pr?.number ?? pr?.id ?? null;
  try {
    const cfg = config || ensureDefaultConfig();
    const { strategy, blockOnChangesRequested, autoMergeRisk } = getMergeConfig(repo, cfg);
    const threshold = String(autoMergeRisk || 'off').trim().toLowerCase();
    if (!threshold || threshold === 'off') return { merged: false, queued: false, skipped: 'off', repo, pr: prNum };
    let risk = null;
    try {
      const { normalizeRisk, isRiskAllowed } = await import('../../scan/risk.mjs');
      const r = normalizeRisk(pr?.risk);
      if (!r || !isRiskAllowed(r, threshold)) return { merged: false, queued: false, skipped: 'risk-above-threshold', risk: r || null, threshold, repo, pr: prNum };
      risk = r;
    } catch {
      return { merged: false, queued: false, skipped: 'risk-unavailable', repo, pr: prNum };
    }
    const v = pr && typeof pr === 'object' ? pr : {};
    // autonomy ceiling: per-issue job override > repo > defaults > assist.
    // observe holds auto-merges even when the risk threshold would allow them.
    let linkProvider = inject.provider || null;
    if (!linkProvider) {
      try { linkProvider = (await import('../../scm/base.mjs')).getScmForRepo(repo, cfg); } catch {}
    }
    let linkedBugId = null;
    try { linkedBugId = prLinkedBugId(v, linkProvider, { config: cfg, repo }); } catch {}
    let autonomy = 'assist';
    try {
      const { getEffectiveAutonomy } = await import('../../autonomy.mjs');
      autonomy = await getEffectiveAutonomy(linkedBugId, repo, cfg);
    } catch {}
    if (autonomy === 'observe') {
      return { merged: false, queued: false, skipped: 'autonomy-observe', autonomy, risk, threshold, repo, pr: prNum };
    }
    const stateUpper = normalizePrState(v.state || 'OPEN');
    if (stateUpper !== 'OPEN') return { merged: false, queued: false, skipped: 'not-open', risk, threshold, repo, pr: prNum };
    const isDraft = !!(v.isDraft ?? v.draft ?? v.work_in_progress ?? v.workInProgress ?? (/^(draft|wip)\s*:/i.test(v.title || '')));
    if (isDraft) return { merged: false, queued: false, skipped: 'draft', risk, threshold, repo, pr: prNum };
    if (reviewGateBlocked(v.reviewDecision ?? null, { blockOnChangesRequested })) {
      return { merged: false, queued: false, skipped: 'changes-requested', risk, threshold, repo, pr: prNum };
    }
    try {
      const { checkApprovals } = await import('../../approvals.mjs');
      const ap = await checkApprovals({ repo, pr: prNum, view: v, provider: inject.provider || null, config: cfg, force: false });
      if (ap && ap.ok === false) {
        return { merged: false, queued: false, skipped: ap.code === 'APPROVALS_NEED_SEATS' ? 'approvals-required' : 'approvals-blocked', code: ap.code, reason: ap.error, approval: ap.decision, risk, threshold, repo, pr: prNum };
      }
    } catch {}
    // Mirror attemptSingleMerge's conflict gate so callers can distinguish
    // "conflicted" from a generic merge failure (and skip the provider call).
    // Keep attemptSingleMerge's own gate as backstop (fresh view may differ).
    let mergeable = v.mergeable ?? v.detailed_merge_status ?? v.merge_status ?? v.mergeable_state ?? null;
    if (typeof mergeable === 'boolean') mergeable = mergeable ? 'MERGEABLE' : 'CONFLICTING';
    const mUp = String(mergeable ?? '').toUpperCase();
    if (mUp === 'CONFLICTING' || mUp === 'CONFLICT' || mUp === 'CANNOT_BE_MERGED' || v.has_conflicts === true) {
      return { merged: false, queued: false, skipped: 'conflicting', risk, threshold, repo, pr: prNum };
    }
    let doAuto = false;
    try {
      const provForCi = inject.provider || null;
      let ci = String(v.ci || '').toLowerCase();
      if (!ci || ci === 'unknown') {
        if (provForCi && typeof provForCi.deriveCi === 'function') {
          try { ci = String(provForCi.deriveCi(v.statusCheckRollup ?? v) || 'unknown').toLowerCase(); } catch {}
        } else {
          try {
            const { getScmForRepo: _getScm } = await import('../../scm/base.mjs');
            const _p = _getScm(repo, cfg);
            if (typeof _p?.deriveCi === 'function') ci = String(_p.deriveCi(v.statusCheckRollup ?? v) || 'unknown').toLowerCase();
          } catch {}
        }
      }
      if (ci === 'fail' || ci === 'failing' || ci === 'failure' || ci === 'cancelled' || ci === 'canceled') {
        return { merged: false, queued: false, skipped: 'ci-failing', risk, threshold, ci, repo, pr: prNum };
      }
      doAuto = ci === 'pending' || ci === 'unknown';
    } catch {
      doAuto = true;
    }
    const res = await attemptSingleMerge({ repo, pr: prNum, strategy, auto: doAuto }, inject);
    if (res?.ok && (res.autoQueued || doAuto)) return { merged: false, queued: true, skipped: null, risk, threshold, autonomy, auto: true, repo, pr: prNum, result: res };
    if (res?.ok) {
      // post-merge chain: close linked bug + clean worktree, and under
      // autopilot mark a coalesced deploy pending. Best-effort: failures
      // surface as warnings, never turn a successful merge into an error.
      const chain = {};
      if (!inject.skipPostMerge) {
        try {
          const auto = await autoCloseLinkedBug({ repo, pr: prNum }, inject);
          if (auto?.linkedBugId) {
            chain.linkedBugId = auto.linkedBugId;
            chain.closeResult = auto.closeResult;
            const cleanup = await autoCleanupAfterMerge({ repo, bugId: auto.linkedBugId }, inject);
            if (cleanup) chain.cleanup = cleanup;
          } else if (auto?.closeWarning) {
            chain.closeWarning = auto.closeWarning;
          }
        } catch {}
        if (autonomy === 'autopilot') {
          try {
            const { getDeployTargets, isDeployAutoEnabled } = await import('../../config.mjs');
            const envs = getDeployTargets(repo, cfg).filter((t) => isDeployAutoEnabled(repo, cfg, t.env)).map((t) => t.env);
            if (envs.length) {
              const { markDeployPending } = await import('../../state.mjs');
              chain.deployPending = markDeployPending(repo, { sha: v.mergeSha || null, envs });
            }
          } catch {}
        }
      }
      return { merged: true, queued: false, skipped: null, risk, threshold, autonomy, auto: false, repo, pr: prNum, result: res, ...chain };
    }
    if (res?.code === 'AUTO_MERGE_UNSUPPORTED') return { merged: false, queued: false, skipped: 'unsupported', warning: res.error, risk, threshold, repo, pr: prNum };
    if (res?.code === 'STALE_BASE') return { merged: false, queued: false, skipped: 'stale-base', error: res.error, files: res.staleBase?.files || [], risk, threshold, repo, pr: prNum };
    return { merged: false, queued: false, skipped: res?.alreadyMerged ? 'already-merged' : 'merge-failed', error: res?.error || null, risk, threshold, repo, pr: prNum };
  } catch (e) {
    return { merged: false, queued: false, skipped: 'error', error: e?.message || String(e), repo, pr: prNum };
  }
}
