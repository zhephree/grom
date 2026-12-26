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
	const labels = (p.labels || [])
		.map((l) => (typeof l === 'string' ? l : l?.name || ''))
		.filter(Boolean)
		.sort()
		.join(',');
	const author = `${p.author?.login || p.author?.username || ''}${p.author?.isBot || p.author?.is_bot || p.author?.bot ? ' bot' : ''}`;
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
		labels,
		author,
	].join('|');
}

// act-on-it subset of prFields: state, fail signal, mergeability, draft and
// review gate. Title/body text, branch names and per-check conclusion
// strings flap on every CI tick without changing what the user must do.
function prHotFields(p) {
	if (!p || typeof p !== 'object') return '∅';
	const failed =
		String(p.ci || '').toUpperCase() === 'FAIL' ||
		String(p.ci || '').toUpperCase() === 'FAILURE' ||
		(p.statusCheckRollup || []).some((c) =>
			['FAILURE', 'FAILED', 'ERROR'].includes(
				String(c.conclusion || c.state || '').toUpperCase(),
			),
		);
	// resolved = the CI question is answered (pass OR fail). pending→resolved
	// is the unblock event a waiting merger watches for, so it must be loud;
	// per-check conclusion strings stay out (they flap without meaning).
	const ci = String(p.ci || '').toUpperCase();
	const resolved =
		failed ||
		ci === 'PASS' ||
		ci === 'SUCCESS' ||
		ci === 'COMPLETED' ||
		ci === 'FAILURE' ||
		ci === 'ERROR';
	return [
		p.state || '',
		failed ? 'F' : resolved ? 'R' : '',
		p.mergeable || '',
		p.isDraft ? 'd' : '',
		p.reviewDecision || '',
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

// act-on-it subset of bugFields: identity + workflow state. Title text,
// summary length and file path churn without changing what the user must do.
function bugHotFields(b) {
	if (!b || typeof b !== 'object') return '∅';
	return [b.id, b.status || b.state || '', b.priority || ''].join('|');
}

function allPrs(ov) {
	const out = [];
	for (const r of (ov && ov.repos) || [])
		for (const p of r.openPRs || []) {
			if (p) out.push(`${r.repo}#${p.number}=${prFields(p)}`);
		}
	return out.sort().join(';');
}

function allPrsHot(ov) {
	const out = [];
	for (const r of (ov && ov.repos) || [])
		for (const p of r.openPRs || []) {
			if (p) out.push(`${r.repo}#${p.number}=${prHotFields(p)}`);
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

function allBugsHot(ov) {
	const out = [];
	for (const r of (ov && ov.repos) || [])
		for (const b of r.pendingBugs || []) {
			if (b) out.push(`${r.repo}#${bugHotFields(b)}`);
		}
	return out.sort().join(';');
}

// Deploy state shown on the repo card + PR rail (env rows, live refs,
// configured pill). A new env keeps deployedSha identical, so the old
// sigs never flipped and the auto tick left the card stale forever.
function deployFields(r) {
	if (!r || typeof r !== 'object') return '∅';
	const envs = Array.isArray(r.deployEnvironments)
		? [...r.deployEnvironments].sort().join(',')
		: '';
	let shas = '';
	try {
		if (r.deployedShas && typeof r.deployedShas === 'object')
			shas = Object.entries(r.deployedShas)
				.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
				.map(([k, v]) => `${k}=${String(v || '').slice(0, 7)}`)
				.join(',');
		else shas = String(r.deployedSha || '').slice(0, 7);
	} catch {
		shas = String(r.deployedSha || '').slice(0, 7);
	}
	const cfg = r.deployConfigured ? '1' : '0';
	let infos = '';
	try {
		if (r.deployInfos && typeof r.deployInfos === 'object')
			infos = Object.keys(r.deployInfos).sort().join(',');
		else if (r.deployInfo) infos = 'single';
	} catch {}
	let last = '';
	try {
		const byEnv = r.lastRun?.byEnv;
		if (byEnv && typeof byEnv === 'object')
			last = Object.entries(byEnv)
				.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
				.map(([k, v]) => `${k}:${v?.ok ? 1 : 0}:${v?.at || ''}`)
				.join(',');
		else if (r.lastRun)
			last = `${r.lastRun.ok ? 1 : 0}:${r.lastRun.at || ''}`;
	} catch {}
	return `${envs}#${shas}#${cfg}#${infos}#${last}`;
}

function findRepo(ov, repo) {
	try {
		return (ov.repos || []).find((r) => r.repo === repo) || null;
	} catch {
		return null;
	}
}

// GROM-GR-111: per-view diff between two overview snapshots. Pure — no DOM,
// no S — so the auto-refresh coordinator can choose between a surgical patch
// and the banner, and a future entity store can reuse the taxonomy.
// IDs are view-scoped: bug ids on the queue, `repo:number` for PRs, repo
// names for the repos list.
function viewEntries(ov, view, sel) {
	const s = sel || {};
	switch (view) {
		case 'queue': {
			const bugs = (ov && ov.queue) || [];
			return {
				ids: bugs.map((b) => (b && b.id) || '?'),
				get: (id) => bugs.find((b) => b && b.id === id) || null,
			};
		}
		case 'prs': {
			const prs = [];
			for (const r of (ov && ov.repos) || [])
				for (const p of r.openPRs || [])
					if (p) prs.push({ ...p, repo: r.repo });
			return {
				ids: prs.map((p) => `${p.repo}:${p.number}`),
				get: (id) =>
					prs.find((p) => `${p.repo}:${p.number}` === id) || null,
			};
		}
		case 'pr': {
			const id = `${s.repo}:${s.pr}`;
			return { ids: [id], get: () => findPr(ov, s.repo, s.pr) };
		}
		case 'bug': {
			const id = String(s.bug || '');
			return { ids: [id], get: () => findBug(ov, s.bug) };
		}
		case 'repo': {
			const r = ((ov && ov.repos) || []).find((x) => x.repo === s.repo);
			if (!r) return { ids: [], get: () => null };
			const bugs = r.pendingBugs || [];
			const prs = r.openPRs || [];
			return {
				ids: [
					...bugs.map((b) => (b && b.id) || '?'),
					...prs.map((p) => `${r.repo}:${p.number}`),
				],
				get: (id) =>
					String(id).includes(':')
						? prs.find((p) => `${r.repo}:${p.number}` === id) ||
							null
						: bugs.find((b) => b && b.id === id) || null,
			};
		}
		case 'repos': {
			const repos = (ov && ov.repos) || [];
			return {
				ids: repos.map((r) => r.repo),
				get: (id) => repos.find((r) => r.repo === id) || null,
			};
		}
		default:
			return { ids: [], get: () => null };
	}
}

// PRs carry `number`, bugs `priority`/`status`; the repos list carries counts
// plus the deploy pill (configured vs none).
function diffFields(view, item) {
	if (view === 'repos') {
		if (!item || typeof item !== 'object') return { full: '∅', hot: '∅' };
		const sig = `${(item.pendingBugs || []).length}/${(item.openPRs || []).length}/${item.deployConfigured ? 1 : 0}`;
		return { full: sig, hot: sig };
	}
	if (!item || typeof item !== 'object') return { full: '∅', hot: '∅' };
	const isPr =
		item.number != null ||
		item.headRefName != null ||
		item.mergeable != null;
	return isPr
		? { full: prFields(item), hot: prHotFields(item) }
		: { full: bugFields(item), hot: bugHotFields(item) };
}

export function diffOverview(prevOv, liveOv, view, sel) {
	const out = {
		added: [],
		removed: [],
		updated: [],
		moved: false,
		hotChanged: false,
		cosmeticOnly: false,
	};
	if (!prevOv || !liveOv) return out;
	if (typeof prevOv !== 'object' || typeof liveOv !== 'object') return out;
	const s = sel || {};
	// Deploy-only changes (new env, new live sha, new target) carry no bug/PR
	// id, so the entry diff below would call them "no change". Surface them as
	// a hot update so the auto tick repaints instead of adopting stale cards.
	try {
		if (view === 'repo' && s.repo) {
			const a = deployFields(findRepo(prevOv, s.repo));
			const b = deployFields(findRepo(liveOv, s.repo));
			if (a !== b) {
				out.updated.push(`deploy:${s.repo}`);
				out.hotChanged = true;
			}
		} else if (view === 'pr' && s.repo) {
			const a = deployFields(findRepo(prevOv, s.repo));
			const b = deployFields(findRepo(liveOv, s.repo));
			if (a !== b) {
				out.updated.push(`deploy:${s.repo}`);
				out.hotChanged = true;
			}
		}
	} catch {}
	const prev = viewEntries(prevOv, view, sel);
	const live = viewEntries(liveOv, view, sel);
	const prevSet = new Set(prev.ids);
	const liveSet = new Set(live.ids);
	for (const id of live.ids) if (!prevSet.has(id)) out.added.push(id);
	for (const id of prev.ids) if (!liveSet.has(id)) out.removed.push(id);
	for (const id of live.ids) {
		if (!prevSet.has(id)) continue;
		const a = diffFields(view, prev.get(id));
		const b = diffFields(view, live.get(id));
		if (a.full === b.full) continue;
		out.updated.push(id);
		if (a.hot !== b.hot) out.hotChanged = true;
	}
	// only the queue paints in overview order — every other list sorts
	if (
		view === 'queue' &&
		!out.added.length &&
		!out.removed.length &&
		prev.ids.length === live.ids.length
	) {
		for (let i = 0; i < live.ids.length; i++) {
			if (prev.ids[i] !== live.ids[i]) {
				out.moved = true;
				break;
			}
		}
	}
	out.cosmeticOnly =
		out.updated.length > 0 &&
		!out.hotChanged &&
		!out.added.length &&
		!out.removed.length &&
		!out.moved;
	return out;
}

export function findPr(ov, repo, prNum) {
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

export function findBug(ov, bugId) {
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
			return `pr:${s.repo}:${s.pr}:${prFields(findPr(ov, s.repo, s.pr))}+${deployFields(findRepo(ov, s.repo))}`;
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
					.join(';')}+${r.deployedSha || ''}+${deployFields(r)}`;
			} catch {
				return `repo:${s.repo}:∅`;
			}
		case 'repos':
			return `repos:${(ov.repos || [])
				.map(
					(r) =>
						`${r.repo}:${(r.pendingBugs || []).length}/${(r.openPRs || []).length}/${r.deployConfigured ? 1 : 0}`,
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

// act-on-it subset of staleViewSig: same scope, but only fields that demand
// user action (open/close, fail, mergeability, priority/status). Title text,
// body length, per-check conclusions and queue order flap on every CI tick
// without changing what the user must do — those stay cosmetic-only.
export function staleHotSig(ov, view, sel) {
	if (!ov || typeof ov !== 'object') return `${view}:∅`;
	const s = sel || {};
	switch (view) {
		case 'queue':
			// membership, not order — a pure reorder changes nothing to do
			return `queue:${[...new Set((ov.queue || []).map((b) => (b && b.id) || '?'))].sort().join(',')}#${allBugsHot(ov)}`;
		case 'prs':
			return `prs:${allPrsHot(ov)}`;
		case 'pr':
			return `pr:${s.repo}:${s.pr}:${prHotFields(findPr(ov, s.repo, s.pr))}+${deployFields(findRepo(ov, s.repo))}`;
		case 'bug':
			return `bug:${s.bug}:${bugHotFields(findBug(ov, s.bug))}`;
		case 'repo':
			try {
				const r = (ov.repos || []).find((x) => x.repo === s.repo);
				if (!r) return `repo:${s.repo}:∅`;
				return `repo:${s.repo}:${(r.pendingBugs || [])
					.map((b) => bugHotFields(b))
					.sort()
					.join(';')}+${(r.openPRs || [])
					.map((p) => prHotFields(p))
					.sort()
					.join(';')}+${r.deployedSha || ''}+${deployFields(r)}`;
			} catch {
				return `repo:${s.repo}:∅`;
			}
		case 'repos':
			return `repos:${(ov.repos || [])
				.map(
					(r) =>
						`${r.repo}:${(r.pendingBugs || []).length}/${(r.openPRs || []).length}/${r.deployConfigured ? 1 : 0}`,
				)
				.sort()
				.join(',')}`;
		default:
			return `${view}:${ov.generatedAt || ''}`;
	}
}
