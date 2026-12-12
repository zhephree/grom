// empty-state.js — systematic empty / error states (GROM-GR-97, approach B).
// Per-view illustrative: icon circle + title + sub + action.
// Icons only from ./icons.js (no emoji); text escaped via ./utils.js esc().
// actionHtml is trusted caller markup (button/link with its own id).

import { icon } from './icons.js';
import { esc } from './utils.js';

export function emptyState({ icon: name, title, sub, actionHtml, compact }) {
	const cls = compact ? 'empty-state empty-state--compact' : 'empty-state';
	let h = `<div class="${cls}" role="status">`;
	if (name)
		h += `<div class="empty-state__icon">${icon(name, { size: 20 })}</div>`;
	if (title) h += `<div class="empty-state__title">${esc(title)}</div>`;
	if (sub) h += `<div class="empty-state__sub">${esc(sub)}</div>`;
	if (actionHtml) h += `<div class="empty-state__action">${actionHtml}</div>`;
	h += '</div>';
	return h;
}

export function errorState({ title, sub, retryId, retryLabel, compact }) {
	return emptyState({
		icon: 'warning',
		title: title || 'Failed to load',
		sub,
		compact,
		actionHtml: retryId
			? `<button class="btn" id="${esc(retryId)}">${esc(retryLabel || 'Retry')}</button>`
			: '',
	});
}
