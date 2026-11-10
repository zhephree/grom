// stale-sig.js — pure view-scoped overview signatures for the GH #113
// "new version of this page" banner. No DOM, no S, no imports: node can
// import this directly, and the browser loads it as a plain sibling module.
function prFields(p) {
	if (!p || typeof p !== 'object') return '∅';
	const rollup = (p.statusCheckRollup || [])
		.map(
			(c) =>
				`${c.name || c.workflowName || 'check'}:${String(c.conclusion || c.state || '').toUpperCase()}`,
		)
		.sort()
		.join(',');
	return [
		p.number,
		p.title || '',
		typeof p.body === 'string' ? p.body.length : '',
		p.state || '',
		p.ci || '',
		p.mergeable || '',
		p.isDraft ? 'd' : '',
		p.reviewDecision || '',
		p.headRefName || p.branch || '',
		p.baseRefName || '',
		rollup,
	].join('|');
}

function bugFields(b) {
	if (!b || typeof b !== 'object') return '∅';
	return [
		b.id,
		b.title || '',
		b.status || b.state || '',
		b.priority || '',
		typeof b.summary === 'string' ? b.summary.length : '',
		b.filePath || '',
	].join('|');
}

function allPrs(ov) {
	const out = [];
	for (const r of (ov && ov.repos) || [])
		for (const p of r.openPRs || []) {
			if (p) out.push(`${r.repo}#${p.number}=${prFields(p)}`);
		}
	return out.sort().join(';');
}

function allBugs(ov) {
	const out = [];
	for (const r of (ov && ov.repos) || [])
		for (const b of r.pendingBugs || []) {
			if (b) out.push(`${r.repo}#${bugFields(b)}`);
		}
	return out.sort().join(';');
}

function findPr(ov, repo, prNum) {
	try {
		return (
			(ov.repos || [])
				.find((r) => r.repo === repo)
				?.openPRs.find((p) => String(p.number) === String(prNum)) ||
			null
		);
	} catch {
		return null;
	}
}

function findBug(ov, bugId) {
	try {
		for (const r of ov.repos || []) {
			const f = (r.pendingBugs || []).find((b) => b && b.id === bugId);
			if (f) return { ...f, repo: r.repo };
		}
		const q = (ov.queue || []).find((b) => b && b.id === bugId);
		return q || null;
	} catch {
		return null;
	}
}

// sel is { repo, pr, bug } — plain strings, never S.
export function staleViewSig(ov, view, sel) {
	if (!ov || typeof ov !== 'object') return `${view}:∅`;
	const s = sel || {};
	switch (view) {
		case 'queue':
			// order matters on the queue — a reorder is a visible change
			return `queue:${(ov.queue || []).map((b) => (b && b.id) || '?').join(',')}#${allBugs(ov)}`;
		case 'prs':
			return `prs:${allPrs(ov)}`;
		case 'pr':
			return `pr:${s.repo}:${s.pr}:${prFields(findPr(ov, s.repo, s.pr))}`;
		case 'bug':
			return `bug:${s.bug}:${bugFields(findBug(ov, s.bug))}`;
		case 'repo':
			try {
				const r = (ov.repos || []).find((x) => x.repo === s.repo);
				if (!r) return `repo:${s.repo}:∅`;
				return `repo:${s.repo}:${(r.pendingBugs || [])
					.map((b) => bugFields(b))
					.sort()
					.join(';')}+${(r.openPRs || [])
					.map((p) => prFields(p))
					.sort()
					.join(';')}+${r.deployedSha || ''}`;
			} catch {
				return `repo:${s.repo}:∅`;
			}
		case 'repos':
			return `repos:${(ov.repos || [])
				.map(
					(r) =>
						`${r.repo}:${(r.pendingBugs || []).length}/${(r.openPRs || []).length}`,
				)
				.sort()
				.join(',')}`;
		default:
			return `${view}:${ov.generatedAt || ''}`;
	}
}

export function staleIsStale(prevSig, liveSig) {
	return !!prevSig && !!liveSig && prevSig !== liveSig;
}
