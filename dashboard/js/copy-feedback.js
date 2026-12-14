// copy-feedback.js — shared clipboard copy feedback. Writes text and plays a
// stacked-label text swap (Copy -> Copied! -> hold -> Copy) on the button;
// icon-only buttons (or icon feedback) swap the copy glyph for a check.
// Layers share one CSS grid cell (copy-feedback.css) so width stays fixed.
import { icon } from './icons.js';

export const COPY_HOLD_MS = 1500;

const armed = new WeakMap();

function readableText(el) {
	return String(el.textContent || '')
		.replace(/\s+/g, ' ')
		.trim();
}

function iconSize(svg) {
	const n = Number.parseFloat(svg?.getAttribute('width'));
	return Number.isFinite(n) && n > 0 ? n : 16;
}

function checkIcon(size) {
	const holder = document.createElement('span');
	holder.innerHTML = icon('check', { size });
	return holder.firstElementChild;
}

function layer(which, nodes) {
	const el = document.createElement('span');
	el.className = `copy-swap__layer copy-swap__layer--${which}`;
	el.append(...nodes);
	return el;
}

function swapWrap(idleNodes, doneNodes, modifier) {
	const wrap = document.createElement('span');
	wrap.className = 'copy-swap' + (modifier ? ` copy-swap--${modifier}` : '');
	wrap.setAttribute('aria-hidden', 'true');
	wrap.append(layer('idle', idleNodes), layer('done', doneNodes));
	return wrap;
}

function armLabel(btn, copiedLabel) {
	const idleNodes = [...btn.childNodes].map((n) => n.cloneNode(true));
	const srcSvg = btn.querySelector('svg');
	const doneNodes = [];
	if (srcSvg) doneNodes.push(checkIcon(iconSize(srcSvg)));
	doneNodes.push(document.createTextNode(copiedLabel));
	const label = readableText(btn);
	if (!btn.hasAttribute('aria-label') && label)
		btn.setAttribute('aria-label', label);
	btn.replaceChildren(swapWrap(idleNodes, doneNodes));
}

function armIcon(btn) {
	const srcSvg = btn.querySelector('svg');
	const wrap = swapWrap(
		[srcSvg.cloneNode(true)],
		[checkIcon(iconSize(srcSvg))],
		'icon',
	);
	srcSvg.replaceWith(wrap);
	if (!btn.hasAttribute('aria-label') && !readableText(btn))
		btn.setAttribute('aria-label', 'Copy');
}

export function armCopyFeedback(btn, opts = {}) {
	if (!btn || armed.has(btn)) return;
	const {
		copiedLabel = 'Copied!',
		holdMs = COPY_HOLD_MS,
		feedback = 'auto',
		ariaLabel,
	} = opts;
	const svg = btn.querySelector('svg');
	const hasText = !!readableText(btn);
	const mode =
		feedback === 'icon' || (feedback === 'auto' && svg && !hasText)
			? 'icon'
			: 'label';
	if (ariaLabel && !btn.hasAttribute('aria-label'))
		btn.setAttribute('aria-label', ariaLabel);
	if (mode === 'icon' && svg) armIcon(btn);
	else armLabel(btn, copiedLabel);
	armed.set(btn, { mode, holdMs, timer: null });
}

export function flashCopied(btn, opts = {}) {
	if (!btn) return;
	armCopyFeedback(btn, opts);
	const meta = armed.get(btn);
	if (!meta) return;
	if (!btn.classList.contains('is-copied')) {
		// commit the idle layer so a button armed in this same task still swaps
		void btn.offsetWidth;
		btn.classList.add('is-copied');
	}
	if (meta.timer) clearTimeout(meta.timer);
	const hold = opts.holdMs ?? meta.holdMs;
	meta.timer = setTimeout(() => {
		meta.timer = null;
		btn.classList.remove('is-copied');
	}, hold);
}

export async function copyWithFeedback(btn, text, opts = {}) {
	try {
		await navigator.clipboard.writeText(String(text ?? ''));
		flashCopied(btn, opts);
		return true;
	} catch {
		return false;
	}
}
