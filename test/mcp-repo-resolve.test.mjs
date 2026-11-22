import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveRepoArg } from '../lib/resolve-repo.mjs';
import { listBugComments } from '../lib/mcp/handlers/bugs.mjs';
import { getPr } from '../lib/mcp/handlers/prs.mjs';

const config = {
	repos: {
		'acme/widgets': {},
		'other/widgets': {},
		'zhephree/grom': {},
		'acme/tagged': { key: 'TAGD' },
	},
	defaults: { bugs: 'github', scm: 'github' },
};
// overview + cwd are the nondeterministic fallbacks — unit tests opt out
const quiet = { overview: false, cwd: false };

describe('resolveRepoArg', () => {
	it('passes owner/name through untouched', async () => {
		assert.equal(await resolveRepoArg('acme/widgets', config, quiet), 'acme/widgets');
		assert.equal(await resolveRepoArg('unknown/repo', config, quiet), 'unknown/repo');
	});

	it('resolves bare names and keys when unambiguous', async () => {
		assert.equal(await resolveRepoArg('grom', config, quiet), 'zhephree/grom');
		assert.equal(await resolveRepoArg('GROM', config, quiet), 'zhephree/grom');
		assert.equal(await resolveRepoArg('tagd', config, quiet), 'acme/tagged');
	});

	it('fails loud on unknown or ambiguous bare names', async () => {
		await assert.rejects(
			() => resolveRepoArg('nope', config, quiet),
			(e) => e.code === 'BAD_ARGS' && /owner\/name/.test(e.message),
		);
		await assert.rejects(
			() => resolveRepoArg('widgets', config, quiet),
			(e) => e.code === 'AMBIGUOUS' && e.repos?.length === 2,
		);
	});

	it('uses the cwd checkout as tiebreak and last resort', async () => {
		assert.equal(await resolveRepoArg('widgets', config, { overview: false, cwdRepo: 'acme/widgets' }), 'acme/widgets');
		assert.equal(await resolveRepoArg('grom', { repos: {} }, { overview: false, cwdRepo: 'zhephree/grom' }), 'zhephree/grom');
	});
});

describe('mcp handlers resolve bare repo names', () => {
	it('list_bug_comments echoes the resolved owner/name', async () => {
		const cfg = { repos: { 'acme/widgets': {} }, defaults: { bugs: 'github', scm: 'github' } };
		// keep the overview fallback off the developer's real cache
		const prevCache = process.env.XDG_CACHE_HOME;
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-mcp-resolve-'));
		process.env.XDG_CACHE_HOME = tmp;
		try {
			const out = await listBugComments({ repo: 'widgets', id: 'scan-x' }, { config: cfg });
			assert.equal(out.repo, 'acme/widgets');
		} finally {
			if (prevCache === undefined) delete process.env.XDG_CACHE_HOME;
			else process.env.XDG_CACHE_HOME = prevCache;
			try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
		}
	});

	it('get_pr passes resolution before arg validation', async () => {
		const cfg = { repos: { 'acme/widgets': {} }, defaults: { bugs: 'github', scm: 'github' } };
		// if the bare name failed to resolve we would get owner/name instead
		await assert.rejects(() => getPr({ repo: 'widgets', number: 0 }, { config: cfg }), /positive integer/);
	});
});
