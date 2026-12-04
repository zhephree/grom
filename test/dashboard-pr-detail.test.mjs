import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// PR detail critique round 1 (2026-11-30): P0 glyph/icon-shadow, P1 dual
// autofix apex + toolbar parity drift, P2 native alert()s. Static pins —
// dashboard JS has no DOM here (GH #115: modules).
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/pr-detail.js'),
	'utf8',
);
const css = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/styles/views/pr.css'),
	'utf8',
);
const iconsJs = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/icons.js'),
	'utf8',
);

describe('dashboard pr detail icons use the shared set', () => {
	it('no local shadows the imported icon()', () => {
		assert.ok(!JS.includes('const icon ='), 'shadow must be gone');
		assert.ok(
			JS.includes('const stateGlyph ='),
			'check-row state must have a distinct name',
		);
	});

	it('check rows and step markers render through icon()', () => {
		for (const n of [
			"icon('x')",
			"icon('dot')",
			"icon('half')",
			"icon('clock')",
			"icon('warning')",
		]) {
			assert.ok(JS.includes(n), `expected ${n} in pr detail`);
		}
		for (const g of ['\\u2715', '\\u25CF', '◐', '◷', '≠']) {
			assert.ok(!JS.includes(g), `banned status glyph must be gone: ${g}`);
		}
	});

	it('button and status labels lead with the icon, not a glyph', () => {
		for (const s of [
			"icon('check') + ' Ready'",
			"icon('check') + ' Queued'",
			"icon('check') + ' Deployed'",
			"icon('check') + ' Closed'",
			"icon('check') + ' Done'",
		]) {
			assert.ok(JS.includes(s), `expected migrated label: ${s}`);
		}
	});

	it('icon set gained the states pr detail needs', () => {
		for (const n of ['dot:', 'clock:', 'half:']) {
			assert.ok(iconsJs.includes(n), `ICON_SET must define ${n}`);
		}
	});
});

describe('dashboard pr detail toolbar parity', () => {
	it('toolbar splits nav from actions', () => {
		assert.ok(JS.includes('toolbar-nav'), 'nav group must exist');
		assert.ok(JS.includes('toolbar-actions'), 'actions group must exist');
		assert.ok(
			css.includes('.pr-detail__toolbar .toolbar-actions'),
			'actions group must own the right-aligned cluster',
		);
	});

	it('every back button is labeled and narrow-safe', () => {
		const backs = JS.match(/aria-label="Back to PR list"/g) || [];
		assert.equal(backs.length, 4, `all 4 backs labeled (found ${backs.length})`);
		assert.ok(JS.includes('<span class="btn-label">PRs</span>'));
	});

	it('narrow holds one row with the host link stashed', () => {
		assert.ok(css.includes('display: contents'));
		assert.ok(css.includes('flex-wrap: nowrap'));
		assert.ok(css.includes('.pr-detail__toolbar-push'));
	});

	it('single-key dispatch with typing and modal guards', () => {
		assert.ok(JS.includes('_prKeysInit'), 'handler must register once');
		assert.ok(
			JS.includes("k === 'm' ? 'mergeBtn2' : 'closeBtnTop'"),
			'm must drive merge, c must drive close',
		);
	});
});

describe('dashboard pr detail single repair order', () => {
	it('checks repair stands down while conflicted', () => {
		assert.ok(
			JS.includes("pr.mergeable !== 'CONFLICTING'"),
			'conflict must win the repair slot',
		);
		assert.ok(
			JS.includes('Fix the conflict first'),
			'order must be stated, not implied',
		);
	});

	it('start failures ride the render, not a native dialog', () => {
		assert.ok(!JS.includes('alert('), 'no native dialogs on pr detail');
		assert.ok(JS.includes('_prStartFail'), 'failure must stash for repaint');
		assert.ok(JS.includes('prStartFailCard'), 'render must paint the stash');
		assert.ok(
			JS.includes('Autofix failed to start: '),
			'failure must toast with the cause',
		);
	});
});

describe('dashboard pr detail minors and red-flag follow-ups', () => {
	it('repo pill is a real button, not a clickable span', () => {
		assert.ok(
			JS.includes(
				'<button type="button" class="pr-detail__repo-pill" id="prRepoBtn" aria-label="Open repo ${esc(repo)}"',
			),
			'repo pill must be keyboard-operable with a named destination',
		);
		assert.ok(
			!JS.includes('<span class="pr-detail__repo-pill"'),
			'span pill must be gone',
		);
	});

	it('zero inline handlers anywhere on the view', () => {
		assert.ok(!JS.includes('onclick="'), 'no inline onclick attributes');
		assert.ok(
			JS.includes('data-pr-body-toggle'),
			'show-more must delegate via data attr',
		);
	});

	it('no homedir paths leak into tooltips', () => {
		assert.ok(
			!JS.includes('~/.cache'),
			'branch tooltip must not expose the cache path',
		);
	});

	it('stat pills share one hyphen so figures align', () => {
		assert.ok(
			JS.includes('`-${_cachedStats.dels}`'),
			'deletions must use the ASCII hyphen like additions use +',
		);
		assert.ok(!JS.includes('−${_cachedStats.dels}'));
	});

	it('hold-to-merge honors an explicit rail checkbox', () => {
		assert.match(
			JS,
			/auto:\s*auto\s*\?\s*!!auto\.checked/,
			'a poll must not silently flip an explicit merge-now into auto-merge',
		);
	});

	it('conflict pager clears touch targets on coarse pointers', () => {
		assert.ok(
			css.includes('.pr-detail__conflict-nav .btn--pg'),
			'prev/next must own 44px targets on touch',
		);
	});
});

describe('dashboard pr detail rescore follow-ups', () => {
	it('conflict card speaks the stepper vocabulary', () => {
		assert.ok(
			!JS.includes('step-num--err">0<'),
			'bare 0 contradicts the 1-2-3 rail',
		);
	});

	it('live diff stats match first paint codepoints', () => {
		assert.ok(!JS.includes('−${'), 'no U+2212 in output paths');
	});
});

describe('dashboard pr detail round-2 follow-ups', () => {
	it('merge modal prints no provider command off-github', () => {
		assert.ok(
			JS.includes("_scmForHeader === 'github' ? `<pre"),
			'gh command preview must be github-gated',
		);
		assert.ok(
			!JS.includes('glab mr merge') && !JS.includes('forgejo pr merge'),
			'no invented provider spellings',
		);
	});

	it('pre-merge rail collapses deploy and close to one note', () => {
		assert.ok(
			JS.includes('Deploy${_deployWhere} and close unlock after merge'),
			'collapsed note must name both gated steps plus the target',
		);
		assert.ok(
			JS.includes('if (!isMerged && !_bugClosed)'),
			'a bug closed elsewhere must keep its green card',
		);
	});

	it('numeral step-nums announce their step', () => {
		assert.ok(JS.includes('aria-label="Step 1 of 3"'));
		assert.ok(JS.includes('aria-label="Step 2 of 3"'));
		assert.ok(JS.includes('aria-label="Step 3 of 3"'));
	});

	it('queued-with-failing-checks picks the waiting posture', () => {
		assert.ok(JS.includes('push a fix or cancel below'));
		assert.ok(!JS.includes('checks currently failing'));
	});
});

describe('dashboard command palette view commands and shortcut overlay', () => {
	const paletteJs = fs.readFileSync(
		path.join(__dirname, '..', 'dashboard/js/command-palette.js'),
		'utf8',
	);
	const queueJs = fs.readFileSync(
		path.join(__dirname, '..', 'dashboard/js/queue.js'),
		'utf8',
	);

	it('palette lists this-view actions with shortcut hints', () => {
		assert.ok(paletteJs.includes('getViewCommands'));
		for (const id of ['bug-autofix', 'bug-close', 'pr-merge', 'pr-close']) {
			assert.ok(paletteJs.includes(`id: '${id}'`), `missing ${id}`);
		}
		assert.ok(paletteJs.includes("S.view === 'bug'"));
		assert.ok(paletteJs.includes("S.view === 'pr'"));
	});

	it('overlay accepts view-specific rows', () => {
		assert.ok(queueJs.includes('customRows'));
		assert.ok(queueJs.includes('bugShortcutRows'));
		assert.ok(queueJs.includes('prShortcutRows'));
	});

	it('both detail views honor ? for the overlay', () => {
		for (const k of [
			"k !== 'm'",
			"k !== 'c'",
			"k !== 'a'",
			"k !== 'f'",
			"k !== '?'",
		]) {
			assert.ok(JS.includes(k), `PR dispatch must accept ${k}`);
		}
		const bugJs = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/js/bug-detail.js'),
			'utf8',
		);
		assert.ok(bugJs.includes("k !== 'a' && k !== 'c' && k !== '?'"));
		assert.ok(JS.includes('openShortcutOverlay(prShortcutRows())'));
		assert.ok(bugJs.includes('openShortcutOverlay(bugShortcutRows())'));
	});

	it('f parks focus in the file dropdown', () => {
		assert.ok(JS.includes("getElementById('diffFileSelect')"));
		assert.ok(JS.includes('sel.focus()'));
		assert.ok(
			queueJs.includes(
				"['<kbd>F</kbd>', 'Jump to a file in the diff']",
			),
		);
	});
});

describe('dashboard pr detail rail header rows', () => {
	it('badge and title share one centered row', () => {
		const prCss = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/styles/views/pr.css'),
			'utf8',
		);
		assert.ok(
			prCss.includes('.rail-step .field-grid'),
			'rail header rows must center without touching shared .field-grid',
		);
	});

	it('every rail title lives in the header row, not the body', () => {
		const hits = JS.match(/rail-step-main"><div class="rail-step-title/g) || [];
		assert.equal(
			hits.length,
			1,
			`only the badgeless collapsed note may nest its title (found ${hits.length})`,
		);
		assert.ok(JS.includes('Deploy?</div></div><div class="rail-step-main">'));
	});
});

describe('dashboard pr detail round-3 follow-ups', () => {
	it('icon step-states announce themselves', () => {
		for (const label of [
			'aria-label="Conflicts must be resolved"',
			'aria-label="Draft, not ready for review"',
			'aria-label="Step 1 of 3: merged"',
			'aria-label="Merging pull request"',
			'aria-label="Auto-merge queued"',
			'aria-label="Merge failed"',
			'aria-label="Step 2 of 3: deployed"',
			'aria-label="Step 3 of 3: closed"',
			'aria-label="Autofix failed"',
		]) {
			assert.ok(JS.includes(label), `missing step label: ${label}`);
		}
	});

	it('busy states use one ellipsis', () => {
		assert.ok(!JS.includes('starting...</span>'));
		assert.ok(!JS.includes('autofixing...</span>'));
		assert.ok(JS.includes('starting…'));
		assert.ok(!JS.includes('autofixing...'));
	});

	it('failing auto-merge leads with the failure in amber', () => {
		assert.ok(JS.includes("is-warn' : 'is-waiting'"));
		assert.ok(JS.includes('Checks failing · PR #'));
	});

	it('rail never teaches a gh command off-github', () => {
		const lines = JS.split('\n').filter((l) =>
			l.includes('gh pr merge ${pr}'),
		);
		assert.ok(lines.length > 0, 'github preview must still exist');
		for (const l of lines) {
			assert.ok(
				l.includes("_scm === 'github'") ||
					l.includes('_scmForHeader'),
				'every rail/modal gh command must sit behind a provider gate',
			);
		}
	});

	it('checks card dims while conflict owns the repair', () => {
		assert.ok(JS.includes("pr.mergeable === 'CONFLICTING' ? ' is-dim' : ''"));
		assert.ok(
			fs
				.readFileSync(
					path.join(__dirname, '..', 'dashboard/styles/views/pr.css'),
					'utf8',
				)
				.includes('.check-card.is-dim'),
			'check-card dim must own layout',
		);
	});

	it('host link compacts instead of vanishing on narrow', () => {
		const prCss = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/styles/views/pr.css'),
			'utf8',
		);
		assert.ok(JS.includes('<span class="btn-long"> on ${_hostLabel}</span>'));
		assert.ok(
			!prCss.includes('.pr-detail__toolbar-push {\n\t\tdisplay: none;'),
			'push link must stay in the row',
		);
	});
});

describe('dashboard pr detail round-4 follow-ups', () => {
	it('draft card speaks per provider', () => {
		assert.ok(JS.includes('This PR is marked as draft'));
		assert.ok(JS.includes('gh pr ready ${pr.number}'));
		assert.ok(JS.includes("_scm === 'github' ? 'GitHub blocks merge"));
	});

	it('close-issue state defaults to resolved', () => {
		assert.ok(
			JS.includes('<option value="resolved" selected>'),
			'resolve must be the pre-selected happy path',
		);
	});

	it('deploy note never hardcodes a date', () => {
		assert.ok(JS.includes('no successful run recorded'));
		assert.ok(JS.includes('last run '));
		assert.ok(!JS.includes('Oct 21'));
	});

	it('conflicted checks fold to their header row', () => {
		assert.ok(JS.includes('const _checksFolded = '));
		assert.ok(JS.includes('else if (!_checksFolded)'));
	});
});

describe('dashboard pr detail round-5 follow-ups', () => {
	it('conflict modal close is a named control', () => {
		assert.ok(JS.includes('id="conflictDetailClose" aria-label="Close conflicts dialog"'));
	});

	it('repo pill names its destination', () => {
		assert.ok(JS.includes('aria-label="Open repo ${esc(repo)}"'));
		assert.ok(!JS.includes('aria-label="Open repo">'));
	});

	it('rail names the bitbucket auto-merge absence', () => {
		assert.ok(JS.includes('const _railAutoScm'));
		assert.ok(JS.includes("Auto-merge isn't supported on ${_scm}."));
	});

	it('pre-merge note names the deploy target', () => {
		assert.ok(JS.includes('deployInfo?.host'));
		assert.ok(JS.includes('Deploy${_deployWhere} and close unlock after merge'));
	});

	it('conflicted checks stay folded to the header', () => {
		assert.ok(JS.includes('const _checksFolded = '));
		const card = JS.slice(JS.indexOf('const cardCls ='));
		assert.ok(card.includes("is-dim"));
	});
});

describe('dashboard pr detail rail stacks full-width', () => {
	// row mode pins align-self:flex-start for the sticky rail; without a
	// stretch override the column-mode rail shrinks to content width and
	// huddles left with a dead void beside it (tablet widths).
	const __layout = fs.readFileSync(
		path.join(__dirname, '..', 'dashboard/styles/layout.css'),
		'utf8',
	);
	const __utilities = fs.readFileSync(
		path.join(__dirname, '..', 'dashboard/styles/utilities.css'),
		'utf8',
	);

	it('column-mode rail stretches instead of hugging content', () => {
		assert.ok(__layout.includes('.right-rail'));
		assert.ok(__utilities.includes('.right-rail'));
		assert.ok(__utilities.includes('align-self: stretch'));
	});
});
