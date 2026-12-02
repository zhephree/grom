// dropdown.js — one menu controller for small trigger+menu dropdowns.
// topbar + New and the thumb-bar copy share it instead of each hand-rolling
// open/close/Esc/arrows/focusout and drifting apart (thumb once shipped
// without focusout, flip, or title-sync). callers bind their own item
// activation; the controller owns only the open state + keyboard shell.
export function initDropdownMenu({ btn, menu, wrap, onOpen }) {
	if (!btn || !menu || !wrap) return null;

	function close(returnFocus) {
		menu.classList.add('is-hidden');
		menu.classList.remove('is-open');
		btn.setAttribute('aria-expanded', 'false');
		// the trigger can be display:none when its bar is hidden (thumb bar
		// on desktop widths, topbar cluster on phone widths) — focusing a
		// hidden button silently drops focus to body, so only refocus a
		// visible trigger and otherwise leave focus where it is
		if (returnFocus && btn.offsetParent !== null) btn.focus();
	}
	function open(moveFocus) {
		menu.classList.remove('is-hidden');
		menu.classList.add('is-open');
		btn.setAttribute('aria-expanded', 'true');
		// after unhiding: onOpen may measure layout (e.g. flip checks)
		if (typeof onOpen === 'function') onOpen();
		// keyboard open only — a mouse open leaves focus on the trigger
		// so no focus ring appears for pointer users
		if (moveFocus) menu.querySelector('[role="menuitem"]')?.focus();
	}
	function isOpen() {
		return !menu.classList.contains('is-hidden');
	}

	btn.addEventListener('click', (e) => {
		e.stopPropagation();
		// busy guard — a creation fetch is already in flight, the menu
		// stays shut instead of stacking a second submit
		if (btn.classList.contains('is-busy')) return;
		if (isOpen()) close();
		else open(e.detail === 0);
	});

	document.addEventListener('click', (e) => {
		if (!wrap.contains(e.target)) close();
	});

	document.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && isOpen()) {
			e.preventDefault();
			close(true);
		}
	});

	// Tab walking out leaves the menu orphan-open with aria-expanded=true;
	// close it the moment focus escapes the wrap (Esc path above returns focus)
	wrap.addEventListener('focusout', (e) => {
		if (!wrap.contains(e.relatedTarget)) close();
	});

	menu.addEventListener('keydown', (e) => {
		const items = [...menu.querySelectorAll('[role="menuitem"]')];
		const idx = items.indexOf(document.activeElement);
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			(items[idx + 1] || items[0])?.focus();
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			(items[idx - 1] || items[items.length - 1])?.focus();
		} else if (e.key === 'Home') {
			e.preventDefault();
			items[0]?.focus();
		} else if (e.key === 'End') {
			e.preventDefault();
			items[items.length - 1]?.focus();
		}
	});

	return { open, close, isOpen };
}
