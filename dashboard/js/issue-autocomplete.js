// issue-autocomplete.js — # and provider-prefix autocomplete at cursor in body
import { S } from './state.js';
import { esc, badge, labelsHtml, isTerminalStatus } from './utils.js';
import { tokenize } from './nlp.js';
import { skeletonFor } from './skeleton.js';
import { emptyState } from './empty-state.js';

let overlay = null;
let active = null; // { textarea, repo, selectedIdx, filtered, token }

function ensureOverlay() {
	if (overlay && document.body.contains(overlay)) return overlay;
	overlay = document.createElement('div');
	overlay.id = 'issueAcOverlay';
	overlay.className = 'issue-ac';
	overlay.setAttribute('role', 'listbox');
	overlay.style.display = 'none';
	document.body.appendChild(overlay);
	overlay.addEventListener('mousedown', (e) => {
		const btn = e.target.closest('[data-issue-pick]');
		if (!btn) return;
		e.preventDefault();
		const ta = active?.textarea;
		const tok = active?.token;
		const id = btn.getAttribute('data-issue-pick');
		if (ta && tok && id) insertPick(ta, tok, id);
	});
	return overlay;
}

function isInCode(text, pos) {
	const before = text.slice(0, pos);
	const fenceCount = (before.match(/```/g) || []).length;
	if (fenceCount % 2 === 1) return true;
	const lineStart = before.lastIndexOf('\n') + 1;
	const lineBefore = before.slice(lineStart);
	const ticks = (lineBefore.match(/`/g) || []).length;
	if (ticks % 2 === 1) return true;
	return false;
}

function detectToken(text, pos) {
	const slice = text.slice(0, pos);
	// hash trigger first
	const hashIdx = slice.lastIndexOf('#');
	if (hashIdx !== -1) {
		const token = slice.slice(hashIdx, pos);
		if (/^#[^\s]*$/.test(token)) {
			const before = hashIdx > 0 ? slice[hashIdx - 1] : '';
			if (!before || /[\s\(\[\{\<"'`]/.test(before)) {
				return {
					trigger: 'hash',
					token,
					start: hashIdx,
					end: pos,
					query: token.slice(1).toLowerCase(),
				};
			}
		}
	}
	const m = slice.match(/(grom-|gh-|gl-|forgejo-|monday-|bug_|scan-)([^\s]*)$/i);
	if (m) {
		const token = m[0];
		const start = slice.length - token.length;
		const before = start > 0 ? slice[start - 1] : '';
		if (!before || /[\s\(\[\{\<"'`#]/.test(before)) {
			if (token.length > m[1].length) {
				return {
					trigger: 'prefix',
					token,
					start,
					end: pos,
					query: token.toLowerCase(),
				};
			}
		}
	}
	return null;
}

function getIssuesForRepo(repo) {
	if (!repo || !S.overview) return [];
	const r = (S.overview.repos || []).find((x) => x.repo === repo);
	const list = r && Array.isArray(r.pendingBugs) ? r.pendingBugs : [];
	// dedup by id lower
	const seen = new Set();
	const out = [];
	for (const b of list) {
		const id = String(b?.id || '').toLowerCase();
		if (!id || seen.has(id)) continue;
		seen.add(id);
		out.push(b);
	}
	// also consider queue for this repo if pendingBugs was empty (e.g. sidecar)
	if (!out.length && Array.isArray(S.overview.queue)) {
		for (const b of S.overview.queue) {
			if (b.repo !== repo) continue;
			const id = String(b?.id || '').toLowerCase();
			if (!id || seen.has(id)) continue;
			seen.add(id);
			out.push(b);
		}
	}
	return out;
}

function getClosedIssuesForRepo(repo) {
	if (!repo || !S.overview) return [];
	const r = (S.overview.repos || []).find((x) => x.repo === repo);
	const list =
		r && Array.isArray(r.recentlyClosedBugs) ? r.recentlyClosedBugs : [];
	return list.slice(0, 5);
}

function filterIssues(issues, query) {
	if (!query)
		return issues
			.slice()
			.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
			.slice(0, 6);
	const q = query.toLowerCase();
	// GROM-GR-108: order-free token match so "button style" still finds
	// "Styles are broken on buttons", with the shared-token count as the
	// tie-break inside a tier (then priority/recency, as before).
	const qTokens = [...new Set(tokenize(query))];
	const scored = [];
	for (const b of issues) {
		const id = String(b.id || '').toLowerCase();
		const title = String(b.title || '').toLowerCase();
		const body = String(b.body || b.summary || '').toLowerCase();
		const labels = (b.labels || [])
			.map((l) =>
				String(typeof l === 'string' ? l : l.name || '').toLowerCase(),
			)
			.join(' ');
		const hay = `${title} ${body} ${labels} ${id}`;
		let score = 99;
		if (id.includes(q)) score = 0;
		else if (title.includes(q)) score = 1;
		else if (labels.includes(q)) score = 2;
		else if (qTokens.length && qTokens.every((t) => hay.includes(t)))
			score = 3;
		else continue;
		let overlap = 0;
		if (qTokens.length)
			for (const t of qTokens) if (hay.includes(t)) overlap++;
		scored.push({ b, score, overlap });
	}
	scored.sort((a, b) => {
		if (a.score !== b.score) return a.score - b.score;
		if (b.overlap !== a.overlap) return b.overlap - a.overlap;
		const ao = { P1: 0, P2: 1, P3: 2, none: 3 }[a.b.priority] ?? 3;
		const bo = { P1: 0, P2: 1, P3: 2, none: 3 }[b.b.priority] ?? 3;
		if (ao !== bo) return ao - bo;
		return (b.b.createdAt || 0) - (a.b.createdAt || 0);
	});
	return scored.map((x) => x.b).slice(0, 8);
}

function getFilteredForRepo(repo, query) {
	const open = getIssuesForRepo(repo);
	const openFiltered = filterIssues(open, query);
	if (!query) return openFiltered;
	const closed = getClosedIssuesForRepo(repo);
	if (!closed.length) return openFiltered;
	const closedFiltered = filterIssues(closed, query);
	if (!closedFiltered.length) return openFiltered;
	const seen = new Set(
		openFiltered.map((b) => String(b.id || '').toLowerCase()),
	);
	const merged = [...openFiltered];
	for (const b of closedFiltered) {
		const id = String(b.id || '').toLowerCase();
		if (seen.has(id)) continue;
		merged.push(b);
		if (merged.length >= 8) break;
		seen.add(id);
	}
	return merged.slice(0, 8);
}

function getCaretCoords(textarea, pos) {
	const mirror = document.createElement('div');
	const style = getComputedStyle(textarea);
	mirror.style.position = 'absolute';
	mirror.style.visibility = 'hidden';
	mirror.style.whiteSpace = 'pre-wrap';
	mirror.style.wordWrap = 'break-word';
	mirror.style.overflow = 'hidden';
	mirror.style.top = '0';
	mirror.style.left = '-9999px';
	const props = [
		'fontFamily',
		'fontSize',
		'fontWeight',
		'fontStyle',
		'letterSpacing',
		'textTransform',
		'wordSpacing',
		'lineHeight',
		'paddingTop',
		'paddingRight',
		'paddingBottom',
		'paddingLeft',
		'borderTopWidth',
		'borderRightWidth',
		'borderBottomWidth',
		'borderLeftWidth',
		'boxSizing',
		'width',
		'textAlign',
		'direction',
	];
	for (const p of props) mirror.style[p] = style[p];
	mirror.style.width = textarea.clientWidth + 'px';
	// mirror content up to pos
	const text = textarea.value.slice(0, pos);
	// escape and preserve whitespace
	const escaped = esc(text).replace(/\n/g, '<br>');
	mirror.innerHTML = escaped + '<span id="caretMarker">\u200b</span>';
	// for trailing part to keep height, but not needed
	mirror.innerHTML += esc(textarea.value.slice(pos)).replace(/\n/g, '<br>');
	document.body.appendChild(mirror);
	const marker = mirror.querySelector('#caretMarker');
	const mRect = marker.getBoundingClientRect();
	const tRect = textarea.getBoundingClientRect();
	// marker offset within mirror
	const top = marker.offsetTop;
	const left = marker.offsetLeft;
	document.body.removeChild(mirror);
	// convert to viewport coords
	const scrollTop = textarea.scrollTop;
	const scrollLeft = textarea.scrollLeft;
	const x =
		tRect.left +
		left -
		scrollLeft +
		parseFloat(style.paddingLeft || 0) +
		parseFloat(style.borderLeftWidth || 0);
	const y =
		tRect.top +
		top -
		scrollTop +
		parseFloat(style.paddingTop || 0) +
		parseFloat(style.borderTopWidth || 0);
	const h = parseFloat(style.lineHeight || '20') || 20;
	return { x, y, h, tRect };
}

function positionOverlay(textarea, pos) {
	const ov = ensureOverlay();
	if (!ov || ov.style.display === 'none') return;
	const c = getCaretCoords(textarea, pos);
	let top = c.y + c.h + 4;
	let left = c.x;
	const ovRect = ov.getBoundingClientRect();
	// clamp horizontally
	if (left + ovRect.width > window.innerWidth - 8)
		left = window.innerWidth - ovRect.width - 8;
	if (left < 8) left = 8;
	// flip above if overflow bottom
	if (top + ovRect.height > window.innerHeight - 8) {
		top = c.y - ovRect.height - 4;
		if (top < 8) top = 8;
	}
	ov.style.left = left + 'px';
	ov.style.top = top + 'px';
}

function renderOverlay(filtered, selectedIdx) {
	const ov = ensureOverlay();
	if (!filtered.length) {
		ov.innerHTML = emptyState({
			icon: 'search',
			title: 'No matches',
			compact: true,
		});
		return;
	}
	ov.innerHTML = filtered
		.map((b, i) => {
			const sel = i === selectedIdx ? ' is-selected' : '';
			const aria = i === selectedIdx ? ' aria-selected="true"' : '';
			const raw = String(b.status || '').toLowerCase();
			const isScan =
				b.source === 'scan' || String(b.id || '').startsWith('scan-');
			const closed =
				b.status != null &&
				(isScan
					? raw !== 'open' && raw !== 'pending'
					: isTerminalStatus(raw));
			const cls = closed ? ' is-closed' : '';
			return `<button type="button" role="option" data-issue-pick="${esc(b.id)}" class="issue-ac__row${sel}${cls}"${aria}><span class="issue-ac__id">${esc(b.id)}</span>${closed ? `<span class="issue-ac__closed">closed</span>` : `<span class="issue-ac__prio">${badge(b)}</span>`}<span class="issue-ac__title">${esc((b.title || '').slice(0, 48))}</span>${labelsHtml(b.labels, 2) ? `<span class="issue-ac__labels">${labelsHtml(b.labels, 2)}</span>` : ''}</button>`;
		})
		.join('');
}

function showForTextarea(textarea, repo) {
	const pos = textarea.selectionStart ?? textarea.value.length;
	const text = textarea.value;
	if (isInCode(text, pos)) {
		hideOverlay();
		return;
	}
	const tok = detectToken(text, pos);
	if (!tok) {
		hideOverlay();
		return;
	}
	let filtered = getFilteredForRepo(repo, tok.query);
	// if overview not yet loaded, try cached fetch once
	if (!filtered.length && !S.overview) {
		fetch('/api/overview?cached=1')
			.then((r) => (r.ok ? r.json() : null))
			.then((j) => {
				if (j && j.queue) {
					S.overview = j;
					const f = getFilteredForRepo(repo, tok.query);
					if (active && active.textarea === textarea) {
						active.filtered = f;
						active.selectedIdx = 0;
						active.token = tok;
						renderOverlay(f, 0);
						ensureOverlay().style.display = 'block';
						positionOverlay(textarea, pos);
						syncAria(textarea, true);
					}
				}
			})
			.catch(() => {});
		// show empty for now
	}
	active = { textarea, repo, filtered, selectedIdx: 0, token: tok };
	renderOverlay(filtered, 0);
	const ov = ensureOverlay();
	ov.style.display = 'block';
	positionOverlay(textarea, pos);
	syncAria(textarea, true);
}

function hideOverlay() {
	if (overlay) overlay.style.display = 'none';
	if (active && active.textarea) syncAria(active.textarea, false);
	active = null;
}

function syncAria(textarea, open) {
	if (!textarea) return;
	textarea.setAttribute('aria-expanded', open ? 'true' : 'false');
	textarea.setAttribute('aria-autocomplete', 'list');
	if (open) textarea.setAttribute('aria-controls', 'issueAcOverlay');
	else textarea.removeAttribute('aria-controls');
	if (overlay) {
		const sel = overlay.querySelector('.is-selected');
		if (sel && sel.id)
			textarea.setAttribute('aria-activedescendant', sel.id);
		else textarea.removeAttribute('aria-activedescendant');
	}
}

function insertPick(textarea, token, id) {
	const start = token.start;
	const end = token.end;
	const before = textarea.value.slice(0, start);
	const after = textarea.value.slice(end);
	const insert = id + ' ';
	textarea.value = before + insert + after;
	const newPos = before.length + insert.length;
	textarea.focus();
	textarea.setSelectionRange(newPos, newPos);
	textarea.dispatchEvent(new Event('input', { bubbles: true }));
	hideOverlay();
}

function onKeyDown(e) {
	if (!active || !overlay || overlay.style.display === 'none') return;
	const ta = active.textarea;
	if (e.key === 'ArrowDown') {
		e.preventDefault();
		active.selectedIdx =
			(active.selectedIdx + 1) % Math.max(1, active.filtered.length);
		renderOverlay(active.filtered, active.selectedIdx);
		positionOverlay(ta, ta.selectionStart ?? 0);
		syncAria(ta, true);
	} else if (e.key === 'ArrowUp') {
		e.preventDefault();
		active.selectedIdx =
			(active.selectedIdx - 1 + Math.max(1, active.filtered.length)) %
			Math.max(1, active.filtered.length);
		renderOverlay(active.filtered, active.selectedIdx);
		positionOverlay(ta, ta.selectionStart ?? 0);
		syncAria(ta, true);
	} else if (e.key === 'Enter' || e.key === 'Tab') {
		if (active.filtered.length) {
			const pick = active.filtered[active.selectedIdx];
			if (pick) {
				e.preventDefault();
				insertPick(ta, active.token, pick.id);
			}
		}
	} else if (e.key === 'Escape') {
		e.preventDefault();
		hideOverlay();
	}
}

export function attachIssueAutocomplete(textarea, repo) {
	if (!textarea || textarea._issueAcAttached) return () => {};
	textarea._issueAcAttached = true;
	const repoVal = repo;
	const inputHandler = () => showForTextarea(textarea, repoVal);
	const keyupHandler = (e) => {
		if (['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key))
			return;
		showForTextarea(textarea, repoVal);
	};
	const clickHandler = () => showForTextarea(textarea, repoVal);
	const scrollHandler = () => {
		if (active && active.textarea === textarea)
			positionOverlay(textarea, textarea.selectionStart ?? 0);
	};
	const blurHandler = () =>
		setTimeout(() => {
			if (active && active.textarea === textarea) hideOverlay();
		}, 150);
	textarea.addEventListener('input', inputHandler);
	textarea.addEventListener('keyup', keyupHandler);
	textarea.addEventListener('click', clickHandler);
	textarea.addEventListener('scroll', scrollHandler);
	textarea.addEventListener('blur', blurHandler);
	textarea.addEventListener('keydown', onKeyDown);
	window.addEventListener('resize', scrollHandler);
	window.addEventListener('scroll', scrollHandler, true);
	// initial sync aria
	syncAria(textarea, false);
	const detach = () => {
		textarea.removeEventListener('input', inputHandler);
		textarea.removeEventListener('keyup', keyupHandler);
		textarea.removeEventListener('click', clickHandler);
		textarea.removeEventListener('scroll', scrollHandler);
		textarea.removeEventListener('blur', blurHandler);
		textarea.removeEventListener('keydown', onKeyDown);
		window.removeEventListener('resize', scrollHandler);
		window.removeEventListener('scroll', scrollHandler, true);
		textarea._issueAcAttached = false;
		if (active && active.textarea === textarea) hideOverlay();
	};
	textarea._issueAcDetach = detach;
	return detach;
}

export function detachIssueAutocomplete(textarea) {
	if (textarea && typeof textarea._issueAcDetach === 'function')
		textarea._issueAcDetach();
	else hideOverlay();
}
