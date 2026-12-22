// bottom-dock.js — lift math for task bar / toast vs sticky save & autofix (GROM-2)
let _raf = null;
let _io = null;
let _ro = null;
let _saveIntersect = false;
let _bugIntersect = false;
let _observed = new Set();
// last written lift values — updateDock runs every scroll frame, so skip
// redundant writes (see updateDock).
let _lastDock = { task: -1, toast: -1, pad: -1, notif: -1, focus: -1 };

function _els() {
	return {
		bar: document.getElementById('taskBar'),
		save: document.getElementById('config-global-save'),
		bug: document.querySelector('.bug-detail__autofix-bar'),
		stack: document.getElementById('notifStack'),
	};
}

function _isIntersecting(el) {
	if (!el) return false;
	const r = el.getBoundingClientRect();
	const inset = parseFloat(getComputedStyle(el).bottom) || 0;
	return (
		r.bottom > window.innerHeight - 2 - inset && r.top < window.innerHeight
	);
}

export function updateDock() {
	const { bar, save, bug, stack } = _els();
	const barH =
		bar && bar.classList.contains('is-visible') ? bar.offsetHeight : 0;
	const saveH = save ? save.offsetHeight : 0;
	const bugH = bug ? bug.offsetHeight : 0;
	const narrow = window.innerWidth <= 640;
	let taskLift = 0;
	let saveLift = 0;
	if (save && saveH) {
		const r = save.getBoundingClientRect();
		if (r.height > 0 && r.bottom > 0 && r.top < window.innerHeight) {
			// lift the task bar clear of the save bar's current top edge so
			// the two dock surfaces never overlap at any scroll position
			const baseBottom = narrow ? 80 : 16;
			saveLift = Math.max(
				0,
				Math.ceil(window.innerHeight - r.top + 12 - baseBottom),
			);
			taskLift = Math.max(taskLift, saveLift);
		}
	}
	// narrow screens leave the autofix bar static (bug.css 640px gate) so it
	// scrolls away on its own — lifting the fixed task bar by its full
	// height parks the pill mid-viewport over tappable content (GROM-g-87).
	if (bug && bugH && !narrow) {
		const inter = _io ? _bugIntersect : _isIntersecting(bug);
		if (inter) taskLift = Math.max(taskLift, bugH + 16);
	}
	// toasts + the persistent notification stack sit above the task bar and
	// must also clear the sticky config save bar (toasts announce save steps
	// right over its Save button otherwise).
	let notifLift = barH ? barH + 12 : 0;
	if (saveLift > 0)
		notifLift = Math.max(notifLift, saveLift + (barH ? barH + 12 : 12));
	let toastLift = notifLift;
	if (stack && stack.classList.contains('is-visible')) {
		try {
			const sh = stack.offsetHeight;
			if (sh > 0) toastLift = notifLift + sh + 12;
		} catch {}
	}
	const bottomPad = taskLift ? taskLift + 32 : 32;
	const focusPad = Math.max(
		narrow ? 80 : 0,
		barH ? (narrow ? 80 : 16) + taskLift + barH + 16 : 0,
	);
	// same values every scroll frame — skip the writes so no style
	// invalidation (and no padding transition) runs while scrolling.
	if (
		taskLift === _lastDock.task &&
		toastLift === _lastDock.toast &&
		bottomPad === _lastDock.pad &&
		notifLift === _lastDock.notif &&
		focusPad === _lastDock.focus
	)
		return;
	_lastDock = {
		task: taskLift,
		toast: toastLift,
		pad: bottomPad,
		notif: notifLift,
		focus: focusPad,
	};
	try {
		document.documentElement.style.setProperty(
			'--task-lift',
			taskLift + 'px',
		);
		document.documentElement.style.setProperty(
			'--toast-lift',
			toastLift + 'px',
		);
		document.documentElement.style.setProperty(
			'--bottom-pad',
			bottomPad + 'px',
		);
		document.documentElement.style.setProperty(
			'--notif-lift',
			notifLift + 'px',
		);
		document.documentElement.style.setProperty(
			'--focus-pad',
			focusPad + 'px',
		);
	} catch {}
}

export function scheduleDockUpdate() {
	if (_raf != null) return;
	_raf = requestAnimationFrame(() => {
		_raf = null;
		updateDock();
		_reobserve();
	});
}

function _reobserve() {
	if (!_io && !_ro) return;
	const { save, bug, bar, stack } = _els();
	for (const el of [save, bug, bar, stack]) {
		if (!el) continue;
		if (_observed.has(el)) continue;
		try {
			if (_io && (el === save || el === bug)) _io.observe(el);
		} catch {}
		try {
			if (_ro) _ro.observe(el);
		} catch {}
		_observed.add(el);
	}
}

export function setupDockObservers() {
	if (typeof IntersectionObserver !== 'undefined') {
		try {
			_io = new IntersectionObserver(
				(entries) => {
					for (const e of entries) {
						if (e.target.id === 'config-global-save')
							_saveIntersect = e.isIntersecting;
						else _bugIntersect = e.isIntersecting;
					}
					scheduleDockUpdate();
				},
				{ root: null, threshold: 0 },
			);
		} catch {
			_io = null;
		}
	}
	if (typeof ResizeObserver !== 'undefined') {
		try {
			_ro = new ResizeObserver(() => scheduleDockUpdate());
		} catch {
			_ro = null;
		}
	}
	try {
		window.addEventListener('scroll', scheduleDockUpdate, {
			passive: true,
		});
		window.addEventListener('resize', scheduleDockUpdate);
	} catch {}
	_reobserve();
	scheduleDockUpdate();
}

export function teardownDockForViewSwitch() {
	if (_raf != null) {
		try {
			cancelAnimationFrame(_raf);
		} catch {}
		_raf = null;
	}
}
