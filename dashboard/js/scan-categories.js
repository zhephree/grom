// Canonical scan category metadata. The global Scanning tab and the per-repo
// override table both render from this list, so a category added to
// lib/config.mjs DEFAULTS.scan.categories must be added here too — otherwise
// it gets no UI and no per-repo override (that omission is how security, a11y
// and defects stayed JSON-only for a while).
export const SCAN_CATEGORIES = [
	{
		key: 'doc-drift',
		label: 'Doc drift',
		desc: 'README vs code',
		defaults: {
			enabled: true,
			schedule: 'diff-and-full',
			action: 'pr',
			minConfidence: 'medium',
			minSeverity: null,
		},
	},
	{
		key: 'dead-code',
		label: 'Dead code',
		desc: 'Unused exports',
		defaults: {
			enabled: true,
			schedule: 'full-only',
			action: 'pr',
			minConfidence: 'high',
			minSeverity: null,
		},
	},
	{
		key: 'security',
		label: 'Security',
		desc: 'Vulns + secrets',
		defaults: {
			enabled: true,
			schedule: 'diff-and-full',
			action: 'issue',
			minConfidence: 'high',
			minSeverity: null,
		},
	},
	{
		key: 'a11y',
		label: 'A11y',
		desc: 'Alt, labels, ARIA',
		defaults: {
			enabled: true,
			schedule: 'full-only',
			action: 'issue',
			minConfidence: 'medium',
			minSeverity: null,
		},
	},
	{
		key: 'defects',
		label: 'Defects',
		desc: 'Logic bugs (LLM, opt-in)',
		defaults: {
			enabled: false,
			schedule: 'off',
			action: 'issue',
			minConfidence: 'high',
			minSeverity: null,
		},
	},
];

export const SCAN_CATEGORY_KEYS = SCAN_CATEGORIES.map((c) => c.key);

export const SEVERITY_LEVELS = ['critical', 'high', 'medium', 'low', 'info'];

export function scanCategoryMeta(key) {
	return SCAN_CATEGORIES.find((c) => c.key === key) || null;
}
