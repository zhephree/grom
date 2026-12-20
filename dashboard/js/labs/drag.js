// Drag-select lab — real attachDragSelect over queue-shaped sample rows with
// band-follow and edge-motion knobs.
import { attachDragSelect } from '../drag-select.js';
import { esc, statusBadge } from '../utils.js';
import {
	head,
	group,
	rangeField,
	selectField,
	actions,
	hint,
	bindRange,
	bindSelect,
	bindClick,
	numberValue,
	textValue,
	prefersReducedMotion,
} from './kit.js';

const DEFAULTS = {
	dsRows: 8,
	dsFollowMs: 90,
	dsBandWidth: 28,
	dsEdgeMs: 150,
	dsEdgeEase: 'cubic-bezier(0.23, 1, 0.32, 1)',
};

const EASE_OPTIONS = [
	['cubic-bezier(0.23, 1, 0.32, 1)', 'snap out (0.23, 1, 0.32, 1)'],
	['cubic-bezier(0.2, 0.8, 0.2, 1)', 'smooth (0.2, 0.8, 0.2, 1)'],
	['ease-out', 'ease-out'],
	['linear', 'linear'],
];

const SAMPLES = [
	['Queue flickers on close', 'dashboard/js/queue.js:1408', 'open'],
	['PR row loses draft pill', 'dashboard/js/pr-list.js:720', 'in_review'],
	['Repo card shows stale sha', 'lib/deploy.mjs:118', 'blocked'],
	['Config save drops sibling key', 'lib/config.mjs:204', 'open'],
	['Diff wrap toggle clips hunk', 'dashboard/js/diff.js:64', 'in_review'],
	['Job list stays starting', 'lib/tasks/run.mjs:91', 'blocked'],
	['Scan daemon heartbeat missed', 'lib/scan/daemon.mjs:42', 'open'],
	[
		'Notification card repeats',
		'lib/notifications/store.mjs:77',
		'in_review',
	],
	[
		'Bulk close skips linked issue',
		'lib/tasks/handlers/close.mjs:55',
		'open',
	],
	[
		'Tag form keeps old suggestion',
		'dashboard/js/tag-release.js:188',
		'blocked',
	],
	['Worktree cleanup leaves dir', 'lib/clean.mjs:64', 'open'],
	['Rattle interval stuck at 80', 'dashboard/js/rattle.js:47', 'in_review'],
	['Hold fill starts late', 'dashboard/js/hold-confirm.js:207', 'open'],
	['Toast hides under task bar', 'dashboard/js/chrome.js:410', 'blocked'],
];

function rowHtml(i, checked) {
	const [title, file, status] = SAMPLES[i % SAMPLES.length];
	const prio = ['is-p1', 'is-p2', 'is-p3', 'is-none'][i % 4];
	const key = `row-${i + 1}`;
	return `<div class="bug-row ${prio}" data-ds-row="${key}" tabindex="0" role="group" aria-label="${esc(title)}">
		<div class="row-slide">
			<label class="bulk-check-hit"><input type="checkbox" class="bulk-check bulk-check--plain"${checked ? ' checked' : ''} aria-label="Select ${esc(title)}"></label>
			<div class="row-bug lab-drag__row-title"><div class="t">${esc(title)}</div><div class="m">${esc(file)}</div></div>
			<div class="row-status">${statusBadge(status)}</div>
		</div>
	</div>`;
}

export function initDragLab() {
	const controls = document.getElementById('dragControls');
	const preview = document.getElementById('dragPreview');
	if (!controls || !preview) return;

	controls.innerHTML =
		head(
			'Drag-select lab',
			'Real <strong>attachDragSelect</strong> over queue-shaped rows. Drag down the checkbox column to set a range; one direction per drag, drag back to undo, Escape cancels.',
		) +
		group(
			'List',
			rangeField({
				id: 'dsRows',
				label: 'Rows',
				min: 4,
				max: 14,
				step: 1,
				value: DEFAULTS.dsRows,
			}) +
				actions(
					'<button class="btn btn--slim" type="button" id="dsPickRange">Select 2–4</button>' +
						'<button class="btn btn--slim" type="button" id="dsPickAll">Select all</button>' +
						'<button class="btn btn--slim" type="button" id="dsPickClear">Clear</button>',
				) +
				hint('The header checkbox mirrors all / partial / none.'),
		) +
		group(
			'Band motion',
			rangeField({
				id: 'dsFollowMs',
				label: 'Follow trailing',
				min: 0,
				max: 300,
				step: 10,
				value: DEFAULTS.dsFollowMs,
			}) +
				rangeField({
					id: 'dsBandWidth',
					label: 'Band width',
					min: 16,
					max: 44,
					step: 1,
					value: DEFAULTS.dsBandWidth,
				}),
		) +
		group(
			'Edge rounding',
			rangeField({
				id: 'dsEdgeMs',
				label: 'Corner ease',
				min: 0,
				max: 500,
				step: 10,
				value: DEFAULTS.dsEdgeMs,
			}) +
				selectField({
					id: 'dsEdgeEase',
					label: 'Easing',
					options: EASE_OPTIONS,
					value: DEFAULTS.dsEdgeEase,
				}) +
				actions(
					'<button class="btn btn--slim" type="button" id="dsReset">Reset defaults</button>',
				),
		) +
		hint(
			'Band follow is a JS lerp (0 snaps). Edge easing runs on border-radius and stripe pill insets; reduced motion snaps both.',
		);

	preview.innerHTML = `
		<div class="tester-card tester-card--wide">
			<div class="tester-head"><h1>Drag-select</h1></div>
			<div class="tester-sub lab-stage-sub">Same list-card enhancer the queue and PR list mount. Try dragging from row 1 to row 6, then back up.</div>
			<div class="lab-drag">
				<div class="lab-drag__stage" id="dsStage"></div>
				<div class="lab-readout" id="dsReadout" role="status" aria-live="polite"></div>
			</div>
		</div>`;

	const stage = document.getElementById('dsStage');
	const readout = document.getElementById('dsReadout');
	let enhancer = null;
	let anchorKey = null;
	let firstBuild = true;
	let initialSelection = new Set(['row-2', 'row-3', 'row-4']);

	function edgeText() {
		if (prefersReducedMotion())
			return 'reduced motion active — band snaps, edges jump';
		return `band follow ${numberValue('dsFollowMs', DEFAULTS.dsFollowMs)}ms · width ${numberValue('dsBandWidth', DEFAULTS.dsBandWidth)}px · edges ${numberValue('dsEdgeMs', DEFAULTS.dsEdgeMs)}ms ${textValue('dsEdgeEase') || DEFAULTS.dsEdgeEase}`;
	}

	function paintReadout(selected, total) {
		if (!readout) return;
		if (selected == null) {
			const rows = stage.querySelectorAll('.bug-row');
			selected = 0;
			for (const row of rows)
				if (row.querySelector('.bulk-check')?.checked) selected++;
			total = rows.length;
		}
		readout.textContent = `${selected} / ${total} selected · anchor ${anchorKey || 'none'} · ${edgeText()}`;
	}

	function checkedKeys() {
		const set = new Set();
		for (const row of stage.querySelectorAll('.bug-row'))
			if (row.querySelector('.bulk-check')?.checked)
				set.add(row.dataset.dsRow);
		return set;
	}

	function applyEdgeVars() {
		const card = stage.querySelector('.list-card');
		if (!card) return;
		card.style.setProperty(
			'--ds-edge-duration',
			`${numberValue('dsEdgeMs', DEFAULTS.dsEdgeMs)}ms`,
		);
		card.style.setProperty(
			'--ds-edge-ease',
			textValue('dsEdgeEase') || DEFAULTS.dsEdgeEase,
		);
	}

	function rebuild() {
		const count = Math.max(
			4,
			Math.min(14, Math.round(numberValue('dsRows', DEFAULTS.dsRows))),
		);
		const keep = firstBuild ? initialSelection : checkedKeys();
		firstBuild = false;
		enhancer?.destroy();
		enhancer = null;
		anchorKey = null;
		let rows = '';
		for (let i = 0; i < count; i++)
			rows += rowHtml(i, keep.has(`row-${i + 1}`));
		stage.innerHTML = `<div class="list-wrap queue-wrap"><div class="list-card" id="dsCard">
			<div class="table-head" id="dsHead">
				<label class="bulk-check-hit"><input type="checkbox" class="bulk-check" id="dsAll" aria-label="Select all rows"></label>
				<div class="col-bug">Sample queue rows</div>
			</div>
			<div id="dsRowList">${rows}</div>
		</div></div>`;
		const card = document.getElementById('dsCard');
		const rowsHost = document.getElementById('dsRowList');
		const allBox = document.getElementById('dsAll');
		const head = document.getElementById('dsHead');
		applyEdgeVars();
		enhancer = attachDragSelect(card, {
			rows: () => [...rowsHost.querySelectorAll('.bug-row')],
			boxOf: (row) => row.querySelector('.bulk-check'),
			cellOf: (row) => row.querySelector('.bulk-check-hit'),
			headerBox: allBox,
			aboveEl: head,
			keyOf: (row) => row.dataset.dsRow,
			getAnchor: () => anchorKey,
			setAnchor: (key) => {
				anchorKey = key;
			},
			onSync: (selected, total) => paintReadout(selected, total),
			onSettle: () => paintReadout(),
			noun: 'row',
			bandFollowMs: numberValue('dsFollowMs', DEFAULTS.dsFollowMs),
			bandWidth: numberValue('dsBandWidth', DEFAULTS.dsBandWidth),
		});
		paintReadout();
	}

	function pick(lo, hi) {
		if (!enhancer) return;
		const rows = [...stage.querySelectorAll('.bug-row')];
		rows.forEach((row, i) => {
			const box = row.querySelector('.bulk-check');
			if (box) box.checked = i >= lo && i <= hi;
		});
		anchorKey =
			Number.isFinite(lo) && rows.length
				? rows[Math.min(hi, rows.length - 1)]?.dataset.dsRow || null
				: null;
		enhancer.sync();
		paintReadout();
	}

	bindRange(
		'dsRows',
		(v) => String(v),
		() => rebuild(),
	);
	bindRange(
		'dsFollowMs',
		(v) => `${v}ms`,
		() => rebuild(),
	);
	bindRange(
		'dsBandWidth',
		(v) => `${v}px`,
		() => rebuild(),
	);
	bindRange(
		'dsEdgeMs',
		(v) => `${v}ms`,
		() => {
			applyEdgeVars();
			paintReadout();
		},
	);
	bindSelect('dsEdgeEase', () => {
		applyEdgeVars();
		paintReadout();
	});
	bindClick('dsPickRange', () => pick(1, 3));
	bindClick('dsPickAll', () => pick(0, Infinity));
	bindClick('dsPickClear', () => pick(Infinity, Infinity));
	bindClick('dsReset', () => {
		for (const [id, value] of Object.entries(DEFAULTS)) {
			const el = document.getElementById(id);
			if (el) el.value = String(value);
		}
		firstBuild = true;
		initialSelection = new Set(['row-2', 'row-3', 'row-4']);
		anchorKey = null;
		rebuild();
		for (const id of ['dsRows', 'dsFollowMs', 'dsBandWidth', 'dsEdgeMs'])
			document.getElementById(id)?.dispatchEvent(new Event('input'));
	});
	rebuild();
	for (const id of ['dsRows', 'dsFollowMs', 'dsBandWidth', 'dsEdgeMs'])
		document.getElementById(id)?.dispatchEvent(new Event('input'));
}
