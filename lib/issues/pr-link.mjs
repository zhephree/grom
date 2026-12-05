// pr-link.mjs — agent claim follows the work.
//
// An agent-claimed `in_progress` issue keeps its queue spinner after a PR is
// created/linked for it, even though the work has moved to review. These
// helpers move such issues to `in_review` and clear the claim
// (`claimedByAgent` / the `agent` label), matching the "cleared on any exit
// from `in_progress`" rule. Routed through the provider seam so
// github/gitlab/forgejo/detail/grom all behave the same; scan findings keep
// their own open/pending lifecycle and are never touched.
import { prLinkedBugId as basePrLinkedBugId, normalizePrState } from '../scm/base.mjs';
import { getBugSource } from '../bugs/base.mjs';
import { coerceStatus } from './status.mjs';

function linkedIdOf(pr, provider, opts = {}) {
	if (!pr || typeof pr !== 'object') return null;
	if (pr.linkedBugId) return String(pr.linkedBugId);
	if (pr.detailBugId) return String(pr.detailBugId);
	try {
		if (provider && typeof provider.prLinkedBugId === 'function') return provider.prLinkedBugId(pr, opts) || null;
		return basePrLinkedBugId(pr, provider, opts);
	} catch {
		return null;
	}
}

// Every bug id an OPEN, non-draft PR links (lowercased). Drafts stay out —
// a draft is explicitly not ready for review, so the agent may still be on it.
export function linkedBugIdsFromOpenPRs(openPRs, provider, opts = {}) {
	const ids = new Set();
	for (const pr of openPRs || []) {
		try {
			if (!pr || typeof pr !== 'object') continue;
			if (normalizePrState(pr.state) !== 'OPEN') continue;
			if (pr.isDraft) continue;
			const id = linkedIdOf(pr, provider, opts);
			// Scan findings have their own lifecycle — never flip from a PR link.
			if (!id || /^scan-/i.test(id)) continue;
			ids.add(String(id).toLowerCase());
		} catch {}
	}
	return ids;
}

function sourceForBug(repo, bug, config, fallback) {
	const name = String(bug?.source || '').toLowerCase();
	if (name && name !== 'scan') {
		try {
			return getBugSource(name, { config, repo });
		} catch {}
	}
	return fallback || null;
}

function isAgentClaimedInProgress(bug) {
	if (!bug || typeof bug !== 'object' || !bug.id) return false;
	if (String(bug.source || '').toLowerCase() === 'scan') return false;
	if (/^scan-/i.test(String(bug.id))) return false;
	if (coerceStatus(bug.status) !== 'in_progress') return false;
	return bug.claimedByAgent === true;
}

// Batch path (overview list time): flip every agent-claimed in_progress bug
// an open PR links, patching the in-memory rows so the same response already
// shows in_review. Fail-open per bug. Returns the released bug ids.
export async function releaseAgentClaimsOnPrLink(repo, { bugs, openPRs, provider, config, bugSource } = {}) {
	const ids = linkedBugIdsFromOpenPRs(openPRs, provider, { config, repo });
	if (!ids.size || !Array.isArray(bugs)) return [];
	const candidates = bugs.filter((b) => isAgentClaimedInProgress(b) && ids.has(String(b.id).toLowerCase()));
	if (!candidates.length) return [];
	let fallback = bugSource || null;
	if (!fallback) {
		try {
			const { getBugSourceForRepo } = await import('../bugs/base.mjs');
			fallback = getBugSourceForRepo(repo, config).provider;
		} catch {}
	}
	const released = [];
	for (const bug of candidates) {
		try {
			const source = sourceForBug(repo, bug, config, fallback);
			if (!source || typeof source.updateBug !== 'function') continue;
			await source.updateBug(repo, bug.id, { status: 'in_review', claimedByAgent: false });
			bug.status = 'in_review';
			bug.claimedByAgent = false;
			released.push(bug.id);
		} catch {}
	}
	return released;
}

// Single path (POST /api/prs/create): fetch the linked bug and flip it when
// it is still agent-claimed in_progress. Returns the bug id or null.
export async function releaseAgentClaimForBug(repo, bugId, { config, bugSource } = {}) {
	if (!bugId || /^scan-/i.test(String(bugId))) return null;
	let source = bugSource || null;
	if (!source) {
		try {
			const { getBugSourceForRepo } = await import('../bugs/base.mjs');
			source = getBugSourceForRepo(repo, config).provider;
		} catch {
			return null;
		}
	}
	if (!source || typeof source.getBug !== 'function' || typeof source.updateBug !== 'function') return null;
	let cur = null;
	try {
		cur = await source.getBug(repo, bugId, { config });
	} catch {
		return null;
	}
	if (!isAgentClaimedInProgress(cur)) return null;
	try {
		await source.updateBug(repo, cur.id || bugId, { status: 'in_review', claimedByAgent: false });
		return cur.id || bugId;
	} catch {
		return null;
	}
}
