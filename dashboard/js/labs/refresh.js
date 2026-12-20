// Refresh countdown ring lab — @property --refresh-p ring states + sweep replay.
import { icon } from '../icons.js';
import { fragFromHtml } from '../template.js';
import {
	head,
	group,
	selectField,
	rangeField,
	checkField,
	actions,
	hint,
	bindRange,
	bindSelect,
	bindCheck,
	bindClick,
	numberValue,
	textValue,
	prefersReducedMotion,
} from './kit.js';

const DEFAULTS = {
	refState: 'normal',
	refProgress: 45,
	refSweepMs: 60000,
	refTicking: false,
};

export function initRefreshLab() {
	const controls = document.getElementById('refControls');
	const preview = document.getElementById('refPreview');
	if (!controls || !preview) return;

	controls.innerHTML =
		head(
			'Refresh ring lab',
			'The topbar refresh button wears a conic <strong>--refresh-p</strong> countdown ring. Scrub the progress, replay the sweep, or flip failed / behind.',
		) +
		group(
			'Ring state',
			selectField({
				id: 'refState',
				label: 'State',
				options: [
					['normal', 'normal (countdown)'],
					['failed', 'failed (dimmed ring)'],
					['behind', 'behind (amber + ! badge)'],
				],
				value: DEFAULTS.refState,
			}) +
				rangeField({
					id: 'refProgress',
					label: 'Progress scrub',
					min: 0,
					max: 100,
					step: 1,
					value: DEFAULTS.refProgress,
				}) +
				hint(
					'Scrubbing removes the ticking animation so the inline --refresh-p wins. Behind paints amber; failed dims the ring.',
				),
		) +
		group(
			'Motion',
			checkField({
				id: 'refTicking',
				label: 'Run sweep animation',
				checked: DEFAULTS.refTicking,
			}) +
				rangeField({
					id: 'refSweepMs',
					label: 'Sweep duration',
					min: 1000,
					max: 60000,
					step: 1000,
					value: DEFAULTS.refSweepMs,
				}) +
				actions(
					'<button class="btn primary btn--slim" type="button" id="refStart">Start sweep</button>' +
						'<button class="btn btn--slim" type="button" id="refStop">Stop</button>' +
						'<button class="btn btn--slim" type="button" id="refReset">Reset defaults</button>',
				),
		) +
		hint(
			'The production clock is <span class="mono">60s</span> (REFRESH_INTERVAL_MS). Reduced motion disables the sweep; the ring holds its scrubbed value.',
		);

	preview.innerHTML = `
		<div class="tester-card">
			<div class="tester-head"><h1>Refresh countdown ring</h1></div>
			<div class="tester-sub lab-stage-sub">Topbar button + icon-only thumb-bar variant, sharing the same ring states.</div>
			<div class="lab-refresh" id="refLab">
				<div class="lab-refresh__stage" id="refStage"></div>
				<div class="lab-readout" id="refReadout" role="status" aria-live="polite"></div>
			</div>
		</div>`;

	const lab = document.getElementById('refLab');
	const stage = document.getElementById('refStage');
	const readout = document.getElementById('refReadout');
	const buttons = [];

	function makeButton(withLabel) {
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.className =
			'btn btn--countdown js-refresh-btn' +
			(withLabel ? '' : ' btn--slim');
		btn.setAttribute(
			'aria-label',
			'Refresh, auto-refreshes every 60 seconds',
		);
		btn.title = 'Refresh';
		btn.appendChild(
			fragFromHtml(icon('refresh', { size: 16 })).firstElementChild,
		);
		if (withLabel) {
			const span = document.createElement('span');
			span.textContent = 'Refresh';
			btn.appendChild(span);
		}
		return btn;
	}

	const fullBtn = makeButton(true);
	const iconBtn = makeButton(false);
	buttons.push(fullBtn, iconBtn);
	stage.append(fullBtn, iconBtn);

	let ticking = DEFAULTS.refTicking;

	function applyTicking(on) {
		ticking = !!on;
		const box = document.getElementById('refTicking');
		if (box) box.checked = ticking;
		for (const btn of buttons) {
			btn.classList.remove('is-ticking');
			if (ticking) {
				void btn.offsetWidth;
				btn.classList.add('is-ticking');
			}
		}
	}

	function applyState() {
		const st = textValue('refState') || 'normal';
		for (const btn of buttons) {
			btn.classList.toggle('is-failed', st === 'failed');
			btn.classList.toggle('is-behind', st === 'behind');
			btn.title =
				st === 'failed'
					? 'refresh failed — retrying…'
					: st === 'behind'
						? 'View is behind — Refresh to repaint (shortcut: r)'
						: 'Refresh';
		}
		paintReadout();
	}

	function applyProgress() {
		const p =
			Math.max(0, Math.min(100, numberValue('refProgress', 45))) / 100;
		for (const btn of buttons)
			btn.style.setProperty('--refresh-p', p.toFixed(3));
		paintReadout();
	}

	function paintReadout() {
		if (!readout) return;
		const state = textValue('refState') || 'normal';
		const progress = numberValue('refProgress', DEFAULTS.refProgress);
		const sweep = numberValue('refSweepMs', DEFAULTS.refSweepMs);
		const reduced = prefersReducedMotion();
		readout.textContent =
			`state ${state} · --refresh-p ${(progress / 100).toFixed(2)} · sweep ${(sweep / 1000).toFixed(0)}s · ${ticking ? 'ticking' : 'static'}` +
			(reduced ? ' · reduced motion active (sweep disabled)' : '');
	}

	function setTickingFromUi(on) {
		applyTicking(on);
		paintReadout();
	}

	bindSelect('refState', () => applyState());
	bindRange(
		'refProgress',
		(v) => `${v}%`,
		() => {
			if (ticking) applyTicking(false);
			applyProgress();
		},
	);
	bindRange(
		'refSweepMs',
		(v) => `${(v / 1000).toFixed(0)}s`,
		(v) => {
			lab.style.setProperty('--refresh-sweep-duration', `${v}ms`);
			paintReadout();
		},
	);
	bindCheck('refTicking', (on) => setTickingFromUi(on));
	bindClick('refStart', () => {
		applyTicking(false);
		applyTicking(true);
		paintReadout();
	});
	bindClick('refStop', () => setTickingFromUi(false));
	bindClick('refReset', () => {
		for (const [id, value] of Object.entries(DEFAULTS)) {
			const el = document.getElementById(id);
			if (el) el.value = String(value);
		}
		applyTicking(DEFAULTS.refTicking);
		applyState();
		applyProgress();
		for (const id of ['refProgress', 'refSweepMs'])
			document.getElementById(id)?.dispatchEvent(new Event('input'));
		document.getElementById('refTicking').checked = DEFAULTS.refTicking;
	});
	applyTicking(false);
	applyState();
	applyProgress();
	for (const id of ['refProgress', 'refSweepMs'])
		document.getElementById(id)?.dispatchEvent(new Event('input'));
}
