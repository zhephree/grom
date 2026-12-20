// drag-select.js — press-and-drag range selection over a list of checkbox rows.
// Adapted from microinteractions.dev/drag-select: one direction per drag (set by
// the anchor row), range between anchor and pointer instead of a trail, snapshot
// restore on cancel, band that scrolls with the rows, autoscroll at the edges.

import { createBand } from './drag-select-band.js';
import { createA11y } from './drag-select-a11y.js';
import { autoscrollStep, scrollParentOf } from './drag-select-scroll.js';

const BLUR_ARM_MS = 120;

/**
 * @param {HTMLElement} root element that contains the rows (becomes the band's
 *   containing block)
 * @param {{
 *   rows: () => HTMLElement[],
 *   boxOf: (row: HTMLElement) => HTMLInputElement|null,
 *   cellOf: (row: HTMLElement) => HTMLElement|null,
 *   headerBox?: HTMLInputElement|null,
 *   aboveEl?: HTMLElement|null,
 *   keyOf: (row: HTMLElement) => string,
 *   getAnchor?: () => string|null,
 *   setAnchor?: (key: string|null) => void,
 *   onToggle?: (key: string, checked: boolean) => void,
 *   onSettle?: () => void,
 *   onSync?: (selected: number, total: number) => void,
 *   noun?: string,
 * }} opts
 */
export function attachDragSelect(root, opts) {
	const {
		rows,
		boxOf,
		cellOf,
		headerBox = null,
		aboveEl = null,
		keyOf,
		onToggle,
		onSettle,
		onSync,
		noun = 'row',
	} = opts || {};
	const noop = { destroy() {}, sync() {} };
	if (!root) return noop;

	const controller = new AbortController();
	const { signal } = controller;

	root.classList.add('ds-host');
	const band = createBand(root, {
		width: opts?.bandWidth,
		inset: opts?.bandInset,
		followMs: opts?.bandFollowMs,
		rx: opts?.bandRadius,
	});
	const a11y = createA11y(root, noun);

	let drag = null;
	let keyRun = null;
	let suppressClick = false;
	let blurArmed = false;
	let armTimer = null;

	const list = () => rows?.() || [];
	const rowAt = (i) => list()[i] || null;
	const boxAt = (i) => {
		const row = rowAt(i);
		return row ? boxOf(row) : null;
	};
	const keyAt = (i) => {
		const row = rowAt(i);
		return row ? keyOf(row) : '';
	};
	const states = () => list().map((_, i) => !!boxAt(i)?.checked);

	const set = (i, checked) => {
		const box = boxAt(i);
		if (!box || box.checked === checked) return;
		box.checked = checked;
		box.dispatchEvent(new Event('input', { bubbles: true }));
		try {
			onToggle?.(keyAt(i), checked);
		} catch {}
	};

	const sync = () => {
		const all = list();
		let selected = 0;
		all.forEach((row, i) => {
			const on = !!boxAt(i)?.checked;
			if (on) selected++;
			row.classList.toggle('is-selected', on);
			const up = i > 0 && !!boxAt(i - 1)?.checked;
			const down = i < all.length - 1 && !!boxAt(i + 1)?.checked;
			if (on) {
				row.dataset.selectEdge = `${up ? '' : 'top'} ${
					down ? '' : 'bottom'
				}`.trim();
				delete row.dataset.adjacent;
				// breathing room without layout shift: the outer edges of a
				// run trade padding for margin (4px each), so the box and
				// its content stay pixel-identical while a gap opens
				// against the neighbor. List edges stay flush — a margin
				// there would grow the card.
				const gap = `${!up && i > 0 ? 'top' : ''} ${
					!down && i < all.length - 1 ? 'bottom' : ''
				}`.trim();
				if (gap) row.dataset.gap = gap;
				else delete row.dataset.gap;
			} else {
				delete row.dataset.selectEdge;
				delete row.dataset.gap;
				// plain rows hugging a run get the complementary edge.
				// "above" = a run sits below me, "below" = one sits above.
				// Right side only (unlike the run): our own stripes stay
				// full-bleed and straight.
				const adj =
					`${down ? 'above' : ''} ${up ? 'below' : ''}`.trim();
				if (adj) row.dataset.adjacent = adj;
				else delete row.dataset.adjacent;
			}
		});
		// the column header above the list gets the same neighbor treatment:
		// when the run touches the top row it rounds its bottom edge to
		// meet it. No stripe to protect there, so it rounds fully like a
		// run end.
		if (aboveEl) {
			if (all.length > 0 && !!boxAt(0)?.checked)
				aboveEl.dataset.adjacent = 'above';
			else delete aboveEl.dataset.adjacent;
		}
		if (headerBox) {
			headerBox.checked = all.length > 0 && selected === all.length;
			headerBox.indeterminate = selected > 0 && selected < all.length;
			headerBox.disabled = all.length === 0;
		}
		try {
			onSync?.(selected, all.length);
		} catch {}
		return selected;
	};

	const announce = () => {
		let n = 0;
		list().forEach((_, i) => {
			if (boxAt(i)?.checked) n++;
		});
		a11y.announce(n);
	};

	const settle = () => {
		if (!root.isConnected) return;
		try {
			onSettle?.();
		} catch {}
	};

	// the anchor survives re-renders (every settle rebuilds the list and with it
	// a fresh enhancer), so the views store it as a row key in their scope
	const anchorIndex = () => {
		const key = opts?.getAnchor?.() ?? null;
		if (key == null) return -1;
		return list().findIndex((row) => keyOf(row) === key);
	};
	const setAnchor = (i) => {
		try {
			opts?.setAnchor?.(keyAt(i) || null);
		} catch {}
	};

	const rowUnder = (y) => {
		const all = list();
		for (let i = 0; i < all.length; i++)
			if (y < all[i].getBoundingClientRect().bottom) return i;
		return all.length - 1;
	};

	const placeBand = () => {
		if (!drag) return;
		const all = list();
		const lo = Math.min(drag.from, drag.to);
		const hi = Math.max(drag.from, drag.to);
		band.place(all, lo, hi, cellOf, boxOf);
	};

	const paintRange = (i) => {
		if (!drag || i === drag.to) return;
		drag.to = i;
		const all = list();
		const lo = Math.min(drag.from, drag.to);
		const hi = Math.max(drag.from, drag.to);
		all.forEach((_, k) =>
			set(k, k >= lo && k <= hi ? drag.mode : drag.snapshot[k]),
		);
		sync();
		// the band itself animates in the drag's rAF loop (lerp toward the new
		// target), so only flag it here — never write geometry from input events
		drag.bandDirty = true;
	};

	const paintBand = () => {
		if (!drag || !drag.bandDirty) return;
		drag.bandDirty = false;
		if (drag.shown) {
			placeBand();
			return;
		}
		if (drag.to === drag.from) return;
		drag.shown = true;
		const all = list();
		const lo = Math.min(drag.from, drag.to);
		const hi = Math.max(drag.from, drag.to);
		band.reveal(all, lo, hi, cellOf, boxOf);
	};

	const autoscroll = (now) => {
		if (!drag) return;
		const elapsed = drag.time ? now - drag.time : 0;
		drag.time = now;
		const sp = scrollParentOf(root);
		const head = root.querySelector(
			'.table-head, .pr-table-head, .list-head',
		);
		const delta = autoscrollStep({
			y: drag.y,
			startY: drag.startY,
			slop: drag.slop,
			scroller: sp,
			headHeight: head ? head.getBoundingClientRect().height : 0,
			elapsed,
		});
		if (delta) {
			if (sp) sp.scrollTop += delta;
			else window.scrollBy(0, delta);
			paintRange(rowUnder(drag.y));
		}
		paintBand();
		band.tick();
		drag.frame = requestAnimationFrame(autoscroll);
	};

	const focusBox = (i) => {
		const box = boxAt(i);
		if (!box) return;
		box.dataset.pointerFocus = '';
		try {
			box.focus({ preventScroll: true });
		} catch {}
	};

	const begin = (i, event) => {
		const mode = !boxAt(i)?.checked;
		drag = {
			from: i,
			to: i,
			mode,
			snapshot: states(),
			pointerId: event.pointerId,
			y: event.clientY,
			startY: event.clientY,
			slop: event.pointerType === 'touch' ? 10 : 2,
			frame: 0,
			time: 0,
			shown: false,
		};
		suppressClick = true;
		setAnchor(i);
		set(i, mode);
		sync();
		root.classList.add('is-drag-select');
		band.show(mode ? 'check' : 'clear');
		focusBox(i);
		try {
			root.setPointerCapture(event.pointerId);
		} catch {}
		// WebKit blurs right after a programmatic focus — arm the cancel later
		blurArmed = false;
		clearTimeout(armTimer);
		armTimer = setTimeout(() => {
			blurArmed = true;
		}, BLUR_ARM_MS);
		drag.frame = requestAnimationFrame(autoscroll);
	};

	const end = (keep) => {
		if (!drag) return;
		const { frame, snapshot } = drag;
		drag = null;
		cancelAnimationFrame(frame);
		root.classList.remove('is-drag-select');
		band.hide();
		if (!keep) snapshot.forEach((checked, i) => set(i, checked));
		sync();
		announce();
		settle();
	};

	const restoreKeyRun = () => {
		if (!keyRun) return;
		keyRun.snapshot.forEach((checked, i) => set(i, checked));
		keyRun = null;
		sync();
		announce();
	};

	const onWindowBlur = () => {
		if (!blurArmed) return;
		restoreKeyRun();
		end(false);
	};

	const cellIndex = (target) =>
		list().findIndex((row) => {
			const cell = cellOf(row);
			return !!cell && cell.contains(target);
		});

	// shift+click: everything from the last changed row (or anchor) to this one
	// takes this row's new state
	const extend = (i) => {
		if (!rowAt(i)) return;
		const mode = !boxAt(i)?.checked;
		const at = anchorIndex();
		const from = at < 0 ? i : at;
		const lo = Math.min(from, i);
		const hi = Math.max(from, i);
		list().forEach((_, k) => {
			if (k >= lo && k <= hi) set(k, mode);
		});
		setAnchor(i);
		sync();
		announce();
		settle();
	};

	root.addEventListener(
		'pointerdown',
		(event) => {
			suppressClick = false;
			if (drag || event.button !== 0 || !event.isPrimary) return;
			if (event.ctrlKey || event.metaKey || event.altKey) return;
			const index = cellIndex(event.target);
			if (index < 0) return;
			keyRun = null;
			if (event.pointerType === 'mouse') event.preventDefault();
			if (event.shiftKey) {
				suppressClick = true;
				extend(index);
				return;
			}
			begin(index, event);
		},
		{ signal },
	);

	root.addEventListener(
		'pointermove',
		(event) => {
			if (!drag || event.pointerId !== drag.pointerId) return;
			drag.y = event.clientY;
			paintRange(rowUnder(event.clientY));
		},
		{ signal },
	);

	root.addEventListener(
		'pointerup',
		(event) => {
			if (drag && event.pointerId === drag.pointerId) end(true);
		},
		{ signal },
	);

	for (const type of ['pointercancel', 'lostpointercapture'])
		root.addEventListener(
			type,
			(event) => {
				if (drag && event.pointerId === drag.pointerId) end(false);
			},
			{ signal },
		);

	root.addEventListener(
		'contextmenu',
		(event) => {
			if (drag) event.preventDefault();
		},
		{ signal },
	);

	const onScroll = () => {
		if (drag) paintRange(rowUnder(drag.y));
	};
	window.addEventListener('scroll', onScroll, { signal, capture: true });
	root.addEventListener('scroll', onScroll, { signal });

	document.addEventListener(
		'keydown',
		(event) => {
			if (event.key !== 'Escape') return;
			if (drag) {
				event.preventDefault();
				end(false);
			} else if (keyRun) {
				event.preventDefault();
				restoreKeyRun();
			}
		},
		{ signal },
	);

	window.addEventListener('blur', onWindowBlur, { signal });

	// swallow the click that follows our press so the native box toggle (and the
	// row's navigate handler) don't run a second time
	root.addEventListener(
		'click',
		(event) => {
			if (!suppressClick || event.detail === 0) return;
			suppressClick = false;
			event.preventDefault();
			event.stopPropagation();
		},
		{ capture: true, signal },
	);

	root.addEventListener(
		'keydown',
		(event) => {
			const target = event.target;
			if (target && target.dataset) delete target.dataset.pointerFocus;
			if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
			const all = list();
			const index = all.findIndex((row) => boxOf(row) === target);
			if (index < 0) return;
			event.preventDefault();
			const next = index + (event.key === 'ArrowDown' ? 1 : -1);
			if (next < 0 || next >= all.length) return;
			if (event.shiftKey) {
				if (!keyRun || keyRun.last !== index) {
					keyRun = {
						anchor: index,
						last: index,
						mode: !!boxAt(index)?.checked,
						snapshot: states(),
					};
				}
				const lo = Math.min(keyRun.anchor, next);
				const hi = Math.max(keyRun.anchor, next);
				all.forEach((_, k) => {
					set(
						k,
						k >= lo && k <= hi ? keyRun.mode : keyRun.snapshot[k],
					);
				});
				keyRun.last = next;
				sync();
				announce();
			} else if (keyRun) {
				restoreKeyRun();
			}
			try {
				boxAt(next)?.focus({ preventScroll: false });
			} catch {}
		},
		{ signal },
	);

	root.addEventListener(
		'change',
		(event) => {
			const target = event.target;
			if (headerBox && target === headerBox) {
				const on = headerBox.checked;
				list().forEach((_, i) => set(i, on));
				sync();
				announce();
				settle();
				return;
			}
			const index = list().findIndex((row) => boxOf(row) === target);
			if (index < 0) return;
			keyRun = null;
			setAnchor(index);
			try {
				onToggle?.(keyAt(index), target.checked);
			} catch {}
			sync();
			announce();
			settle();
		},
		{ signal },
	);

	window.addEventListener('pageshow', () => sync(), { signal });

	sync();

	return {
		sync,
		destroy() {
			controller.abort();
			cancelAnimationFrame(drag?.frame || 0);
			clearTimeout(armTimer);
			band.destroy();
			a11y.destroy();
			root.classList.remove('ds-host', 'is-drag-select');
		},
	};
}
