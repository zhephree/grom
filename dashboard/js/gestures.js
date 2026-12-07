// gestures.js — touch gestures: sheet swipe-down dismiss + edge-swipe back.
//
// Follows the track/release split: while the finger is down the sheet maps
// 1:1 to it (direct transform writes, no transition); on release velocity
// or distance dismisses, otherwise it snaps back fast. Never keyframes.
import { dismissModal } from './modal-drawer.js';
import { closeContextMenu } from './context-menu.js';
import { attachHoldConfirm } from './hold-confirm.js';
import { showToast } from './chrome.js';

const EDGE_PX = 28;
const COMMIT_PX = 12;
const BACK_DX = 90;
const BACK_VELOCITY = 0.5;
const SHEET_VELOCITY = 0.45;
const CARD_VELOCITY = 0.45;
const SHEET_CURVE = 'cubic-bezier(0.32, 0.72, 0, 1)';
// Release timing follows the gestures skill, not feel: a full-width
// edge-attached sheet settles on the 500ms iOS curve (steep start reads
// snappy, tail settles like a spring); small floating cards take the
// 200ms small-drawer curve. Snap-backs stay fast either way.
const SHEET_DISMISS_MS = 500;
const CARD_DISMISS_MS = 200;
const CARD_CURVE = 'cubic-bezier(0.165, 0.84, 0.44, 1)';
// A dismiss in flight can be caught: the timer id lets a fresh touchstart
// resurrect the sheet instead of watching it close mid-grab.
let dismissTimer = 0;

const REDUCED =
	typeof matchMedia === 'function' &&
	matchMedia('(prefers-reduced-motion: reduce)').matches;

function modalBox() {
	const modal = document.getElementById('modal');
	if (!modal || !modal.classList.contains('open')) return null;
	const box = document.getElementById('modalBox');
	return box ? { modal, box } : null;
}

function isSheet() {
	return window.innerWidth <= 640;
}

function headerFor(t) {
	if (!(t instanceof Element)) return null;
	return t.closest(
		'.modal-pad > .modal-title:first-child, .modal-pad > .modal-header-row:first-child',
	);
}

function boxFor(t) {
	if (!(t instanceof Element)) return null;
	return t.closest('#modalBox');
}

function onInteractive(t) {
	if (!(t instanceof Element)) return true;
	return !!t.closest(
		'input, textarea, select, button, a, label, summary, [contenteditable], .bulk-check-hit',
	);
}

// inner horizontally-scrollable surface (diff sideways scroll, table wrap,
// code panes) owns horizontal drags — the gestures never steal them.
// Overflow-hidden truncation (ellipsis titles) doesn't count: nothing can
// scroll there, so a clipped label must not veto the gesture.
function inHScroll(t) {
	let el = t instanceof Element ? t : null;
	const app = document.getElementById('app');
	while (el && el !== app && el !== document.body) {
		try {
			const ox = getComputedStyle(el).overflowX;
			if (
				(ox === 'auto' || ox === 'scroll') &&
				el.scrollWidth > el.clientWidth + 4
			)
				return true;
		} catch {}
		el = el.parentElement;
	}
	return false;
}

let active = null;
// Coalesce style writes to one per frame — touchmove can fire several
// times per frame, and a transform plus a full-screen repaint each time
// is what reads as ghosting on a phone GPU.
let rafId = 0;
let pendingDy = null;
let pendingKind = null;

function applyPending() {
	rafId = 0;
	if (!active || pendingDy === null) return;
	if (active.type === 'sheet' && pendingKind === 'sheet') {
		const { box, modal, height } = active;
		box.style.transform = `translateY(${pendingDy}px)`;
		// linked value on the compositor (opacity), never a repaint
		if (!REDUCED) {
			const p = Math.min(Math.max(pendingDy / height, 0), 1);
			try {
				modal.style.setProperty('--sheet-p', p.toFixed(3));
			} catch {}
		}
	} else if (active.type === 'card' && pendingKind === 'card') {
		const { el, backdrop, height } = active;
		el.style.transform = `translateY(${pendingDy}px)`;
		if (backdrop && !REDUCED) {
			const p = Math.min(Math.max(pendingDy / height, 0), 1);
			backdrop.style.opacity = String(1 - p * 0.9);
		}
	}
	pendingDy = null;
	pendingKind = null;
}

function clearSheetInline(box, modal) {
	box.style.transition = '';
	box.style.transform = '';
	modal.removeAttribute('data-closing');
	try {
		modal.style.removeProperty('--sheet-p');
	} catch {}
	if (dismissTimer) {
		clearTimeout(dismissTimer);
		dismissTimer = 0;
	}
}

function abortSheet(snap) {
	if (!active || active.type !== 'sheet') {
		active = null;
		return;
	}
	const { box, modal } = active;
	active = null;
	if (rafId) {
		cancelAnimationFrame(rafId);
		rafId = 0;
		pendingDy = null;
		pendingKind = null;
	}
	box.removeAttribute('data-swiping');
	if (snap) {
		box.style.transition = `transform ${REDUCED ? 120 : 200}ms ease-out`;
		box.style.transform = 'translateY(0)';
		window.setTimeout(
			() => clearSheetInline(box, modal),
			REDUCED ? 130 : 210,
		);
	} else {
		clearSheetInline(box, modal);
	}
}

// Dismiss-everywhere targets, topmost first: the palette floats above the
// modal, the context menu floats above page content. Dynamic import for
// the palette (it imports app.js — a static edge would cycle).
function inVScroll(t) {
	let el = t instanceof Element ? t : null;
	while (el && el !== document.body && el !== document.documentElement) {
		try {
			if (el.scrollTop > 0 && el.scrollHeight > el.clientHeight + 4)
				return true;
		} catch {}
		el = el.parentElement;
	}
	return false;
}

let pullElCache = null;
function pullEl() {
	if (pullElCache && document.contains(pullElCache)) return pullElCache;
	const el = document.createElement('div');
	el.id = 'pullRefresh';
	el.className = 'pull-refresh';
	el.setAttribute('aria-hidden', 'true');
	el.innerHTML =
		'<span class="spinner spinner--sm" aria-hidden="true"></span><span class="pull-refresh__label">Pull to refresh</span>';
	document.body.appendChild(el);
	pullElCache = el;
	return el;
}

function setPull(dy, label) {
	const el = pullEl();
	const h = el.getBoundingClientRect().height || 40;
	const ty = Math.min(Math.max(dy, 0) * 0.55, 96) - (h + 12);
	el.style.transform = `translate(-50%, ${ty}px)`;
	if (label !== undefined) {
		const lab = el.querySelector('.pull-refresh__label');
		if (lab && lab.textContent !== label) lab.textContent = label;
	}
}

function hidePull(fast) {
	const el = pullEl();
	el.style.transition = `transform ${REDUCED || fast ? 120 : 180}ms ease-out`;
	const h = el.getBoundingClientRect().height || 40;
	el.style.transform = `translate(-50%, ${-(h + 12)}px)`;
	window.setTimeout(
		() => {
			el.style.transition = '';
		},
		REDUCED || fast ? 130 : 190,
	);
}

// Dismiss-everywhere targets, topmost first: the palette floats above the
// modal, the context menu floats above page content. Dynamic import for
// the palette (it imports app.js — a static edge would cycle).
const ROW_VELOCITY = 0.5;

// ---- row swipe actions: left-drag a queue/PR row to reveal quick actions.
// Overlay pattern (the panel slides over the row, content never moves), so
// new row washes need no twin rules. Buttons reuse the row's own open
// action (proxy click, zero new nav code) and the hold-to-confirm quick
// actions (same gestures as the rails). Scan rows expose Open only —
// their Promote/Dismiss buttons are already thumb-sized inline.
let openRow = null; // {row, panel, key}
let swallowRowClick = null; // {key, until}

function rowOf(t) {
	return t instanceof Element
		? t.closest('[data-bug-row], [data-pr-row], [data-repo-row]')
		: null;
}

function rowKey(row) {
	if (row.hasAttribute('data-repo-row'))
		return 'r:' + row.getAttribute('data-repo-row');
	return row.hasAttribute('data-bug-row')
		? 'b:' + row.getAttribute('data-bug-row')
		: 'p:' + row.getAttribute('data-pr-row');
}

function parkSlot(row, panel) {
	// the row's own actions ride the underlay while open and move back
	// home on close, so desktop rows (and screen readers) never lose them
	if (!document.contains(row) || !document.contains(panel)) return;
	const slot = panel.querySelector(
		':scope > .row-action, :scope > .pr-action-slot, :scope > .queue-controls-actions',
	);
	if (!slot) return;
	const slide = row.querySelector(':scope > .row-slide');
	(slide || row).appendChild(slot);
}

function closeOpenRow() {
	if (!openRow) return;
	const { row, slide, panel } = openRow;
	openRow = null;
	if (!document.contains(row)) return;
	row.removeAttribute('data-swiping');
	slide.style.transition = 'transform 180ms ease-out';
	slide.style.transform = 'translateX(0)';
	window.setTimeout(() => {
		slide.style.transition = '';
		slide.style.transform = '';
		panel.classList.remove('is-open');
		panel.setAttribute('aria-hidden', 'true');
		parkSlot(row, panel);
	}, 200);
}

function buildRowPanel(row) {
	// wrap-once: row content slides inside .row-slide; the row's OWN action
	// slot moves into the parked underlay (listeners travel with the node),
	// plus one hold-to-confirm action where a direct path exists
	let slide = row.querySelector(':scope > .row-slide');
	if (!slide) {
		slide = document.createElement('div');
		slide.className = 'row-slide';
		while (row.firstChild) {
			const n = row.firstChild;
			if (n instanceof Element && n.hasAttribute('data-row-actions'))
				break;
			slide.appendChild(n);
		}
		row.insertBefore(slide, row.firstChild);
	}
	let panel = row.querySelector(':scope > [data-row-actions]');
	const isPR = row.hasAttribute('data-pr-row');
	const isRepo = row.hasAttribute('data-repo-row');
	const isScan =
		!isPR &&
		!isRepo &&
		!!row.querySelector('[data-scan-promote], [data-scan-dismiss]');
	if (!panel) {
		panel = document.createElement('div');
		panel.className = 'row-actions';
		panel.setAttribute('data-row-actions', '');
		panel.setAttribute('role', 'group');
		panel.setAttribute('aria-label', 'Quick actions');
		panel.setAttribute('aria-hidden', 'true');
		row.appendChild(panel);
	}
	// relocate the row's own actions under the panel (idempotent)
	const slot = slide.querySelector(
		':scope > .row-action, :scope > .pr-action-slot, :scope > .queue-controls-actions',
	);
	if (slot && slot.parentElement !== panel) {
		panel.insertBefore(slot, panel.firstChild);
		wireRowHold(row, panel, isPR, isScan, isRepo);
	}
	return { slide, panel };
}
function wireRowHold(row, panel, isPR, isScan, isRepo) {
	// scan rows keep their inline trio (Promote/Dismiss/Open) — the moved
	// slot already covers them, no hold action applies. repo list rows are
	// the same: Open/Focus (+ the enable toggle) ride the underlay, nothing
	// to hold-confirm.
	if (isScan || isRepo || panel.querySelector('[data-row-hold]')) return;
	const holdBtn = document.createElement('button');
	holdBtn.type = 'button';
	holdBtn.className =
		'row-actions__btn ' +
		(isPR ? 'row-actions__btn--merge' : 'row-actions__btn--close');
	holdBtn.textContent = isPR ? 'Merge' : 'Close';
	holdBtn.setAttribute('data-row-hold', '');
	panel.appendChild(holdBtn);
	const actBtn = holdBtn;
	// warm the cache at swipe start; by the time a 1s hold completes the
	// wiring below has long landed
	const qaP = import('./quick-actions.js').catch(() => null);
	const fP = import('./filters.js').catch(() => null);
	Promise.all([qaP, fP]).then(([qa, f]) => {
		if (!qa || !document.contains(actBtn)) return;
		if (isPR) {
			const sep = String(row.getAttribute('data-pr-row')).lastIndexOf(
				':',
			);
			const repo = String(row.getAttribute('data-pr-row')).slice(0, sep);
			const num = String(row.getAttribute('data-pr-row')).slice(sep + 1);
			const isBlocked = () => {
				try {
					const list = f?.getFilteredPRs?.() || [];
					const cur = list.find(
						(p) =>
							String(p.repo) === repo && String(p.number) === num,
					);
					return !!(
						cur &&
						(cur.isDraft ||
							String(cur.mergeable || '').toUpperCase() ===
								'CONFLICTING')
					);
				} catch {
					return false;
				}
			};
			attachHoldConfirm(actBtn, {
				idleLabel: 'Merge',
				confirmedLabel: 'Merging…',
				describe: `Squash merges PR #${num}`,
				isDisabled: isBlocked,
				onConfirm: async () => {
					try {
						await qa.quickMerge(repo, num, {});
					} catch (e) {
						showToast(`Merge failed: ${e.message}`, 4000);
						throw e;
					} finally {
						if (openRow && openRow.row === row) closeOpenRow();
					}
				},
			});
		} else {
			const bugId = row.getAttribute('data-bug-row');
			attachHoldConfirm(actBtn, {
				idleLabel: 'Close',
				confirmedLabel: 'Closing…',
				describe: `Closes ${bugId} in the background`,
				onConfirm: async () => {
					try {
						let repo = '';
						try {
							const list = f?.getFilteredQueue?.() || [];
							const found = list.find(
								(b) => String(b.id) === String(bugId),
							);
							if (found) repo = found.repo || '';
						} catch {}
						await qa.quickCloseBug(bugId, repo);
					} catch (e) {
						showToast(`Close failed: ${e.message}`, 4000);
						throw e;
					} finally {
						if (openRow && openRow.row === row) closeOpenRow();
					}
				},
			});
		}
		// the panel may have grown (webfonts, hold layers) — refresh the
		// clamp width if this row is still mid-swipe
		if (active && active.type === 'row' && active.row === row) {
			active.width = panel.offsetWidth || active.width;
		}
	});
}

function cardTargets() {
	const out = [];
	const pal = document.querySelector(
		'#cmdPalette.is-open .cmd-palette__card',
	);
	if (pal)
		out.push({
			el: pal,
			scrollEl: document.getElementById('cmdPaletteList'),
			backdrop: document.querySelector(
				'#cmdPalette .cmd-palette__backdrop',
			),
			dismiss: () =>
				import('./command-palette.js').then((m) => m.closePalette()),
		});
	const ctx = document.querySelector('#contextMenu:not(.is-hidden)');
	if (ctx)
		out.push({
			el: ctx,
			scrollEl: document.getElementById('ctxRepoList'),
			backdrop: null,
			dismiss: () => closeContextMenu(true),
		});
	return out;
}

function onTouchStart(e) {
	if (active) return;
	if (!e.touches || e.touches.length !== 1) return;
	const t = e.touches[0];
	// a tap outside an open row panel dismisses it (the tap itself proceeds —
	// only taps *on* the open row that would navigate get swallowed later).
	// taps on the open row body close immediately; buttons keep working.
	if (openRow) {
		if (t.target instanceof Element && openRow.row.contains(t.target)) {
			if (
				!t.target.closest(
					'button, a, input, select, textarea, label, .bulk-check-hit, [data-row-actions]',
				)
			) {
				const key = rowKey(openRow.row);
				closeOpenRow();
				swallowRowClick = { key, until: Date.now() + 600 };
			}
		} else {
			closeOpenRow();
		}
	}
	// warm the hold-action modules while the finger is still down
	if (t.target instanceof Element && rowOf(t.target)) {
		import('./quick-actions.js').catch(() => {});
		import('./filters.js').catch(() => {});
	}
	const ctx = modalBox();
	// Sheet pull: the sticky header always grabs (even mid-scroll), and a
	// drag starting anywhere else on the sheet grabs once the sheet itself
	// is scrolled to the top — below that, the gesture is a scroll.
	// Form fields keep their native behavior; horizontal scrollers own
	// their axis.
	if (ctx && isSheet() && boxFor(t.target)) {
		if (
			t.target instanceof Element &&
			t.target.closest('input, textarea, select')
		)
			return;
		if (inHScroll(t.target)) return;
		// Catch a dismiss in flight: keep the sheet exactly where the finger
		// found it and rebase tracking there, instead of snapping home.
		if (dismissTimer) {
			clearTimeout(dismissTimer);
			dismissTimer = 0;
		}
		const caught = /translateY\((-?[\d.]+)px\)/.exec(
			ctx.box.style.transform || '',
		);
		if (ctx.box.hasAttribute('data-closing') || caught) {
			const caughtDy = caught
				? Math.max(0, parseFloat(caught[1]) || 0)
				: 0;
			ctx.box.setAttribute('data-swiping', '');
			ctx.box.style.transition = '';
			ctx.modal.removeAttribute('data-closing');
			try {
				ctx.modal.style.removeProperty('--sheet-p');
			} catch {}
			const rect = ctx.box.getBoundingClientRect();
			active = {
				type: 'sheet',
				id: t.identifier,
				startY: t.clientY,
				startX: t.clientX,
				engaged: true,
				engageY: t.clientY - caughtDy,
				box: ctx.box,
				modal: ctx.modal,
				height: rect.height,
				moves: [{ x: t.clientX, y: t.clientY, t: performance.now() }],
				dy: caughtDy,
			};
			return;
		}
		const rect = ctx.box.getBoundingClientRect();
		const fromHeader = !!headerFor(t.target);
		active = {
			type: 'sheet',
			id: t.identifier,
			startY: t.clientY,
			startX: t.clientX,
			engaged: fromHeader,
			engageY: fromHeader ? t.clientY : undefined,
			box: ctx.box,
			modal: ctx.modal,
			height: rect.height,
			moves: [{ x: t.clientX, y: t.clientY, t: performance.now() }],
			dy: 0,
		};
		return;
	}
	// floating cards dismiss with the same downward pull (any width —
	// these are overlays, not sheets). Inputs keep native behavior and a
	// scrolled list keeps scrolling.
	for (const cfg of cardTargets()) {
		if (
			cfg.el.contains(t.target) &&
			!(
				t.target instanceof Element &&
				t.target.closest('input, textarea, select')
			) &&
			!inHScroll(t.target)
		) {
			if (dismissTimer) {
				clearTimeout(dismissTimer);
				dismissTimer = 0;
			}
			const caught = /translateY\((-?[\d.]+)px\)/.exec(
				cfg.el.style.transform || '',
			);
			if (caught) {
				const caughtDy = Math.max(0, parseFloat(caught[1]) || 0);
				cfg.el.setAttribute('data-swiping', '');
				cfg.el.style.transition = '';
				if (cfg.backdrop) cfg.backdrop.style.transition = '';
				const rect = cfg.el.getBoundingClientRect();
				active = {
					type: 'card',
					id: t.identifier,
					startY: t.clientY,
					startX: t.clientX,
					engaged: true,
					engageY: t.clientY - caughtDy,
					el: cfg.el,
					scrollEl: cfg.scrollEl,
					backdrop: cfg.backdrop,
					dismiss: cfg.dismiss,
					height: rect.height,
					moves: [
						{ x: t.clientX, y: t.clientY, t: performance.now() },
					],
					dy: caughtDy,
				};
				return;
			}
			const rect = cfg.el.getBoundingClientRect();
			active = {
				type: 'card',
				id: t.identifier,
				startY: t.clientY,
				startX: t.clientX,
				engaged: false,
				engageY: undefined,
				el: cfg.el,
				scrollEl: cfg.scrollEl,
				backdrop: cfg.backdrop,
				dismiss: cfg.dismiss,
				height: rect.height,
				moves: [{ x: t.clientX, y: t.clientY, t: performance.now() }],
				dy: 0,
			};
			return;
		}
	}
	// row swipe owns leftward drags starting on rows (grab cells and
	// controls keep their native behavior via the checks below). A tap on
	// an already-open row just closes it — the nav click is swallowed later.
	const row = rowOf(t.target);
	if (
		row &&
		!onInteractive(t.target) &&
		!inHScroll(t.target) &&
		!(openRow && openRow.row === row)
	) {
		active = {
			type: 'row',
			id: t.identifier,
			startY: t.clientY,
			startX: t.clientX,
			engaged: false,
			engageY: undefined,
			row,
			panel: null,
			width: 0,
			moves: [{ x: t.clientX, y: t.clientY, t: performance.now() }],
			dx: 0,
		};
		return;
	}
	// pull-to-refresh lives behind everything else: page at the very top,
	// nothing modal open, plain content under the finger.
	if (
		!modalBox() &&
		cardTargets().length === 0 &&
		window.scrollY <= 0 &&
		!onInteractive(t.target) &&
		!inHScroll(t.target) &&
		!inVScroll(t.target)
	) {
		active = {
			type: 'pull',
			id: t.identifier,
			startY: t.clientY,
			startX: t.clientX,
			engaged: false,
			engageY: undefined,
			moves: [{ x: t.clientX, y: t.clientY, t: performance.now() }],
			dy: 0,
		};
		return;
	}
	// edge-swipe back starts at the screen edge; never on controls,
	// the bulk-select grab zone, inside horizontal scrollers, or on rows
	// (rows own their horizontal drags).
	if (t.clientX > EDGE_PX) return;
	if (onInteractive(t.target) || inHScroll(t.target) || rowOf(t.target))
		return;
	active = {
		type: 'edge',
		id: t.identifier,
		startX: t.clientX,
		startY: t.clientY,
		committed: false,
		startT: performance.now(),
	};
}

function trackSheet(dy, e) {
	const { box } = active;
	if (dy < 0) dy = dy * 0.2;
	active.dy = dy;
	pushSample(active.moves, active.lastX, active.lastY);
	if (active.moves.length > 6) active.moves.shift();
	box.setAttribute('data-swiping', '');
	// one write per frame; the release path flushes synchronously
	pendingDy = dy;
	pendingKind = 'sheet';
	if (!rafId) {
		rafId = requestAnimationFrame(applyPending);
	}
	if (e && e.cancelable) {
		try {
			e.preventDefault();
		} catch {}
	}
}

function trackCard(dy, e) {
	const { el } = active;
	if (dy < 0) dy = dy * 0.15;
	active.dy = dy;
	pushSample(active.moves, active.lastX, active.lastY);
	el.setAttribute('data-swiping', '');
	// one write per frame, like the sheet path
	pendingDy = dy;
	pendingKind = 'card';
	if (!rafId) {
		rafId = requestAnimationFrame(applyPending);
	}
	if (e && e.cancelable) {
		try {
			e.preventDefault();
		} catch {}
	}
}

function trackRow(dx, e) {
	const { row, slide, width } = active;
	const off = Math.min(-dx, width);
	active.dx = -off;
	pushSample(active.moves, active.lastX, active.lastY);
	slide.style.transform = `translateX(${-off}px)`;
	if (e && e.cancelable) {
		try {
			e.preventDefault();
		} catch {}
	}
}

function clearCardInline(el, backdrop) {
	el.style.transition = '';
	el.style.transform = '';
	el.removeAttribute('data-swiping');
	if (backdrop) {
		backdrop.style.transition = '';
		backdrop.style.opacity = '';
	}
	if (dismissTimer) {
		clearTimeout(dismissTimer);
		dismissTimer = 0;
	}
}

function abortCard(snap) {
	if (!active || active.type !== 'card') {
		active = null;
		return;
	}
	const { el, backdrop } = active;
	active = null;
	if (rafId) {
		cancelAnimationFrame(rafId);
		rafId = 0;
		pendingDy = null;
		pendingKind = null;
	}
	el.removeAttribute('data-swiping');
	if (snap) {
		el.style.transition = `transform ${REDUCED ? 120 : 200}ms ease-out`;
		el.style.transform = 'translateY(0)';
		window.setTimeout(
			() => clearCardInline(el, backdrop),
			REDUCED ? 130 : 210,
		);
	} else {
		clearCardInline(el, backdrop);
	}
}

function onTouchMove(e) {
	if (!active) return;
	const t = [...(e.touches || [])].find((x) => x.identifier === active.id);
	if (!t) return;
	// render() rebuilds rows (auto-refresh tick, filter sync, task settle)
	// — if our row was replaced mid-drag there is nothing left to track,
	// so drop the gesture instead of driving a detached node
	if (active.row && !document.contains(active.row)) {
		active = null;
		return;
	}
	if (active.type === 'sheet') {
		active.lastX = t.clientX;
		active.lastY = t.clientY;
		const dx = t.clientX - active.startX;
		if (!active.engaged) {
			const dyRaw = t.clientY - active.startY;
			// direction lock first: sideways drift hands back silently
			if (Math.abs(dx) > Math.max(24, Math.abs(dyRaw) * 1.2)) {
				active = null;
				return;
			}
			// engage the pull once downward intent is clear and the sheet
			// itself can't scroll further — otherwise this is a scroll.
			// preventDefault + snap back the px the browser may already
			// have scrolled, or content shifts under the moving sheet.
			if (dyRaw > COMMIT_PX && active.box.scrollTop <= 0) {
				if (e.cancelable) {
					try {
						e.preventDefault();
					} catch {}
				}
				active.box.scrollTop = 0;
				active.engaged = true;
				active.moves = [
					{ x: t.clientX, y: t.clientY, t: performance.now() },
				];
			} else return;
		}
		if (active.engageY === undefined) active.engageY = t.clientY;
		trackSheet(t.clientY - active.engageY, e);
		return;
	}
	if (active.type === 'card') {
		active.lastX = t.clientX;
		active.lastY = t.clientY;
		const dx = t.clientX - active.startX;
		const scroller = active.scrollEl;
		const scrolled = scroller ? scroller.scrollTop > 0 : false;
		if (!active.engaged) {
			const dyRaw = t.clientY - active.startY;
			if (Math.abs(dx) > Math.max(24, Math.abs(dyRaw) * 1.2)) {
				active = null;
				return;
			}
			if (dyRaw > COMMIT_PX && !scrolled) {
				if (e.cancelable) {
					try {
						e.preventDefault();
					} catch {}
				}
				active.engaged = true;
				active.moves = [
					{ x: t.clientX, y: t.clientY, t: performance.now() },
				];
			} else return;
		}
		if (active.engageY === undefined) active.engageY = t.clientY;
		trackCard(t.clientY - active.engageY, e);
		return;
	}
	if (active.type === 'row') {
		active.lastX = t.clientX;
		active.lastY = t.clientY;
		const dx = t.clientX - active.startX;
		const dyRaw = t.clientY - active.startY;
		if (!active.engaged) {
			// leftward commits to the row; downward at the very top morphs
			// into pull-to-refresh; anything else hands back to scroll
			if (dx < -COMMIT_PX && Math.abs(dx) > Math.abs(dyRaw) * 1.4) {
				if (e.cancelable) {
					try {
						e.preventDefault();
					} catch {}
				}
				const { slide, panel } = buildRowPanel(active.row);
				active.slide = slide;
				active.panel = panel;
				active.width = panel.offsetWidth || 160;
				active.row.setAttribute('data-swiping', '');
				panel.classList.add('is-open');
				active.engaged = true;
				active.engageX = t.clientX;
				active.moves = [
					{ x: t.clientX, y: t.clientY, t: performance.now() },
				];
			} else if (
				dyRaw > COMMIT_PX &&
				Math.abs(dyRaw) > Math.abs(dx) * 1.4 &&
				window.scrollY <= 0
			) {
				active.type = 'pull';
				active.engageY = undefined;
				active.moves = [
					{ x: t.clientX, y: t.clientY, t: performance.now() },
				];
				if (e.cancelable) {
					try {
						e.preventDefault();
					} catch {}
				}
				active.engaged = true;
			} else if (
				Math.abs(dyRaw) > COMMIT_PX ||
				Math.abs(dx) > Math.max(24, Math.abs(dyRaw) * 1.2)
			) {
				active = null;
				return;
			} else return;
		}
		if (active.type === 'pull') {
			if (active.engageY === undefined) active.engageY = t.clientY;
			const pdy = Math.max(0, t.clientY - active.engageY);
			active.dy = pdy;
			pushSample(active.moves, active.lastX, active.lastY);
			setPull(pdy, pdy > 64 ? 'Release to refresh' : 'Pull to refresh');
			return;
		}
		if (active.engageX === undefined) active.engageX = t.clientX;
		trackRow(Math.min(t.clientX - active.engageX, 0), e);
		return;
	}
	if (active.type === 'pull') {
		active.lastX = t.clientX;
		active.lastY = t.clientY;
		const dx = t.clientX - active.startX;
		if (!active.engaged) {
			const dyRaw = t.clientY - active.startY;
			// sideways drift or the page having scrolled after all hands
			// it back; pull only owns a top-of-page downward drag
			if (
				Math.abs(dx) > Math.max(24, Math.abs(dyRaw) * 1.2) ||
				window.scrollY > 0
			) {
				active = null;
				hidePull(true);
				return;
			}
			if (dyRaw > COMMIT_PX && window.scrollY <= 0) {
				if (e.cancelable) {
					try {
						e.preventDefault();
					} catch {}
				}
				active.engaged = true;
				active.moves = [
					{ x: t.clientX, y: t.clientY, t: performance.now() },
				];
			} else return;
		}
		if (active.engageY === undefined) active.engageY = t.clientY;
		const dy = Math.max(0, t.clientY - active.engageY);
		active.dy = dy;
		pushSample(active.moves, active.lastX, active.lastY);
		setPull(dy, dy > 64 ? 'Release to refresh' : 'Pull to refresh');
		return;
	}
	// edge: commit once the direction locks horizontal
	const dx = t.clientX - active.startX;
	const dy = t.clientY - active.startY;
	if (!active.committed && dx > COMMIT_PX && dx > Math.abs(dy) * 1.4)
		active.committed = true;
}

function sampleVelocity(moves, axis = 'y') {
	if (moves.length < 2) return 0;
	const last = moves[moves.length - 1];
	// measure over a real window: same-millisecond bursts (several
	// touchmoves per frame) would otherwise read as near-infinite velocity
	// and dismiss slow drags out from under the finger.
	let first = moves[0];
	for (let i = moves.length - 1; i >= 0; i--) {
		if (last.t - moves[i].t >= 32) {
			first = moves[i];
			break;
		}
	}
	const dt = last.t - first.t;
	if (dt < 32) return 0;
	const d = axis === 'x' ? last.x - first.x : last.y - first.y;
	return d / dt;
}

function pushSample(moves, x, y) {
	moves.push({ x, y, t: performance.now() });
	if (moves.length > 6) moves.shift();
}

function onTouchEnd(e) {
	if (!active) return;
	const t = [...(e.changedTouches || [])].find(
		(x) => x.identifier === active.id,
	);
	if (!t) return;
	if (active.row && !document.contains(active.row)) {
		active = null;
		return;
	}
	// a queued frame must never paint over the release pose
	if (rafId) {
		cancelAnimationFrame(rafId);
		rafId = 0;
		pendingDy = null;
	}
	if (active.type === 'sheet') {
		const { box, modal, height, dy, engaged } = active;
		if (!engaged) {
			box.removeAttribute('data-swiping');
			active = null;
			return;
		}
		const v = sampleVelocity(active.moves, 'y');
		const threshold = Math.max(80, height * 0.3);
		const go = dy > threshold || v > SHEET_VELOCITY;
		const dur = REDUCED ? 120 : SHEET_DISMISS_MS;
		box.removeAttribute('data-swiping');
		if (go) {
			// slide off, then run the shared dismiss (dirty drafts refuse
			// and snap back with the kept-draft toast instead).
			box.style.transition = `transform ${dur}ms ${REDUCED ? 'ease-out' : SHEET_CURVE}`;
			box.style.transform = `translateY(${height}px)`;
			if (!REDUCED) {
				modal.setAttribute('data-closing', '');
				try {
					modal.style.setProperty('--sheet-p', 1);
				} catch {}
			}
			const b = box;
			const m = modal;
			active = null;
			dismissTimer = window.setTimeout(() => {
				dismissTimer = 0;
				if (dismissModal()) {
					clearSheetInline(b, m);
				} else {
					// refused: snap back to the chrome (overlay fades back
					// on the same clock as the sheet)
					b.style.transition = `transform 200ms ease-out`;
					b.style.transform = 'translateY(0)';
					try {
						m.style.setProperty('--sheet-p', 0);
					} catch {}
					window.setTimeout(() => clearSheetInline(b, m), 210);
				}
			}, dur + 30);
		} else {
			abortSheet(true);
		}
		return;
	}
	if (active.type === 'card') {
		const { el, backdrop, height, dy, engaged, dismiss } = active;
		if (!engaged) {
			el.removeAttribute('data-swiping');
			active = null;
			return;
		}
		const v = sampleVelocity(active.moves, 'y');
		const threshold = Math.max(70, height * 0.25);
		const go = dy > threshold || v > CARD_VELOCITY;
		const dur = REDUCED ? 120 : CARD_DISMISS_MS;
		el.removeAttribute('data-swiping');
		if (go) {
			el.style.transition = `transform ${dur}ms ${REDUCED ? 'ease-out' : CARD_CURVE}`;
			el.style.transform = `translateY(${height}px)`;
			if (backdrop && !REDUCED) {
				backdrop.style.transition = `opacity ${dur}ms ease-out`;
				backdrop.style.opacity = '0';
			}
			active = null;
			dismissTimer = window.setTimeout(() => {
				dismissTimer = 0;
				try {
					dismiss();
				} catch {}
				el.style.transition = '';
				el.style.transform = '';
				el.removeAttribute('data-swiping');
				if (backdrop) {
					backdrop.style.transition = '';
					backdrop.style.opacity = '';
				}
			}, dur + 30);
		} else {
			abortCard(true);
		}
		return;
	}
	if (active.type === 'row') {
		const { row, slide, panel, width, engaged } = active;
		if (!engaged) {
			row.removeAttribute('data-swiping');
			active = null;
			return;
		}
		const v = sampleVelocity(active.moves, 'x');
		const off = Math.min(-active.dx, width);
		// re-measure: webfonts and hold-confirm layers land after commit
		// and can widen the panel past the width tracked against
		const liveW = panel.offsetWidth || width;
		const go =
			off > Math.max(64, liveW * 0.35) || (off > 30 && v < -ROW_VELOCITY);
		const dur = REDUCED ? 120 : 200;
		active = null;
		if (go) {
			// data-swiping stays while open: the seam shadow persists until close
			slide.style.transition = `transform ${dur}ms ease-out`;
			slide.style.transform = `translateX(${-liveW}px)`;
			panel.classList.add('is-open');
			panel.removeAttribute('aria-hidden');
			panel
				.querySelectorAll('button')
				.forEach((b) => b.removeAttribute('tabindex'));
			openRow = { row, slide, panel, key: rowKey(row) };
		} else {
			slide.style.transition = `transform ${dur}ms ease-out`;
			slide.style.transform = 'translateX(0)';
			const s = slide;
			const p = panel;
			const r = row;
			window.setTimeout(() => {
				s.style.transition = '';
				s.style.transform = '';
				r.removeAttribute('data-swiping');
				p.classList.remove('is-open');
				p.setAttribute('aria-hidden', 'true');
				parkSlot(r, p);
			}, dur + 30);
		}
		return;
	}
	if (active.type === 'pull') {
		const { dy, engaged } = active;
		if (!engaged) {
			active = null;
			hidePull(true);
			return;
		}
		active = null;
		if (dy > 80) {
			hidePull();
			// same path as the topbar Refresh button (auto-refresh clock
			// untouched — this is a manual pull)
			try {
				document.getElementById('refreshBtn')?.click();
			} catch {}
		} else {
			hidePull(true);
		}
		return;
	}
	// edge: modal open closes the top layer, else mirror the ← button.
	// No backBtn (queue root): nothing to go back to, stay put.
	const dx = t.clientX - active.startX;
	const dt = performance.now() - active.startT;
	const v = dt > 0 ? dx / dt : 0;
	const fire =
		active.committed && (dx > BACK_DX || (dx > 40 && v > BACK_VELOCITY));
	active = null;
	if (!fire) return;
	if (modalBox()) {
		dismissModal();
		return;
	}
	try {
		document.getElementById('backBtn')?.click();
	} catch {}
}

function onTouchCancel(e) {
	if (!active) return;
	if ([...(e.changedTouches || [])].some((x) => x.identifier === active.id)) {
		if (active.type === 'sheet') abortSheet(true);
		else if (active.type === 'card') abortCard(true);
		else if (active.type === 'row') {
			const { row, slide, panel } = active;
			active = null;
			if (row) row.removeAttribute('data-swiping');
			if (slide) {
				slide.style.transition = 'transform 180ms ease-out';
				slide.style.transform = 'translateX(0)';
				const s = slide;
				window.setTimeout(() => {
					s.style.transition = '';
					s.style.transform = '';
				}, 200);
			}
			if (panel) {
				panel.classList.remove('is-open');
				panel.setAttribute('aria-hidden', 'true');
				if (row) parkSlot(row, panel);
			}
		} else if (active.type === 'pull') {
			active = null;
			hidePull(true);
		} else active = null;
	}
}

export function initGestures() {
	document.addEventListener('touchstart', onTouchStart, { passive: true });
	document.addEventListener('touchmove', onTouchMove, { passive: false });
	document.addEventListener('touchend', onTouchEnd);
	document.addEventListener('touchcancel', onTouchCancel);
	// a tap that only closed an open row panel must not also navigate into
	// the row — swallow that one click (same pattern as hold-confirm).
	// Interactive targets keep working: the guard below mirrors
	// isRowOpenClick, which already lets them through.
	document.addEventListener(
		'click',
		(e) => {
			if (!swallowRowClick) return;
			const { key, until } = swallowRowClick;
			swallowRowClick = null;
			const t = e.target;
			if (
				Date.now() < until &&
				t instanceof Element &&
				!t.closest(
					'button, a, input, select, textarea, label, .bulk-check-hit, [data-row-actions]',
				)
			) {
				const row = t.closest(
					'[data-bug-row], [data-pr-row], [data-repo-row]',
				);
				if (row && rowKey(row) === key) {
					e.stopImmediatePropagation();
					e.preventDefault();
				}
			}
		},
		true,
	);
}
