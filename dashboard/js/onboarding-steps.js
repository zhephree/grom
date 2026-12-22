// onboarding-steps.js — DOM builders for each setup step, matched to the
// Paper onboarding artboards (one step per page, desktop rail + mobile bars).
import {
	el,
	iconSpan,
	button,
	primaryButton,
	textButton,
	secondaryButton,
	linkButton,
	pill,
	copyChip,
	prettyConfigPath,
	prettyScanRoots,
	hostLabel,
	checkDescription,
	checkStatusText,
	checkStatusVariant,
	INSTALL_GUIDES,
	STORAGE_FALLBACK,
	storageReviewTitle,
	storageReviewDescription,
} from './onboarding-ui.js';

function stepHead(kicker, title, sub) {
	const head = el('div', 'onb-step__head');
	head.append(el('div', 'onb-kicker', kicker));
	head.append(el('h1', 'onb-title', title));
	if (sub) head.append(el('p', 'onb-sub', sub));
	return head;
}

function actionNode(a) {
	if (a.href)
		return linkButton(
			a.label,
			a.href,
			`onb-btn onb-btn--${a.kind || 'primary'}`,
		);
	if (a.kind === 'primary') return primaryButton(a.label, a.onClick);
	if (a.kind === 'secondary') return secondaryButton(a.label, a.onClick);
	return textButton(a.label, a.onClick);
}

function footer(note, actions, modifier = '') {
	const wrap = el('div', `onb-footer${modifier ? ' ' + modifier : ''}`);
	const foot = el('div', 'onb-footer__inner');
	if (note) {
		const left = el('div', 'onb-footer__note');
		if (typeof note === 'string') left.textContent = note;
		else if (Array.isArray(note)) left.append(...note);
		else left.append(note);
		foot.append(left);
	}
	const acts = el('div', 'onb-actions');
	for (const a of actions || []) {
		const btn = actionNode(a);
		if (a.disabled) {
			btn.disabled = true;
			btn.classList.add('is-disabled');
		}
		acts.append(btn);
	}
	foot.append(acts);
	wrap.append(foot);
	return wrap;
}

function banner(kind, title, body, extra) {
	const node = el('div', `onb-banner onb-banner--${kind}`);
	const left = el('div', 'onb-banner__body');
	if (title) left.append(el('div', 'onb-banner__title', title));
	if (body) {
		const line = el('div', 'onb-banner__text');
		if (typeof body === 'string') line.textContent = body;
		else line.append(body);
		left.append(line);
	}
	if (extra) {
		const line = el('div', 'onb-banner__code', extra);
		left.append(line);
	}
	node.append(left);
	return node;
}

function errorBanner(title, body) {
	const node = el('div', 'onb-error');
	node.append(iconSpan('warning', 16, 'onb-error__icon'));
	const bodyWrap = el('div', 'onb-error__body');
	bodyWrap.append(el('div', 'onb-error__title', title));
	const text = el('div', 'onb-error__text');
	if (typeof body === 'string') text.textContent = body;
	else text.append(body);
	bodyWrap.append(text);
	node.append(bodyWrap);
	return node;
}

function missingCheckInfo(checks) {
	const missing = (checks || []).filter((c) => c.status !== 'ready');
	if (!missing.length) return null;
	const commandList = missing.map((c) => c.command).filter(Boolean);
	const providers = [
		{
			ids: new Set(['gh', 'gh-auth']),
			name: 'GitHub',
			body: "GitHub CLI isn't installed or signed in. GitHub features won't work until you install gh and run gh auth login. You can continue — your choices stay.",
			completeBody:
				"GitHub CLI isn't installed or signed in. GitHub features stay off until you run:",
			commands: 'brew install gh · gh auth login',
		},
		{
			ids: new Set(['glab', 'glab-auth']),
			name: 'GitLab',
			body: "GitLab CLI isn't installed or signed in. GitLab issues and merge requests won't work until you install glab and run glab auth login. You can continue — your choices stay.",
			completeBody:
				"GitLab CLI isn't installed or signed in. GitLab features stay off until you run:",
			commands: 'brew install glab · glab auth login',
		},
		{
			ids: new Set(['bkt', 'bkt-auth']),
			name: 'Bitbucket',
			body: "Bitbucket CLI isn't installed or signed in. Bitbucket features won't work until you install bkt and run bkt auth login. You can continue — your choices stay.",
			completeBody:
				"Bitbucket CLI isn't installed or signed in. Bitbucket features stay off until you run:",
			commands:
				'brew install bitbucket-cli · bkt auth login https://bitbucket.org --kind cloud --web',
		},
		{
			ids: new Set(['detail', 'detail-auth']),
			name: 'Detail',
			body: "Detail CLI isn't installed or signed in. Detail features won't work until you install detail and run detail auth login. You can continue — your choices stay.",
			completeBody:
				"Detail CLI isn't installed or signed in. Detail features stay off until you run:",
			commands: 'detail auth login',
		},
		{
			ids: new Set(['forgejo-token']),
			name: 'Forgejo',
			body: "Forgejo token isn't set. Forgejo API features won't work until you export FORGEJO_TOKEN (or GITEA_TOKEN). You can continue — your choices stay.",
			completeBody:
				"Forgejo token isn't set. Forgejo features stay off until you run:",
			commands: 'export FORGEJO_TOKEN=...',
		},
		{
			ids: new Set(['monday-token']),
			name: 'Monday.com',
			body: "Monday.com token isn't set. Monday.com features won't work until you export MONDAY_API_TOKEN. You can continue — your choices stay.",
			completeBody:
				"Monday.com token isn't set. Monday.com features stay off until you run:",
			commands: 'export MONDAY_API_TOKEN=...',
		},
	];
	const onlyOne = providers.find((p) =>
		missing.every((c) => p.ids.has(c.id)),
	);
	if (onlyOne) {
		return {
			title: 'One thing to fix later',
			body: onlyOne.body,
			completeBody: onlyOne.completeBody,
			commands: commandList.join(' · ') || onlyOne.commands,
		};
	}
	const names = missing.map((c) => c.label).join(', ');
	return {
		title: 'One thing to fix later',
		body: `${names} ${missing.length === 1 ? 'is' : 'are'} not ready. Related features won't work until you set ${missing.length === 1 ? 'it' : 'them'} up. You can continue — your choices stay.`,
		completeBody: `${names} ${missing.length === 1 ? 'is' : 'are'} not ready. Related features stay off until you run:`,
		commands: commandList.join(' · '),
	};
}

export function renderSide({ step, track }) {
	const labels =
		track === 'team'
			? ['Start', 'Checks', 'Team setup', 'Review']
			: ['Start', 'Checks', 'Repositories', 'Review'];
	if (step === 1) {
		const wrap = el('div', 'onb-side__block');
		wrap.append(el('div', 'onb-side__label', 'WHAT HAPPENS NEXT'));
		const list = el('div', 'onb-side__list');
		const items = [
			'Start',
			'Checks',
			'Repositories or Team setup',
			'Review',
		];
		items.forEach((label, idx) => {
			const row = el('div', 'onb-side__item');
			const circle = el('span', 'onb-side__circle');
			if (idx === 0) circle.classList.add('is-active');
			circle.textContent = String(idx + 1);
			row.append(circle);
			const text = el('span', 'onb-side__item-label', label);
			if (idx === 0) text.classList.add('is-active');
			row.append(text);
			list.append(row);
		});
		wrap.append(list);
		wrap.append(el('div', 'onb-side__rule'));
		wrap.append(
			el(
				'p',
				'onb-side__note',
				'grom never installs tools or overwrites repo files.',
			),
		);
		return wrap;
	}
	const wrap = el('div', 'onb-side__block');
	wrap.append(el('div', 'onb-side__label', 'YOUR SETUP'));
	const list = el('div', 'onb-side__list');
	labels.forEach((label, idx) => {
		const number = idx + 1;
		const complete = step === 5 || number < step;
		const selected = step !== 5 && number === step;
		const row = el(
			'div',
			`onb-side__item${selected ? ' is-current' : ''}${complete ? ' is-complete' : ''}`,
		);
		const circle = el('span', 'onb-side__circle');
		if (complete) circle.append(iconSpan('check', 13, 'onb-side__check'));
		else circle.textContent = String(number);
		row.append(circle);
		const text = el('span', 'onb-side__item-label', label);
		if (selected) text.classList.add('is-active');
		row.append(text);
		list.append(row);
	});
	wrap.append(list);
	return wrap;
}

export function renderStart({ state, plan, actions }) {
	const wrap = el('div', 'onb-step onb-step--start');
	wrap.append(
		stepHead(
			'START',
			'Set up grom on this machine.',
			'Pick a starting point. Nothing is saved until Review.',
		),
	);
	if (state.configExists) {
		const notice = el('div', 'onb-notice');
		notice.append(el('span', 'onb-notice__dot'));
		const text = el('span', 'onb-notice__text');
		text.append(document.createTextNode('Existing config found at '));
		text.append(
			el('code', 'onb-inline-code', prettyConfigPath(state.configPath)),
		);
		text.append(
			document.createTextNode(' — updating keeps your current settings.'),
		);
		notice.append(text);
		wrap.append(notice);
	}
	const choices = el('div', 'onb-choices');
	const checkouts = state.repos?.length || 0;
	const options = [
		{
			value: 'machine',
			title: 'Set up or update this machine',
			desc: 'Discover local checkouts, check your tools, and choose which repos grom tracks.',
			extra: 'Works for a fresh install or an existing config.',
			extraTitle: null,
		},
		{
			value: 'team',
			title: 'Join a team checkout',
			desc: 'Open a checkout a teammate already configured with grom. Review the shared .grom files, then choose where local issues live.',
			extraTitle: 'Starts from the current checkout:',
			extra: state.cwdRepo?.path || 'current checkout',
			monoExtra: true,
		},
	];
	for (const opt of options) {
		const card = el('label', 'onb-choice');
		const input = document.createElement('input');
		input.type = 'radio';
		input.name = 'onbTrack';
		input.value = opt.value;
		input.checked = plan.track === opt.value;
		input.addEventListener('change', () => actions.setTrack(opt.value));
		card.append(input);
		const radio = el('span', 'onb-radio');
		radio.append(el('span', 'onb-radio__dot'));
		card.append(radio);
		const content = el('div', 'onb-choice__content');
		const head = el('div', 'onb-choice__head');
		head.append(el('div', 'onb-choice__title', opt.title));
		head.append(el('span', 'onb-choice__tag', 'SELECTED'));
		content.append(head);
		content.append(el('div', 'onb-choice__desc', opt.desc));
		if (opt.extraTitle) {
			const extra = el('div', 'onb-choice__extra');
			extra.append(el('span', 'onb-choice__extra-label', opt.extraTitle));
			extra.append(
				el(
					'span',
					`onb-choice__extra-value${opt.monoExtra ? ' is-mono' : ''}`,
					opt.extra,
				),
			);
			content.append(extra);
		} else if (opt.extra) {
			content.append(el('div', 'onb-choice__note', opt.extra));
		}
		card.append(content);
		choices.append(card);
	}
	wrap.append(choices);
	if (!checkouts && plan.track === 'team') {
		wrap.append(
			banner(
				'caution',
				'No team checkout found yet',
				'Select a checkout with shared .grom files, or set up this machine instead.',
			),
		);
	}
	wrap.append(
		footer(
			'Skipping opens an empty queue.',
			[
				{
					label: 'Skip setup',
					kind: 'text',
					onClick: actions.skipSetup,
				},
				{
					label: 'Continue →',
					kind: 'primary',
					onClick: actions.continue,
				},
			],
			'onb-footer--start',
		),
	);
	return wrap;
}

export function renderChecks({ state, plan, actions }) {
	const checks = plan.checks || state.checks || [];
	const wrap = el('div', 'onb-step onb-step--checks');
	wrap.append(
		stepHead(
			'CHECKS',
			'Check the tools grom can use.',
			'Built from your configured providers and agent. Missing tools only limit the features that need them.',
		),
	);
	const card = el('div', 'onb-card onb-checks-card');
	const head = el('div', 'onb-card__head');
	const headLeft = el('div', 'onb-card__head-left');
	headLeft.append(el('div', 'onb-card__title', 'Tool status'));
	headLeft.append(
		el(
			'div',
			'onb-card__sub',
			plan.rechecking ? 'Checking…' : 'Checked just now',
		),
	);
	head.append(headLeft);
	const recheck = secondaryButton(
		plan.rechecking ? 'Checking…' : 'Re-check',
		actions.recheck,
		'onb-recheck-btn',
	);
	recheck.prepend(iconSpan('refresh', 14, 'onb-btn__icon'));
	recheck.disabled = !!plan.rechecking;
	head.append(recheck);
	card.append(head);
	if (!checks.length) {
		card.append(el('div', 'onb-card__empty', 'No checks ran yet.'));
	}
	for (const check of checks) {
		const row = el('div', 'onb-check');
		const top = el('div', 'onb-check__top');
		const left = el('div', 'onb-check__left');
		left.append(el('div', 'onb-check__label', check.label));
		left.append(el('div', 'onb-check__desc', checkDescription(check)));
		top.append(left);
		const right = el('div', 'onb-check__right');
		right.append(pill(checkStatusText(check), checkStatusVariant(check)));
		if (check.version) {
			right.append(el('span', 'onb-check__version', check.version));
		}
		top.append(right);
		row.append(top);
		if (check.command) {
			const rowBottom = el('div', 'onb-check__command');
			rowBottom.append(copyChip(check.command));
			const guide = INSTALL_GUIDES[check.id];
			if (guide) {
				const a = el('a', 'onb-link-btn', 'Install guide');
				a.href = guide;
				a.target = '_blank';
				a.rel = 'noopener noreferrer';
				rowBottom.append(a);
			}
			row.append(rowBottom);
		}
		card.append(row);
	}
	wrap.append(card);
	const warn = missingCheckInfo(checks);
	if (warn) {
		const b = banner('caution', 'You can continue now', `${warn.body}`);
		wrap.append(b);
	}
	const nextLabel =
		plan.track === 'team'
			? 'Continue to Team setup →'
			: 'Continue to Repositories →';
	wrap.append(
		footer('Re-check here, or run grom init any time.', [
			{ label: 'Back', kind: 'text', onClick: actions.back },
			{ label: nextLabel, kind: 'primary', onClick: actions.continue },
		]),
	);
	return wrap;
}

function repoHostText(repo) {
	const bugs = hostLabel(repo.bugs);
	const scm = hostLabel(repo.scm);
	if (!bugs) return scm || '—';
	if (!scm || bugs === scm) return bugs;
	return `${bugs} / ${scm}`;
}

function repoStatusSelected(repo, selected) {
	if (repo.tracked) return { text: 'Already tracked', variant: 'ok' };
	if (selected) return { text: 'Will be added', variant: 'neutral' };
	return null;
}

function updateRepoRow(row, repo, selected) {
	row.classList.toggle('is-selected', selected);
	const status = repoStatusSelected(repo, selected);
	for (const host of row.querySelectorAll('[data-repo-status]')) {
		host.replaceChildren();
		if (status) host.append(pill(status.text, status.variant));
		else host.append(el('span', 'onb-repo__unselected', 'Not selected'));
	}
}

function updateRepoSummary(wrap, state, plan) {
	const host = wrap.querySelector('.onb-repos-summary');
	if (!host) return;
	host.replaceChildren();
	const tracked = state.repos.filter(
		(r) => r.tracked && plan.selectedRepos.has(r.fullName),
	).length;
	const selectedNames = [...plan.selectedRepos];
	const selectedNew = selectedNames.filter((name) => {
		const repo = state.repos.find((r) => r.fullName === name);
		return !repo?.tracked;
	}).length;
	const newAvailable = state.repos.filter(
		(r) => !r.tracked && !plan.selectedRepos.has(r.fullName),
	).length;
	const left = el('div', 'onb-repos-summary__left');
	left.append(el('span', 'onb-dot'));
	const bits = [];
	if (selectedNew) bits.push(`${selectedNew} new selected`);
	if (tracked) bits.push(`${tracked} already tracked`);
	if (!bits.length) bits.push('No repos selected');
	left.append(el('span', 'onb-repos-summary__text', bits.join(' · ')));
	host.append(left);
	if (newAvailable) {
		const btn = textButton(
			`Select ${newAvailable} new`,
			() => {
				for (const repo of state.repos) {
					if (!repo.tracked) plan.selectedRepos.add(repo.fullName);
				}
				updateRepoSelectionUI(wrap, state, plan);
			},
			'onb-repos-summary__action',
		);
		host.append(btn);
	}
}

function updateRepoSelectionUI(wrap, state, plan) {
	for (const row of wrap.querySelectorAll('.onb-repo')) {
		const name = row.dataset.repo;
		const repo = state.repos.find((r) => r.fullName === name);
		if (!repo) continue;
		updateRepoRow(row, repo, plan.selectedRepos.has(name));
	}
	updateRepoSummary(wrap, state, plan);
}

export function renderRepositories({ state, plan, actions }) {
	const repos = state.repos || [];
	const roots = plan.scanRoots || [];
	const wrap = el('div', 'onb-step onb-step--repositories');
	const count = repos.length;
	const sub = count
		? `We found ${count} checkout${count === 1 ? '' : 's'} under ${roots.length > 1 ? 'this scan root set' : 'this scan root'}. Already-tracked repos stay tracked; new repos are added when you select them. Nothing is changed in Git.`
		: `We didn't find a Git checkout under ${prettyScanRoots(roots)}. Add a folder, or continue with no repos and add them later.`;
	wrap.append(
		stepHead('REPOSITORIES', 'Which repos should grom watch?', sub),
	);

	const rootBar = el('div', 'onb-scanroot');
	const rootLeft = el('div', 'onb-scanroot__left');
	rootLeft.append(el('div', 'onb-scanroot__label', 'SCAN ROOT'));
	rootLeft.append(el('div', 'onb-scanroot__value', prettyScanRoots(roots)));
	rootBar.append(rootLeft);
	rootBar.append(
		textButton(
			'Add folder',
			actions.toggleAddFolder,
			'onb-scanroot__action',
		),
	);
	wrap.append(rootBar);
	if (plan.addFolderOpen) {
		const form = el('form', 'onb-scanroot-form');
		const input = document.createElement('input');
		input.type = 'text';
		input.className = 'onb-input';
		input.placeholder = '~/code or /absolute/path';
		input.autocomplete = 'off';
		input.spellcheck = false;
		input.setAttribute('aria-label', 'Folder to scan for checkouts');
		form.append(input);
		form.append(
			button(
				'Add',
				'onb-btn onb-btn--secondary onb-btn--compact',
				(ev) => {
					ev.preventDefault();
					const value = input.value.trim();
					if (!value) return;
					actions.addFolder(value);
				},
			),
		);
		form.append(
			textButton('Cancel', actions.cancelAddFolder, 'onb-btn--compact'),
		);
		form.addEventListener('submit', (ev) => {
			ev.preventDefault();
			const value = input.value.trim();
			if (value) actions.addFolder(value);
		});
		wrap.append(form);
	}

	if (!repos.length) {
		const empty = el('div', 'onb-card onb-empty');
		const row = el('div', 'onb-empty__row');
		const icon = el('span', 'onb-empty__icon');
		icon.append(iconSpan('folder', 18));
		row.append(icon);
		const body = el('div', 'onb-empty__body');
		body.append(el('div', 'onb-empty__title', 'No checkouts found'));
		const text = el('div', 'onb-empty__text');
		text.append(
			document.createTextNode('We didn’t find a Git checkout under '),
		);
		text.append(el('code', 'onb-inline-code', prettyScanRoots(roots)));
		text.append(
			document.createTextNode(
				'. Add a folder, or continue with no repos and add them later.',
			),
		);
		body.append(text);
		row.append(body);
		empty.append(row);
		const acts = el('div', 'onb-empty__actions');
		acts.append(
			primaryButton(
				'Add folder',
				actions.toggleAddFolder,
				'onb-btn--compact',
			),
		);
		acts.append(textButton('Continue with no repos', actions.continue));
		empty.append(acts);
		wrap.append(empty);
	} else {
		const card = el('div', 'onb-card onb-repos-card');
		const toolbar = el('div', 'onb-repos-toolbar');
		const search = el('label', 'onb-search');
		search.append(iconSpan('search', 16, 'onb-search__icon'));
		const input = document.createElement('input');
		input.type = 'search';
		input.className = 'onb-search__input';
		input.placeholder = 'Filter checkouts';
		input.setAttribute('aria-label', 'Filter checkouts');
		input.value = plan.repoFilter || '';
		search.append(input);
		toolbar.append(search);
		const countEl = el(
			'span',
			'onb-repos-toolbar__count',
			`${count} checkout${count === 1 ? '' : 's'}`,
		);
		toolbar.append(countEl);
		card.append(toolbar);

		const headRow = el('div', 'onb-repos-head');
		headRow.append(el('div', 'onb-repos-head__repo', 'REPOSITORY'));
		const headRight = el('div', 'onb-repos-head__right');
		headRight.append(
			el('div', 'onb-repos-head__hosts', 'BUGS / CODE HOST'),
		);
		headRight.append(el('div', 'onb-repos-head__status', 'STATUS'));
		headRow.append(headRight);
		card.append(headRow);

		const list = el('div', 'onb-repos-list');
		for (const repo of repos) {
			const selected = plan.selectedRepos.has(repo.fullName);
			const row = el('label', 'onb-repo');
			row.dataset.repo = repo.fullName;
			if (repo.tracked) row.classList.add('is-tracked');
			if (selected) row.classList.add('is-selected');
			const cb = document.createElement('input');
			cb.type = 'checkbox';
			cb.className = 'onb-repo__input';
			cb.checked = selected;
			cb.disabled = repo.tracked;
			cb.addEventListener('change', () => {
				if (repo.tracked) return;
				if (cb.checked) plan.selectedRepos.add(repo.fullName);
				else plan.selectedRepos.delete(repo.fullName);
				updateRepoRow(row, repo, cb.checked);
				updateRepoSummary(wrap, state, plan);
				actions.previewChanged();
			});
			row.append(cb);
			const box = el('span', 'onb-repo__box');
			box.append(iconSpan('check', 13, 'onb-repo__check'));
			box.append(iconSpan('lock', 14, 'onb-repo__lock'));
			row.append(box);
			const main = el('span', 'onb-repo__main');
			const nameRow = el('span', 'onb-repo__name-row');
			nameRow.append(el('strong', 'onb-repo__name', repo.fullName));
			const mobileStatus = el('span', 'onb-repo__status-mobile');
			mobileStatus.dataset.repoStatus = '1';
			nameRow.append(mobileStatus);
			main.append(nameRow);
			if (repo.path) main.append(el('span', 'onb-repo__path', repo.path));
			const mobileHost = el('span', 'onb-repo__host-mobile');
			mobileHost.textContent = repoHostText(repo);
			main.append(mobileHost);
			row.append(main);
			row.append(el('span', 'onb-repo__bugs', repoHostText(repo)));
			const desktopStatus = el('span', 'onb-repo__status');
			desktopStatus.dataset.repoStatus = '1';
			row.append(desktopStatus);
			const status = repoStatusSelected(repo, selected);
			for (const host of row.querySelectorAll('[data-repo-status]')) {
				if (status) host.append(pill(status.text, status.variant));
				else
					host.append(
						el('span', 'onb-repo__unselected', 'Not selected'),
					);
			}
			list.append(row);
		}
		card.append(list);
		wrap.append(card);

		const summary = el('div', 'onb-repos-summary');
		wrap.append(summary);
		updateRepoSummary(wrap, state, plan);

		input.addEventListener('input', () => {
			const q = input.value.trim().toLowerCase();
			plan.repoFilter = input.value;
			let shown = 0;
			for (const row of list.querySelectorAll('.onb-repo')) {
				const repo = repos.find((r) => r.fullName === row.dataset.repo);
				const hay =
					`${repo?.fullName || ''} ${repo?.path || ''}`.toLowerCase();
				const match = !q || hay.includes(q);
				row.classList.toggle('is-hidden', !match);
				if (match) shown++;
			}
			countEl.textContent = `${shown} checkout${shown === 1 ? '' : 's'}`;
		});
	}

	const continueActions = [];
	if (plan.addingFolder || plan.rescanning) {
		// keep continue available even while rescanning
	}
	continueActions.push(
		{ label: 'Back', kind: 'text', onClick: actions.back },
		{
			label: 'Continue to Review →',
			kind: 'primary',
			onClick: actions.continue,
		},
	);
	wrap.append(
		footer('You can add or remove repos later in Config.', continueActions),
	);
	return wrap;
}

function repoForPlan(state, plan) {
	if (!plan.teamRepo) return null;
	return (
		(state.repos || []).find((r) => r.fullName === plan.teamRepo) || null
	);
}

export function renderTeamSetup({ state, plan, actions }) {
	const repo = repoForPlan(state, plan);
	const wrap = el('div', 'onb-step onb-step--team');
	wrap.append(
		stepHead(
			'TEAM SETUP',
			"Use the team's setup, your way.",
			"This checkout is already configured for grom. Review the team's shared files and choose where this repo's local issues should live.",
		),
	);
	if (!repo || !repo.conventions?.found) {
		const empty = el('div', 'onb-card onb-empty');
		const row = el('div', 'onb-empty__row');
		const icon = el('span', 'onb-empty__icon');
		icon.append(iconSpan('folder', 18));
		row.append(icon);
		const body = el('div', 'onb-empty__body');
		body.append(
			el('div', 'onb-empty__title', 'No shared .grom files found'),
		);
		body.append(
			el(
				'div',
				'onb-empty__text',
				"This checkout doesn't have a .grom folder yet. Set up this machine instead, or pick another checkout.",
			),
		);
		const picker = document.createElement('select');
		picker.className = 'onb-select onb-empty__select';
		picker.setAttribute('aria-label', 'Choose checkout');
		for (const r of state.repos || []) {
			const opt = document.createElement('option');
			opt.value = r.fullName;
			opt.textContent = r.fullName;
			if (r.fullName === plan.teamRepo) opt.selected = true;
			picker.append(opt);
		}
		picker.addEventListener('change', () =>
			actions.setTeamRepo(picker.value),
		);
		body.append(picker);
		row.append(body);
		empty.append(row);
		const acts = el('div', 'onb-empty__actions');
		acts.append(
			secondaryButton('Set up this machine', () =>
				actions.switchToMachine(),
			),
		);
		empty.append(acts);
		wrap.append(empty);
		wrap.append(
			footer('No repo files are created until you confirm.', [
				{ label: 'Back', kind: 'text', onClick: actions.back },
				{
					label: 'Review setup →',
					kind: 'primary',
					onClick: actions.continue,
				},
			]),
		);
		return wrap;
	}

	const grid = el('div', 'onb-team-grid');
	const filesCard = el('div', 'onb-card onb-shared-card');
	const filesHead = el('div', 'onb-card__head onb-shared-card__head');
	const filesHeadText = el('div', 'onb-card__head-left');
	filesHeadText.append(
		el('div', 'onb-card__title', 'Shared in this checkout'),
	);
	filesHeadText.append(
		el(
			'div',
			'onb-card__sub',
			'Click a row to preview. These files stay in the checkout.',
		),
	);
	filesHead.append(filesHeadText);
	filesCard.append(filesHead);
	const openSet = plan.sharedOpen || (plan.sharedOpen = new Set());
	for (const file of repo.conventions.files) {
		const isOpen = openSet.has(file.path);
		const item = el('div', 'onb-shared-file');
		const btn = button('', 'onb-shared-file__row', () => {
			if (openSet.has(file.path)) openSet.delete(file.path);
			else openSet.add(file.path);
			actions.rerender();
		});
		btn.setAttribute('aria-expanded', String(isOpen));
		const left = el('div', 'onb-shared-file__left');
		left.append(el('div', 'onb-shared-file__path', file.path));
		left.append(el('div', 'onb-shared-file__summary', file.summary));
		btn.append(left);
		btn.append(
			iconSpan(
				isOpen ? 'chevron-up' : 'chevron-down',
				14,
				'onb-shared-file__chevron',
			),
		);
		item.append(btn);
		if (isOpen) {
			const preview = el('div', 'onb-shared-file__preview');
			if (file.preview) preview.append(el('pre', null, file.preview));
			else
				preview.append(
					el('div', 'onb-shared-file__muted', file.summary),
				);
			if (file.kind === 'approvals') {
				preview.append(
					el(
						'div',
						'onb-shared-file__note',
						'Shadow mode records what would block but never blocks a merge.',
					),
				);
			}
			item.append(preview);
		}
		filesCard.append(item);
	}
	filesCard.append(
		el('div', 'onb-shared-card__foot', 'Setup never edits shared files.'),
	);
	grid.append(filesCard);

	const storageCol = el('div', 'onb-storage-col');
	const storageHead = el('div', 'onb-storage-head');
	storageHead.append(
		el(
			'div',
			'onb-storage-head__title',
			'Where should grom keep local issues?',
		),
	);
	storageHead.append(
		el(
			'div',
			'onb-storage-head__desc',
			"Local issues are grom's own tracker; hosted GitHub issues stay on GitHub. Preselected from your existing grom config — change it if you like.",
		),
	);
	storageCol.append(storageHead);
	const options = state.storageOptions?.length
		? state.storageOptions
		: STORAGE_FALLBACK;
	const optionList = el('div', 'onb-storage-list');
	for (const opt of options) {
		const label = el('label', 'onb-storage-option');
		const input = document.createElement('input');
		input.type = 'radio';
		input.name = 'onbStorage';
		input.value = opt.mode;
		input.checked = plan.issueStorage.mode === opt.mode;
		input.addEventListener('change', () => {
			plan.issueStorage.mode = opt.mode;
			actions.previewChanged();
		});
		label.append(input);
		const radio = el('span', 'onb-radio');
		radio.append(el('span', 'onb-radio__dot'));
		label.append(radio);
		const body = el('div', 'onb-storage-option__body');
		const titleRow = el('div', 'onb-storage-option__title-row');
		titleRow.append(el('div', 'onb-storage-option__title', opt.label));
		titleRow.append(el('span', 'onb-choice__tag', 'SELECTED'));
		body.append(titleRow);
		body.append(
			el(
				'div',
				'onb-storage-option__desc',
				opt.description ||
					STORAGE_FALLBACK.find((o) => o.mode === opt.mode)
						?.description ||
					'',
			),
		);
		if (opt.mode === 'sidecar') {
			const extra = el('div', 'onb-storage-option__repo');
			extra.append(el('div', 'onb-storage-option__label', 'ISSUE REPO'));
			const field = el('div', 'onb-issuerepo');
			const repoInput = document.createElement('input');
			repoInput.type = 'text';
			repoInput.className = 'onb-issuerepo__input';
			repoInput.placeholder = 'owner/repo';
			repoInput.autocomplete = 'off';
			repoInput.spellcheck = false;
			repoInput.setAttribute(
				'aria-label',
				'Dedicated issue repo (owner/repo)',
			);
			repoInput.value = plan.issueStorage.repo || '';
			const hint = el('div', 'onb-issuerepo__hint');
			const writePath = `issues/${repo.fullName.replace('/', '__')}/`;
			const updateHint = () => {
				const val = repoInput.value.trim();
				hint.replaceChildren();
				if (val) {
					hint.append(
						document.createTextNode(
							`Existing private repo · writes ${writePath} after you save.`,
						),
					);
				} else {
					hint.append(
						document.createTextNode(
							'Required when using a dedicated issue repo (owner/repo).',
						),
					);
				}
			};
			repoInput.addEventListener('input', () => {
				plan.issueStorage.repo = repoInput.value;
				updateHint();
				actions.previewChanged();
			});
			field.append(repoInput);
			const picker = el('details', 'onb-issuerepo__pick');
			const summary = el('summary', 'onb-issuerepo__choose');
			summary.append(document.createTextNode('Choose repo…'));
			summary.append(iconSpan('chevron-down', 14));
			picker.append(summary);
			const menu = el('div', 'onb-issuerepo__menu');
			const candidates = [
				...new Set([
					...(state.repos || []).map((r) => r.fullName),
					...(state.config?.trackedRepos || []),
				]),
			]
				.filter(Boolean)
				.sort();
			if (!candidates.length) {
				menu.append(
					el(
						'div',
						'onb-issuerepo__empty',
						'No repos found in scan roots — type owner/repo above.',
					),
				);
			} else {
				for (const name of candidates) {
					const option = button(name, 'onb-issuerepo__option', () => {
						repoInput.value = name;
						plan.issueStorage.repo = name;
						updateHint();
						actions.previewChanged();
						picker.open = false;
					});
					menu.append(option);
				}
			}
			picker.append(menu);
			field.append(picker);
			extra.append(field);
			updateHint();
			extra.append(hint);
			body.append(extra);
		}
		label.append(body);
		optionList.append(label);
	}
	storageCol.append(optionList);
	storageCol.append(
		el(
			'div',
			'onb-storage-note',
			'You can change this later in Config → repos.',
		),
	);
	grid.append(storageCol);
	wrap.append(grid);
	wrap.append(
		footer('No repo files are created until you confirm.', [
			{ label: 'Back', kind: 'text', onClick: actions.back },
			{
				label: 'Review setup →',
				kind: 'primary',
				onClick: actions.continue,
			},
		]),
	);
	return wrap;
}

export function reviewTrackedNames(state, plan) {
	if (plan.track === 'team') {
		const set = new Set(
			(state.repos || []).filter((r) => r.tracked).map((r) => r.fullName),
		);
		if (plan.teamRepo) set.add(plan.teamRepo);
		if (!set.size && plan.teamRepo) set.add(plan.teamRepo);
		return [...set];
	}
	return [...plan.selectedRepos];
}

export function reviewStorageFor(state, plan) {
	if (plan.track === 'team') return plan.issueStorage;
	const d = state.config?.defaults?.issueSync || {
		mode: 'local',
		repo: null,
	};
	return { mode: d.mode || 'local', repo: d.repo || null };
}

export function sharedCountFor(state, plan) {
	const repo = repoForPlan(state, plan);
	return repo?.conventions?.files?.length || 0;
}

export function renderReview({ state, plan, actions }) {
	const wrap = el('div', 'onb-step onb-step--review');
	const sub =
		plan.track === 'team'
			? 'Review the local changes before grom writes your config. Existing settings and shared repo files are left alone.'
			: 'Review the local changes before grom writes your config. Existing settings are left alone.';
	wrap.append(stepHead('REVIEW', "Here's what setup will save.", sub));

	const preview = plan.preview;
	if (preview && !preview.ok && preview.errors?.length) {
		const b = errorBanner('Cannot save yet', preview.errors.join(' · '));
		wrap.append(b);
	}
	if (plan.saveError) {
		const body = el('span');
		body.append(document.createTextNode("grom couldn't write "));
		body.append(
			el('code', 'onb-inline-code', prettyConfigPath(state.configPath)),
		);
		body.append(
			document.createTextNode(
				'. Check the file permissions, or close the file if another app has it open; your choices are still here.',
			),
		);
		const savedError = errorBanner("Couldn't save config", body);
		const errorActions = el('div', 'onb-error__actions');
		errorActions.append(
			primaryButton('Try again', actions.save, 'onb-btn--compact'),
		);
		errorActions.append(
			textButton(
				'Back to editing',
				() => actions.goStep(3),
				'onb-btn--compact',
			),
		);
		const errorWrap = el('div', 'onb-error-wrap');
		errorWrap.append(savedError, errorActions);
		wrap.append(errorWrap);
	}

	const card = el('div', 'onb-card onb-review-card');
	const trackedNames = reviewTrackedNames(state, plan);
	const trackedRow = el('div', 'onb-review-row');
	const trackedLeft = el('div', 'onb-review-row__left');
	trackedLeft.append(el('div', 'onb-review-row__label', 'Tracked repos'));
	trackedLeft.append(
		el(
			'div',
			'onb-review-row__value is-mono',
			trackedNames.length ? trackedNames.join(' · ') : 'None selected',
		),
	);
	trackedRow.append(trackedLeft);
	trackedRow.append(
		textButton('Edit', () => actions.goStep(3), 'onb-review-row__edit'),
	);
	card.append(trackedRow);

	const storage = reviewStorageFor(state, plan);
	const storageRow = el('div', 'onb-review-row');
	const storageLeft = el('div', 'onb-review-row__left');
	storageLeft.append(el('div', 'onb-review-row__label', 'Issue storage'));
	const storageInfo = storageReviewTitle(storage);
	const storageValue = el('div', 'onb-review-row__value');
	if (storageInfo.repo || storage.mode === 'sidecar') {
		storageValue.append(document.createTextNode(`${storageInfo.title} · `));
		storageValue.append(
			el('span', 'onb-mono-inline', storageInfo.repo || 'Not configured'),
		);
		storageValue.append(el('br'));
		storageValue.append(
			document.createTextNode(storageReviewDescription(storage.mode)),
		);
	} else {
		storageValue.append(
			document.createTextNode(storageInfo.title || 'This machine'),
		);
		storageValue.append(el('br'));
		storageValue.append(
			document.createTextNode(storageReviewDescription(storage.mode)),
		);
	}
	storageLeft.append(storageValue);
	storageRow.append(storageLeft);
	if (plan.track === 'team') {
		storageRow.append(
			textButton('Edit', () => actions.goStep(3), 'onb-review-row__edit'),
		);
	}
	card.append(storageRow);

	if (plan.track === 'team') {
		const sharedCount = sharedCountFor(state, plan);
		const sharedRow = el('div', 'onb-review-row');
		const sharedLeft = el('div', 'onb-review-row__left');
		sharedLeft.append(
			el('div', 'onb-review-row__label', 'Shared .grom files'),
		);
		sharedLeft.append(
			el(
				'div',
				'onb-review-row__value',
				`${sharedCount} shared .grom file${sharedCount === 1 ? '' : 's'} detected · no changes planned.`,
			),
		);
		sharedRow.append(sharedLeft);
		sharedRow.append(pill('PRESERVED', 'ok'));
		card.append(sharedRow);
	}

	const configRow = el('div', 'onb-review-row');
	const configLeft = el('div', 'onb-review-row__left');
	configLeft.append(el('div', 'onb-review-row__label', 'Local config'));
	configLeft.append(
		el(
			'div',
			'onb-review-row__value is-mono',
			prettyConfigPath(state.configPath),
		),
	);
	configRow.append(configLeft);
	configRow.append(
		textButton(
			'Preview diff',
			() => actions.openDiff(),
			'onb-review-row__edit',
		),
	);
	card.append(configRow);
	wrap.append(card);

	const warn = missingCheckInfo(plan.checks || state.checks);
	if (warn) {
		const b = banner('caution', warn.title, warn.body);
		b.append(
			textButton(
				'Go to Checks',
				() => actions.goStep(2),
				'onb-banner__action',
			),
		);
		wrap.append(b);
	}

	const info = el('div', 'onb-info');
	const infoText = el('div', 'onb-info__text');
	const bold = el('strong', null, 'After saving:');
	infoText.append(bold);
	infoText.append(
		document.createTextNode(
			' grom writes your config. See what needs attention with ',
		),
	);
	infoText.append(el('code', 'onb-inline-code', 'grom next'));
	infoText.append(document.createTextNode(', or open the dashboard with '));
	infoText.append(el('code', 'onb-inline-code', 'grom serve'));
	infoText.append(document.createTextNode('.'));
	info.append(infoText);
	wrap.append(info);

	const canSave =
		!plan.saving && !plan.previewLoading && preview && preview.ok;
	const saveLabel = plan.saving
		? 'Saving…'
		: plan.previewLoading
			? 'Checking…'
			: preview && !preview.ok
				? 'Fix before saving'
				: 'Save setup';
	wrap.append(
		footer(
			[
				document.createTextNode('You can rerun setup any time with '),
				el('code', 'onb-inline-code', 'grom init'),
				document.createTextNode('.'),
			],
			[
				{ label: 'Back', kind: 'text', onClick: actions.back },
				{
					label: saveLabel,
					kind: 'primary',
					onClick: actions.save,
					disabled: !canSave,
				},
			],
		),
	);
	return wrap;
}

export function completeTrackedNames(state, plan) {
	if (plan.completeTracked) return plan.completeTracked;
	const names = [];
	const summary = plan.saved?.summary;
	if (summary) {
		for (const n of summary.selectedRepos || []) {
			if (!names.includes(n)) names.push(n);
		}
		for (const n of summary.preservedRepos || []) {
			if (!names.includes(n)) names.push(n);
		}
	}
	return names.length ? names : reviewTrackedNames(state, plan);
}

export function completeStorageFor(state, plan) {
	const summary = plan.saved?.summary;
	if (summary?.issueStorage) return summary.issueStorage;
	return reviewStorageFor(state, plan);
}

export function renderComplete({ state, plan, actions }) {
	const wrap = el('div', 'onb-step onb-step--complete');
	const path = prettyConfigPath(plan.saved?.path || state.configPath);
	wrap.append(
		stepHead(
			'COMPLETE',
			"You're set up.",
			`grom saved your config at ${path}. Nothing was installed.`,
		),
	);
	const card = el('div', 'onb-card onb-complete-card');
	const tracked = completeTrackedNames(state, plan);
	const addRow = (label, valueNodes, trailing) => {
		const row = el('div', 'onb-complete-row');
		row.append(el('div', 'onb-complete-row__label', label));
		const right = el('div', 'onb-complete-row__right');
		if (typeof valueNodes === 'string')
			right.append(el('span', 'onb-complete-row__value', valueNodes));
		else if (Array.isArray(valueNodes)) {
			for (const n of valueNodes) right.append(n);
		} else if (valueNodes) right.append(valueNodes);
		if (trailing) right.append(trailing);
		row.append(right);
		card.append(row);
	};
	addRow(
		'Tracked repos',
		el(
			'span',
			'onb-complete-row__value is-mono',
			tracked.length ? tracked.join(' · ') : 'None',
		),
	);
	const storage = completeStorageFor(state, plan);
	const storageInfo = storageReviewTitle(storage);
	const storageText = el('span', 'onb-complete-row__value');
	if (storage.mode === 'sidecar') {
		storageText.append(document.createTextNode(`${storageInfo.title} · `));
		storageText.append(
			el('span', 'onb-mono-inline', storageInfo.repo || 'Not configured'),
		);
	} else {
		storageText.append(
			document.createTextNode(storageInfo.title || 'This machine'),
		);
	}
	addRow('Issue storage', storageText);
	const configValue = el('span', 'onb-complete-row__value is-mono', path);
	addRow('Local config', configValue, pill('SAVED', 'ok'));
	addRow(
		'Repo files',
		el(
			'span',
			'onb-complete-row__value',
			plan.track === 'team'
				? 'No shared .grom files changed.'
				: 'No repo files changed.',
		),
		pill('PRESERVED', 'ok'),
	);
	wrap.append(card);

	const nextCard = el('div', 'onb-card onb-next-card');
	nextCard.append(el('div', 'onb-card__title', 'Next steps'));
	const addNext = (command, text) => {
		const row = el('div', 'onb-next-row');
		row.append(copyChip(command));
		const line = el('div', 'onb-next-row__text');
		if (typeof text === 'string') line.textContent = text;
		else line.append(text);
		row.append(line);
		nextCard.append(row);
	};
	addNext('grom next', 'See what needs attention in the queue.');
	const serveText = el('span');
	serveText.append(document.createTextNode('Open the dashboard at '));
	serveText.append(el('code', 'onb-inline-code', 'http://127.0.0.1:4747'));
	serveText.append(document.createTextNode('.'));
	addNext('grom serve', serveText);
	wrap.append(nextCard);

	const warn = missingCheckInfo(plan.checks || state.checks);
	if (warn && !plan.bannerDismissed) {
		const b = banner(
			'caution',
			'One thing to fix later',
			warn.completeBody,
			warn.commands,
		);
		const acts = el('div', 'onb-banner__actions');
		const recheck = secondaryButton(
			'Re-check',
			actions.recheck,
			'onb-btn--compact',
		);
		recheck.prepend(iconSpan('refresh', 14, 'onb-btn__icon'));
		recheck.disabled = !!plan.rechecking;
		acts.append(recheck);
		acts.append(
			textButton('Dismiss', actions.dismissBanner, 'onb-btn--compact'),
		);
		b.append(acts);
		wrap.append(b);
	}

	wrap.append(
		footer('Nothing else is required.', [
			{
				label: 'Run setup again',
				kind: 'text',
				onClick: actions.restart,
			},
			{ label: 'Open queue →', kind: 'primary', href: '/' },
		]),
	);
	return wrap;
}
