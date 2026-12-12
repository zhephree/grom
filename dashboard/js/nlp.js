// nlp.js — tiny deterministic text ranker (TF-IDF) behind tag suggestions,
// autocomplete ranking and the near-duplicate hint (GROM-GR-108). Pure: no
// DOM, no timers, no randomness, so node tests import it directly (same rule
// as stale-sig.js). Same input always produces the same order.
import { labelsOf } from './utils.js';

// Function words plus the filler that shows up in every issue body; content
// words (bug, ui, crash, button…) are never dropped — they are the signal.
const STOPWORDS = new Set([
	'the',
	'a',
	'an',
	'and',
	'or',
	'but',
	'of',
	'in',
	'on',
	'at',
	'to',
	'for',
	'with',
	'from',
	'by',
	'is',
	'are',
	'was',
	'were',
	'be',
	'been',
	'being',
	'it',
	'its',
	'this',
	'that',
	'these',
	'those',
	'as',
	'if',
	'then',
	'than',
	'so',
	'not',
	'no',
	'do',
	'does',
	'did',
	'can',
	'could',
	'should',
	'would',
	'will',
	'when',
	'where',
	'while',
	'into',
	'about',
	'over',
	'after',
	'before',
	'also',
	'just',
	'more',
	'most',
	'some',
	'any',
	'all',
	'each',
	'per',
	'via',
	'using',
	'use',
	'used',
	'make',
	'makes',
	'made',
	'get',
	'gets',
	'got',
	'have',
	'has',
	'had',
	'here',
	'there',
	'what',
	'which',
	'like',
	'still',
	'now',
	'only',
	'very',
	'too',
	'up',
	'out',
	'off',
]);

const BODY_TOKEN_CAP = 800;

// Machine labels (status/priority/scan namespaces, the agent claim marker) are
// bookkeeping, not tags a human picks — keep them out of the suggestion pool.
const MACHINE_LABEL = /^(?:priority|scan|status|severity):|^agent$/i;

export function normalizeLabel(name) {
	return String(typeof name === 'string' ? name : name?.name || '').trim();
}

// Lowercase, split identifiers/CamelCase/paths, drop stopwords, fold a
// trailing plural 's'. Deterministic — no locale-dependent casing.
export function tokenize(text) {
	const out = [];
	const src = String(text ?? '');
	for (const raw of src.split(/[^A-Za-z0-9]+/)) {
		if (!raw) continue;
		// `createIssueLabels` -> create/issue/labels; leave `UI`/`P1` intact
		const parts = /[a-z]/.test(raw) ? raw.split(/(?=[A-Z])/) : [raw];
		for (let part of parts) {
			let t = part.toLowerCase();
			if (t.length < 2) continue;
			if (STOPWORDS.has(t)) continue;
			// light plural fold: crashes -> crash, stories -> story, bugs -> bug
			if (t.length > 4 && /(?:ch|sh|x|z)es$/.test(t)) t = t.slice(0, -2);
			else if (t.length > 4 && t.endsWith('ies'))
				t = t.slice(0, -3) + 'y';
			else if (t.length > 4 && t.endsWith('s') && !t.endsWith('ss'))
				t = t.slice(0, -1);
			out.push(t);
		}
	}
	return out;
}

// Plain codepoint compare — `localeCompare` varies by host locale and would
// make the tie-break (and therefore the whole suggestion order) unstable.
function cmp(a, b) {
	const x = String(a);
	const y = String(b);
	return x < y ? -1 : x > y ? 1 : 0;
}

function pickDisplay(displays) {
	let best = '';
	let bestCount = -1;
	for (const [name, count] of [...displays.entries()].sort((a, b) => {
		if (a[1] !== b[1]) return b[1] - a[1];
		return cmp(a[0].toLowerCase(), b[0].toLowerCase());
	})) {
		if (count > bestCount) {
			best = name;
			bestCount = count;
		}
	}
	return best;
}

export function buildTagIndex(items) {
	const df = new Map();
	const tagTerms = new Map();
	const tagDisplay = new Map();
	const tagFreq = new Map();
	const tagLatest = new Map();
	let docs = 0;
	for (const it of Array.isArray(items) ? items : []) {
		if (!it || typeof it !== 'object') continue;
		const names = labelsOf(it.labels).filter(
			(n) => !MACHINE_LABEL.test(n.key),
		);
		const title = tokenize(it.title || it.summary || '');
		const body = tokenize(String(it.body || '').slice(0, BODY_TOKEN_CAP));
		const labelTokens = names.flatMap((n) => tokenize(n.key));
		// title carries the weight — two copies in the term bag, one df hit
		const weighted = [...title, ...title, ...body, ...labelTokens];
		if (!weighted.length && !names.length) continue;
		docs++;
		for (const t of new Set(weighted)) df.set(t, (df.get(t) || 0) + 1);
		const ts =
			Number(it.createdAt ?? it.created_at ?? it.updatedAt ?? 0) || 0;
		for (const { key, display } of names) {
			tagFreq.set(key, (tagFreq.get(key) || 0) + 1);
			const dm = tagDisplay.get(key) || new Map();
			dm.set(display, (dm.get(display) || 0) + 1);
			tagDisplay.set(key, dm);
			let terms = tagTerms.get(key);
			if (!terms) {
				terms = new Map();
				tagTerms.set(key, terms);
			}
			for (const t of weighted) terms.set(t, (terms.get(t) || 0) + 1);
			if (ts > (tagLatest.get(key) || 0)) tagLatest.set(key, ts);
		}
	}
	return { docs, df, tagTerms, tagDisplay, tagFreq, tagLatest };
}

function idfOf(index) {
	const n = index.docs;
	return (t) => Math.log((n + 1) / ((index.df.get(t) || 0) + 1)) + 1;
}

// Priors only break ties and carry a cold draft; content always dominates.
function priorFor(index, key, now) {
	const freq = index.tagFreq.get(key) || 0;
	const latest = index.tagLatest.get(key) || 0;
	const ageDays = latest ? Math.max(0, (now - latest) / 86400000) : 0;
	const recency = latest ? Math.max(0, 1 - ageDays / 60) : 0;
	return (1 + 0.15 * Math.log(1 + freq)) * (0.9 + 0.1 * recency);
}

function scoreTag(index, key, draftTokens, now) {
	const idf = idfOf(index);
	const terms = index.tagTerms.get(key) || new Map();
	// counts are raw occurrences across every issue carrying the tag, so a tag
	// with more examples would otherwise win on sheer volume. average them
	// per tagged issue: 4 ui examples and 1 server example compare fairly.
	const freq = index.tagFreq.get(key) || 1;
	let content = 0;
	const matched = [];
	for (const t of draftTokens) {
		const count = terms.get(t) || 0;
		if (!count) continue;
		const weight = (count / freq) * idf(t);
		content += weight;
		matched.push({ term: t, weight });
	}
	matched.sort((a, b) => b.weight - a.weight || cmp(a.term, b.term));
	// the 0.001 floor lets frequency/recency rank otherwise-unmatched tags
	// below any real content hit, so an empty draft still suggests something
	const score = content > 0 ? content : 0.001;
	return {
		tag: key,
		display: pickDisplay(index.tagDisplay.get(key) || new Map()),
		score: score * priorFor(index, key, now),
		why: matched.slice(0, 3).map((m) => m.term),
		source: content > 0 ? 'match' : 'prior',
	};
}

// Cold start (no labelled corpus yet): a small keyword map so a brand-new
// repo still hints at bug/ui/docs from the draft wording.
const HINTS = [
	{
		tag: 'bug',
		re: /\b(bug|broken|break|breaks|crash|crashes|error|errors|fail|fails|failing|exception|panic|undefined|null|wrong|regress|regression|doesn'?t work|not working)\b/,
	},
	{
		tag: 'ui',
		re: /\b(ui|css|style|styles|button|buttons|layout|modal|color|colour|font|spacing|align|alignment|render|renders|overlap|overlaps|scroll|flicker|flickers|padding|margin)\b/,
	},
	{
		tag: 'enhancement',
		re: /\b(add|adding|feature|improve|improvement|support|supporting|allow|option|would be nice|request|idea|proposal)\b/,
	},
	{
		tag: 'docs',
		re: /\b(docs|doc|readme|documentation|typo|typos|comment|comments)\b/,
	},
	{
		tag: 'perf',
		re: /\b(slow|slower|lag|laggy|performance|freeze|freezes|freezing|hang|hangs|memory|cpu|expensive|bottleneck)\b/,
	},
	{
		tag: 'security',
		re: /\b(security|vuln|vulnerability|vulnerable|xss|csrf|injection|secret|secrets|auth|credential|credentials)\b/,
	},
];

function hintFor(draft) {
	const text = String(draft || '').toLowerCase();
	const hits = [];
	for (const h of HINTS) if (h.re.test(text)) hits.push(h.tag);
	return hits;
}

function heuristicTags(draft, index, limit, now) {
	const hinted = hintFor(draft);
	// prefer tags this repo already uses; only when it has none do the hint
	// names stand in, so a fresh repo still gets bug/ui instead of nothing
	const known = new Set(index.tagTerms.keys());
	const out = [];
	for (const tag of hinted) {
		if (known.size && !known.has(tag)) continue;
		out.push({
			tag,
			display: known.size
				? pickDisplay(index.tagDisplay.get(tag) || new Map())
				: tag,
			score: 1,
			why: [],
			source: 'hint',
		});
	}
	if (known.size) {
		for (const [key] of [...index.tagTerms.entries()].sort(
			(a, b) =>
				(index.tagFreq.get(b[0]) || 0) -
					(index.tagFreq.get(a[0]) || 0) || cmp(a[0], b[0]),
		)) {
			if (out.length >= limit) break;
			if (out.some((s) => s.tag === key)) continue;
			const scoreTagResult = scoreTag(index, key, [], now);
			out.push(scoreTagResult);
		}
	}
	return out.slice(0, limit);
}

/**
 * Rank existing tags for a draft title/body.
 * @param {string} draft
 * @param {Array<{labels?:Array, title?:string, body?:string, createdAt?:number}>} items
 * @param {{limit?:number, now?:number}} [opts]
 * @returns {Array<{tag:string, display:string, score:number, why:string[]}>}
 */
export function suggestTags(draft, items, opts = {}) {
	const limit = Math.max(1, Number(opts.limit) || 5);
	const now = Number.isFinite(opts.now) ? opts.now : Date.now();
	const index = buildTagIndex(items);
	const draftTokens = [...new Set(tokenize(draft))];
	if (!index.tagTerms.size) return heuristicTags(draft, index, limit, now);
	if (!draftTokens.length) return heuristicTags(draft, index, limit, now);
	const scored = [];
	for (const key of index.tagTerms.keys())
		scored.push(scoreTag(index, key, draftTokens, now));
	scored.sort((a, b) => b.score - a.score || cmp(a.tag, b.tag));
	// Only tags with a real term match are shown; a tag ranked purely by
	// frequency would look arbitrary next to the ones carrying a "matched"
	// explanation. A draft that matches nothing falls back to the usual tags.
	const matched = scored.filter((s) => s.why.length);
	if (!matched.length) return heuristicTags(draft, index, limit, now);
	return matched.slice(0, limit);
}

function vectorOf(tokens, idf) {
	const v = new Map();
	for (const t of tokens) {
		const w = idf(t);
		v.set(t, (v.get(t) || 0) + w);
	}
	return v;
}

function cosine(a, b) {
	let dot = 0;
	let na = 0;
	let nb = 0;
	for (const w of a.values()) na += w * w;
	for (const w of b.values()) nb += w * w;
	if (!na || !nb) return 0;
	for (const [t, w] of a) {
		const w2 = b.get(t);
		if (w2) dot += w * w2;
	}
	return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/**
 * Best near-duplicate for a draft among `items`. Deterministic: highest
 * cosine wins, ties break on the lower id.
 * @returns {{item:object, score:number}|null} null below `threshold`
 */
export function findMostSimilar(items, text, opts = {}) {
	const list = (Array.isArray(items) ? items : []).filter(
		(it) => it && typeof it === 'object',
	);
	if (!list.length) return null;
	const threshold = Number.isFinite(opts.threshold) ? opts.threshold : 0.5;
	const df = new Map();
	const tokenSets = list.map((it) => {
		const toks = [
			...tokenize(it.title || it.summary || ''),
			...tokenize(String(it.body || '').slice(0, BODY_TOKEN_CAP)),
			...labelsOf(it.labels).flatMap((n) => tokenize(n.key)),
		];
		for (const t of new Set(toks)) df.set(t, (df.get(t) || 0) + 1);
		return toks;
	});
	const n = list.length;
	const idf = (t) => Math.log((n + 1) / ((df.get(t) || 0) + 1)) + 1;
	const query = vectorOf(tokenize(text), idf);
	if (!query.size) return null;
	let best = null;
	let bestScore = threshold;
	for (let i = 0; i < list.length; i++) {
		const score = cosine(query, vectorOf(tokenSets[i], idf));
		if (score < bestScore) continue;
		if (best && score === bestScore && cmp(list[i].id, best.item.id) > 0)
			continue;
		best = { item: list[i], score };
		bestScore = score;
	}
	return best;
}

// Priority inference behind `priority: auto` (GROM-GR-115). Deterministic
// keyword tiers over the same tokenizer as the tag ranker — no LLM, no
// network, no randomness: the same text always yields the same tier.
// Severity wins upward: any P1 hit beats any number of P2/P3 hits. No
// negation handling — `not urgent` still reads urgent (same limit as the
// tag hints). Nothing matching falls back to P2 (neutral medium, same
// default as scan's unknown-category tier) at low confidence instead of
// leaving `auto` unresolved.
const P1_WORDS = new Set([
	'crash',
	'crashed',
	'crashing',
	'segfault',
	'panic',
	'outage',
	'urgent',
	'critical',
	'blocker',
	'exploit',
	'vulnerability',
	'vulnerable',
	'xss',
	'csrf',
	'rce',
	'breach',
	'corruption',
	'corrupt',
	'deadlock',
	'security',
	'lose',
	'loses',
	'losing',
	'lost',
	'unsaved',
	'wiped',
	'hijack',
	'hijacking',
]);
const P2_WORDS = new Set([
	'error',
	'fail',
	'failed',
	'failing',
	'failure',
	'break',
	'broke',
	'broken',
	'wrong',
	'incorrect',
	'regression',
	'timeout',
	'timed',
	'exception',
	'leak',
	'leaked',
	'leaking',
	'bug',
	'buggy',
	'defect',
	'flaky',
	'freeze',
	'froze',
	'frozen',
	'hang',
	'hung',
	'slow',
	'lag',
	'lags',
	'laggy',
	'stale',
	'mismatch',
	'null',
]);
const P3_WORDS = new Set([
	'typo',
	'doc',
	'documentation',
	'readme',
	'cosmetic',
	'polish',
	'nit',
	'wording',
	'spacing',
	'padding',
	'margin',
	'alignment',
	'font',
	'minor',
	'trivial',
	'cleanup',
	'refactor',
	'suggestion',
	'idea',
	'proposal',
	'enhancement',
	'feature',
	'request',
	'show',
	'display',
	'surface',
	'expose',
	'version',
	'add',
	'question',
]);
// Verb members of P3_WORDS: only the base form counts (see inferPriority).
const P3_VERBS = new Set([
	'show',
	'display',
	'surface',
	'expose',
	'add',
	'request',
]);
// [pattern, tier, label] — array order is the match order, so the output
// never depends on anything but the text.
const PRIORITY_PHRASES = [
	[/data loss/, 'P1', 'data loss'],
	[/loses? data/, 'P1', 'loses data'],
	[/lost data/, 'P1', 'lost data'],
	[/production (is )?down/, 'P1', 'production down'],
	[/(server|site|service|api|app|system) is down/, 'P1', 'is down'],
	[/auth bypass/, 'P1', 'auth bypass'],
	[/privilege escalation/, 'P1', 'privilege escalation'],
	[/remote code execution/, 'P1', 'remote code execution'],
	[/denial of service/, 'P1', 'denial of service'],
	[/nothing (is )?sav\w*/, 'P1', 'nothing saved'],
	[/not sav\w+/, 'P1', 'not saving'],
	[/doesn.?t (save|persist\w*)/, 'P1', "doesn't save"],
	[/does not (save|persist\w*)/, 'P1', 'does not save'],
	[/not persist\w*/, 'P1', 'not persisting'],
	[/never (save|saved|persist\w*)/, 'P1', 'never saved'],
	[/fail\w* to (save|persist\w*)/, 'P1', 'fails to save'],
	[/doesn.?t work/, 'P2', "doesn't work"],
	[/does not work/, 'P2', 'does not work'],
	[/not working/, 'P2', 'not working'],
	[/null pointer/, 'P2', 'null pointer'],
	[/times? out/, 'P2', 'times out'],
	[/out of memory/, 'P2', 'out of memory'],
	[/feature request/, 'P3', 'feature request'],
	[/nice to have/, 'P3', 'nice to have'],
	[/would be nice/, 'P3', 'would be nice'],
];

/**
 * Infer a concrete priority from issue wording for `priority: auto`.
 * @param {string} text title + body
 * @returns {{priority:'P1'|'P2'|'P3', confidence:'high'|'medium'|'low', reason:string, matched:string[]}}
 */
export function inferPriority(text) {
	const raw = String(text ?? '').toLowerCase();
	const hits = { P1: [], P2: [], P3: [] };
	const seen = new Set();
	for (const t of tokenize(text)) {
		if (seen.has(t)) continue;
		seen.add(t);
		if (P1_WORDS.has(t)) hits.P1.push(t);
		else if (P2_WORDS.has(t)) hits.P2.push(t);
		else if (P3_WORDS.has(t)) {
			// Verb signals only count in base form: `shows blank box` is a
			// symptom report (falls through to P2), `Show app version` is a
			// request (P3). The tokenizer folds inflections, so confirm the
			// base form against the raw text. Fixed word list — safe to RegExp.
			if (P3_VERBS.has(t) && !new RegExp(`\\b${t}\\b`).test(raw))
				continue;
			hits.P3.push(t);
		}
	}
	for (const [re, tier, label] of PRIORITY_PHRASES) {
		if (re.test(raw)) hits[tier].push(label);
	}
	for (const tier of ['P1', 'P2', 'P3']) {
		if (!hits[tier].length) continue;
		const matched = hits[tier].slice(0, 3);
		const phraseHit = matched.some((m) => m.includes(' '));
		return {
			priority: tier,
			confidence: phraseHit || hits[tier].length > 1 ? 'high' : 'medium',
			reason: `${tier} signal: ${matched.join(', ')}`,
			matched,
		};
	}
	return {
		priority: 'P2',
		confidence: 'low',
		reason: 'no priority signal, default P2',
		matched: [],
	};
}
