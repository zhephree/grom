// Issue-id grammar (grom-54, display refresh grom-81). Canonical references
// are KEY-TT-N (`MBED-GH-123`, `GROM-GR-81`, `MBED-GL-42`) with the qualified
// fallback `owner/repo#gh-12`; bare ids still work but a bare id matching
// several repos must fail loudly (AMBIGUOUS) — first-match-wins plus the
// sticky bug→repo hint cache was the defect.
//
// Shape, not casing: three tokens = keyed, two tokens with a known source
// prefix = legacy bare, `bug_*` = detail (already globally unique — never
// keyed). Parsing is case-insensitive; keys and tags are stored and displayed
// uppercase. `g` stays a parsing alias for `GR` (never generated) so legacy
// `GROM-g-81` still resolves. No `GROM-123` sugar for a primary source — it
// would collide the repo key with the tracker prefix, undetectably.

export const SOURCE_TAGS = ['gh', 'gr', 'fj', 'gl', 'mo', 'scan'];

const KEYED_RE = /^([A-Za-z0-9]{2,5})-(gh|gr|g|fj|gl|mo|scan)-([A-Za-z0-9_.-]+)$/i;
const QUALIFIED_RE = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(.+)$/;

export function isSourceTag(s) {
	const t = String(s || '').toLowerCase();
	if (t === 'g') return true; // legacy alias for gr — parses, never generated
	return SOURCE_TAGS.includes(t);
}

// source tag for a canonical bare id — `gh-12` → 'gh', `forgejo-12` → 'fj',
// `gl-12` → 'gl', `grom-4` → 'gr', `scan-x` → 'scan'; null for anything else
// (incl. bug_*)
export function bareSourceTag(bugId) {
	const s = String(bugId || '').toLowerCase();
	if (s.startsWith('gh-')) return 'gh';
	if (s.startsWith('forgejo-')) return 'fj';
	if (s.startsWith('gl-')) return 'gl';
	if (s.startsWith('monday-')) return 'mo';
	if (s.startsWith('grom-')) return 'gr';
	if (s.startsWith('scan-')) return 'scan';
	return null;
}

function keyedToBare(tag, tail) {
	if (tag === 'gh') return `gh-${tail}`;
	if (tag === 'gr' || tag === 'g') return `grom-${tail}`;
	if (tag === 'fj') return `forgejo-${tail}`;
	if (tag === 'gl') return `gl-${tail}`;
	if (tag === 'mo') return `monday-${tail}`;
	return `scan-${tail}`;
}

function bareTail(bugId) {
	const s = String(bugId || '');
	const i = s.indexOf('-');
	return i === -1 ? s : s.slice(i + 1);
}

// Parse any accepted form → {kind, ...}:
//   keyed      `MBED-GH-123` → {kind:'keyed', key:'MBED', sourceTag:'gh', bareId:'gh-123'}
//   keyed      `GROM-GR-81` (or legacy `GROM-g-81`) → {kind:'keyed', key:'GROM', sourceTag:'gr', bareId:'grom-81'}
//   qualified  `o/repo#gh-12` → {kind:'qualified', repo:'o/repo', sourceTag:'gh', bareId:'gh-12'}
//   detail     `bug_*`       → {kind:'detail', bareId}
//   bare       `gh-12`       → {kind:'bare', sourceTag, bareId}
//   unknown    anything else (incl. the forbidden `GROM-123` sugar shape)
export function parseKeyedId(input) {
	const s = String(input || '').trim();
	const raw = s;
	if (!s) return { kind: 'unknown', raw, bareId: s };
	if (s.startsWith('bug_')) return { kind: 'detail', raw, bareId: s };
	const q = s.match(QUALIFIED_RE);
	if (q) {
		const rest = parseKeyedId(q[2]);
		if (rest.kind === 'bare' || rest.kind === 'detail') {
			return { ...rest, kind: 'qualified', raw, repo: q[1] };
		}
		return { kind: 'unknown', raw, bareId: s };
	}
	const k = s.match(KEYED_RE);
	if (k) {
		const tag = k[2].toLowerCase() === 'g' ? 'gr' : k[2].toLowerCase();
		return { kind: 'keyed', raw, key: k[1].toUpperCase(), sourceTag: tag, bareId: keyedToBare(tag, k[3]) };
	}
	const tag = bareSourceTag(s);
	if (tag) return { kind: 'bare', raw, sourceTag: tag, bareId: s };
	return { kind: 'unknown', raw, bareId: s };
}

// Display-only chip derived from the repo name: strip non-alphanumerics,
// uppercase, truncate to 5. No alphanumerics left → null (repo gets no key).
export function deriveKey(repoFullName) {
	const name = String(repoFullName || '').split('/').pop() || '';
	const k = name.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 5);
	return k || null;
}

// Two tiers: explicit `repos[repo].key` is the real vocabulary; derived keys
// are display chips. A derived key colliding with an explicit key, a source
// tag, or another derived key drops the key for ALL its derived holders — no
// `MBED2` suffixes; those repos fall back to the qualified form.
export function buildKeyTable(repoFullNames, config = {}) {
	const repos = [...new Set((repoFullNames || []).map(String))];
	const cfgRepos = config?.repos || {};
	const byRepo = new Map();
	const byKey = new Map();
	const explicitRepos = new Set();
	for (const repo of repos) {
		const k = String(cfgRepos[repo]?.key || '').trim().toUpperCase();
		if (k && /^[A-Za-z0-9]{2,5}$/.test(k) && !byKey.has(k)) {
			byRepo.set(repo, k);
			byKey.set(k, repo);
			explicitRepos.add(repo);
		}
	}
	const derived = new Map();
	for (const repo of repos) {
		if (explicitRepos.has(repo)) continue;
		const k = deriveKey(repo);
		// derived keys follow the explicit rule (2-5) — a 1-char chip is
		// noise, and tag-lookalikes (GH) parse confusingly
		if (!k || k.length < 2 || isSourceTag(k)) continue;
		if (!derived.has(k)) derived.set(k, []);
		derived.get(k).push(repo);
	}
	for (const [k, rs] of derived) {
		if (byKey.has(k) || rs.length > 1) continue;
		byRepo.set(rs[0], k);
		byKey.set(k, rs[0]);
	}
	return { byRepo, byKey };
}

// Canonical reference for a bug: keyed when the repo has a key, qualified
// otherwise. Detail ids pass through untouched — already globally unique.
// Scan ids also stay bare: they're ephemeral and always shown in per-repo
// context, so a key prefix only adds noise (KEY-scan-* still parses and
// pins — see parseKeyedId — it just isn't generated).
export function formatKeyedId(repoFullName, bugId, keyTable) {
	const s = String(bugId || '');
	if (s.startsWith('bug_')) return s;
	const tag = bareSourceTag(s);
	if (!tag || tag === 'scan') return s;
	const key = keyTable?.byRepo?.get(repoFullName);
	if (key) return `${key}-${tag.toUpperCase()}-${bareTail(s)}`;
	return `${repoFullName}#${s}`;
}

export function ambiguousBugError(bugId, repos) {
	const e = new Error(`${bugId} matches ${repos.length} repos: ${repos.join(', ')} — pass --repo <owner/repo> or use a keyed id like ${repos[0]}#${bugId}`);
	e.code = 'AMBIGUOUS';
	e.repos = repos;
	return e;
}

// Repos holding this id in a cached overview snapshot — the cheap multi-home
// check that runs before any hint-based short-circuit.
export function holdersOfBugInOverview(overview, bugId) {
	const repos = [];
	if (!overview || !Array.isArray(overview.repos)) return repos;
	for (const r of overview.repos) {
		if ((r.pendingBugs || []).some(b => b && b.id === bugId)) repos.push(r.repo);
	}
	return repos;
}
