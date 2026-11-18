import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { THEMES, VIEWPORTS, MODELS, VIEW_REGISTRY, pngFilename, expandMatrix, estimateCostUsd, parseCommonArgs } from '../scripts/ui-critique/views.mjs';
import { parseCaptureArgs, resolveRoute, authHeaders, uiCacheDir } from '../scripts/ui-critique/capture.mjs';
import { parseCritiqueArgs, extractJson, isLowScore, buildUserText } from '../scripts/ui-critique/critique.mjs';
import { loadCritiques, scoreCells, renderMarkdown } from '../scripts/ui-critique/report.mjs';
import { getAgentConfig, buildAgentInvocation, withOneShotModel, withEphemeralSession } from '../lib/agent/index.mjs';

describe('ui-critique view matrix', () => {
	it('has 13 views', () => {
		assert.equal(VIEW_REGISTRY.length, 13);
	});
	it('covers queue, prs, repos, config, tasks, modals', () => {
		const keys = VIEW_REGISTRY.map((v) => v.key);
		for (const k of ['queue', 'prs-list', 'pr-detail', 'repos-list', 'repo-detail', 'tasks', 'modal-create-pr']) {
			assert.ok(keys.includes(k), `missing ${k}`);
		}
	});
	it('has 4 config views', () => {
		const cfg = VIEW_REGISTRY.filter((v) => v.key.startsWith('config-'));
		assert.equal(cfg.length, 4);
	});
	it('routes mirror router.js', () => {
		const byKey = Object.fromEntries(VIEW_REGISTRY.map((v) => [v.key, v.route]));
		assert.equal(byKey.queue, '/');
		assert.equal(byKey['prs-list'], '/prs');
		assert.equal(byKey['repos-list'], '/repos');
		assert.equal(byKey.tasks, '/tasks');
		assert.ok(byKey['pr-detail'].startsWith('/prs/'));
		assert.ok(byKey['config-discovery'].startsWith('/config/'));
	});
});

describe('ui-critique theme/viewport expansion', () => {
	it('both themes expands 13 to 26', () => {
		assert.equal(expandMatrix({ themes: ['light', 'dark'] }).length, 26);
	});
	it('single theme is 13', () => {
		assert.equal(expandMatrix({ themes: ['light'] }).length, 13);
	});
	it('--both-viewports doubles to 52', () => {
		assert.equal(expandMatrix({ themes: ['light', 'dark'], viewports: ['desktop', 'mobile'] }).length, 52);
	});
	it('--view filter narrows', () => {
		assert.equal(expandMatrix({ views: ['queue'], themes: ['light', 'dark'] }).length, 2);
	});
	it('rejects unknown view/theme/viewport', () => {
		assert.throws(() => expandMatrix({ views: ['nope'], themes: ['light'] }), /unknown view/);
		assert.throws(() => expandMatrix({ themes: ['neon'] }), /unknown theme/);
		assert.throws(() => expandMatrix({ viewports: ['huge'] }), /unknown viewport/);
	});
	it('png filenames encode view-width-theme', () => {
		assert.equal(pngFilename('queue', 'desktop', 'light'), 'queue-1440-light.png');
		assert.equal(pngFilename('queue', 'mobile', 'dark'), 'queue-375-dark.png');
	});
	it('parseCommonArgs defaults to both themes desktop', () => {
		const p = parseCommonArgs([]);
		assert.deepEqual(p.themes, ['light', 'dark']);
		assert.deepEqual(p.viewports, ['desktop']);
	});
});

describe('ui-critique capture helpers', () => {
	it('uiCacheDir respects XDG_CACHE_HOME', () => {
		const prev = process.env.XDG_CACHE_HOME;
		process.env.XDG_CACHE_HOME = '/tmp/xdg-test';
		assert.equal(uiCacheDir('2026-11-16'), '/tmp/xdg-test/grom/ui-critique/2026-11-16');
		if (prev === undefined) delete process.env.XDG_CACHE_HOME;
		else process.env.XDG_CACHE_HOME = prev;
	});
	it('resolveRoute swaps in real ids, falls back otherwise', () => {
		const open = VIEW_REGISTRY.find((v) => v.key === 'issue-open');
		assert.equal(resolveRoute(open, { bug: '/bugs/g-1' }), '/bugs/g-1');
		assert.equal(resolveRoute(open, {}), open.route);
		const pr = VIEW_REGISTRY.find((v) => v.key === 'pr-detail');
		assert.equal(resolveRoute(pr, { pr: '/prs/o/r/5' }), '/prs/o/r/5');
	});
	it('authHeaders empty without token', () => {
		const prev = process.env.GROM_TOKEN;
		delete process.env.GROM_TOKEN;
		assert.deepEqual(authHeaders(), { headers: {}, cookies: [] });
		if (prev !== undefined) process.env.GROM_TOKEN = prev;
	});
	it('parseCaptureArgs picks up out + base-url', () => {
		const o = parseCaptureArgs(['--view', 'queue', '--theme', 'light', '--out', '/tmp/x', '--base-url', 'http://127.0.0.1:9999']);
		assert.deepEqual(o.views, ['queue']);
		assert.deepEqual(o.themes, ['light']);
		assert.equal(o.out, '/tmp/x');
		assert.equal(o.baseUrl, 'http://127.0.0.1:9999');
	});
});

describe('ui-critique critique helpers', () => {
	it('extractJson parses raw, fenced, and embedded', () => {
		assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
		assert.deepEqual(extractJson('```json\n{"a":2}\n```'), { a: 2 });
		assert.deepEqual(extractJson('here you go {"a":3} done'), { a: 3 });
		assert.equal(extractJson('no json here'), null);
	});
	it('isLowScore flags <3', () => {
		assert.equal(isLowScore({ scores: { hierarchy: 4, spacing: 2 } }), true);
		assert.equal(isLowScore({ scores: { hierarchy: 4, spacing: 4 } }), false);
	});
	it('buildUserText includes view/viewport/theme', () => {
		const t = buildUserText({ viewKey: 'queue', viewport: 'desktop', theme: 'dark', tokens: ':root{}' });
		assert.ok(t.includes('queue') && t.includes('dark'));
	});
	it('full run on primary costs under $0.10', () => {
		// 26 PNGs x ~2k in + ~640 out on muse-spark-1.3 ($0.10/$0.20)
		const per = estimateCostUsd(MODELS.primary, 2000, 640);
		assert.ok(per * 26 < 0.1, `per-view ${per}, total ${per * 26}`);
	});
	it('free model costs $0', () => {
		assert.equal(estimateCostUsd(MODELS.free, 5000, 2000), 0);
	});
	it('parseCritiqueArgs --free swaps model', () => {
		assert.equal(parseCritiqueArgs(['--free']).model, MODELS.free);
		assert.equal(parseCritiqueArgs([]).model, MODELS.primary);
	});
	it('opencode invocation expands {model} (no literal leak)', () => {
		const agent = getAgentConfig('ui-critique/ui', { defaults: { agent: 'opencode' } });
		const withModel = withOneShotModel(agent, MODELS.primary);
		const { agent: withSession } = withEphemeralSession(withModel);
		const inv = buildAgentInvocation(withSession, { title: 't', prompt: 'p', worktree: '/tmp', model: MODELS.primary });
		assert.ok(!inv.args.some((a) => String(a).includes('{model}')), `leaked {model} in ${inv.args.join(' ')}`);
		assert.ok(inv.args.includes(MODELS.primary), 'model id present in args');
	});
});

describe('ui-critique report', () => {
	it('renders table + per-view sections', () => {
		const critiques = [
			{ view: 'queue', theme: 'light', model: MODELS.primary, png: '/x/queue-1440-light.png', critique: { scores: { hierarchy: 3, spacing: 2, color: 4, typography: 3, a11y: 2 }, issues: [{ severity: 'high', where: 'bulk bar', what: 'mixed gutters', fix: '8px grid' }], wins: ['clear P1'], top3Fixes: ['fix gutters', 'bump contrast', 'align headers'] }, tokens: { input: 1800, output: 600, costUsd: 0.0003 } },
		];
		const md = renderMarkdown(critiques, { date: '2026-11-16', viewportNote: 'both themes, 1440' });
		assert.ok(md.includes('| queue | light |'));
		assert.ok(md.includes('## queue (light)'));
		assert.ok(md.includes('bulk bar'));
	});
	it('marks needsReview rows', () => {
		const md = renderMarkdown([{ view: 'queue', theme: 'dark', needsReview: true }], { date: '2026-11-16' });
		assert.ok(md.includes('needs manual review'));
	});
	it('scoreCells tolerates missing scores', () => {
		assert.deepEqual(scoreCells({}), ['—', '—', '—', '—', '—']);
	});
	it('loadCritiques skips bad json', () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-crit-'));
		try {
			fs.writeFileSync(path.join(dir, 'a.json'), '{"view":"queue"}');
			fs.writeFileSync(path.join(dir, 'b.json'), 'not json');
			fs.writeFileSync(path.join(dir, 'a.escalated.json'), '{"view":"queue"}');
			const loaded = loadCritiques(dir);
			assert.equal(loaded.length, 1);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('ui-critique prompt', () => {
	it('rubric exists and demands JSON + file refs', () => {
		const p = fs.readFileSync(new URL('../scripts/ui-critique/prompt.md', import.meta.url), 'utf8');
		assert.ok(p.includes('JSON only'));
		assert.ok(p.includes('dashboard/styles'));
		assert.ok(p.includes('top3Fixes'));
	});
	it('THEMES + VIEWPORTS match dashboard', () => {
		assert.deepEqual(THEMES, ['light', 'dark']);
		assert.equal(VIEWPORTS.desktop.width, 1440);
		assert.equal(VIEWPORTS.mobile.width, 375);
	});
});
