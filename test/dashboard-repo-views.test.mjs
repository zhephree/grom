import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Repo views audit (2026-11-30): the panel header "Auto-fix next" was a
// click-only <div> — invisible to Tab and screen readers — and the header
// and rail buttons ran byte-identical navigation handlers. Static pins:
// dashboard JS has no DOM here, so assert on markup and call sites.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/repo-views.js'),
	'utf8',
);

describe('dashboard repo views next-action contract', () => {
	it('header next control is gone — rail owns the action', () => {
		assert.ok(
			!JS.includes('autoFixNextHeader'),
			'header twin removed; rail CTA is the single voice',
		);
		assert.ok(JS.includes('function goToNextBug(r)'));
		assert.ok(JS.includes("if (!goToNextBug(r)) showToast("));
	});

	it('repos list ranks worst-first with a filter', () => {
		assert.ok(JS.includes("let _repoSort = 'attention'"));
		assert.ok(JS.includes('function repoSortRows(rows)'));
		assert.ok(JS.includes('id="repoSort" class="sort-select"'));
		assert.ok(JS.includes('id="repoFilter"'));
		assert.ok(JS.includes('repoP1Count(r)'));
	});

	it('diagnostics fold when healthy, speak plainly', () => {
		assert.ok(JS.includes('diag-fold'));
		assert.ok(JS.includes('diag-fold-toggle'));
		assert.ok(JS.includes("icon('chevron-down', { size: 12 })"));
		assert.ok(!JS.includes("icon('plus')"));
		assert.ok(!JS.includes("icon('minus')"));
		assert.ok(!JS.includes('expand for paths'));
		assert.ok(!JS.includes('expand for roots'));
		assert.ok(!JS.includes('hybrid mode would track these'));
		assert.ok(!JS.includes('maxAutoDiscovered='));
		assert.ok(JS.includes('auto-discover limit'));
	});

	it('enabled toggles share one helper with toast recovery', () => {
		assert.ok(JS.includes('function bindEnabledToggles(root)'));
		assert.ok(JS.includes('bindEnabledToggles($app)'));
		assert.ok(JS.includes("showToast('Toggle failed: ' + e.message)"));
		assert.ok(!JS.includes("alert('Toggle failed: '"));
		assert.ok(!JS.includes('Object.keys(cfg.repos[repo]).length === 1'));
		assert.ok(!JS.includes('prompt('));
		assert.ok(JS.includes('copyPathChip'));
	});

	it('polish pass: honest sort, no dup id, reduced-motion guard', () => {
		assert.ok(JS.includes('.sort((a, b) => new Date(b.updatedAt)'));
		assert.ok(JS.includes("· fix/${esc(b.id.slice(0, 8))}</div>"));
		assert.ok(!JS.includes("} · ${esc(b.id.slice(0, 8))} · fix/"));
		assert.ok(JS.includes('prefers-reduced-motion'));
		assert.ok(!JS.includes('reviewBadgeHtml'));
	});

	it('rescore follow-ups: checks, deploy wash, persistence, gaps link', () => {
		assert.ok(JS.includes("icon('check', { size: 12 })"));
		assert.ok(!JS.includes(" + ' ✓'"));
		assert.ok(!JS.includes("local checkout ✓"));
		assert.ok(JS.includes(">${deployLive}</span>"));
		assert.ok(!JS.includes('${esc(deployLive)}'));
		assert.ok(JS.includes('persistRepoRank'));
		assert.ok(JS.includes('grom:repoSort'));
		// one repair entry: gap rows open the add-repo modal, not config
		assert.ok(!JS.includes('data-gaps-config'));
		assert.ok(JS.includes('data-gap-add'));
		assert.ok(JS.includes('openAddRepoModal(b.dataset.gapAdd'));
		assert.ok(JS.includes('data-gaps-toggle'));
		assert.ok(JS.includes('diagCheckedAgo(d.generatedAt)'));
		assert.ok(JS.includes('CSS.escape(S.globalRepo)'));
	});

	it('columns align; shared root stripped from paths', () => {
		assert.ok(JS.includes('commonRootSegs'));
		assert.ok(JS.includes('_dispPath(r.path)'));
		assert.ok(JS.includes("'…/' + segs.slice(_common).join('/')"));
		assert.ok(
			JS.includes(
				'<span class="queue-controls-actions">${toggleHtml}',
			),
			'trailing controls share one grid cell so Open cannot wrap alone',
		);
	});

	it('rescore-2 leftovers: filter exit, mono scope, scanRoots guard', () => {
		assert.ok(JS.includes('id="repoFilterClear"'));
		assert.ok(JS.includes("_repoFilter = '';"));
		assert.ok(!JS.includes('mono deploy-line'));
		assert.ok(JS.includes('mono deploy-sha'));
		assert.ok(JS.includes('mono deploy-live'));
		assert.ok(JS.includes('const _roots = d.scanRoots || [];'));
	});
});
