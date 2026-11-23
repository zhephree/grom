// drag-select-a11y.js — hidden instructions + the debounced live-region count.
// Instructions ride the list container's aria-describedby; the count is
// announced once per settle, never per row a drag crosses.

const ANNOUNCE_MS = 250;

let uid = 0;

export function createA11y(root, noun) {
	const id = ++uid;
	const help = document.createElement('span');
	help.className = 'ds-sr';
	help.id = `ds-help-${id}`;
	help.textContent =
		`Drag down the checkbox column to select a run of ${noun}s; ` +
		'one drag sets them all, and moving back undoes a row. ' +
		'Shift+click a checkbox extends from the last one you changed, ' +
		'Shift+Arrow keys do the same from a focused box, and Escape cancels a drag.';
	const status = document.createElement('span');
	status.className = 'ds-sr';
	status.setAttribute('role', 'status');
	root.append(help, status);

	const prevDescribed = root.getAttribute('aria-describedby');
	root.setAttribute(
		'aria-describedby',
		[prevDescribed, help.id].filter(Boolean).join(' '),
	);

	let timer = null;

	return {
		announce(count) {
			clearTimeout(timer);
			timer = setTimeout(() => {
				status.textContent = count
					? `${count} selected`
					: 'None selected';
			}, ANNOUNCE_MS);
		},
		destroy() {
			clearTimeout(timer);
			help.remove();
			status.remove();
			if (prevDescribed)
				root.setAttribute('aria-describedby', prevDescribed);
			else root.removeAttribute('aria-describedby');
		},
	};
}
