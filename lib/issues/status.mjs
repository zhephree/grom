// status.mjs — shared issue-status vocabulary (GROM-42).
//
// Canonical statuses: open | in_progress | blocked | in_review | resolved |
// dismissed. Active (queue-visible) = first four; terminal = last two.
// Transitions are free — no state machine, any active <-> any active or
// terminal. SCM/tracker issues (github/gitlab/forgejo) only know open/closed, so
// active states ride as `status:*` labels with a local overlay fallback
// (see overlay.mjs) when label writes fail.
export const STATUSES = [
	'open',
	'in_progress',
	'blocked',
	'in_review',
	'resolved',
	'dismissed',
];

export const ACTIVE_STATUSES = new Set([
	'open',
	'in_progress',
	'blocked',
	'in_review',
]);
export const TERMINAL_STATUSES = new Set(['resolved', 'dismissed']);

const ALIASES = {
	open: 'open',
	in_progress: 'in_progress',
	'in-progress': 'in_progress',
	'in progress': 'in_progress',
	inprogress: 'in_progress',
	blocked: 'blocked',
	block: 'blocked',
	in_review: 'in_review',
	'in-review': 'in_review',
	'in review': 'in_review',
	review: 'in_review',
	resolved: 'resolved',
	resolve: 'resolved',
	closed: 'resolved',
	done: 'resolved',
	fixed: 'resolved',
	dismissed: 'dismissed',
	dismiss: 'dismissed',
	wontfix: 'dismissed',
	'wont fix': 'dismissed',
	"won't fix": 'dismissed',
};

export function normalizeStatus(s) {
	const key = String(s ?? '')
		.trim()
		.toLowerCase();
	const out = ALIASES[key];
	if (!out) {
		const e = new Error(
			`unknown status "${String(s)}" (expected ${STATUSES.join('|')})`,
		);
		e.code = 'BAD_STATUS';
		throw e;
	}
	return out;
}

// Lenient read path — never throws, legacy/foreign values fall back to open.
export function coerceStatus(s) {
	try {
		return normalizeStatus(s);
	} catch {
		return 'open';
	}
}

export function isActiveStatus(s) {
	return ACTIVE_STATUSES.has(coerceStatus(s));
}

export function isTerminalStatus(s) {
	return TERMINAL_STATUSES.has(coerceStatus(s));
}

// SCM label scheme: active states are `status:*` labels on the tracker issue.
// Terminals use the provider's native closed state (GH/Forgejo have one
// closed bucket — dismissed-vs-resolved is remembered via overlay).
export const STATUS_LABELS = {
	in_progress: 'status:in_progress',
	blocked: 'status:blocked',
	in_review: 'status:in_review',
};

const LABEL_ALIASES = {
	'status:in_progress': 'in_progress',
	'status:in-progress': 'in_progress',
	'status:in progress': 'in_progress',
	'status:blocked': 'blocked',
	'status:block': 'blocked',
	'status:in_review': 'in_review',
	'status:in-review': 'in_review',
	'status:in review': 'in_review',
	'status:review': 'in_review',
};

// First status label wins; no status label means open. Case-insensitive,
// works on plain strings (grom/detail) and gh-style {name} objects.
export function parseStatusFromLabels(labels) {
	if (!Array.isArray(labels)) return 'open';
	for (const l of labels) {
		const name = String(typeof l === 'string' ? l : l?.name || '')
			.trim()
			.toLowerCase();
		if (!name) continue;
		if (LABEL_ALIASES[name]) return LABEL_ALIASES[name];
	}
	return 'open';
}

// Label to add for a status, or null when no label is needed (open + terminals).
export function statusLabelFor(status) {
	const n = coerceStatus(status);
	return STATUS_LABELS[n] || null;
}

// Agent-claim marker (GROM-rattle): when an agent claims an issue it sets
// `claimedByAgent` (or the `agent` label on hosted trackers) so the dashboard
// can render a working indicator on the In Progress pill. Plain string match,
// same normalization as status labels; collisions with a pre-existing `agent`
// label would read as agent-claimed (namespace to `grom:agent` if that bites).
export const AGENT_LABEL = 'agent';

export function claimedByAgentFromLabels(labels) {
	if (!Array.isArray(labels)) return false;
	return labels.some(
		(l) =>
			String(typeof l === 'string' ? l : l?.name || '')
				.trim()
				.toLowerCase() === AGENT_LABEL,
	);
}

// Every status label that does NOT belong to `status` — remove these when
// switching so an issue never wears two statuses at once.
export function otherStatusLabels(status) {
	const n = coerceStatus(status);
	return Object.entries(STATUS_LABELS)
		.filter(([k]) => k !== n)
		.map(([, v]) => v);
}
