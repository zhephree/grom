import { ensureDefaultConfig } from '../../config.mjs';
import { findLocalRepos, parseRemote, getScmForHost } from '../../discover.mjs';
import { getScmProvider, getScmForRepo, normalizePrState, prLinkedBugId, prLinkedIssueIds } from '../../scm/base.mjs';

// Shared with lib/server.mjs (which imports attemptPrAction) and
// lib/tasks/run.mjs (background bulk-close worker). Keep behavior identical
// in both — the runner depends on the same preflight/friendly-error contract.
function stripHtml(s) {
  return String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

export async function resolveScmForRepo(repo) {
	const config = ensureDefaultConfig();
	const perRepo = config.repos?.[repo]?.scm;
	if (perRepo) {
		const provider = getScmProvider(perRepo, { config, repo });
		return { provider, config, scmName: provider.name };
	}
	try {
		const localFindings = await findLocalRepos(config.scanRoots, config);
		const m = localFindings.find(f => f.fullName === repo);
		if (m?.origin) {
			const parsed = parseRemote(m.origin, config);
			if (parsed?.host) {
				const provider = getScmForRepo(repo, config, { host: parsed.host });
				return { provider, config, scmName: provider.name };
			}
		}
		if (m?.host || m?.scm) {
			const provider = getScmForRepo(repo, config, { host: m.host });
			return { provider, config, scmName: provider.name };
		}
	} catch {}
	const def = config.defaults?.scm || 'github';
	const provider = getScmProvider(def, { config, repo });
	return { provider, config, scmName: provider.name };
}

function prActionState(prInfo) {
  const raw = Array.isArray(prInfo) ? prInfo[0] : prInfo;
  return { view: raw || {}, state: normalizePrState(raw?.state) };
}

export async function attemptPrAction({ repo, pr, action, opts }) {
  const { provider, config } = await resolveScmForRepo(repo);
  let prInfo = null;
  try {
    prInfo = await provider.getPR(repo, pr);
  } catch (e) {
    throw { status: e?.status === 404 ? 404 : 404, code: 'PR_NOT_FOUND', message: `PR #${pr} not found in ${repo}: ${stripHtml(e.message).slice(0, 300)}` };
  }
  const { view, state } = prActionState(prInfo);
  const linkOpts = { config, repo };
  const bugId = typeof provider.prLinkedBugId === 'function' ? provider.prLinkedBugId(view, linkOpts) : prLinkedBugId(view, provider, linkOpts);
	const linkedIssueIds = typeof provider.prLinkedIssueIds === 'function' ? provider.prLinkedIssueIds(view) : prLinkedIssueIds(view, provider);
	const actionLabel = typeof provider.normalizeActionLabel === 'function' ? provider.normalizeActionLabel(action) : action;
  if (state === 'MERGED') throw { status: 409, code: 'ALREADY_MERGED', message: `PR #${pr} is already merged — cannot ${actionLabel}.` };
  if ((state === 'CLOSED' || state === 'DECLINED') && action !== 'reopen') throw { status: 409, code: 'ALREADY_CLOSED', message: `PR #${pr} is already closed (${view.state}) — cannot ${actionLabel}.` };
  if (state === 'OPEN' && action === 'reopen') throw { status: 409, code: 'ALREADY_OPEN', message: `PR #${pr} is already open.` };
  if (action === 'review' && !String(opts.body || '').trim() && String(opts.event || '').toUpperCase() === 'REQUEST_CHANGES') {
    throw { status: 400, code: 'EMPTY_BODY', message: 'review body required for REQUEST_CHANGES' };
  }
  const fn = action === 'close' ? provider.closePR : action === 'reopen' ? provider.reopenPR : provider.reviewPR;
  if (typeof fn !== 'function') throw { status: 500, code: 'NOT_IMPLEMENTED', message: `${provider.name} provider does not implement ${action}` };
  let result;
  try {
    result = await fn.call(provider, repo, pr, opts);
  } catch (e) {
    if (e?.code === 'ALREADY_CLOSED' || e?.code === 'ALREADY_MERGED' || e?.code === 'ALREADY_OPEN') {
      throw { status: 409, code: e.code, message: e.message };
    }
    if (e?.code === 'EMPTY_BODY') throw { status: 400, code: e.code, message: e.message };
    throw { status: 500, code: 'PROVIDER_ERROR', message: stripHtml(e.stderr || e.message).slice(0, 800) || `${action} failed` };
  }
  let closeResult = null;
  let closeWarning = null;
  if (action === 'close' && opts.closeLinkedIssue) {
    if (bugId) {
      try {
        const { closeBugAndIssues } = await import('../../close.mjs');
        closeResult = await closeBugAndIssues(bugId, opts.closeState === 'resolved' ? 'resolved' : 'dismissed', { repo });
      } catch (e) {
        closeWarning = `linked issue close failed: ${stripHtml(e.message).slice(0, 300)}`;
      }
    } else {
      closeWarning = `no linked bug id on PR #${pr} — closed PR only`;
    }
  }
  return { ok: true, repo, pr: String(pr), scm: provider.name, state, bugId: bugId || null, linkedIssueIds, ...result, ...(closeResult ? { closeResult } : {}), ...(closeWarning ? { closeWarning } : {}) };
}
