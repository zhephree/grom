// onboarding-ui.js — shared DOM, pill and command helpers for setup steps.
import { icon } from './icons.js';
import { armCopyFeedback, copyWithFeedback } from './copy-feedback.js';

export function el(tag, cls, text) {
	const node = document.createElement(tag);
	if (cls) node.className = cls;
	if (text != null) node.textContent = text;
	return node;
}

export function iconSvg(name, size = 16) {
	const holder = document.createElement('span');
	holder.innerHTML = icon(name, { size });
	return holder.firstElementChild;
}

export function iconSpan(name, size = 16, cls = 'onb-icon') {
	const span = el('span', cls);
	span.setAttribute('aria-hidden', 'true');
	span.append(iconSvg(name, size));
	return span;
}

export function button(label, cls, onClick) {
	const btn = el('button', cls, label);
	btn.type = 'button';
	if (onClick) btn.addEventListener('click', onClick);
	return btn;
}

export function primaryButton(label, onClick, cls = '') {
	const node = button(
		label,
		`onb-btn onb-btn--primary${cls ? ' ' + cls : ''}`,
		onClick,
	);
	return node;
}

export function textButton(label, onClick, cls = '') {
	return button(
		label,
		`onb-btn onb-btn--text${cls ? ' ' + cls : ''}`,
		onClick,
	);
}

export function secondaryButton(label, onClick, cls = '') {
	return button(
		label,
		`onb-btn onb-btn--secondary${cls ? ' ' + cls : ''}`,
		onClick,
	);
}

export function linkButton(label, href, cls = 'onb-btn onb-btn--primary') {
	const a = el('a', cls, label);
	a.href = href;
	return a;
}

export function pill(text, variant = 'neutral') {
	return el('span', `onb-pill onb-pill--${variant}`, text);
}

export function copyChip(command, opts = {}) {
	const chip = el('div', 'onb-command');
	chip.append(el('code', 'onb-command__text', command));
	const btn = el('button', 'onb-command__copy');
	btn.type = 'button';
	btn.append(iconSvg('copy', 14));
	const label = opts.label || 'Copy command';
	btn.setAttribute('aria-label', label);
	armCopyFeedback(btn, { feedback: 'icon', ariaLabel: label });
	btn.addEventListener('click', () => {
		void copyWithFeedback(btn, command, { feedback: 'icon' });
	});
	chip.append(btn);
	return chip;
}

export function prettyConfigPath(path) {
	const raw = String(path || '');
	return raw.replace(/^.*(\/\.config\/grom\/config\.json)$/, '~$1');
}

export function prettyScanRoots(roots) {
	const list = Array.isArray(roots) ? roots.filter(Boolean) : [];
	return list.length ? list.join(' · ') : '(none)';
}

export function hostLabel(value) {
	const raw = String(value || '').trim();
	if (!raw) return '';
	const map = {
		github: 'GitHub',
		gitlab: 'GitLab',
		forgejo: 'Forgejo',
		bitbucket: 'Bitbucket',
		detail: 'Detail',
		grom: 'grom',
		monday: 'Monday',
	};
	return map[raw.toLowerCase()] || raw;
}

export function checkDescription(check) {
	const map = {
		git: 'Required for local repos and worktrees.',
		gh: 'Needed for GitHub issues and pull requests.',
		'gh-auth':
			'Signs in to read and update GitHub issues and pull requests.',
		glab: 'Needed for GitLab issues and merge requests.',
		bkt: 'Needed for Bitbucket repositories.',
		detail: 'Needed for Detail issues.',
		'detail-auth':
			'Signs in to read and update Detail bugs and security findings.',
		'forgejo-token':
			'Needed for Forgejo/Gitea repositories and issues. Set FORGEJO_TOKEN.',
		'monday-token': 'Needed for Monday.com boards. Set MONDAY_API_TOKEN.',
	};
	if (map[check.id]) return map[check.id];
	if (check.id === 'agent') {
		const d = String(check.detail || '');
		if (/configured agent/i.test(d))
			return d.charAt(0).toUpperCase() + d.slice(1) + '.';
		return 'Configured agent CLI for autofix and PR follow-ups.';
	}
	return check.detail || check.requiredFor || '';
}

export function checkStatusText(check) {
	if (check.status === 'ready') return 'READY';
	if (check.status === 'needs-auth') return 'NOT SIGNED IN';
	return 'NOT FOUND';
}

export function checkStatusVariant(check) {
	return check.status === 'ready' ? 'ok' : 'caution';
}

export const INSTALL_GUIDES = {
	git: 'https://git-scm.com/book/en/v2/Getting-Started-Installing-Git',
	gh: 'https://cli.github.com/',
	glab: 'https://gitlab.com/gitlab-org/cli',
};

export const STORAGE_FALLBACK = [
	{
		mode: 'local',
		label: 'This machine',
		description:
			'Private local store. Nothing is added to the checkout or shared with the team.',
	},
	{
		mode: 'in-repo',
		label: 'Per repo',
		description: 'grom issues are stored in each repo monitored by grom.',
	},
	{
		mode: 'sidecar',
		label: 'Dedicated issue repo',
		description:
			'One private repo holds local issues for all your tracked repos.',
	},
];

export function storageOptionLabel(mode) {
	return (
		STORAGE_FALLBACK.find((o) => o.mode === mode)?.label ||
		mode ||
		'This machine'
	);
}

export function storageReviewTitle(storage, fallbackMode = 'local') {
	const mode = storage?.mode || fallbackMode || 'local';
	if (mode === 'sidecar') {
		const repo = storage?.repo ? String(storage.repo).trim() : '';
		return {
			title: 'Issue repo',
			repo,
			text: repo ? '' : 'Not configured',
		};
	}
	return { title: storageOptionLabel(mode), repo: null, text: '' };
}

export function storageReviewDescription(mode) {
	if (mode === 'in-repo')
		return 'grom issues are stored in each repo monitored by grom.';
	if (mode === 'sidecar')
		return 'Existing private repo; issues sync through Git.';
	return 'Private to this machine.';
}
