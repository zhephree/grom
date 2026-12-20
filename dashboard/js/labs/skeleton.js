// Skeleton lab — skeletonFor() loading shells with shimmer speed + paused/quiet states.
import { skeletonFor } from '../skeleton.js';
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

const DEFAULTS = { skelMs: 2400 };

const VIEW_OPTIONS = [
	['queue', 'queue (default)'],
	['prs', 'PR list'],
	['pr', 'PR detail'],
	['bug', 'bug detail'],
	['repo', 'repo detail'],
	['config', 'config'],
	['diff', 'diff'],
	['inline', 'inline'],
];

export function initSkeletonLab() {
	const controls = document.getElementById('skelControls');
	const preview = document.getElementById('skelPreview');
	if (!controls || !preview) return;

	controls.innerHTML =
		head(
			'Skeleton lab',
			'Real <strong>skeletonFor(view)</strong> shells. Neutral washes sweep at the configured speed; switch views or pause to inspect a frame.',
		) +
		group(
			'Shell',
			selectField({
				id: 'skelView',
				label: 'View',
				options: VIEW_OPTIONS,
				value: 'queue',
			}) +
				rangeField({
					id: 'skelMs',
					label: 'Shimmer sweep',
					min: 400,
					max: 6000,
					step: 100,
					value: DEFAULTS.skelMs,
				}) +
				checkField({
					id: 'skelPaused',
					label: 'Pause shimmer',
					checked: false,
				}) +
				checkField({
					id: 'skelQuiet',
					label: 'Hide live loading text',
					checked: false,
				}) +
				actions(
					'<button class="btn btn--slim" type="button" id="skelReplay">Replay sweep</button>',
				),
		) +
		hint(
			'The sweep is a translateX gradient after each box; reduced motion stops it and forced-colors swaps it for a flat shell.',
		);

	preview.innerHTML = `
		<div class="tester-card tester-card--wide">
			<div class="tester-head"><h1>Loading skeletons</h1></div>
			<div class="tester-sub lab-stage-sub">Same shells the dashboard paints while a view loads. Every shell is aria-hidden with a live Loading… label.</div>
			<div class="lab-skel" id="skelLab">
				<div class="lab-skel__stage" id="skelStage"></div>
				<div class="lab-readout lab-readout--muted" id="skelReadout" role="status" aria-live="polite"></div>
			</div>
		</div>`;

	const lab = document.getElementById('skelLab');
	const stage = document.getElementById('skelStage');
	const readout = document.getElementById('skelReadout');

	function paintReadout() {
		const view = textValue('skelView') || 'queue';
		const paused = !!document.getElementById('skelPaused')?.checked;
		const quiet = !!document.getElementById('skelQuiet')?.checked;
		const reduced = prefersReducedMotion();
		if (readout)
			readout.textContent =
				`view ${view} · sweep ${numberValue('skelMs', DEFAULTS.skelMs)}ms · ${paused ? 'paused' : 'running'} · ${quiet ? 'live text hidden' : 'live text shown'}` +
				(reduced ? ' · reduced motion active (shimmer stopped)' : '');
	}

	function apply() {
		lab.style.setProperty(
			'--skel-sweep-duration',
			`${numberValue('skelMs', DEFAULTS.skelMs)}ms`,
		);
		lab.classList.toggle(
			'is-paused',
			!!document.getElementById('skelPaused')?.checked,
		);
		lab.classList.toggle(
			'is-quiet',
			!!document.getElementById('skelQuiet')?.checked,
		);
		paintReadout();
	}

	function render() {
		const view = textValue('skelView') || 'queue';
		stage.innerHTML = skeletonFor(view);
		apply();
	}

	bindSelect('skelView', () => render());
	bindRange(
		'skelMs',
		(v) => `${v}ms`,
		() => apply(),
	);
	bindCheck('skelPaused', () => apply());
	bindCheck('skelQuiet', () => apply());
	bindClick('skelReplay', () => {
		render();
	});
	render();
}
