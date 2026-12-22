// Notifications lab — real action-required stack (renderNotificationStack)
// with scripted add/remove states, FLIP on removal, and enter/FLIP timing knobs.
import { renderNotificationStack } from '../notifications.js';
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
	bindClick,
	numberValue,
	textValue,
	prefersReducedMotion,
	logLine,
	emptyLog,
} from './kit.js';

const DEFAULTS = {
	notifEnterMs: 220,
	notifFlipMs: 260,
	notifEase: 'cubic-bezier(0.23, 1, 0.32, 1)',
};

const EASE_OPTIONS = [
	['cubic-bezier(0.23, 1, 0.32, 1)', 'snap out (0.23, 1, 0.32, 1)'],
	['cubic-bezier(0.2, 0.8, 0.2, 1)', 'smooth (0.2, 0.8, 0.2, 1)'],
	['ease-out', 'ease-out'],
	['linear', 'linear'],
];

let seq = 0;
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();

function sampleCards() {
	seq = 0;
	return [
		{
			id: `lab-${++seq}`,
			category: 'model_unavailable',
			title: 'Autofix can’t run — model unavailable',
			message: 'opencode-go/old-model is no longer available.',
			nextStep: 'Pick another model in repo config.',
			model: 'opencode-go/old-model',
			source: 'autofix',
			repo: 'zhephree/504comedy',
			taskId: 'grom-123',
			actionLabel: 'Open settings',
			actionHref: '/config/automation',
			firstSeenAt: ago(18),
			lastSeenAt: ago(2),
		},
		{
			id: `lab-${++seq}`,
			category: 'provider_auth',
			title: 'GitHub rejected the configured token',
			message: 'gh: HTTP 401 Unauthorized (bad credentials).',
			nextStep: 'Re-run grom doctor after signing in with gh.',
			source: 'provider',
			repo: 'zhephree/504comedy',
			taskId: 'grom-124',
			firstSeenAt: ago(64),
			lastSeenAt: ago(64),
		},
		{
			id: `lab-${++seq}`,
			category: 'warning',
			title: 'Scan daemon stopped heartbeating',
			message: 'No tick recorded for 12 minutes.',
			nextStep: 'Restart grom serve to resume scheduled scans.',
			source: 'scan',
			repo: 'zhephree/grom',
			firstSeenAt: ago(14),
			lastSeenAt: ago(5),
		},
	];
}

function formCard() {
	const category = textValue('notifCategory') || 'model_unavailable';
	const source =
		category === 'model_unavailable'
			? 'autofix'
			: category === 'provider_auth'
				? 'provider'
				: 'scan';
	const title = textValue('notifTitle').trim() || 'Action needed';
	const message = textValue('notifMessage').trim();
	const nextStep = textValue('notifNext').trim();
	const model = textValue('notifModel').trim();
	const repo = textValue('notifRepo').trim();
	const taskId = textValue('notifTask').trim();
	return {
		id: `lab-${++seq}`,
		category,
		title,
		message,
		nextStep,
		model,
		source,
		repo,
		taskId,
		actionLabel: 'Open settings',
		actionHref: '/config/automation',
		firstSeenAt: new Date().toISOString(),
		lastSeenAt: new Date().toISOString(),
	};
}

export function initNotificationsLab() {
	const controls = document.getElementById('notifControls');
	const preview = document.getElementById('notifPreview');
	if (!controls || !preview) return;

	controls.innerHTML =
		head(
			'Notifications lab',
			'Real <strong>renderNotificationStack</strong> cards. Add a card to replay the enter animation; remove or Resolve / Dismiss one to watch survivors slide through FLIP.',
		) +
		group(
			'New card',
			selectField({
				id: 'notifCategory',
				label: 'Category (icon + source)',
				options: [
					['model_unavailable', 'model unavailable'],
					['provider_auth', 'provider auth'],
					['warning', 'warning / other'],
				],
				value: 'model_unavailable',
			}) +
				textField({
					id: 'notifTitle',
					label: 'Title',
					value: 'Autofix can’t run — model unavailable',
				}) +
				textField({
					id: 'notifMessage',
					label: 'Message',
					value: 'opencode-go/old-model is no longer available.',
				}) +
				textField({
					id: 'notifNext',
					label: 'Next step',
					value: 'Pick another model in repo config.',
				}) +
				textField({
					id: 'notifModel',
					label: 'Model (optional)',
					value: 'opencode-go/old-model',
				}) +
				textField({
					id: 'notifRepo',
					label: 'Repo (optional)',
					value: 'zhephree/504comedy',
				}) +
				textField({
					id: 'notifTask',
					label: 'Task id (optional)',
					value: 'grom-123',
				}) +
				actions(
					'<button class="btn primary btn--slim" type="button" id="notifAdd">Add card (enter)</button>' +
						'<button class="btn btn--slim" type="button" id="notifReplay">Replay enter</button>' +
						'<button class="btn btn--slim" type="button" id="notifRemoveFirst">Remove first</button>' +
						'<button class="btn btn--slim" type="button" id="notifRemoveLast">Remove last</button>' +
						'<button class="btn btn--slim" type="button" id="notifClear">Clear</button>' +
						'<button class="btn btn--slim" type="button" id="notifReset">Reset samples</button>',
				),
		) +
		group(
			'Animation',
			rangeField({
				id: 'notifEnterMs',
				label: 'Enter animation',
				min: 80,
				max: 800,
				step: 10,
				value: DEFAULTS.notifEnterMs,
			}) +
				rangeField({
					id: 'notifFlipMs',
					label: 'FLIP slide',
					min: 0,
					max: 600,
					step: 10,
					value: DEFAULTS.notifFlipMs,
				}) +
				selectField({
					id: 'notifEase',
					label: 'Easing',
					options: EASE_OPTIONS,
					value: DEFAULTS.notifEase,
				}),
		) +
		hint(
			'Links are intercepted so the sandbox never navigates. Reduced motion disables both animations.',
		);

	preview.innerHTML = `
		<div class="tester-card tester-card--wide">
			<div class="tester-head"><h1>Action-required notifications</h1></div>
			<div class="tester-sub lab-stage-sub">Same card language as the fixed stack, rendered inline. Resolve / Dismiss remove through the lab handler.</div>
			<div class="lab-notif">
				<div class="lab-notif__stage">
					<div class="notif-stack" id="notifLabStack" role="region" aria-label="Action needed" aria-live="polite"></div>
				</div>
				<div class="lab-readout" id="notifReadout" role="status" aria-live="polite"></div>
				<div class="lab-log" id="notifLog"></div>
			</div>
		</div>`;

	const stack = document.getElementById('notifLabStack');
	const readout = document.getElementById('notifReadout');
	const log = document.getElementById('notifLog');
	let items = sampleCards();
	emptyLog(log, 'Add or remove cards to preview enter and FLIP.');

	stack.addEventListener('click', (e) => {
		const link = e.target.closest('a[href]');
		if (!link) return;
		e.preventDefault();
		logLine(log, `link → ${link.getAttribute('href')} (preview only)`, '');
	});

	function paintReadout() {
		if (!readout) return;
		const reduced = prefersReducedMotion();
		readout.textContent =
			`${items.length} card${items.length === 1 ? '' : 's'} · enter ${numberValue('notifEnterMs', DEFAULTS.notifEnterMs)}ms · FLIP ${numberValue('notifFlipMs', DEFAULTS.notifFlipMs)}ms · ease ${textValue('notifEase') || DEFAULTS.notifEase}` +
			(reduced ? ' · reduced motion active' : '');
	}

	function render() {
		const ease = textValue('notifEase') || DEFAULTS.notifEase;
		stack.style.setProperty(
			'--notif-enter-duration',
			`${numberValue('notifEnterMs', DEFAULTS.notifEnterMs)}ms`,
		);
		stack.style.setProperty('--notif-enter-ease', ease);
		renderNotificationStack(stack, items, {
			flipMs: numberValue('notifFlipMs', DEFAULTS.notifFlipMs),
			flipEase: ease,
			onAction: (id, action) => {
				items = items.filter((item) => item.id !== id);
				logLine(
					log,
					`${action} → removed ${id}`,
					action === 'resolve' ? 'ok' : '',
				);
				render();
				paintReadout();
			},
		});
		paintReadout();
	}

	bindClick('notifAdd', () => {
		const card = formCard();
		items.unshift(card);
		render();
		logLine(log, `added ${card.id} → enters at top, survivors FLIP`);
	});
	bindClick('notifReplay', () => {
		stack.replaceChildren();
		render();
		logLine(log, 'replayed enter on all cards');
	});
	bindClick('notifRemoveFirst', () => {
		if (!items.length) return;
		const [gone] = items;
		items = items.slice(1);
		render();
		logLine(log, `removed first ${gone.id} → survivors FLIP`);
	});
	bindClick('notifRemoveLast', () => {
		if (!items.length) return;
		const gone = items[items.length - 1];
		items = items.slice(0, -1);
		render();
		logLine(log, `removed last ${gone.id}`);
	});
	bindClick('notifClear', () => {
		items = [];
		render();
		logLine(log, 'cleared stack', 'warn');
	});
	bindClick('notifReset', () => {
		items = sampleCards();
		stack.replaceChildren();
		render();
		logLine(log, 'reset to 3 sample cards');
	});
	bindRange(
		'notifEnterMs',
		(v) => `${v}ms`,
		() => {
			paintReadout();
		},
	);
	bindRange(
		'notifFlipMs',
		(v) => `${v}ms`,
		() => {
			paintReadout();
		},
	);
	bindSelect('notifEase', () => paintReadout());
	render();
}
