import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

describe('shell audit (GROM-55)', () => {
	let tmpCache;
	let exec;

	beforeEach(async () => {
		tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-shell-test-'));
		process.env.XDG_CACHE_HOME = tmpCache;
		// fresh import per tmp dir (exec reads env per call, but reimport keeps ALS clean)
		exec = await import(
			`../lib/exec.mjs?cache=${Date.now()}-${Math.random()}`
		);
	});

	it('redactArgs truncates long args and masks secrets', () => {
		const long = 'x'.repeat(600);
		const cases = [
			{
				args: [long],
				check: (r) => {
					assert.equal(r.truncated[0], true);
					const expectHash = crypto
						.createHash('sha256')
						.update(long)
						.digest('hex')
						.slice(0, 8);
					assert.equal(
						r.args[0],
						`<600 chars:sha256:${expectHash}…>`,
					);
				},
			},
			{
				args: ['--token', 'abc123'],
				check: (r) =>
					assert.deepEqual(r.args, ['--token', '[redacted]']),
			},
			{
				args: ['--api-key=secret123'],
				check: (r) =>
					assert.deepEqual(r.args, ['--api-key=[redacted]']),
			},
			{
				args: ['Bearer', 'tok123'],
				check: (r) =>
					assert.deepEqual(r.args, ['Bearer', '[redacted]']),
			},
			{
				args: ['git', 'remote', 'get-url', 'origin'],
				check: (r) => {
					assert.deepEqual(r.args, [
						'git',
						'remote',
						'get-url',
						'origin',
					]);
					assert.deepEqual(r.truncated, [false, false, false, false]);
				},
			},
		];
		for (const c of cases) c.check(exec.redactArgs('cmd', c.args));
	});

	it('execFileLogged preserves I/O and logs success + error with context', async () => {
		await exec.runWithShellContext(
			{ trigger: 'cli', repo: 'a/b' },
			async () => {
				const { stdout } = await exec.execFileLogged(
					'node',
					['-e', "process.stdout.write('hi')"],
					{},
				);
				assert.equal(stdout, 'hi');
			},
		);
		await exec.runWithShellContext(
			{ trigger: 'cli', repo: 'a/b' },
			async () => {
				await assert.rejects(() =>
					exec.execFileLogged('node', ['-e', 'process.exit(2)'], {}),
				);
			},
		);
		const { entries } = exec.readShellLog({ limit: 10 });
		assert.ok(entries.length >= 2);
		const [latest, prev] = entries;
		assert.equal(latest.repo, 'a/b');
		assert.equal(latest.trigger, 'cli');
		assert.equal(latest.exit, 2);
		assert.ok(latest.durationMs >= 0);
		assert.equal(prev.exit, 0);
	});

	it('spawnLogged logs on close, detached at spawn, and only exec.mjs touches child_process', async () => {
		await exec.runWithShellContext(
			{ trigger: 'task', taskId: 'tid-1', repo: 'o/r' },
			async () => {
				const child = exec.spawnLogged(
					'node',
					['-e', 'process.exit(0)'],
					{},
				);
				await new Promise((resolve) => child.once('close', resolve));
			},
		);
		await exec.runWithShellContext({ trigger: 'server' }, async () => {
			const child = exec.spawnLogged(
				'node',
				['-e', 'setTimeout(()=>{},5000)'],
				{ detached: true, stdio: 'ignore' },
			);
			child.unref();
			try {
				child.kill();
			} catch {}
		});
		const { entries } = exec.readShellLog({ limit: 10, repo: 'o/r' });
		assert.ok(entries.length >= 1);
		assert.equal(entries[0].taskId, 'tid-1');
		// grep guard: audit completeness — future direct imports fail here.
		// Covers static imports, dynamic import() (which evaded the old
		// `from 'node:child_process'` pattern), and require().
		const { stdout } = await execFileAsync(
			'grep',
			['-RE', `from ['"]node:child_process['"]|import\\(['"]node:child_process['"]\\)|require\\(['"]node:child_process['"]\\)|require\\(['"]child_process['"]\\)`, 'lib', 'bin'],
			{ cwd: process.cwd() },
		);
		const hits = stdout.trim().split('\n').filter(Boolean);
		assert.deepEqual(hits, [
			"lib/exec.mjs:import { execFile, spawn } from 'node:child_process';",
		]);
		// detached spawn was also logged
		const all = exec.readShellLog({ limit: 10 });
		assert.ok(all.entries.some((e) => e.detached === true));
		void spawn;
	});
});
