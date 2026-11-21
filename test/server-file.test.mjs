import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { makeReq } from './helpers/server.mjs';

// File view endpoints: GET /api/repos/:owner/:repo/file serves checkout
// text with traversal guard + binary/cap handling; POST /api/open-in-editor
// launches an allowlisted editor argv. Validation only — never execs an
// editor in tests (missing-file 404 fires before execFile).
describe('server file view routes', () => {
	let server;
	let port;
	let tmpDir;
	let checkout;
	let origConfig;
	let origCache;
	let origData;
	let req;

	before(async () => {
		origConfig = process.env.XDG_CONFIG_HOME;
		origCache = process.env.XDG_CACHE_HOME;
		origData = process.env.XDG_DATA_HOME;
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-file-test-'));
		checkout = path.join(tmpDir, 'repo');
		fs.mkdirSync(checkout, { recursive: true });
		execFileSync('git', ['init', '-q'], { cwd: checkout });
		fs.writeFileSync(
			path.join(checkout, 'hello.mjs'),
			'const a = 1;\nconst b = 2;\nconsole.log(a + b);\n',
		);
		fs.mkdirSync(path.join(checkout, 'sub'), { recursive: true });
		fs.writeFileSync(
			path.join(checkout, 'sub', 'deep.py'),
			'def f():\n    return 1\n',
		);
		fs.writeFileSync(
			path.join(checkout, 'blob.bin'),
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]),
		);
		// committed on main vs uncommitted worktree file (onDefaultBranch)
		execFileSync('git', ['checkout', '-q', '-b', 'main'], {
			cwd: checkout,
		});
		execFileSync('git', ['add', 'hello.mjs', path.join('sub', 'deep.py')], {
			cwd: checkout,
		});
		execFileSync(
			'git',
			[
				'-c',
				'user.email=t@t',
				'-c',
				'user.name=t',
				'commit',
				'-qm',
				'fixture',
			],
			{ cwd: checkout },
		);
		fs.writeFileSync(
			path.join(checkout, 'draft.mjs'),
			'const draft = true;\n',
		);

		const cfgDir = path.join(tmpDir, 'config');
		fs.mkdirSync(path.join(cfgDir, 'grom'), { recursive: true });
		fs.writeFileSync(
			path.join(cfgDir, 'grom/config.json'),
			JSON.stringify({
				scanRoots: [],
				hosts: {},
				serve: { host: '127.0.0.1', port: 0 },
				auth: { mode: 'off' },
				notify: 'auto',
				repos: { 'o/r': { path: checkout } },
				defaults: {
					bugs: 'grom',
					scm: 'github',
					agent: 'opencode',
					autoDiscover: false,
					maxAutoDiscovered: 50,
				},
			}),
		);
		process.env.XDG_CONFIG_HOME = cfgDir;
		process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
		process.env.XDG_DATA_HOME = path.join(tmpDir, 'data');
		delete process.env.GROM_TOKEN;

		const { createServer } = await import('../lib/server.mjs');
		server = createServer();
		await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
		port = server.address().port;
		req = makeReq(port);
	});

	after(() => {
		if (origConfig === undefined) delete process.env.XDG_CONFIG_HOME;
		else process.env.XDG_CONFIG_HOME = origConfig;
		if (origCache === undefined) delete process.env.XDG_CACHE_HOME;
		else process.env.XDG_CACHE_HOME = origCache;
		if (origData === undefined) delete process.env.XDG_DATA_HOME;
		else process.env.XDG_DATA_HOME = origData;
		return new Promise((resolve) => {
			server.close(resolve);
			try {
				fs.rmSync(tmpDir, { recursive: true, force: true });
			} catch {}
		});
	});

	it('serves file content with line echo and counts', async () => {
		const r = await req('GET', '/api/repos/o/r/file?path=hello.mjs&line=2');
		assert.equal(r.status, 200);
		assert.equal(r.json.repo, 'o/r');
		assert.equal(r.json.path, 'hello.mjs');
		assert.equal(r.json.line, 2);
		assert.ok(r.json.content.includes('const b = 2;'));
		assert.equal(r.json.totalLines, 4);
		assert.equal(r.json.truncated, false);
		assert.ok(r.json.root.endsWith('repo'), JSON.stringify(r.json.root));
		// committed fixture file is on main (fallback default, no origin)
		assert.equal(r.json.defaultBranch, 'main');
		assert.equal(r.json.onDefaultBranch, true);
	});

	it('flags worktree-only files as off the default branch', async () => {
		const r = await req(
			'GET',
			'/api/repos/o/r/file?path=' + encodeURIComponent('draft.mjs'),
		);
		assert.equal(r.status, 200);
		assert.equal(r.json.onDefaultBranch, false);
	});

	it('rejects traversal, absolute paths and missing files', async () => {
		const trav = await req(
			'GET',
			'/api/repos/o/r/file?path=' + encodeURIComponent('../secret.txt'),
		);
		assert.equal(trav.status, 400);
		assert.equal(trav.json.code, 'BAD_PATH');
		const abs = await req(
			'GET',
			'/api/repos/o/r/file?path=' + encodeURIComponent('/etc/passwd'),
		);
		assert.equal(abs.status, 400);
		assert.equal(abs.json.code, 'BAD_PATH');
		const missing = await req(
			'GET',
			'/api/repos/o/r/file?path=' + encodeURIComponent('nope.mjs'),
		);
		assert.equal(missing.status, 404);
		assert.equal(missing.json.code, 'NOT_FOUND');
		const dir = await req(
			'GET',
			'/api/repos/o/r/file?path=' + encodeURIComponent('sub'),
		);
		assert.equal(dir.status, 404);
	});

	it('refuses binary files', async () => {
		const r = await req(
			'GET',
			'/api/repos/o/r/file?path=' + encodeURIComponent('blob.bin'),
		);
		assert.equal(r.status, 415);
		assert.equal(r.json.code, 'BINARY');
	});

	it('returns NO_CHECKOUT for repos without a local path', async () => {
		const r = await req(
			'GET',
			'/api/repos/o/ghost/file?path=' + encodeURIComponent('a.mjs'),
		);
		assert.equal(r.status, 400);
		assert.equal(r.json.code, 'NO_CHECKOUT');
	});

	it('open-in-editor validates editor, path and existence', async () => {
		const unknown = await req('POST', '/api/open-in-editor', {
			repo: 'o/r',
			path: 'hello.mjs',
			line: 2,
			editor: 'emacs',
		});
		assert.equal(unknown.status, 400);
		assert.equal(unknown.json.code, 'EDITOR_UNKNOWN');
		assert.ok(
			unknown.json.editors.includes('vscode'),
			JSON.stringify(unknown.json),
		);
		const trav = await req('POST', '/api/open-in-editor', {
			repo: 'o/r',
			path: '../x.mjs',
			line: 1,
			editor: 'vscode',
		});
		assert.equal(trav.status, 400);
		assert.equal(trav.json.code, 'BAD_PATH');
		// missing file 404s before any execFile — safe to use a real editor name
		const nf = await req('POST', '/api/open-in-editor', {
			repo: 'o/r',
			path: 'nope.mjs',
			line: 1,
			editor: 'vscode',
		});
		assert.equal(nf.status, 404);
		assert.equal(nf.json.code, 'NOT_FOUND');
	});

	it('vendor handler serves committed twinkleplop dist, blocks traversal', async () => {
		const js = await req('GET', '/vendor/twinkleplop/javascript.js');
		assert.equal(js.status, 200);
		assert.ok(
			js.json._raw.includes('language'),
			(js.json._raw || '').slice(0, 120),
		);
		const css = await req('GET', '/vendor/twinkleplop/theme-github.css');
		assert.equal(css.status, 200);
		assert.ok(css.json._raw.includes('--twp-'));
		// every relative chunk a vendored module imports (e.g. core's
		// hashed verify-*.js) must exist in the vendor dir, or the browser
		// import silently falls back to plain text
		const vendorDir = path.join(
			path.dirname(fileURLToPath(import.meta.url)),
			'..',
			'dashboard/vendor/twinkleplop',
		);
		for (const f of fs.readdirSync(vendorDir)) {
			if (!f.endsWith('.js')) continue;
			const src = fs.readFileSync(path.join(vendorDir, f), 'utf8');
			const rels = [...src.matchAll(/["'](\.\/[^"']+\.js)["']/g)].map(
				(m) => m[1].slice(2),
			);
			for (const rel of new Set(rels)) {
				const r = await req('GET', `/vendor/twinkleplop/${rel}`);
				assert.equal(r.status, 200, `${f} imports ${rel} which 404s`);
			}
		}
		const trav = await req('GET', '/vendor/../server.mjs');
		assert.equal(trav.status, 404);
		const bad = await req('GET', '/vendor/twinkleplop/nope.js');
		assert.equal(bad.status, 404);
	});
});
