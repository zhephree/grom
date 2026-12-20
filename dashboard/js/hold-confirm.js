// hold-confirm.js — press-and-hold gesture for destructive/action buttons.
// A quick click keeps the existing click handler (usually a confirmation
// dialog); an uninterrupted hold fires onConfirm without the dialog.
// Pattern (fill/labels/pointer capture) follows microinteractions.dev/hold-confirm.

export const HOLD_DURATION = 1000;
const RESET_MS = 1400;
const CLICK_SWALLOW_MS = 1200;
// a long press released before it confirms must not fall through to the
// dialog; keep the swallow short so a deliberate follow-up click still works
const CANCEL_CLICK_SWALLOW_MS = 500;
// WebKit fires window/button blur right after the programmatic focus() in
// pointerdown, which would cancel every hold on the first tick — start
// listening for blur only after that settles. Same window doubles as the
// arm delay so a plain click never flashes the holding state.
const ARM_DELAY_MS = 120;

function finiteNonNegative(value) {
	const n = Number(value);
	return Number.isFinite(n) && n >= 0 ? n : null;
}

let uid = 0;

const CHECK_SVG =
	'<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.5 10 3.5 3.5 7.5-7.5"></path></svg>';

function layersHtml(idle, waiting, confirmed) {
	const stack = `<span class="hold-labels"><span class="hold-idle">${escText(idle)}</span><span class="hold-waiting">${escText(waiting)}</span></span>`;
	return `${stack}<span class="hold-layer hold-layer--progress" aria-hidden="true">${stack}</span><span class="hold-layer hold-layer--done" aria-hidden="true">${CHECK_SVG}<span>${escText(confirmed)}</span></span>`;
}

function escText(s) {
	return String(s).replace(
		/[&<>"']/g,
		(c) =>
			({
				'&': '&amp;',
				'<': '&lt;',
				'>': '&gt;',
				'"': '&quot;',
				"'": '&#39;',
			})[c],
	);
}

/**
 * Decorate an existing button with a hold-to-confirm gesture.
 * @param {HTMLButtonElement} button
 * @param {{
 *   idleLabel?: string,
 *   waitingLabel?: string,
 *   confirmedLabel?: string,
 *   holdMs?: number,
 *   armDelayMs?: number,
 *   describe?: string,
 *   isDisabled?: () => boolean,
 *   onConfirm: () => void|Promise<void>,
 * }} opts
 * @returns {() => void} detach
 */
export function attachHoldConfirm(button, opts = {}) {
	if (!button) return () => {};
	const idle = opts.idleLabel || button.textContent.trim() || 'Confirm';
	const waiting = opts.waitingLabel || 'Keep holding…';
	const confirmed = opts.confirmedLabel || 'Confirmed';
	const customHold = finiteNonNegative(opts.holdMs);
	const holdMs = customHold && customHold > 0 ? customHold : HOLD_DURATION;
	const customArm = finiteNonNegative(opts.armDelayMs);
	const armDelayMs = Math.min(
		customArm ?? ARM_DELAY_MS,
		Math.max(0, holdMs - 1),
	);
	const fillMs = Math.max(0, holdMs - armDelayMs);
	const isDisabled = () => !!button.disabled || !!opts.isDisabled?.();

	const controller = new AbortController();
	const { signal } = controller;
	const id = ++uid;

	button.classList.add('btn--hold');
	button.dataset.state = 'idle';
	button.innerHTML = layersHtml(idle, waiting, confirmed);
	button.style.setProperty('--hold-fill-duration', `${fillMs}ms`);

	const prevAriaLabel = button.getAttribute('aria-label');
	if (!prevAriaLabel) button.setAttribute('aria-label', idle);
	const prevTitle = button.getAttribute('title');
	if (!prevTitle)
		button.setAttribute(
			'title',
			'Click to confirm · hold to run in background',
		);

	const help = document.createElement('span');
	help.className = 'hold-sr';
	help.id = `hold-help-${id}`;
	help.textContent = `${opts.describe ? opts.describe + '. ' : ''}Press and hold for ${Number((holdMs / 1000).toFixed(2))} second to run it right away in the background; release to cancel. A normal click opens the confirmation dialog.`;
	button.setAttribute('aria-describedby', help.id);

	const status = document.createElement('span');
	status.className = 'hold-sr';
	status.setAttribute('role', 'status');
	status.setAttribute('aria-live', 'polite');
	button.after(help, status);

	let activePointer = null;
	let holdStart = 0;
	let holdTimer = null;
	let resetTimer = null;
	let lastConfirmAt = 0;
	let swallowClickUntil = 0;
	// WebKit fires window/button blur right after the programmatic focus() in
	// pointerdown, which would cancel every hold on the first tick. Ignore
	// blur until after that settling window.
	let blurArmed = false;
	let armTimer = null;
	let prevInlineBackground = button.style.background || '';
	// the button's hover paint would otherwise show through the unfilled part
	// (in light mode a primary CTA goes black → light gray under white text).
	// Read the idle background from an offscreen clone so hover/theme state on
	// the real button can't skew it.
	const readIdleBackground = () => {
		const parent = button.parentElement;
		if (!parent) return '';
		const clone = button.cloneNode(false);
		clone.removeAttribute('id');
		clone.style.cssText =
			'position:fixed;left:-9999px;top:0;visibility:hidden;pointer-events:none';
		parent.appendChild(clone);
		const bg = getComputedStyle(clone).background;
		clone.remove();
		return bg;
	};
	const pinIdleBackground = () => {
		const bg = readIdleBackground();
		if (bg) button.style.background = bg;
	};
	const restoreBackground = () => {
		button.style.background = prevInlineBackground || '';
	};

	const setStatus = (msg) => {
		status.textContent = msg;
	};

	const reset = () => {
		if (!button.isConnected) return;
		button.dataset.state = 'idle';
		button.removeAttribute('aria-disabled');
		restoreBackground();
		setStatus('');
	};

	const cancelHold = (swallowClick = false) => {
		activePointer = null;
		clearTimeout(holdTimer);
		clearTimeout(armTimer);
		holdTimer = null;
		const wasHolding = button.dataset.state === 'holding';
		if (wasHolding) {
			button.dataset.state = 'idle';
			// touch taps routinely exceed the 120ms arm delay, so a release
			// just past it is a tap, not a cancelled hold — only swallow the
			// trailing click when the press lasted long enough to feel
			// deliberate (same 300ms the 'Cancelled' notice uses).
			const heldMs = performance.now() - holdStart;
			if (heldMs > 300) setStatus('Cancelled');
			if (swallowClick && heldMs > 300)
				swallowClickUntil = performance.now() + CANCEL_CLICK_SWALLOW_MS;
		}
		// also covers a release inside the arm-delay window, where the
		// background was pinned but the armed state never showed
		if (button.dataset.state !== 'confirmed') restoreBackground();
	};

	const onBlur = () => {
		if (!blurArmed) return;
		// poll-driven re-renders replace the view DOM mid-hold and the
		// removed button fires blur on its way out while the finger is
		// still down — keep the timer so a completed hold still confirms.
		// A real release still arrives via window pointerup and cancels.
		if (!button.isConnected) return;
		cancelHold();
	};

	const confirmHold = async () => {
		activePointer = null;
		clearTimeout(holdTimer);
		holdTimer = null;
		lastConfirmAt = performance.now();
		button.dataset.state = 'confirmed';
		button.setAttribute('aria-disabled', 'true');
		setStatus(`${confirmed}`);
		try {
			await opts.onConfirm?.();
		} catch (e) {
			reset();
			setStatus('Failed');
			throw e;
		}
		clearTimeout(resetTimer);
		resetTimer = setTimeout(reset, RESET_MS);
	};

	const startHold = (pointerId) => {
		activePointer = pointerId;
		holdStart = performance.now();
		setStatus('');
		pinIdleBackground();
		// don't show the armed/fill state until the press survives the settle
		// window, otherwise a plain click flashes "holding" for a few frames
		blurArmed = false;
		clearTimeout(armTimer);
		armTimer = setTimeout(() => {
			blurArmed = true;
			if (activePointer === pointerId) button.dataset.state = 'holding';
		}, armDelayMs);
		holdTimer = setTimeout(() => {
			confirmHold().catch(() => {});
		}, holdMs);
	};

	button.addEventListener(
		'pointerdown',
		(e) => {
			if (e.button !== 0 || !e.isPrimary) return;
			if (isDisabled()) return;
			// recover from a release we never saw (capture lost mid-press)
			if (activePointer !== null && button.dataset.state !== 'holding') {
				activePointer = null;
			}
			if (activePointer !== null || button.dataset.state === 'confirmed')
				return;
			try {
				button.focus({ preventScroll: true });
			} catch {}
			try {
				button.setPointerCapture(e.pointerId);
			} catch {}
			startHold(e.pointerId);
		},
		{ signal },
	);

	button.addEventListener(
		'pointerup',
		(e) => {
			if (activePointer !== null && e.pointerId === activePointer)
				cancelHold(true);
		},
		{ signal },
	);

	button.addEventListener(
		'lostpointercapture',
		(e) => {
			// removing the node mid-hold (poll re-render) releases capture
			// without the user letting go — window pointerup still reports
			// the real release, so ignore capture loss on a detached node.
			if (!button.isConnected) return;
			if (activePointer !== null && e.pointerId === activePointer)
				cancelHold();
		},
		{ signal },
	);

	button.addEventListener('pointercancel', () => cancelHold(), { signal });

	button.addEventListener(
		'contextmenu',
		(e) => {
			if (button.dataset.state === 'holding') e.preventDefault();
		},
		{ signal },
	);

	button.addEventListener(
		'keydown',
		(e) => {
			if (e.key === 'Escape' && button.dataset.state === 'holding') {
				e.preventDefault();
				e.stopPropagation();
				cancelHold();
			}
		},
		{ signal },
	);

	// the browser still emits click after the pointer sequence — swallow the
	// one that follows a completed hold (or a released long press) so the
	// view's click handler (which opens the confirmation dialog) doesn't also
	// fire.
	button.addEventListener(
		'click',
		(e) => {
			const now = performance.now();
			if (
				now - lastConfirmAt < CLICK_SWALLOW_MS ||
				now < swallowClickUntil
			) {
				e.preventDefault();
				e.stopImmediatePropagation();
			}
		},
		{ signal, capture: true },
	);

	button.addEventListener('blur', onBlur, { signal });
	// a release outside the button (or a lost capture) still ends the hold
	window.addEventListener(
		'pointerup',
		(e) => {
			if (activePointer !== null && e.pointerId === activePointer)
				cancelHold(true);
		},
		{ signal, capture: true },
	);
	window.addEventListener(
		'pointercancel',
		(e) => {
			if (activePointer !== null && e.pointerId === activePointer)
				cancelHold();
		},
		{ signal, capture: true },
	);
	window.addEventListener('blur', onBlur, { signal });
	document.addEventListener(
		'visibilitychange',
		() => {
			if (document.hidden) cancelHold();
		},
		{ signal },
	);

	return () => {
		controller.abort();
		clearTimeout(holdTimer);
		clearTimeout(resetTimer);
		clearTimeout(armTimer);
		help.remove();
		status.remove();
		button.classList.remove('btn--hold');
		delete button.dataset.state;
		button.removeAttribute('aria-disabled');
		button.removeAttribute('aria-describedby');
		if (!prevAriaLabel) button.removeAttribute('aria-label');
		if (!prevTitle) button.removeAttribute('title');
		button.textContent = idle;
		button.style.removeProperty('--hold-fill-duration');
	};
}
