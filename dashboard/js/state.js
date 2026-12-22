// state.js — shared mutable dashboard state (single writer pattern) (GH #115: split from dashboard/index.html).
const _doc =
	typeof document !== 'undefined' ? document : { getElementById: () => null };
const _ls = (() => {
	try {
		// In Node 22+ the global localStorage getter exists and prints an
		// ExperimentalWarning on access when --localstorage-file is unset.
		// Only touch it in a browser context (server code imports nlp/utils
		// through issues/store).
		if (typeof window === 'undefined')
			return { getItem: () => null, setItem: () => {} };
		if (
			typeof localStorage !== 'undefined' &&
			localStorage &&
			typeof localStorage.getItem === 'function'
		)
			return localStorage;
	} catch {}
	return { getItem: () => null, setItem: () => {} };
})();
export const $app = _doc.getElementById('app');

export const S = {
	overview: null,
	view: 'queue',
	selectedRepo: null,
	selectedPR: null,
	selectedBugId: null,
	selectedBugRepo: null,
	filePath: null,
	fileLine: null,
	fileReturnTo: null,
	configData: null,
	configErrors: [],
	configSection: 'discovery',
	configRepo: null,
	configDirty: false,
	configSnapshot: null,
	configReposSearch: '',
	configReposScanOnly: false,
	configTab: 'overview',
	automationTab: 'agents',
	agentPresetsCache: { presets: {}, placeholders: [] },
	lastGeneratedAt: null,
	lastRefreshAt: null,
	refreshFailed: false,
	_staleBehind: false,
	autofixRunning: new Set(),
	// scan accept (promote) requests in flight — render-time busy state,
	// same pattern as autofixRunning: paint on the node alone is wiped by
	// any background re-render mid-flight, the set survives it.
	acceptRunning: new Set(),
	_autofixPrevRunning: new Set(),
	// set on the first completed reconcile (either poll door): before that
	// the running set is empty-but-unknown, after that empty means idle
	_autofixPrimed: false,
	bugPollGen: 0,
	autofixJobs: [],
	autofixPrKeys: new Set(),
	_optimisticAutofix: new Map(),
	autoFixCollapsed: _ls.getItem('grom:autoFixCollapsed') === 'true',
	globalRepo: null,
	pendingGlobalRepo: null,
	bulkSelected: new Set(),
	bulkMerging: false,
	bulkClosing: false,
	bulkSelectedBugs: new Set(),
	bulkBugging: false,
	bulkAutofixing: false,
	deployPending: [],
	_settledPrs: new Map(),
	_closedBugs: new Map(),
	_deployedPrs: new Map(),
	_prMergeFailures: new Map(),
	_staleBaseOverrides: new Map(),
	_autoMergeQueued: new Map(),
	_prMergePending: new Map(),
	_prsAutofixFetching: false,
	notifications: [],
	_notificationsSig: '',
	tasksCache: [],
	_optimisticTasks: new Map(),
	_taskPrevStatus: new Map(),
	_taskSettledAt: new Map(),
	_dismissedTasks: new Set(),
	taskBarExpanded: false,
	tasksFilter: { q: '', status: 'all', type: 'all' },
	_lastRenderView: null,
	_lastRenderPR: null,
	_lastRenderBug: null,
	_lastRenderRepo: null,
	_staleSig: null,
	// the overview object the screen was last painted from — staleness is
	// measured against this, never against the previous fetch
	_renderedOverview: null,
	_staleView: null,
	_staleSel: null,
	_staleVisible: false,
	filterState: {
		prios: new Set(['P1', 'P2', 'P3', 'none']),
		sources: new Set([
			'detail',
			'github',
			'gitlab',
			'forgejo',
			'monday',
			'scan',
			'grom',
		]),
		statuses: new Set([
			'open',
			'in_progress',
			'blocked',
			'in_review',
			'resolved',
			'dismissed',
		]),
		labels: new Set(),
		secOnly: false,
		excludeSec: false,
		repos: new Set(),
		search: '',
		sort: 'priority',
	},
	prFilterState: {
		repos: new Set(),
		ci: new Set(['pass', 'pending', 'fail', 'unknown']),
		state: new Set(['OPEN']),
		mergeable: new Set(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']),
		review: new Set(),
		risk: new Set(['low', 'medium', 'high']),
		linked: 'all',
		search: '',
		sort: 'updated_desc',
	},
	prFilterPanelOpen: false,
	_themeMql: null,
	_skeletonUntil: 0,
};
