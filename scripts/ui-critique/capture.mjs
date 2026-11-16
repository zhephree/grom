// capture.mjs — Playwright live capture against grom dashboard.
// usage: node scripts/ui-critique/capture.mjs [--theme light|dark|both] [--viewport desktop|mobile|both] [--both-viewports] [--view queue,pr-detail] [--out <dir>] [--base-url http://127.0.0.1:4747]
// Writes PNGs to ~/.cache/grom/ui-critique/<YYYY-MM-DD>/ (XDG_CACHE_HOME respected).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { THEMES, VIEWPORTS, VIEW_REGISTRY, expandMatrix, pngFilename, parseCommonArgs } from './views.mjs';

export function cacheHome() {
	return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
}

export function uiCacheDir(dateStr) {
	const d = dateStr || new Date().toISOString().slice(0, 10);
	return path.join(cacheHome(), 'grom/ui-critique', d);
}

export function parseCaptureArgs(argv) {
	const common = parseCommonArgs(argv);
	let out = null;
	let baseUrl = 'http://127.0.0.1:4747';
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === '--out') out = argv[++i] || null;
		if (argv[i] === '--base-url') baseUrl = argv[++i] || baseUrl;
	}
	out = out || uiCacheDir();
	return { ...common, out, outDir: out, baseUrl };
}

export function authHeaders() {
	const token = process.env.GROM_TOKEN || '';
	if (!token) return { headers: {}, cookies: [] };
	return {
		headers: { Authorization: `Bearer ${token}` },
		cookies: [{ name: 'grom_token', value: token, domain: '127.0.0.1' }],
	};
}

async function tryResolveIds(baseUrl, auth) {
	// Best-effort: pull first bug/pr/repo from cached overview so detail
	// views point at something real. Never throws — falls back to list routes.
	try {
		const res = await fetch(`${baseUrl}/api/overview?cached=1`, { headers: auth.headers });
		if (!res.ok) return {};
		const data = await res.json();
		const bugs = data.bugs || data.queue || [];
		const prs = data.prs || data.openPRs || [];
		const repos = data.repos || [];
		const out = {};
		const bug = bugs.find((b) => b.id) || bugs[0];
		if (bug?.id) out.bug = `/bugs/${encodeURIComponent(bug.id)}`;
		const closed = bugs.find((b) => b.state === 'closed' || b.closed);
		if (closed?.id) out.bugClosed = `/bugs/${encodeURIComponent(closed.id)}`;
		else if (out.bug) out.bugClosed = out.bug;
		const pr = prs.find((p) => p.repo && p.number) || prs[0];
		if (pr?.repo && pr?.number) out.pr = `/prs/${pr.repo}/${pr.number}`;
		else if (pr?.repo && pr?.id) out.pr = `/prs/${pr.repo}/${pr.id}`;
		const repo = repos.find((r) => r.fullName || r.name);
		const full = repo?.fullName || repo?.name;
		if (full) out.repo = `/repos/${full}`;
		return out;
	} catch {
		return {};
	}
}

export function resolveRoute(view, ids) {
	if (view.key === 'issue-open' && ids.bug) return ids.bug;
	if (view.key === 'issue-closed' && ids.bugClosed) return ids.bugClosed;
	if (view.key === 'pr-detail' && ids.pr) return ids.pr;
	if (view.key === 'repo-detail' && ids.repo) return ids.repo;
	return view.route;
}

export async function setTheme(page, theme) {
	await page.evaluate((t) => {
		try {
			localStorage.setItem('grom:theme', t);
		} catch {}
		document.documentElement.dataset.theme = t;
		try {
			document.documentElement.style.colorScheme = t;
		} catch {}
	}, theme);
}

async function settle(page) {
	try {
		await page.waitForSelector('#app', { timeout: 4000 });
	} catch {}
	// overview fetch can lag (probeDeployedSha/listPRs race) — still a real
	// UI state worth critiquing, so screenshot regardless after a beat.
	await page.waitForTimeout(600);
}

async function openInteractions(page, view) {
	try {
		if (view.key === 'issue-open' || view.key === 'issue-closed') {
			const details = page.locator('.bug-timeline summary, details summary').first();
			if (await details.count()) await details.click({ timeout: 2000 }).catch(() => {});
		}
		if (view.key === 'pr-detail') {
			const toggle = page.locator('[data-diff-wrap]').first();
			if (await toggle.count()) await toggle.click({ timeout: 2000 }).catch(() => {});
		}
		if (view.modal) {
			const triggers = ['[data-open="create-pr"]', '#globalNewBtn', 'button:has-text("New PR")', 'button:has-text("Create PR")'];
			for (const sel of triggers) {
				const el = page.locator(sel).first();
				if (await el.count()) {
					await el.click({ timeout: 2000 }).catch(() => {});
					break;
				}
			}
			await page.waitForSelector('.modal:not(.is-hidden), .modal.is-open, .modal-box', { timeout: 3000 }).catch(() => {});
		}
	} catch {}
	await page.waitForTimeout(300);
}

export async function captureView(browser, entry, { outDir, baseUrl, ids }) {
	const vp = VIEWPORTS[entry.viewport] || VIEWPORTS.desktop;
	const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1 });
	const auth = authHeaders();
	if (auth.headers.Authorization) await page.setExtraHTTPHeaders(auth.headers);
	try {
		await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 8000 });
		await setTheme(page, entry.theme);
		if (auth.cookies.length) await page.context().addCookies(auth.cookies.map((c) => ({ ...c, path: '/', url: baseUrl })));
	} catch {}
	const route = resolveRoute(entry, ids);
	const url = baseUrl + route;
	try {
		await page.goto(url, { waitUntil: 'networkidle', timeout: 8000 });
	} catch {
		try {
			await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 8000 });
		} catch (e) {
			console.warn(`WARN ${entry.key} ${entry.theme}: nav failed (${e.message}), capturing anyway`);
		}
	}
	await settle(page);
	await openInteractions(page, entry);
	const filename = pngFilename(entry.key, entry.viewport, entry.theme);
	const filePath = path.join(outDir, filename);
	await page.screenshot({ path: filePath, fullPage: !entry.modal, type: 'png' });
	await page.close().catch(() => {});
	return { ...entry, route, png: filePath };
}

export async function runCapture({ themes, viewports, views, outDir, out, baseUrl }) {
	const dir = outDir || out;
	if (!dir) throw new Error('runCapture needs outDir — pass --out <dir>');
	const { default: sharp } = await import('sharp').catch(() => ({ default: null }));
	let playwright;
	try {
		playwright = await import('playwright');
	} catch {
		throw new Error('playwright not installed — run: npm i -D playwright && npx playwright install chromium');
	}
	const { chromium } = playwright;
	fs.mkdirSync(dir, { recursive: true });
	const matrix = expandMatrix({ views, themes, viewports });
	const auth = authHeaders();
	const ids = await tryResolveIds(baseUrl, auth);
	const browser = await chromium.launch();
	const results = [];
	try {
		for (const entry of matrix) {
			const r = await captureView(browser, entry, { outDir: dir, baseUrl, ids });
			// vision cost scales with pixels — downscale huge fullPage shots.
			try {
				const st = fs.statSync(r.png);
				if (st.size > 2.5 * 1024 * 1024 && sharp) {
					const tmp = r.png + '.small.png';
					await sharp(r.png).resize({ width: 1440, withoutEnlargement: true }).png().toFile(tmp);
					fs.renameSync(tmp, r.png);
				}
			} catch {}
			const size = fs.existsSync(r.png) ? fs.statSync(r.png).size : 0;
			console.log(`captured ${path.basename(r.png)} (${Math.round(size / 1024)}kb) ${r.route}`);
			results.push(r);
		}
	} finally {
		await browser.close().catch(() => {});
	}
	return results;
}

function isMain() {
	const here = new URL(import.meta.url).pathname;
	return process.argv[1] && path.resolve(process.argv[1]) === path.resolve(here);
}

if (isMain()) {
	const opts = parseCaptureArgs(process.argv.slice(2));
	runCapture(opts).then(
		(r) => console.log(`done: ${r.length} screenshots in ${opts.out}`),
		(e) => {
			console.error(`ERR ${e.message}`);
			process.exit(1);
		},
	);
}
