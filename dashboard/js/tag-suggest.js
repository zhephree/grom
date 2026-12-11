// tag-suggest.js — deterministic tag chips + near-duplicate hint for the
// issue create/edit modals (GROM-GR-108). Suggestions come from the repo's own
// bug corpus via nlp.js (local TF-IDF, no LLM, same input → same order).
import { suggestTags, findMostSimilar } from './nlp.js';
import { keyedBugRef } from './utils.js';

// Append `name` as a new comma-separated token on the labels input, keeping
// what is already there and never duplicating a label.
export function appendLabelToken(input, name) {
	if (!input) return;
	const value = String(name || '').trim();
	if (!value) return;
	const parts = String(input.value || '')
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
	if (parts.some((p) => p.toLowerCase() === value.toLowerCase())) return;
	parts.push(value);
	input.value = parts.join(', ');
	input.dispatchEvent(new Event('input', { bubbles: true }));
	input.focus();
}

function usedLabelsOf(input) {
	return new Set(
		String(input?.value || '')
			.split(',')
			.map((s) => s.trim().toLowerCase())
			.filter(Boolean),
	);
}

const TIP = {
	match: "Matches this repo's existing issues",
	prior: 'Used often in this repo',
	hint: 'Suggested from the wording — not used in this repo yet',
};

function chipEl(name, why, source) {
	const b = document.createElement('button');
	b.type = 'button';
	b.className = 'tag-suggest__chip';
	b.dataset.suggestTag = name;
	b.textContent = name;
	b.title =
		source === 'match' && why?.length
			? `Matched "${why.join('", "')}" in this repo's issues`
			: TIP[source] || 'Used in this repo';
	return b;
}

/**
 * Wire suggestion chips + duplicate hint onto an issue modal.
 * `items()` returns the repo's bugs (open + recently closed), `draftEls` are
 * the title/body fields whose text seeds the ranking.
 */
export function attachTagAssist({
	chipsHost,
	dupHost,
	input,
	draftEls,
	items,
	fallbackLabels,
	loadHistory,
	onPick,
	limit = 5,
}) {
	if (!chipsHost || !input || typeof items !== 'function') {
		return { refresh() {} };
	}
	// grom-113: the queue alone only carries the last handful of closed issues,
	// which is a thin corpus to learn tags from. History arrives async and is
	// merged once it lands (deduped by id, so an issue already in the queue is
	// not double-counted).
	let historyItems = [];
	let historySeen = false;
	const corpusOf = () => {
		const byId = new Map();
		for (const it of items() || []) if (it?.id) byId.set(it.id, it);
		for (const it of historyItems)
			if (it?.id && !byId.has(it.id)) byId.set(it.id, it);
		const corpus = [...byId.values()];
		// the user's own label history keeps the fallback list useful on a repo
		// whose queue carries no labels yet (it is what the old combobox had)
		const labels = (fallbackLabels || []).filter(
			(l) => typeof l === 'string' && l.trim(),
		);
		if (!labels.length) return corpus;
		return corpus.concat([{ labels, title: '', body: '' }]);
	};
	const draft = () =>
		(draftEls || [])
			.map((el) => String(el?.value || ''))
			.join(' ')
			.trim();
	let lastKey = null;
	const refresh = () => {
		const corpus = corpusOf();
		const used = usedLabelsOf(input);
		const text = draft();
		// keystroke-frequency work: bail out before touching the corpus when
		// nothing that feeds the ranking actually changed
		const key = `${text}\u0000${[...used].sort().join(',')}\u0000${corpus.length}`;
		if (key === lastKey) return;
		lastKey = key;
		const suggestions = suggestTags(text, corpus, {
			limit: limit + used.size,
		})
			.filter((s) => !used.has(s.tag))
			.slice(0, limit);
		chipsHost.replaceChildren();
		if (suggestions.length) {
			chipsHost.classList.remove('is-hidden');
			const label = document.createElement('span');
			label.className = 'tag-suggest__label';
			label.textContent = 'Suggest';
			chipsHost.appendChild(label);
			for (const s of suggestions)
				chipsHost.appendChild(
					chipEl(s.display || s.tag, s.why, s.source),
				);
		} else {
			chipsHost.classList.add('is-hidden');
		}
		if (dupHost) {
			const tokens = text
				.split(/[^A-Za-z0-9]+/)
				.filter((t) => t.length > 2);
			const hit =
				tokens.length >= 3
					? findMostSimilar(corpus, text, { threshold: 0.5 })
					: null;
			dupHost.replaceChildren();
			if (hit && hit.item?.id) {
				const ref =
					keyedBugRef(hit.item.id, hit.item.repo) || hit.item.id;
				dupHost.classList.remove('is-hidden');
				dupHost.textContent = `Looks similar to ${ref} — ${String(
					hit.item.title || '',
				).slice(0, 60)}`;
			} else {
				dupHost.classList.add('is-hidden');
			}
		}
	};
	chipsHost.addEventListener('click', (e) => {
		const chip = e.target.closest('[data-suggest-tag]');
		if (!chip) return;
		e.preventDefault();
		const name = chip.dataset.suggestTag;
		if (typeof onPick === 'function') onPick(name);
		else appendLabelToken(input, name);
		refresh();
	});
	for (const el of draftEls || []) el?.addEventListener('input', refresh);
	input.addEventListener('input', refresh);
	refresh();
	if (typeof loadHistory === 'function') {
		Promise.resolve()
			.then(() => loadHistory())
			.then((extra) => {
				if (historySeen || !Array.isArray(extra) || !extra.length)
					return;
				historySeen = true;
				historyItems = extra;
				refresh();
			})
			.catch(() => {});
	}
	return { refresh };
}
