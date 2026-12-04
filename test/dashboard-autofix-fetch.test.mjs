import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// grom-71: speculative per-id autofix fetches 404'd for jobless bugs —
// two per 5s tick per open PR view, one per opened bug view. The list
// endpoint is the discovery door; per-id fetches must be gated on it.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JS_DIR = path.join(__dirname, '..', 'dashboard/js');
const read = (f) => fs.readFileSync(path.join(JS_DIR, f), 'utf8');

describe('dashboard autofix list-first fetch (grom-71)', () => {
	it('PR runner lists before it details', () => {
		const js = read('pr-detail.js');
		const fetchJob = js.slice(
			js.indexOf('async function fetchJob()'),
			js.indexOf('async function refresh()'),
		);
		assert.ok(fetchJob.length > 100, 'fetchJob must exist in the runner');
		const listAt = fetchJob.indexOf("fetch('/api/autofix')");
		const detailAt = fetchJob.indexOf('`/api/autofix/${encodeURIComponent(id)}`');
		assert.ok(listAt !== -1 && detailAt !== -1, 'both fetches present');
		assert.ok(
			listAt < detailAt,
			'list fetch must precede per-id detail fetches',
		);
		assert.ok(
			fetchJob.includes('known && !known.has(id)'),
			'per-id fetch must be gated on list membership',
		);
	});

	it('bug poll skips jobless bugs once the running set is primed', () => {
		const js = read('bug-detail.js');
		assert.ok(
			js.includes('S._autofixPrimed'),
			'open must consult the primed running set before probing',
		);
		assert.ok(
			js.includes('S.autofixRunning.has(bug.id)'),
			'known runs must still poll',
		);
		const auto = read('autofix.js');
		assert.ok(
			auto.includes('S._autofixPrimed = true'),
			'reconcile must mark the set primed',
		);
	});
});
