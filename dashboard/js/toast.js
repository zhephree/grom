// toast.js — transient feedback toast (showToast) shared by chrome + components.
// Kept free of app/chrome imports so dev pages can mount the real component
// without booting the SPA.
import { icon } from './icons.js';
import { fragFromHtml } from './template.js';

const TOAST_TOPICS = [
	[/\bautofix\b|\bauto-fix\b/i, 'autofix', 'AUTOFIX'],
	[
		/\bpull request\b|\bPRs?\b|\bmerg(?:e|ed|es|ing)\b/i,
		'pull-request',
		'PULL REQUEST',
	],
	[/\bdeploy(?:ed|ing|s)?\b/i, 'deploy', 'DEPLOY'],
	[/\bscan(?:ned|ning|s)?\b|\bfindings?\b/i, 'scan', 'SCAN'],
	[
		/\b(?:issue|bug|gh-\d+|gl-\d+|grom-\d+)\b|\bfiled\b|\baccepted\b/i,
		'bug',
		'ISSUE',
	],
	[/\b(?:push|branch|tag|tagged|commit|git)\b/i, 'git-branch', 'GIT'],
];

function splitToastCopy(msg) {
	const text = String(msg ?? '').trim();
	if (!text) return { title: 'Notice', message: '' };
	const dash = text.match(/^(.*?)\s+—\s+(.+)$/);
	const colon = text.match(/^([^:\n]{1,80}):\s+(.+)$/);
	let picked = null;
	if (dash && colon) {
		picked =
			dash[1].trim().length <= colon[1].trim().length
				? { title: dash[1].trim(), message: dash[2].trim() }
				: { title: colon[1].trim(), message: colon[2].trim() };
	} else if (dash)
		picked = { title: dash[1].trim(), message: dash[2].trim() };
	else if (colon)
		picked = { title: colon[1].trim(), message: colon[2].trim() };
	if (picked && picked.title && picked.message) return picked;
	return { title: text, message: '' };
}

function toastTone(text) {
	const s = String(text || '');
	if (
		/\b(?:fail(?:ed|s|ing|ure)?|error|cannot|can't|couldn't|unavailable|not found|invalid|rejected|denied|blocked|conflict|unable to|could not)\b|^error\b/i.test(
			s,
		)
	)
		return 'error';
	if (
		/^(?:no|nothing)\b|must differ|enter a title|still loading|already running|select a repo|pick distinct|use cancel|not available|no longer/i.test(
			s,
		)
	)
		return 'warn';
	if (
		/\b(?:copied|refreshed|merged|closed|deleted|reopened|restored|pushed|created|finished|done|saved|added|renamed|removed|reverted|restarted|paused|resumed|accepted|filed|posted|updated|opened|generated|tagged|deployed|stopped|killed|queued)\b|✓/i.test(
			s,
		)
	)
		return 'success';
	return 'info';
}

function toastIdentity(text, tone) {
	for (const [re, name, source] of TOAST_TOPICS) {
		if (re.test(text)) return { icon: name, source };
	}
	const fallback = {
		success: 'check',
		error: 'circle-x',
		warn: 'warning',
		info: 'bell',
	};
	return { icon: fallback[tone] || 'bell', source: 'NOTICE' };
}

function toastNode(tag, className, text) {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text != null) node.textContent = String(text);
	return node;
}

export function showToast(msg, ms = 4500, actions = null, opts = null) {
	const el = document.getElementById('toast');
	if (!el) return;
	const copy = splitToastCopy(msg);
	const raw = opts && typeof opts === 'object' ? opts : {};
	const title = raw.title != null ? String(raw.title) : copy.title;
	const message = raw.message != null ? String(raw.message) : copy.message;
	const fullText = [title, message].filter(Boolean).join(' ');
	const tone = raw.tone || toastTone(fullText);
	const identity = toastIdentity(fullText, tone);
	const source = raw.source || identity.source;
	const iconName = raw.icon || identity.icon;
	el.textContent = '';
	el.dataset.tone = tone;

	const header = toastNode('div', 'toast__header');
	const tile = toastNode('div', 'toast__icon');
	tile.setAttribute('aria-hidden', 'true');
	tile.appendChild(fragFromHtml(icon(iconName, { size: 16 })));
	header.appendChild(tile);
	const meta = toastNode('div', 'toast__meta');
	meta.appendChild(toastNode('div', 'toast__source', `GROM · ${source}`));
	meta.appendChild(toastNode('div', 'toast__time', 'Just now'));
	header.appendChild(meta);
	const dot = toastNode('span', `toast__dot toast__dot--${tone}`);
	dot.setAttribute('aria-hidden', 'true');
	header.appendChild(dot);
	el.appendChild(header);

	const body = toastNode('div', 'toast__body');
	body.appendChild(toastNode('div', 'toast__title', title));
	if (message) body.appendChild(toastNode('div', 'toast__message', message));
	el.appendChild(body);

	const hasActions = Array.isArray(actions) && actions.length > 0;
	// action toasts hold longer and wait while the user reads them: a
	// 6s timer on a two-door failure toast punishes slow readers and
	// keyboard users mid-tab.
	if (hasActions && ms < 10000) ms = 10000;
	const token = (el._toastToken = (el._toastToken || 0) + 1);
	// only hide when this call is still the visible toast, so a stale
	// dismiss can't blank a newer one (undo grace expiry overlaps toasts)
	const hide = () => {
		if (el._toastToken !== token) return;
		el.classList.remove('is-visible');
	};
	const arm = (delay) => {
		clearTimeout(el._t);
		el._t = setTimeout(hide, delay);
	};
	// Pause while the user reads or reaches for an action, then re-arm
	// with the full duration — not a short leftover — on leave/blur.
	const hold = () => clearTimeout(el._t);
	const resume = () => arm(ms);
	el.onmouseenter = hold;
	el.onfocusin = hold;
	el.onmouseleave = resume;
	el.onfocusout = resume;
	if (hasActions) {
		const row = toastNode('div', 'toast__actions');
		for (const a of actions) {
			if (!a || !a.label) continue;
			const b = document.createElement('button');
			b.type = 'button';
			b.className = 'btn btn--slim toast-action';
			b.textContent = a.label;
			b.addEventListener('click', () => {
				clearTimeout(el._t);
				hide();
				try {
					if (typeof a.onClick === 'function') a.onClick();
				} catch {}
			});
			row.appendChild(b);
		}
		el.appendChild(row);
	}
	el.classList.add('is-visible');
	arm(ms);
	return { dismiss: hide };
}
