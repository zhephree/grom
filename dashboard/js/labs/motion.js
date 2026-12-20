// Row motion lab — animateRowIn / animateRowOut / flashFresh on queue-shaped rows.
import {
	esc,
	statusBadge,
	animateRowIn,
	animateRowOut,
	flashFresh,
} from '../utils.js';
import {
	head,
	group,
	rangeField,
	actions,
	hint,
	bindRange,
	bindClick,
	numberValue,
	prefersReducedMotion,
	logLine,
	emptyLog,
} from './kit.js';

const DEFAULTS = {
	motionEnterMs: 260,
	motionExitMs: 220,
	motionFreshMs: 1400,
};

const SAMPLES = [
	['PR row loses draft pill', 'dashboard/js/pr-list.js:720', 'in_review'],
	['Config save drops sibling key', 'lib/config.mjs:204', 'open'],
	[
		'Bulk close skips linked issue',
		'lib/tasks/handlers/close.mjs:55',
		'blocked',
	],
	[
		'Queue strip wraps on tablet',
		'dashboard/styles/views/queue.css:45',
		'open',
	],
	['Toast hides under task bar', 'dashboard/js/chrome.js:410', 'in_review'],
];

function rowHtml(i, title, file, status) {
	const prio = ['is-p1', 'is-p2', 'is-p3', 'is-none'][i % 4];
	return `<div class="bug-row ${prio}" data-motion-row="${i}">
		<div class="row-slide">
			<div class="row-bug lab-motion__row-title"><div class="t">${esc(title)}</div><div class="m">${esc(file)}</div></div>
			<div class="row-status">${statusBadge(status)}</div>
		</div>
	</div>`;
}

export function initMotionLab() {
	const controls = document.getElementById('motionControls');
	const preview = document.getElementById('motionPreview');
	if (!controls || !preview) return;

	controls.innerHTML =
		head(
			'Row motion lab',
			'Real <strong>animateRowIn</strong>, <strong>animateRowOut</strong> and <strong>flashFresh</strong> on queue-shaped rows. Add / remove rows to replay the enter and exit, or flash a patched row.',
		) +
		group(
			'Durations',
			rangeField({
				id: 'motionEnterMs',
				label: 'Enter (is-enter)',
				min: 80,
				max: 600,
				step: 10,
				value: DEFAULTS.motionEnterMs,
			}) +
				rangeField({
					id: 'motionExitMs',
					label: 'Exit (is-exit)',
					min: 80,
					max: 600,
					step: 10,
					value: DEFAULTS.motionExitMs,
				}) +
				rangeField({
					id: 'motionFreshMs',
					label: 'Fresh ring',
					min: 300,
					max: 3000,
					step: 100,
					value: DEFAULTS.motionFreshMs,
				}),
		) +
		group(
			'Play states',
			actions(
				'<button class="btn primary btn--slim" type="button" id="motionAdd">Add row (enter)</button>' +
					'<button class="btn btn--slim" type="button" id="motionRemove">Remove last (exit)</button>' +
					'<button class="btn btn--slim" type="button" id="motionFlash">Flash middle (fresh)</button>' +
					'<button class="btn btn--slim" type="button" id="motionReset">Reset rows</button>',
			),
		) +
		hint(
			'Enter slides from -6px + fades; exit folds max-height + fades and the node is removed; fresh flashes the outline ring. Reduced motion skips all three and removals happen immediately.',
		);

	preview.innerHTML = `
		<div class="tester-card tester-card--wide">
			<div class="tester-head"><h1>Row motion</h1></div>
			<div class="tester-sub lab-stage-sub">The list-card patch contract: arrivals get .is-enter, departures get .is-exit + data-exiting, in-place updates get .is-fresh.</div>
			<div class="lab-motion" id="motionLab">
				<div class="lab-motion__stage">
					<div class="list-wrap queue-wrap"><div class="list-card">
						<div class="table-head"><div class="col-bug">Queue · motion rows</div></div>
						<div id="motionRows"></div>
					</div></div>
				</div>
				<div class="lab-readout" id="motionReadout" role="status" aria-live="polite"></div>
				<div class="lab-log" id="motionLog"></div>
			</div>
		</div>`;

	const lab = document.getElementById('motionLab');
	const rowsHost = document.getElementById('motionRows');
	const readout = document.getElementById('motionReadout');
	const log = document.getElementById('motionLog');
	emptyLog(log, 'Add, remove or flash a row to preview the motion.');
	let seq = 0;

	function rowFor(i) {
		const [title, file, status] = SAMPLES[i % SAMPLES.length];
		return rowHtml(i, title, file, status);
	}

	function liveRows() {
		return [...rowsHost.querySelectorAll('.bug-row:not([data-exiting])')];
	}

	function paintReadout() {
		if (!readout) return;
		const reduced = prefersReducedMotion();
		readout.textContent =
			`${liveRows().length} rows · enter ${numberValue('motionEnterMs', DEFAULTS.motionEnterMs)}ms · exit ${numberValue('motionExitMs', DEFAULTS.motionExitMs)}ms · fresh ${numberValue('motionFreshMs', DEFAULTS.motionFreshMs)}ms` +
			(reduced ? ' · reduced motion active (animations skipped)' : '');
	}

	function applyVars() {
		lab.style.setProperty(
			'--lab-enter-ms',
			`${numberValue('motionEnterMs', DEFAULTS.motionEnterMs)}ms`,
		);
		lab.style.setProperty(
			'--lab-exit-ms',
			`${numberValue('motionExitMs', DEFAULTS.motionExitMs)}ms`,
		);
		lab.style.setProperty(
			'--lab-fresh-ms',
			`${numberValue('motionFreshMs', DEFAULTS.motionFreshMs)}ms`,
		);
		paintReadout();
	}

	function seedRows(n = 3) {
		rowsHost.replaceChildren();
		seq = 0;
		let html = '';
		for (let i = 0; i < n; i++) {
			html += rowFor(i);
			seq++;
		}
		rowsHost.innerHTML = html;
		paintReadout();
	}

	function addRow() {
		rowsHost.insertAdjacentHTML('beforeend', rowFor(seq));
		seq++;
		const row = rowsHost.querySelector('.bug-row:last-child');
		if (row) animateRowIn(row);
		logLine(
			log,
			`added row → animateRowIn (${numberValue('motionEnterMs', DEFAULTS.motionEnterMs)}ms)`,
		);
		paintReadout();
	}

	function removeLast() {
		const rows = liveRows();
		const row = rows[rows.length - 1];
		if (!row) {
			logLine(log, 'no row to remove', 'warn');
			return;
		}
		animateRowOut(row);
		logLine(
			log,
			`removing row → animateRowOut (${numberValue('motionExitMs', DEFAULTS.motionExitMs)}ms)`,
		);
	}

	function flashMiddle() {
		const rows = liveRows();
		if (!rows.length) {
			logLine(log, 'no row to flash', 'warn');
			return;
		}
		const row = rows[Math.floor(rows.length / 2)];
		flashFresh(row);
		logLine(
			log,
			`flashed middle row → flashFresh (${numberValue('motionFreshMs', DEFAULTS.motionFreshMs)}ms)`,
			'ok',
		);
	}

	for (const id of ['motionEnterMs', 'motionExitMs', 'motionFreshMs']) {
		bindRange(
			id,
			(v) => `${v}ms`,
			() => applyVars(),
		);
	}
	bindClick('motionAdd', addRow);
	bindClick('motionRemove', removeLast);
	bindClick('motionFlash', flashMiddle);
	bindClick('motionReset', () => {
		seq = 0;
		for (const [id, value] of Object.entries(DEFAULTS)) {
			const el = document.getElementById(id);
			if (el) el.value = String(value);
		}
		applyVars();
		for (const id of ['motionEnterMs', 'motionExitMs', 'motionFreshMs'])
			document.getElementById(id)?.dispatchEvent(new Event('input'));
		seedRows(3);
		logLine(log, 'reset rows');
	});
	new MutationObserver(paintReadout).observe(rowsHost, {
		childList: true,
	});
	seedRows(3);
	applyVars();
}
