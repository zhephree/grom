import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Diagnostics banner audit: the trust surface. Static pins — dashboard JS
// has no DOM here (browser modules import state/router), so assert on
// markup, call sites, and the payload contract.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/diagnostics.js'),
	'utf8',
);
const CSS = fs.readFileSync(
	path.join(
		__dirname,
		'..',
		'dashboard/styles/components/diagnostics.css',
	),
	'utf8',
);
const REPO = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/repo-views.js'),
	'utf8',
);

describe('dashboard diagnostics trust contract', () => {
	it('dismissal is per condition with signature-gated re-surface', () => {
		assert.ok(JS.includes('DIAG_CONDS'));
		assert.ok(JS.includes('diagSignature'));
		assert.ok(JS.includes('grom:diagDismissed:${c}'));
		assert.ok(JS.includes('grom:diagSig'));
		assert.ok(JS.includes('migrateDiagDismissal'));
		assert.ok(JS.includes('clearDiagDismissals'));
		assert.ok(!JS.includes("setItem('grom:diagDismissed', '1')"));
	});

	it('suppression is said out loud, not swallowed', () => {
		assert.ok(JS.includes('d.suppressed > 0'));
		assert.ok(JS.includes('transient miss'));
		assert.ok(JS.includes('checkout found on disk'));
	});

	it('suppression alone still shows the banner', () => {
		// the trust collateral must surface exactly when every gap was
		// transient — otherwise the flagship line is dead code.
		const at = JS.indexOf('if (d.suppressed > 0');
		assert.ok(at !== -1);
		assert.ok(JS.slice(at, at + 600).includes('hasIssue = true'));
	});

	it('banner is one sentence: count + worst + single CTA', () => {
		assert.ok(JS.includes('View all →'));
		assert.ok(!JS.includes('diagAddRepo'));
		assert.ok(!JS.includes('Scan roots:'));
		assert.ok(!JS.includes('may be outside scan roots'));
	});

	it('edit-scan routes to the Discovery section, not Scanning', () => {
		assert.ok(JS.includes("S.configSection = 'discovery'"));
		assert.ok(!JS.includes("S.configSection = 'scanning'"));
	});

	it('banner silence still has the empty-state guard', () => {
		assert.ok(JS.includes('if (!hasIssue) {'));
	});

	it('provider taxonomy waits its turn', () => {
		assert.ok(JS.includes('id="addRepoProviders"'));
		assert.ok(JS.includes('id="addRepoCustomize"'));
		assert.ok(JS.includes('aria-expanded'));
		assert.ok(JS.includes('value="scanRoot" disabled'));
		assert.ok(JS.includes('Validate the path first'));
		assert.ok(JS.includes('revealProviders'));
	});

	it('modal names its defaults and drops the dead ends', () => {
		assert.ok(JS.includes('default (${defBugs})'));
		assert.ok(JS.includes('auto (${defScm})'));
		assert.ok(!JS.includes('defaultBugs'));
		assert.ok(!JS.includes('suggestedPath'));
		assert.ok(!JS.includes('zhephree/grom'));
		assert.ok(!JS.includes('pill.className = \'optimistic-pill\');\n\t\t\t\t\tpill.className'));
	});

	it('esc closes the modal and cleans up', () => {
		assert.ok(JS.includes('onModalKey'));
		assert.ok(JS.includes("e.key === 'Escape'"));
		assert.ok(JS.includes("removeEventListener('keydown', onModalKey)"));
		assert.ok(JS.includes('id="addRepoStop"'));
		assert.ok(JS.includes('const opener ='));
		assert.ok(JS.includes('opener.focus'));
	});

	it('bulk pin walks the modal gap by gap, capped at small piles', () => {
		assert.ok(JS.includes('bulkQueue'));
		assert.ok(JS.includes('bulkTotal'));
		assert.ok(REPO.includes('data-bulk-pin'));
		assert.ok(REPO.includes('Pin all '));
		assert.ok(REPO.includes('d.gaps.length <= 10'));
	});

	it('banner speaks prose, not config keys', () => {
		assert.ok(JS.includes('auto-discover limit'));
		assert.ok(!JS.includes('maxAutoDiscovered='));
	});

	it('gaps header says what Detail is', () => {
		assert.ok(
			REPO.includes('tracked in Detail (your bug tracker)'),
		);
	});

	it('healthy state carries a checked stamp too', () => {
		assert.ok(REPO.includes('All Detail repos have a local checkout'));
		assert.ok(REPO.includes('_okChecked'));
	});

	it('homedir sniffing covers linux as well as mac', () => {
		assert.ok(JS.includes('homeDirOf'));
		assert.ok(JS.includes('(Users|home)'));
		assert.ok(!JS.includes("startsWith('/Users/')"));
	});
});

describe('dashboard diagnostics styles', () => {
	it('no duplicate diag-sep rule', () => {
		assert.equal(CSS.split('.diag-sep').length - 1, 1);
	});

	it('coarse pointers get full-size banner buttons', () => {
		assert.ok(CSS.includes('@media (pointer: coarse)'));
		assert.ok(CSS.includes('min-height: 44px'));
	});
});

describe('dashboard repo diagnostics sections', () => {
	it('gap rows open the modal and expand inline', () => {
		assert.ok(REPO.includes('data-gap-add'));
		assert.ok(
			REPO.includes('openAddRepoModal(b.dataset.gapAdd'),
		);
		assert.ok(!REPO.includes('data-gaps-config'));
		assert.ok(REPO.includes('data-gaps-toggle'));
		assert.ok(REPO.includes('diagCheckedAgo(d.generatedAt)'));
	});
});
