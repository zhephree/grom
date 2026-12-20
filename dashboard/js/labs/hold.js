// Hold-to-confirm lab — real attachHoldConfirm button with timing + state previews.
import { attachHoldConfirm } from '../hold-confirm.js';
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
	logLine,
	emptyLog,
} from './kit.js';

const DEFAULTS = {
	holdVariant: 'primary',
	holdIdle: 'Merge now',
	holdWaiting: 'Keep holding…',
	holdConfirmed: 'Merged',
	holdMs: 1000,
	armMs: 120,
	holdState: 'live',
	stateMs: 160,
	releaseMs: 180,
	holdEase: 'cubic-bezier(0.23, 1, 0.32, 1)',
};

const EASE_OPTIONS = [
	['cubic-bezier(0.23, 1, 0.32, 1)', 'snap out (0.23, 1, 0.32, 1)'],
	['cubic-bezier(0.2, 0.8, 0.2, 1)', 'smooth (0.2, 0.8, 0.2, 1)'],
	['ease-out', 'ease-out'],
	['linear', 'linear'],
];

export function initHoldLab() {
	const controls = document.getElementById('holdControls');
	const preview = document.getElementById('holdPreview');
	if (!controls || !preview) return;

	controls.innerHTML =
		head(
			'Hold lab',
			'Press-and-hold confirmation button. Hold it for real, or force a state to inspect the fill / done layers. The same <strong>attachHoldConfirm</strong> used by the rails and quick actions.',
		) +
		group(
			'Button',
			selectField({
				id: 'holdVariant',
				label: 'Variant',
				options: [
					['primary', 'primary (Merge now)'],
					['default', 'default (secondary)'],
					['danger', 'danger (Close)'],
				],
				value: DEFAULTS.holdVariant,
			}) +
				textField({
					id: 'holdIdle',
					label: 'Idle label',
					value: DEFAULTS.holdIdle,
				}) +
				textField({
					id: 'holdWaiting',
					label: 'Holding label',
					value: DEFAULTS.holdWaiting,
				}) +
				textField({
					id: 'holdConfirmed',
					label: 'Confirmed label',
					value: DEFAULTS.holdConfirmed,
				}),
		) +
		group(
			'Timing',
			rangeField({
				id: 'holdMs',
				label: 'Hold to confirm',
				min: 300,
				max: 3000,
				step: 50,
				value: DEFAULTS.holdMs,
			}) +
				rangeField({
					id: 'armMs',
					label: 'Arm delay',
					min: 0,
					max: 240,
					step: 10,
					value: DEFAULTS.armMs,
				}) +
				hint(
					'Fill duration = hold − arm delay. Arm delay keeps a plain tap from flashing the holding state.',
				),
		) +
		group(
			'State & motion',
			selectField({
				id: 'holdState',
				label: 'Preview state',
				options: [
					['live', 'live (press / hold)'],
					['idle', 'forced idle'],
					['holding', 'forced holding'],
					['confirmed', 'forced confirmed'],
				],
				value: DEFAULTS.holdState,
			}) +
				rangeField({
					id: 'stateMs',
					label: 'State fade',
					min: 0,
					max: 600,
					step: 10,
					value: DEFAULTS.stateMs,
				}) +
				rangeField({
					id: 'releaseMs',
					label: 'Cancel retract',
					min: 0,
					max: 600,
					step: 20,
					value: DEFAULTS.releaseMs,
				}) +
				selectField({
					id: 'holdEase',
					label: 'Easing',
					options: EASE_OPTIONS,
					value: DEFAULTS.holdEase,
				}) +
				actions(
					'<button class="btn btn--slim" type="button" id="holdReset">Reset defaults</button>',
				),
		) +
		hint(
			'Forced states are pointer-inert previews. In <strong>live</strong>, a normal click is the dialog fallback (logged); holding confirms.',
		);

	preview.innerHTML = `
		<div class="tester-card">
			<div class="tester-head"><h1>Hold to confirm</h1></div>
			<div class="tester-sub lab-stage-sub">Same <span class="mono">.btn--hold</span> fill layer the quick actions use.</div>
			<div class="lab-hold">
				<div id="holdBtnHost"></div>
				<div class="lab-readout" id="holdStateOut"></div>
			</div>
		</div>
		<div class="tester-card">
			<div class="lab-readout lab-readout--muted lab-stage-sub" id="holdMeta"></div>
			<div class="lab-log" id="holdLog"></div>
		</div>`;

	const host = document.getElementById('holdBtnHost');
	const stateOut = document.getElementById('holdStateOut');
	const metaOut = document.getElementById('holdMeta');
	const log = document.getElementById('holdLog');
	emptyLog(log, 'Press and hold the button, or force a state above.');

	let detach = null;
	let observer = null;
	let button = null;
	let forcedState = 'live';

	function timing() {
		const holdMs = numberValue('holdMs', DEFAULTS.holdMs);
		const armMs = Math.min(
			numberValue('armMs', DEFAULTS.armMs),
			Math.max(0, holdMs - 1),
		);
		return { holdMs, armMs, fillMs: Math.max(0, holdMs - armMs) };
	}

	function paintStateReadout() {
		const st = button?.dataset.state || 'idle';
		const live = forcedState === 'live';
		if (stateOut)
			stateOut.textContent = `state: ${st}${live ? '' : ' · forced preview'}`;
	}

	function paintMeta() {
		const { holdMs, armMs, fillMs } = timing();
		const reduced = prefersReducedMotion();
		if (!metaOut) return;
		metaOut.textContent =
			`hold ${holdMs}ms · arm ${armMs}ms · fill ${fillMs}ms` +
			(reduced
				? ' · reduced motion active: transitions disabled'
				: ` · state ${numberValue('stateMs', 160)}ms · retract ${numberValue('releaseMs', 180)}ms`);
	}

	function applyMotion() {
		if (!button) return;
		if (prefersReducedMotion()) {
			button.style.removeProperty('--hold-state');
			button.style.removeProperty('--hold-release');
			button.style.removeProperty('--hold-ease');
		} else {
			button.style.setProperty(
				'--hold-state',
				`${numberValue('stateMs', DEFAULTS.stateMs)}ms`,
			);
			button.style.setProperty(
				'--hold-release',
				`${numberValue('releaseMs', DEFAULTS.releaseMs)}ms`,
			);
			button.style.setProperty(
				'--hold-ease',
				textValue('holdEase') || DEFAULTS.holdEase,
			);
		}
		paintMeta();
	}

	function applyForcedState() {
		if (!button) return;
		const st = forcedState;
		button.classList.toggle('lab-state-forced', st !== 'live');
		if (st === 'live') {
			button.dataset.state = 'idle';
			button.removeAttribute('aria-disabled');
		} else {
			button.removeAttribute('aria-disabled');
			button.dataset.state = 'idle';
			if (st === 'holding') {
				void button.offsetWidth;
				button.dataset.state = 'holding';
			} else if (st === 'confirmed') {
				button.dataset.state = 'confirmed';
				button.setAttribute('aria-disabled', 'true');
			}
		}
		paintStateReadout();
	}

	function build() {
		observer?.disconnect();
		observer = null;
		if (detach) {
			try {
				detach();
			} catch {}
			detach = null;
		}
		if (!host) return;
		const { holdMs, armMs } = timing();
		const variant = textValue('holdVariant') || DEFAULTS.holdVariant;
		button = document.createElement('button');
		button.type = 'button';
		button.className =
			'btn tester-big-btn lab-hold__button' +
			(variant === 'primary'
				? ' primary'
				: variant === 'danger'
					? ' danger'
					: '');
		button.textContent = textValue('holdIdle').trim() || DEFAULTS.holdIdle;
		button.addEventListener('click', () => {
			if (forcedState !== 'live') return;
			logLine(log, 'click → confirmation dialog (fallback)', '');
		});
		host.replaceChildren(button);
		const idleLabel = textValue('holdIdle').trim() || DEFAULTS.holdIdle;
		const waitingLabel =
			textValue('holdWaiting').trim() || DEFAULTS.holdWaiting;
		const confirmedLabel =
			textValue('holdConfirmed').trim() || DEFAULTS.holdConfirmed;
		detach = attachHoldConfirm(button, {
			idleLabel,
			waitingLabel,
			confirmedLabel,
			holdMs,
			armDelayMs: armMs,
			describe: 'Lab hold button',
			onConfirm: () => {
				logLine(
					log,
					`confirmed → ran in background (${holdMs}ms hold)`,
					'ok',
				);
			},
		});
		observer = new MutationObserver(paintStateReadout);
		observer.observe(button, {
			attributes: true,
			attributeFilter: ['data-state'],
		});
		applyMotion();
		applyForcedState();
	}

	bindRange(
		'holdMs',
		(v) => `${v}ms`,
		() => build(),
	);
	bindRange(
		'armMs',
		(v) => `${v}ms`,
		() => build(),
	);
	bindRange(
		'stateMs',
		(v) => `${v}ms`,
		() => applyMotion(),
	);
	bindRange(
		'releaseMs',
		(v) => `${v}ms`,
		() => applyMotion(),
	);
	bindSelect('holdEase', () => applyMotion());
	bindSelect('holdState', (v) => {
		forcedState = ['live', 'idle', 'holding', 'confirmed'].includes(v)
			? v
			: 'live';
		applyForcedState();
	});
	bindSelect('holdVariant', () => build());
	for (const id of ['holdIdle', 'holdWaiting', 'holdConfirmed']) {
		bindInput(id, 'input', () => build());
	}
	bindClick('holdReset', () => {
		for (const [id, value] of Object.entries(DEFAULTS)) {
			const el = document.getElementById(id);
			if (el) el.value = String(value);
		}
		forcedState = 'live';
		build();
		for (const id of ['holdMs', 'armMs', 'stateMs', 'releaseMs'])
			document.getElementById(id)?.dispatchEvent(new Event('input'));
	});
	build();
}
