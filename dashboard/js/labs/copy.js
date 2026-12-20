// Copy feedback lab — real armCopyFeedback / flashCopied button with state
// forcing and CSS transition knobs (copy-feedback.css custom properties).
import {
	armCopyFeedback,
	flashCopied,
	COPY_HOLD_MS,
} from '../copy-feedback.js';
import { icon } from '../icons.js';
import { fragFromHtml } from '../template.js';
import {
	head,
	group,
	textField,
	selectField,
	rangeField,
	actions,
	hint,
	bindRange,
	bindSelect,
	bindInput,
	bindClick,
	numberValue,
	textValue,
	prefersReducedMotion,
} from './kit.js';

const DEFAULTS = {
	copyMode: 'label',
	copyLabel: 'Copied!',
	copyHoldMs: COPY_HOLD_MS,
	copyState: 'live',
	copyInMs: 220,
	copyOutMs: 160,
	copyBlur: 5,
	copyShift: 120,
	copyEase: 'cubic-bezier(0.23, 1, 0.32, 1)',
};

const EASE_OPTIONS = [
	['cubic-bezier(0.23, 1, 0.32, 1)', 'snap out (0.23, 1, 0.32, 1)'],
	['cubic-bezier(0.2, 0.8, 0.2, 1)', 'smooth (0.2, 0.8, 0.2, 1)'],
	['ease-out', 'ease-out'],
	['linear', 'linear'],
];

export function initCopyLab() {
	const controls = document.getElementById('copyControls');
	const preview = document.getElementById('copyPreview');
	if (!controls || !preview) return;

	controls.innerHTML =
		head(
			'Copy lab',
			'Real <strong>armCopyFeedback</strong> / <strong>flashCopied</strong> buttons. Click the preview button in live mode, or force idle / copied to inspect the stacked swap.',
		) +
		group(
			'Button',
			selectField({
				id: 'copyMode',
				label: 'Feedback mode',
				options: [
					['label', 'label + icon → check + label'],
					['icon', 'icon → check only'],
				],
				value: DEFAULTS.copyMode,
			}) +
				textField({
					id: 'copyLabel',
					label: 'Copied label',
					value: DEFAULTS.copyLabel,
				}) +
				selectField({
					id: 'copyState',
					label: 'Preview state',
					options: [
						['live', 'live (click to flash)'],
						['idle', 'forced idle'],
						['copied', 'forced copied'],
					],
					value: DEFAULTS.copyState,
				}),
		) +
		group(
			'Timing',
			rangeField({
				id: 'copyHoldMs',
				label: 'Copied hold',
				min: 300,
				max: 4000,
				step: 100,
				value: DEFAULTS.copyHoldMs,
			}),
		) +
		group(
			'Swap motion',
			rangeField({
				id: 'copyInMs',
				label: 'In (→ Copied)',
				min: 60,
				max: 600,
				step: 10,
				value: DEFAULTS.copyInMs,
			}) +
				rangeField({
					id: 'copyOutMs',
					label: 'Out (→ idle)',
					min: 60,
					max: 600,
					step: 10,
					value: DEFAULTS.copyOutMs,
				}) +
				rangeField({
					id: 'copyBlur',
					label: 'Blur overlap',
					min: 0,
					max: 16,
					step: 0.5,
					value: DEFAULTS.copyBlur,
				}) +
				rangeField({
					id: 'copyShift',
					label: 'Travel',
					min: 0,
					max: 200,
					step: 5,
					value: DEFAULTS.copyShift,
				}) +
				selectField({
					id: 'copyEase',
					label: 'Easing',
					options: EASE_OPTIONS,
					value: DEFAULTS.copyEase,
				}) +
				actions(
					'<button class="btn btn--slim" type="button" id="copyReset">Reset defaults</button>',
				),
		) +
		hint(
			'In live mode the button flashes for the hold time. Reduced motion swaps to the 150ms opacity crossfade.',
		);

	preview.innerHTML = `
		<div class="tester-card">
			<div class="tester-head"><h1>Copy feedback</h1></div>
			<div class="tester-sub lab-stage-sub">Stacked labels reserve the wider width, then blur + slide behind each other.</div>
			<div class="lab-copy">
				<div class="lab-copy__stage" id="copyStage"></div>
				<div class="lab-readout" id="copyStateOut"></div>
			</div>
		</div>
		<div class="tester-card">
			<div class="lab-readout lab-readout--muted" id="copyMeta"></div>
		</div>`;

	const stage = document.getElementById('copyStage');
	const stateOut = document.getElementById('copyStateOut');
	const metaOut = document.getElementById('copyMeta');

	let button = null;
	let stateMode = 'live';
	let ownerMode = 'label';
	let flashTimer = null;

	function stateText() {
		const now = button?.classList.contains('is-copied') ? 'copied' : 'idle';
		return `state: ${now} · mode: ${ownerMode} · hold ${numberValue('copyHoldMs', DEFAULTS.copyHoldMs)}ms`;
	}

	function paintReadout() {
		if (stateOut) stateOut.textContent = stateText();
		if (!metaOut) return;
		const reduced = prefersReducedMotion();
		metaOut.textContent = reduced
			? `in ${numberValue('copyInMs', 220)}ms · out ${numberValue('copyOutMs', 160)}ms · blur ${numberValue('copyBlur', 5)}px · shift ${numberValue('copyShift', 120)}% · reduced motion active (opacity crossfade)`
			: `in ${numberValue('copyInMs', 220)}ms · out ${numberValue('copyOutMs', 160)}ms · blur ${numberValue('copyBlur', 5)}px · shift ${numberValue('copyShift', 120)}% · ease ${textValue('copyEase') || DEFAULTS.copyEase}`;
	}

	function applyMotionVars() {
		const swap = button?.querySelector('.copy-swap');
		if (!swap) return;
		swap.style.setProperty(
			'--copy-ease',
			textValue('copyEase') || DEFAULTS.copyEase,
		);
		if (prefersReducedMotion()) {
			swap.style.removeProperty('--copy-in-duration');
			swap.style.removeProperty('--copy-out-duration');
			swap.style.removeProperty('--copy-blur');
			swap.style.removeProperty('--copy-shift');
		} else {
			swap.style.setProperty(
				'--copy-in-duration',
				`${numberValue('copyInMs', DEFAULTS.copyInMs)}ms`,
			);
			swap.style.setProperty(
				'--copy-out-duration',
				`${numberValue('copyOutMs', DEFAULTS.copyOutMs)}ms`,
			);
			swap.style.setProperty(
				'--copy-blur',
				`${numberValue('copyBlur', DEFAULTS.copyBlur)}px`,
			);
			swap.style.setProperty(
				'--copy-shift',
				`${numberValue('copyShift', DEFAULTS.copyShift)}%`,
			);
		}
		paintReadout();
	}

	function applyForcedState() {
		if (!button) return;
		button.classList.toggle('lab-state-forced', stateMode !== 'live');
		if (stateMode === 'copied') {
			button.classList.add('is-copied');
			button.setAttribute('aria-disabled', 'true');
		} else if (stateMode === 'idle') {
			button.classList.remove('is-copied');
			button.setAttribute('aria-disabled', 'true');
		} else {
			button.removeAttribute('aria-disabled');
		}
		paintReadout();
	}

	function flash() {
		if (!button || stateMode !== 'live') return;
		const hold = Math.max(
			0,
			numberValue('copyHoldMs', DEFAULTS.copyHoldMs),
		);
		flashCopied(button, { holdMs: hold });
		paintReadout();
		clearTimeout(flashTimer);
		flashTimer = setTimeout(() => {
			flashTimer = null;
			paintReadout();
		}, hold + 30);
	}

	function build() {
		clearTimeout(flashTimer);
		flashTimer = null;
		const mode = textValue('copyMode') === 'icon' ? 'icon' : 'label';
		ownerMode = mode;
		const copiedLabel = textValue('copyLabel').trim() || DEFAULTS.copyLabel;
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.className = mode === 'icon' ? 'btn btn--slim' : 'btn btn--copy';
		btn.appendChild(
			fragFromHtml(icon('copy', { size: 15 })).firstElementChild,
		);
		if (mode === 'label') {
			const span = document.createElement('span');
			span.textContent = 'Copy path';
			btn.appendChild(span);
		} else {
			btn.setAttribute('aria-label', 'Copy path');
		}
		btn.addEventListener('click', flash);
		button = btn;
		stage.replaceChildren(btn);
		armCopyFeedback(btn, {
			copiedLabel,
			holdMs: numberValue('copyHoldMs', DEFAULTS.copyHoldMs),
			feedback: mode,
			ariaLabel: mode === 'icon' ? 'Copy path' : undefined,
		});
		applyMotionVars();
		applyForcedState();
	}

	bindSelect('copyMode', () => build());
	bindInput('copyLabel', 'input', () => build());
	bindRange(
		'copyHoldMs',
		(v) => `${v}ms`,
		() => build(),
	);
	bindSelect('copyState', (v) => {
		stateMode = v === 'idle' || v === 'copied' ? v : 'live';
		applyForcedState();
	});
	bindRange(
		'copyInMs',
		(v) => `${v}ms`,
		() => applyMotionVars(),
	);
	bindRange(
		'copyOutMs',
		(v) => `${v}ms`,
		() => applyMotionVars(),
	);
	bindRange(
		'copyBlur',
		(v) => `${v}px`,
		() => applyMotionVars(),
	);
	bindRange(
		'copyShift',
		(v) => `${v}%`,
		() => applyMotionVars(),
	);
	bindSelect('copyEase', () => applyMotionVars());
	bindClick('copyReset', () => {
		for (const [id, value] of Object.entries(DEFAULTS)) {
			const el = document.getElementById(id);
			if (el) el.value = String(value);
		}
		stateMode = 'live';
		for (const id of [
			'copyHoldMs',
			'copyInMs',
			'copyOutMs',
			'copyBlur',
			'copyShift',
		]) {
			const el = document.getElementById(id);
			const out = document.querySelector(`[data-range-for="${id}"]`);
			if (!el || !out) continue;
			out.textContent =
				id === 'copyBlur'
					? `${el.value}px`
					: id === 'copyShift'
						? `${el.value}%`
						: `${el.value}ms`;
		}
		build();
	});
	build();
}
