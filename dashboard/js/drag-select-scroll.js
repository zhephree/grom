// drag-select-scroll.js — scroll container lookup + the edge autoscroll step.

const EDGE = 48;
const MAX_SCROLL = 14;
const FRAME = 1000 / 60;

/** Nearest scrollable ancestor, or null when the page itself scrolls. */
export function scrollParentOf(el) {
	let node = el.parentElement;
	while (node && node !== document.body) {
		const oy = getComputedStyle(node).overflowY;
		if (oy === 'auto' || oy === 'scroll') return node;
		node = node.parentElement;
	}
	return null;
}

/**
 * Pixels to scroll this frame for a pointer at `y`. Zero unless the pointer is
 * inside the top zone (below the sticky header) or the bottom zone; the rate
 * ramps with depth² so the last few pixels before the edge really move.
 * When `startY` is given, the pointer must also have moved toward that edge
 * beyond `slop` since the press — a still press sitting in an edge zone must
 * not scroll rows under the pointer (microinteractions.dev/drag-select).
 */
export function autoscrollStep({
	y,
	startY = null,
	slop = 0,
	scroller,
	headHeight = 0,
	elapsed,
}) {
	const frame = scroller
		? scroller.getBoundingClientRect()
		: { top: 0, bottom: window.innerHeight };
	const innerTop = frame.top + headHeight;
	let depth = 0;
	if (y < innerTop + EDGE) {
		if (startY != null && !(startY - y > slop)) return 0;
		depth = -Math.min(1, (innerTop + EDGE - y) / EDGE);
	} else if (y > frame.bottom - EDGE) {
		if (startY != null && !(y - startY > slop)) return 0;
		depth = Math.min(1, (y - (frame.bottom - EDGE)) / EDGE);
	}
	if (!depth) return 0;
	const span = elapsed > 0 ? Math.min(32, elapsed) : FRAME;
	return (
		Math.sign(depth) *
		Math.max(1, (depth * depth * MAX_SCROLL * span) / FRAME)
	);
}
