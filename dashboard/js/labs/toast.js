// Toast lab — real showToast() with copy, tone, action and enter-motion knobs.
import { showToast } from '../toast.js';
import {
	head,
	group,
	textField,
	selectField,
	checkField,
	rangeField,
	actions,
	hint,
	bindRange,
	bindSelect,
	bindCheck,
	bindClick,
	numberValue,
	textValue,
	prefersReducedMotion,
	logLine,
	emptyLog,
} from './kit.js';

const DEFAULTS = {
	toastEnterMs: 140,
	toastEase: 'ease',
};

const EASE_OPTIONS = [
	['ease', 'ease'],
	['ease-out', 'ease-out'],
	['cubic-bezier(0.23, 1, 0.32, 1)', 'snap out (0.23, 1, 0.32, 1)'],
	['linear', 'linear'],
];

const ICON_OPTIONS = [
	['auto', 'auto (from copy / tone)'],
	['check', 'check'],
	['circle-x', 'circle-x'],
	['warning', 'warning'],
	['bell', 'bell'],
	['clock', 'clock'],
];

const SOURCE_OPTIONS = [
	['auto', 'auto (from copy)'],
	['NOTICE', 'NOTICE'],
	['SCAN', 'SCAN'],
	['AUTOFIX', 'AUTOFIX'],
	['DEPLOY', 'DEPLOY'],
	['PULL REQUEST', 'PULL REQUEST'],
	['ISSUE', 'ISSUE'],
	['GIT', 'GIT'],
];

export function initToastLab() {
	const controls = document.getElementById('toastControls');
	const preview = document.getElementById('toastPreview');
	if (!controls || !preview) return;

	controls.innerHTML =
		head(
			'Toast lab',
			'Real <strong>showToast()</strong>. Tone picks the dot / wash; source + icon override the auto-detection. The toast is fixed bottom-right.',
		) +
		group(
			'Toast',
			textField({
				id: 'toastTitle',
				label: 'Title',
				value: 'Merge failed',
			}) +
				textField({
					id: 'toastMessage',
					label: 'Message',
					value: 'PR #402 has a conflict in dashboard/js/queue.js',
				}) +
				selectField({
					id: 'toastTone',
					label: 'Tone',
					options: [
						['auto', 'auto (parse copy)'],
						['success', 'success'],
						['error', 'error'],
						['warn', 'warn'],
						['info', 'info'],
					],
					value: 'auto',
				}) +
				selectField({
					id: 'toastSource',
					label: 'Source label',
					options: SOURCE_OPTIONS,
					value: 'auto',
				}) +
				selectField({
					id: 'toastIcon',
					label: 'Icon',
					options: ICON_OPTIONS,
					value: 'auto',
				}),
		) +
		group(
			'Actions & timing',
			checkField({
				id: 'toastActions',
				label: 'Add Retry + Dismiss actions',
				checked: false,
			}) +
				rangeField({
					id: 'toastMs',
					label: 'Auto-dismiss',
					min: 1500,
					max: 8000,
					step: 100,
					value: 4500,
				}),
		) +
		group(
			'Enter motion',
			rangeField({
				id: 'toastEnterMs',
				label: 'Enter duration',
				min: 60,
				max: 600,
				step: 10,
				value: DEFAULTS.toastEnterMs,
			}) +
				selectField({
					id: 'toastEase',
					label: 'Easing',
					options: EASE_OPTIONS,
					value: DEFAULTS.toastEase,
				}),
		) +
		actions(
			'<button class="btn primary btn--slim" type="button" id="toastShow">Show toast</button>' +
				'<button class="btn btn--slim" type="button" id="toastReplay">Replay enter</button>' +
				'<button class="btn btn--slim" type="button" id="toastHide">Hide</button>',
		) +
		hint(
			'Action toasts ignore shorter holds and stay 10s minimum, pausing while hovered or focused. Auto tone parses the copy.',
		);

	preview.innerHTML = `
		<div class="tester-card">
			<div class="tester-head"><h1>Toast</h1></div>
			<div class="tester-sub lab-stage-sub">Transient feedback card; plain toasts auto-dismiss, action toasts hold while you reach for a button.</div>
			<div class="lab-toast">
				<div class="lab-readout lab-readout--muted" id="toastReadout"></div>
				<div class="lab-log" id="toastLog"></div>
			</div>
		</div>`;

	const toastEl = document.getElementById('toast');
	const readout = document.getElementById('toastReadout');
	const log = document.getElementById('toastLog');
	emptyLog(log, 'Show a toast to preview it bottom-right.');

	function effectiveMs() {
		const ms = numberValue('toastMs', 4500);
		const hasActions = !!document.getElementById('toastActions')?.checked;
		return hasActions ? Math.max(ms, 10000) : ms;
	}

	function applyEnterVars() {
		if (!toastEl) return;
		if (prefersReducedMotion()) {
			toastEl.style.removeProperty('--toast-enter-duration');
			toastEl.style.removeProperty('--toast-enter-ease');
		} else {
			toastEl.style.setProperty(
				'--toast-enter-duration',
				`${numberValue('toastEnterMs', DEFAULTS.toastEnterMs)}ms`,
			);
			toastEl.style.setProperty(
				'--toast-enter-ease',
				textValue('toastEase') || DEFAULTS.toastEase,
			);
		}
		paintReadout();
	}

	function paintReadout() {
		if (!readout) return;
		const reduced = prefersReducedMotion();
		const tone = textValue('toastTone') || 'auto';
		const src = textValue('toastSource') || 'auto';
		const icon = textValue('toastIcon') || 'auto';
		const act = document.getElementById('toastActions')?.checked;
		readout.textContent =
			`tone ${tone} · source ${src} · icon ${icon} · hold ${effectiveMs()}ms${act ? ' (action min 10s)' : ''}` +
			(reduced
				? ' · reduced motion active'
				: ` · enter ${numberValue('toastEnterMs', DEFAULTS.toastEnterMs)}ms ${textValue('toastEase') || DEFAULTS.toastEase}`);
	}

	function show() {
		if (!toastEl) return;
		const title = textValue('toastTitle').trim() || 'Notice';
		const message = textValue('toastMessage').trim();
		const tone = textValue('toastTone') || 'auto';
		const source = textValue('toastSource') || 'auto';
		const icon = textValue('toastIcon') || 'auto';
		const opts = { title, message };
		if (tone !== 'auto') opts.tone = tone;
		if (source !== 'auto') opts.source = source;
		if (icon !== 'auto') opts.icon = icon;
		const hasActions = !!document.getElementById('toastActions')?.checked;
		const acts = [];
		if (hasActions) {
			acts.push({
				label: 'Retry',
				onClick: () => {
					logLine(log, 'action → Retry clicked', 'ok');
					paintReadout();
				},
			});
			acts.push({
				label: 'Dismiss',
				onClick: () => logLine(log, 'action → Dismiss clicked'),
			});
		}
		// replay the entrance regardless of whether the toast was still up
		toastEl.classList.remove('is-visible');
		void toastEl.offsetWidth;
		showToast(
			message ? `${title} — ${message}` : title,
			numberValue('toastMs', 4500),
			acts.length ? acts : null,
			opts,
		);
		logLine(log, `shown · "${title}" · hold ${effectiveMs()}ms`);
		paintReadout();
	}

	bindClick('toastShow', show);
	bindClick('toastReplay', () => {
		if (toastEl) {
			toastEl.classList.remove('is-visible');
			toastEl.textContent = '';
			void toastEl.offsetWidth;
		}
		show();
	});
	bindClick('toastHide', () => {
		if (!toastEl) return;
		clearTimeout(toastEl._t);
		toastEl.classList.remove('is-visible');
		logLine(log, 'hidden');
	});
	bindRange(
		'toastEnterMs',
		(v) => `${v}ms`,
		() => applyEnterVars(),
	);
	bindSelect('toastEase', () => applyEnterVars());
	bindRange(
		'toastMs',
		(v) => `${v}ms`,
		() => paintReadout(),
	);
	bindSelect('toastTone', () => paintReadout());
	bindSelect('toastSource', () => paintReadout());
	bindSelect('toastIcon', () => paintReadout());
	bindCheck('toastActions', () => paintReadout());
	applyEnterVars();
}
