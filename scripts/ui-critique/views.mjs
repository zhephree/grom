// views.mjs — shared view matrix for the ui-critique harness. Pure, no deps
// so capture/critique/report/tests can all import it without playwright.

export const THEMES = ['light', 'dark'];

export const VIEWPORTS = {
	desktop: { width: 1440, height: 900, label: '1440x900' },
	mobile: { width: 375, height: 812, label: '375x812' },
};

export const MODELS = {
	primary: 'opencode-go/muse-spark-1.3-contributor',
	free: 'opencode/nemotron-3.5-super-vl-free',
	alt: 'opencode-go/gpt-6-luna',
	escalate: 'opencode/gemini-3.8-flash',
	escalate2: 'opencode-go/mimo-v2.6-pro',
};

export const MODEL_COSTS = {
	'opencode-go/muse-spark-1.3-contributor': { in: 0.1, out: 0.2 },
	'opencode/nemotron-3.5-super-vl-free': { in: 0, out: 0 },
	'opencode-go/gpt-6-luna': { in: 0.1, out: 0.5 },
	'opencode/gemini-3.8-flash': { in: 0.75, out: 3.75 },
	'opencode-go/mimo-v2.6-pro': { in: 0.435, out: 0.87 },
};

// Static routes mirror dashboard/js/router.js. Detail views carry a
// `resolve` hint — capture.mjs swaps in a real id from /api/overview,
// falling back to the list route when the dashboard is empty.
export const VIEW_REGISTRY = [
	{ key: 'queue', route: '/', label: 'Queue', interaction: 'select 2 rows for bulk bar' },
	{ key: 'issue-open', route: '/bugs/demo', resolve: 'bug', fallback: '/', label: 'Issue Detail (open)', interaction: 'expand timeline details' },
	{ key: 'issue-closed', route: '/bugs/demo', resolve: 'bugClosed', fallback: '/', label: 'Issue Detail (closed)', interaction: 'reopen modal' },
	{ key: 'prs-list', route: '/prs', label: 'PRs List', interaction: 'select rows for bulk close' },
	{ key: 'pr-detail', route: '/prs/demo/demo/1', resolve: 'pr', fallback: '/prs', label: 'PR Detail', interaction: 'lifecycle card + diff wrap toggle' },
	{ key: 'repos-list', route: '/repos', label: 'Repos List', interaction: 'none' },
	{ key: 'repo-detail', route: '/repos/demo/demo', resolve: 'repo', fallback: '/repos', label: 'Repo Detail', interaction: 'create PR modal trigger' },
	{ key: 'config-discovery', route: '/config/discovery', label: 'Config Discovery', interaction: 'none' },
	{ key: 'config-automation', route: '/config/automation', label: 'Config Automation', interaction: 'none' },
	{ key: 'config-repos', route: '/config/repos', label: 'Config Per-Repo', interaction: 'expand one repo row' },
	{ key: 'config-appearance', route: '/config/appearance', label: 'Config Appearance', interaction: 'theme + palette controls' },
	{ key: 'tasks', route: '/tasks', label: 'Tasks / Jobs', interaction: 'open log drawer if present' },
	{ key: 'modal-create-pr', route: '/prs', label: 'Modal Create PR', modal: true, interaction: 'open create PR modal' },
];

export function pngFilename(viewKey, viewportName, theme) {
	const vp = VIEWPORTS[viewportName] || VIEWPORTS.desktop;
	return `${viewKey}-${vp.width}-${theme}.png`;
}

export function expandMatrix({ views = null, themes = ['light', 'dark'], viewports = ['desktop'] } = {}) {
	const keys = views && views.length ? views : VIEW_REGISTRY.map((v) => v.key);
	const out = [];
	for (const key of keys) {
		const view = VIEW_REGISTRY.find((v) => v.key === key);
		if (!view) throw new Error(`unknown view: ${key}`);
		for (const viewport of viewports) {
			if (!VIEWPORTS[viewport]) throw new Error(`unknown viewport: ${viewport}`);
			for (const theme of themes) {
				if (!THEMES.includes(theme)) throw new Error(`unknown theme: ${theme}`);
				out.push({ ...view, viewport, theme });
			}
		}
	}
	return out;
}

export function estimateCostUsd(model, inputTokens, outputTokens) {
	const c = MODEL_COSTS[model] || { in: 0, out: 0 };
	return ((inputTokens / 1e6) * c.in + (outputTokens / 1e6) * c.out);
}

export function parseCommonArgs(argv) {
	const args = { theme: 'both', viewport: 'desktop', view: null, bothViewports: false };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === '--theme') args.theme = argv[++i] || 'both';
		else if (a === '--viewport') args.viewport = argv[++i] || 'desktop';
		else if (a === '--both-viewports') args.bothViewports = true;
		else if (a === '--view') args.view = (argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
	}
	const themes = args.theme === 'both' ? ['light', 'dark'] : [args.theme];
	for (const t of themes) {
		if (!THEMES.includes(t)) throw new Error(`--theme must be light|dark|both, got ${args.theme}`);
	}
	let viewports = ['desktop'];
	if (args.bothViewports) viewports = ['desktop', 'mobile'];
	else if (args.viewport === 'both') viewports = ['desktop', 'mobile'];
	else if (args.viewport === '375' || args.viewport === 'mobile') viewports = ['mobile'];
	else if (args.viewport !== 'desktop' && args.viewport !== '1440') throw new Error(`--viewport must be desktop|mobile|both, got ${args.viewport}`);
	return { themes, viewports, views: args.view };
}
