// generated-prs.js — pure classifier for auto-generated PRs in the PR list.
// No DOM/S/imports: node tests import this directly. Detection stays
// conservative: provider bot metadata, bot-only labels, and the explicit
// footer grom puts on its own automated PRs (never branch-name guesses).

const GENERATED_LABELS = new Set([
	'grom-generated',
	'autogen',
	'auto-generated',
	'automated',
	'bot',
	'generated',
]);

const BOT_LOGIN_RE = /\[bot\]$/i;
const BODY_MARKER_RE =
	/^\s*\*{0,2}\s*created automatically by grom(?:\s+(?:scan|autofix))?\s*\*{0,2}\s*$/im;

function labelName(label) {
	if (typeof label === 'string') return label;
	if (label && typeof label === 'object')
		return label.name || label.label || '';
	return '';
}

export function isGeneratedPr(pr) {
	if (!pr || typeof pr !== 'object') return false;
	const author = pr.author;
	if (author && typeof author === 'object') {
		if (author.isBot || author.is_bot || author.bot) return true;
		const login = String(
			author.login || author.username || author.nickname || '',
		).trim();
		if (BOT_LOGIN_RE.test(login)) return true;
	}
	if (Array.isArray(pr.labels)) {
		for (const label of pr.labels) {
			const name = labelName(label).trim().toLowerCase();
			if (name && GENERATED_LABELS.has(name)) return true;
		}
	}
	if (typeof pr.body === 'string' && BODY_MARKER_RE.test(pr.body))
		return true;
	return false;
}

export function partitionGeneratedPRs(prs) {
	const plain = [];
	const generated = [];
	for (const pr of Array.isArray(prs) ? prs : [])
		(isGeneratedPr(pr) ? generated : plain).push(pr);
	return { plain, generated };
}
