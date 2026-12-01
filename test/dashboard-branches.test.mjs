import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Create-PR flow harden + clarify + audit + distill (2026-12-01): P0 text
// glyphs → icon()/plain copy, branch selects with capped groups and
// direction labels, one readiness sentence, push out of the live region,
// repo-gated fields. Static pins: dashboard JS has no DOM here.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/branches.js'),
	'utf8',
);

describe('dashboard create-PR flow contract', () => {
	it('no text glyphs stand in for icons', () => {
		assert.ok(!JS.includes('＋'));
		assert.ok(!JS.includes("'Generated ✓"));
		assert.ok(JS.includes("icon('plus'"));
		// chevrons are the disclosure language (rotating, not swapped) —
		// allowed anywhere, native ▼▲▶ glyphs are not
		assert.ok(!JS.includes('▼'));
		assert.ok(!JS.includes('▲'));
		assert.ok(!JS.includes('▶'));
	});

	it('branch selects teach direction and stay scannable', () => {
		assert.ok(JS.includes('Compare from (head)'));
		assert.ok(JS.includes('Compare into (base)'));
		assert.ok(JS.includes('buildHeadOpts'));
		assert.ok(JS.includes('fr.slice(0, 8)'));
		assert.ok(JS.includes('More branches (A–Z)'));
		assert.ok(JS.includes('Already has a PR'));
		assert.ok(!JS.includes('deprioritized'));
		assert.ok(!JS.includes('With open PR'));
	});

	it('one status surface: readiness lives in the warn box', () => {
		assert.ok(!JS.includes('id="createPrReady"'));
		assert.ok(JS.includes("set('ready', 'Add a title to create.')"));
		assert.ok(JS.includes('` is-${kind}`'));
		assert.ok(!JS.includes("updateCreatePrWarning() === 'error'"));
	});

	it('create stays enabled with explanation on missing title', () => {
		assert.ok(JS.includes('enabled-with-explanation'));
		assert.ok(JS.includes('titleEl.focus({ preventScroll: true })'));
		assert.ok(
			JS.includes(
				"'Add a title to create — the title becomes the squash-merge subject'",
			),
		);
	});

	it('push slot stays reserved, never unmounts', () => {
		assert.ok(JS.includes("classList.toggle('is-parked', !show)"));
		assert.ok(JS.includes('id="createPrPush"'));
		assert.ok(JS.includes('pushBranchName'));
		assert.ok(JS.includes("aria-describedby', 'createPrWarn'"));
		assert.ok(!JS.includes('data-push-branch'));
		assert.ok(!JS.includes('setHtml'));
	});

	it('stale prefetch responses are dropped', () => {
		assert.ok(JS.includes('previewSeq'));
		assert.ok(JS.includes('if (seq !== previewSeq) return;'));
	});

	it('preview groups are headings over their own lists', () => {
		assert.ok(JS.includes("addGroup('Commits'"));
		assert.ok(JS.includes("addGroup('Files'"));
		assert.ok(JS.includes("role', 'heading'"));
		assert.ok(JS.includes("aria-level', '4'"));
	});

	it('dead ends recover: retry branch check + logged push failures', () => {
		assert.ok(JS.includes('data-retry-branches'));
		assert.ok(JS.includes('Retry branch check'));
		assert.ok(JS.includes('ensureBranches(repo, { force: true })'));
		assert.ok(JS.includes("openDrawer(ansiToHtml('Push failed: '"));
	});

	it('repo-gated fields hide until a repo exists', () => {
		assert.ok(JS.includes('id="createPrRepoGated"'));
		assert.ok(JS.includes('create-pr-gated'));
		assert.ok(JS.includes('Pick a repo to list its branches'));
	});

	it('help rides along: hints, preview, focus trap', () => {
		assert.ok(JS.includes('createPrTitleHint'));
		assert.ok(JS.includes('squash-merge subject'));
		assert.ok(JS.includes('mark the PR ready'));
		assert.ok(JS.includes('id="createPrPreview"'));
		assert.ok(JS.includes('schedulePreview'));
		assert.ok(JS.includes('What will this contain?'));
		assert.ok(JS.includes('_createPrTrap'));
		assert.ok(JS.includes("for=\"createPrHead\""));
		assert.ok(JS.includes("for=\"createPrBase\""));
	});

	it('preview skips known-error states and clears stale', () => {
		assert.ok(JS.includes('meta.aheadOfBase === false'));
		assert.ok(JS.includes('renderPreviewLoading();\n\t\t\ttry {'));
	});

	it('dead branches are unpickable, base is capped', () => {
		assert.ok(JS.includes('buildBaseOpts'));
		assert.ok(JS.includes("opt(b, (sel || '') === b.name, true)"));
		assert.ok(!JS.includes('<optgroup label="Branches">'));
	});

	it('dialog contract: role, escape, expanded, visible gen hint', () => {
		assert.ok(JS.includes('role="dialog"'));
		assert.ok(JS.includes('aria-modal="true"'));
		assert.ok(JS.includes("e.key === 'Escape'"));
		assert.ok(JS.includes("aria-expanded',"));
		assert.ok(JS.includes('id="prGenHint"'));
		assert.ok(JS.includes('aria-describedby="prGenHint"'));
		assert.ok(JS.includes('statLines'));
		assert.ok(JS.includes('No commits ahead of base.'));
	});

	it('preview stat runs use the diff marker palette', () => {
		assert.ok(JS.includes('appendStatText'));
		assert.ok(JS.includes('create-pr-preview__add'));
		assert.ok(JS.includes('create-pr-preview__del'));
		// only the trailing graph block and (+) / (-) marks colorize —
		// a '-' inside a filename stays plain text
		assert.ok(JS.includes('STAT_RUN'));
		assert.ok(JS.includes('is prose, not a'));
	});

	it('preview disclosure uses the rotating chevron, not the native marker', () => {
		assert.ok(JS.includes('create-pr-preview__chev'));
		assert.ok(JS.includes("icon('chevron-down'"));
	});

	it('warn text is raw: no esc() into textContent', () => {
		assert.ok(!JS.includes('esc(h)} exists locally'));
	});

	it('empty selection cannot create', () => {
		assert.ok(
			JS.includes(
				"if (!h || !b) return set('ready', 'Pick a head and base to compare.');",
			),
		);
		assert.ok(JS.includes("state === 'error' || !h || !b"));
	});

	it('preview holds a skeleton and counts inline', () => {
		assert.ok(JS.includes('renderPreviewLoading'));
		assert.ok(JS.includes('Checking diff…'));
		assert.ok(JS.includes('id="createPrPreviewCount"'));
		assert.ok(JS.includes('setPreviewCount'));
	});

	it('preview groups commits and files', () => {
		assert.ok(JS.includes('create-pr-preview__group'));
		assert.ok(JS.includes('statLines.length'));
	});

	it('loading skeleton carries a spinner', () => {
		assert.ok(JS.includes('Checking diff…'));
		assert.ok(JS.includes("row.className = 'busy-row'"));
		assert.ok(JS.includes("spin.className = 'spinner spinner--sm'"));
	});

	it('live region is polite except on error, retry keeps focus', () => {
		assert.ok(
			JS.includes(
				"warnEl.setAttribute('role', kind === 'error' ? 'alert' : 'status')",
			),
		);
		assert.ok(JS.includes('dataset.warnKey'));
	});

	it('copy: head-to-base, live title counter, Provider pill', () => {
		assert.ok(JS.includes('head-to-base'));
		assert.ok(JS.includes('aria-live="polite"'));
		assert.ok(JS.includes('— ${over} over'));
		assert.ok(JS.includes("classList.toggle('is-over', over > 0)"));
		assert.ok(JS.includes('Provider: ${scm}'));
		assert.ok(!JS.includes('title="Reviewers cannot merge'));
	});
});
