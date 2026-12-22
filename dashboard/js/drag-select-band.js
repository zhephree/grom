// drag-select-band.js — the pill that shows which rows a drag will set.
// A single SVG rect (real geometry, updated per frame) instead of scaled DOM
// boxes: WebKit re-rasterizes a 1px-tall box under a fractional scaleY every
// frame, which reads as flicker. Following is a JS lerp (~90ms trailing, like
// the spec's follow timing) so there is no CSS transition to restart mid-drag.

const BAND_WIDTH = 28;
const BAND_INSET = 6;
const FOLLOW_MS = 90;
const RX = 13;

function positive(value, fallback) {
	const n = Number(value);
	return Number.isFinite(n) && n > 0 ? n : fallback;
}

function nonNegative(value, fallback) {
	const n = Number(value);
	return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function createBand(root, opts = {}) {
	const width = Math.max(8, positive(opts.width, BAND_WIDTH));
	const inset = nonNegative(opts.inset, BAND_INSET);
	const followMs = positive(opts.followMs, FOLLOW_MS);
	const rx = nonNegative(opts.rx, RX);
	const NS = 'http://www.w3.org/2000/svg';
	const el = document.createElementNS(NS, 'svg');
	el.setAttribute('class', 'ds-band');
	el.setAttribute('width', String(width));
	el.style.setProperty('--ds-band-width', `${width}px`);
	el.setAttribute('aria-hidden', 'true');
	const pill = document.createElementNS(NS, 'rect');
	pill.setAttribute('class', 'ds-band__pill');
	pill.setAttribute('x', '1');
	pill.setAttribute('y', '1');
	pill.setAttribute('width', String(width - 2));
	pill.setAttribute('rx', String(rx));
	el.appendChild(pill);
	root.appendChild(el);

	let cur = null;
	let tgt = null;
	let lastTick = 0;
	let applied = '';

	const geom = (rows, lo, hi, cellOf, boxOf) => {
		if (!rows[lo] || !rows[hi]) return null;
		const rootRect = root.getBoundingClientRect();
		const first = rows[lo].getBoundingClientRect();
		const last = rows[hi].getBoundingClientRect();
		const target = boxOf?.(rows[lo]) || cellOf?.(rows[lo]) || rows[lo];
		const anchorRect = target.getBoundingClientRect();
		// same centering as the old spans: stroke bbox centered ~1.5px left
		// of the checkbox middle (keeps the user's alignment fix)
		const x = Math.round(
			anchorRect.left -
				rootRect.left -
				root.clientLeft +
				(anchorRect.width - width) / 2,
		);
		const y = Math.round(
			first.top -
				rootRect.top -
				root.clientTop +
				(root.scrollTop || 0) +
				inset,
		);
		return {
			x,
			y,
			h: Math.max(0, Math.round(last.bottom - first.top - inset * 2)),
		};
	};

	const apply = () => {
		const rx = Math.round(cur.x);
		const ry = Math.round(cur.y);
		const rh = Math.round(cur.h);
		const key = `${rx},${ry},${rh}`;
		if (key === applied) return;
		applied = key;
		el.style.transform = `translate(${rx}px, ${ry}px)`;
		el.style.height = `${rh}px`;
		pill.setAttribute('height', String(Math.max(0, rh - 2)));
	};

	return {
		el,
		show(mode) {
			el.dataset.mode = mode;
		},
		place(rows, lo, hi, cellOf, boxOf) {
			const g = geom(rows, lo, hi, cellOf, boxOf);
			if (g) tgt = g;
		},
		reveal(rows, lo, hi, cellOf, boxOf) {
			const g = geom(rows, lo, hi, cellOf, boxOf);
			if (!g) return;
			tgt = g;
			cur = { ...g };
			lastTick = 0;
			apply();
			el.dataset.shown = '';
		},
		tick() {
			if (!tgt) return;
			if (!cur) cur = { ...tgt };
			const now = performance.now();
			const dt = lastTick ? Math.min(64, now - lastTick) : 16.7;
			lastTick = now;
			const reduced = matchMedia(
				'(prefers-reduced-motion: reduce)',
			).matches;
			const k = reduced ? 1 : 1 - Math.exp(-dt / followMs);
			for (const key of ['x', 'y', 'h']) {
				const d = tgt[key] - cur[key];
				cur[key] = Math.abs(d) < 0.5 ? tgt[key] : cur[key] + d * k;
			}
			// apply() itself skips writes when the rounded geometry is unchanged
			apply();
		},
		hide() {
			delete el.dataset.shown;
			tgt = null;
			cur = null;
			applied = '';
			lastTick = 0;
		},
		destroy() {
			el.remove();
		},
	};
}
