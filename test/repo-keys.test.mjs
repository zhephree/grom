import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	SOURCE_TAGS,
	isSourceTag,
	bareSourceTag,
	parseKeyedId,
	deriveKey,
	buildKeyTable,
	formatKeyedId,
	ambiguousBugError,
	holdersOfBugInOverview,
} from '../lib/repo-keys.mjs';

// grom-54: the issue-id grammar — keyed KEY-TT-N, qualified owner/repo#id,
// legacy bare. Shape, not casing: three tokens = keyed, two tokens with a
// known source prefix = bare. Display refresh grom-81: tags render uppercase
// (GH/GR/FJ/GL), `g` stays a parsing alias for `GR`. No GROM-123 sugar form
// exists; a bare grom-N stays the store id regardless of case.

describe('repo-keys grammar (grom-54)', () => {
	it('parses keyed, qualified, bare, and detail forms', () => {
		const keyed = parseKeyedId('MBED-GH-123');
		assert.equal(keyed.kind, 'keyed');
		assert.equal(keyed.key, 'MBED');
		assert.equal(keyed.sourceTag, 'gh');
		assert.equal(keyed.bareId, 'gh-123');

		// case-insensitive key + tag, gr + legacy g tags map to canonical bare ids
		assert.equal(parseKeyedId('grom-gr-81').key, 'GROM');
		assert.equal(parseKeyedId('grom-gr-81').sourceTag, 'gr');
		assert.equal(parseKeyedId('grom-gr-81').bareId, 'grom-81');
		assert.equal(parseKeyedId('GROM-g-81').sourceTag, 'gr');
		assert.equal(parseKeyedId('GROM-g-81').bareId, 'grom-81');
		assert.equal(parseKeyedId('MBED-FJ-12').bareId, 'forgejo-12');
		assert.equal(parseKeyedId('MBED-MO-987654').bareId, 'monday-987654');
		assert.equal(parseKeyedId('monday-987654').sourceTag, 'mo');
		// scan tails keep their own dashes
		assert.equal(parseKeyedId('MBED-scan-defects-1a2b').bareId, 'scan-defects-1a2b');

		const q = parseKeyedId('adafruit/asf4#gh-12');
		assert.equal(q.kind, 'qualified');
		assert.equal(q.repo, 'adafruit/asf4');
		assert.equal(q.bareId, 'gh-12');

		assert.equal(parseKeyedId('gh-12').kind, 'bare');
		assert.equal(parseKeyedId('grom-4').sourceTag, 'gr');
		assert.equal(parseKeyedId('forgejo-9').sourceTag, 'fj');
		assert.equal(parseKeyedId('bug_abc123').kind, 'detail');
		// raw survives on every parse
		assert.equal(parseKeyedId('MBED-GH-123').raw, 'MBED-GH-123');
	});

	it('rejects the sugar shape and unknown forms', () => {
		// GROM-123 is NOT a keyed ref (no source tag) — it stays the bare
		// store id, case-insensitively. No third interpretation exists.
		const s = parseKeyedId('GROM-123');
		assert.equal(s.kind, 'bare');
		assert.equal(s.sourceTag, 'gr');
		assert.equal(parseKeyedId('plain').kind, 'unknown');
		assert.equal(parseKeyedId('123').kind, 'unknown');
		assert.equal(parseKeyedId('A-gh-12').kind, 'unknown'); // 1-char key
		assert.equal(parseKeyedId('TOOLONGKEY-gh-12').kind, 'unknown'); // 6-char key
	});

	it('source tags and bare tag inference', () => {
		assert.deepEqual(SOURCE_TAGS, ['gh', 'gr', 'fj', 'gl', 'mo', 'scan']);
		assert.equal(isSourceTag('GH'), true);
		assert.equal(isSourceTag('GR'), true);
		assert.equal(isSourceTag('G'), true); // legacy alias — parses, never generated
		assert.equal(isSourceTag('GL'), true);
		assert.equal(isSourceTag('MYAP'), false);
		assert.equal(bareSourceTag('gh-42'), 'gh');
		assert.equal(bareSourceTag('grom-42'), 'gr');
		assert.equal(bareSourceTag('gl-42'), 'gl');
		assert.equal(bareSourceTag('bug_x'), null);
	});
});

describe('repo-keys derivation + table', () => {
	it('derives from the repo name, strips and truncates', () => {
		assert.equal(deriveKey('ARMmbed/mbedtls'), 'MBEDT');
		assert.equal(deriveKey('andrewleech/wiznet_ioLibrary_Driver'), 'WIZNE');
		assert.equal(deriveKey('zhephree/grom'), 'GROM');
		assert.equal(deriveKey('weird/_-'), null); // no alphanumerics left
	});

	it('explicit keys win; derived collisions drop the key for all holders', () => {
		const cfg = { repos: { 'acme/app': { key: 'MYAP' }, 'zhephree/grom': { key: 'GROM' } } };
		const t = buildKeyTable(['acme/app', 'zhephree/grom', 'ARMmbed/mbedtls', 'NordicSemiconductor/nrfx'], cfg);
		assert.equal(t.byRepo.get('acme/app'), 'MYAP');
		assert.equal(t.byRepo.get('zhephree/grom'), 'GROM');
		assert.equal(t.byRepo.get('ARMmbed/mbedtls'), 'MBEDT');
		assert.equal(t.byRepo.get('NordicSemiconductor/nrfx'), 'NRFX');
		assert.equal(t.byKey.get('MYAP'), 'acme/app');

		// two repos derive MBEDT with no explicit → both fall back
		const c = buildKeyTable(['a/mbedtls', 'b/mbedtls'], {});
		assert.equal(c.byRepo.has('a/mbedtls'), false);
		assert.equal(c.byRepo.has('b/mbedtls'), false);

		// derived colliding with an explicit key loses
		const d = buildKeyTable(['acme/app', 'other/myap'], { repos: { 'acme/app': { key: 'MYAP' } } });
		assert.equal(d.byRepo.has('other/myap'), false);

		// derived key equal to a source tag is dropped (GH reads as a tag)
		const e = buildKeyTable(['x/gh'], {});
		assert.equal(e.byRepo.has('x/gh'), false);
		// GR is reserved the same way (grom display tag)
		const e2 = buildKeyTable(['x/gr'], {});
		assert.equal(e2.byRepo.has('x/gr'), false);
	});

	it('formats canonical refs with and without a key', () => {
		const t = buildKeyTable(['acme/app'], { repos: { 'acme/app': { key: 'MYAP' } } });
		assert.equal(formatKeyedId('acme/app', 'gh-12', t), 'MYAP-GH-12');
		assert.equal(formatKeyedId('acme/app', 'grom-4', t), 'MYAP-GR-4');
		assert.equal(formatKeyedId('acme/app', 'forgejo-9', t), 'MYAP-FJ-9');
		assert.equal(formatKeyedId('acme/app', 'gl-12', t), 'MYAP-GL-12');
		assert.equal(formatKeyedId('acme/app', 'monday-9876', t), 'MYAP-MO-9876');
		assert.equal(formatKeyedId('acme/x', 'gh-12', buildKeyTable(['acme/x'], {})), 'acme/x#gh-12');
		// detail ids are already globally unique — never keyed
		assert.equal(formatKeyedId('acme/app', 'bug_x', t), 'bug_x');
		// scan ids stay bare even with a key (ephemeral, per-repo context);
		// keyed scan refs still parse (see grammar suite) — just not generated
		assert.equal(formatKeyedId('acme/app', 'scan-dead-code-ca86f0', t), 'scan-dead-code-ca86f0');
		assert.equal(formatKeyedId('acme/x', 'scan-dead-code-ca86f0', buildKeyTable(['acme/x'], {})), 'scan-dead-code-ca86f0');
	});
});

describe('repo-keys ambiguity helpers', () => {
	it('ambiguousBugError lists repos and sets AMBIGUOUS', () => {
		const e = ambiguousBugError('gh-42', ['o/one', 'o/two']);
		assert.equal(e.code, 'AMBIGUOUS');
		assert.deepEqual(e.repos, ['o/one', 'o/two']);
		assert.match(e.message, /gh-42 matches 2 repos/);
		assert.match(e.message, /o\/one, o\/two/);
		assert.match(e.message, /--repo|keyed/);
	});

	it('holdersOfBugInOverview collects every repo holding the id', () => {
		const ov = {
			repos: [
				{ repo: 'o/one', pendingBugs: [{ id: 'gh-42' }, { id: 'gh-43' }] },
				{ repo: 'o/two', pendingBugs: [{ id: 'gh-42' }] },
				{ repo: 'o/x', pendingBugs: [] },
			],
		};
		assert.deepEqual(holdersOfBugInOverview(ov, 'gh-42'), ['o/one', 'o/two']);
		assert.deepEqual(holdersOfBugInOverview(ov, 'gh-43'), ['o/one']);
		assert.deepEqual(holdersOfBugInOverview(ov, 'gh-99'), []);
		assert.deepEqual(holdersOfBugInOverview(null, 'gh-42'), []);
	});
});
