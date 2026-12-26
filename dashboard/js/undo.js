// undo.js — GROM-GR-137: one grace window for reversible dashboard actions.
// The undo toast action lives for UNDO_MS (same 12s as task dismissal); any
// deferred server work (filesystem deletes) runs only after the window closes.
import { showToast } from './toast.js';

export const UNDO_MS = 12000;

// Show a toast with an Undo action.
// - onUndo runs once if the user clicks Undo (the toast hides first).
// - onExpire runs once if the window closes without Undo; the toast is
//   dismissed first so a hover-paused toast can't outlive its action.
// `errorPrefix` labels errors thrown by either callback.
export function showUndoToast({
	message,
	ms = UNDO_MS,
	onUndo,
	onExpire,
	errorPrefix = 'Undo failed',
	opts = null,
} = {}) {
	if (!message) return null;
	let settled = false;
	let timer = null;
	const handle = showToast(
		message,
		ms,
		[
			{
				label: 'Undo',
				onClick: () => {
					if (settled) return;
					settled = true;
					if (timer) {
						clearTimeout(timer);
						timer = null;
					}
					if (typeof onUndo !== 'function') return;
					void Promise.resolve()
						.then(() => onUndo())
						.catch((e) => {
							showToast(
								`${errorPrefix}: ${e?.message || String(e)}`,
								5000,
							);
						});
				},
			},
		],
		opts,
	);
	if (typeof onExpire === 'function') {
		timer = setTimeout(() => {
			timer = null;
			if (settled) return;
			settled = true;
			try {
				handle?.dismiss?.();
			} catch {}
			void Promise.resolve()
				.then(() => onExpire())
				.catch((e) => {
					showToast(
						`${errorPrefix}: ${e?.message || String(e)}`,
						5000,
					);
				});
		}, ms);
	}
	return {
		cancel: () => {
			if (settled) return;
			settled = true;
			if (timer) {
				clearTimeout(timer);
				timer = null;
			}
		},
	};
}
