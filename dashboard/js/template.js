// template.js — native <template> loader + fill helpers (GROM-GR-68 pilot).
//
// Views live in dashboard/views/*.html as <template id="..."> elements.
// JS fetches them once (lazy per view), clones, and fills slots via
// textContent (XSS-safe) except explicit html islands (statusBadge,
// labelsHtml, listHeadHtml) which arrive as already-escaped fragments.
const cache = new Map(); // id -> HTMLTemplateElement
const pending = new Map(); // name -> Promise<void>

function storeTemplates(doc) {
	for (const t of doc.querySelectorAll('template[id]')) {
		if (!cache.has(t.id)) cache.set(t.id, t);
	}
}

// View shells and the shared row partials they stamp. A view is ready
// when its shell plus every partial is cached — one ensureView call warms
// the whole set (shell + partials in parallel, not serially).
const VIEW_PARTS = {
	queue: { view: 'queue-view', partials: ['shared/bug-row'] },
	'pr-list': { view: 'pr-list-view', partials: ['shared/pr-row'] },
	'bug-detail': { view: 'bug-detail-view', partials: [] },
	'pr-detail': { view: 'pr-detail-view', partials: [] },
	file: { view: 'file-view', partials: [] },
	tasks: { view: 'tasks-view', partials: [] },
	'config/discovery': { view: 'config-discovery', partials: [] },
	'config/network': { view: 'config-network', partials: [] },
	'config/appearance': { view: 'config-appearance', partials: [] },
	'config/notify': { view: 'config-notify', partials: [] },
	'config/automation': { view: 'config-automation', partials: [] },
	'config/scanning': { view: 'config-scanning', partials: [] },
	'config/repos-list': { view: 'config-repos-list', partials: [] },
	'config/repo-detail': { view: 'config-repo-detail', partials: [] },
	repos: { view: 'repos-view', partials: [] },
	repo: { view: 'repo-view', partials: [] },
	'shared/bug-row': { view: 'bug-row', partials: [] },
	'shared/pr-row': { view: 'pr-row', partials: [] },
};

function templateIdFor(name) {
	return name.startsWith('shared/') ? name.slice('shared/'.length) : null;
}

export function isViewReady(name) {
	const spec = VIEW_PARTS[name];
	if (spec)
		return (
			cache.has(spec.view) &&
			spec.partials.every((p) => cache.has(templateIdFor(p)))
		);
	return cache.has(name);
}

function fetchTemplate(name) {
	return fetch(`/views/${name}.html`, {
		cache: 'no-store',
		credentials: 'same-origin',
	})
		.then((res) => {
			if (!res.ok) throw new Error(`view ${name} ${res.status}`);
			return res.text();
		})
		.then((text) => {
			const doc = new DOMParser().parseFromString(text, 'text/html');
			storeTemplates(doc);
		});
}

export function ensureView(name) {
	if (isViewReady(name)) return Promise.resolve();
	const key = name;
	if (pending.has(key)) return pending.get(key);
	const spec = VIEW_PARTS[name];
	const names = spec ? [name, ...spec.partials] : [name];
	const p = Promise.all(names.map(fetchTemplate)).finally(() => {
		pending.delete(key);
	});
	pending.set(key, p);
	return p;
}

export function clone(id) {
	const t = cache.get(id);
	if (!t)
		throw new Error(`template ${id} not loaded — call ensureView first`);
	return document.importNode(t.content, true);
}

// Turn an already-escaped helper string (statusBadge, labelsHtml,
// listHeadHtml, bulkBarHtml) into a fragment for replaceChildren.
// Source strings already run esc() on data — this only parses structure.
export function fragFromHtml(html) {
	const t = document.createElement('template');
	t.innerHTML = String(html || '');
	return t.content;
}

// Shorthand for the common case: text slots via textContent.
export function fillText(root, bindings) {
	for (const [sel, val] of Object.entries(bindings)) {
		const el = root.querySelector(sel);
		if (!el) continue;
		if (val == null || val === '') {
			el.remove();
			continue;
		}
		el.textContent = String(val);
	}
}
