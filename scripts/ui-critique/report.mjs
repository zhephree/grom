// report.mjs — aggregate critique JSON sidecars into a markdown report.
// usage: node scripts/ui-critique/report.mjs [--dir <cacheDir>] [--out <mdPath>]
// Only the markdown report is committed; PNGs + JSON stay in XDG cache.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function loadCritiques(dir) {
	if (!fs.existsSync(dir)) return [];
	return fs.readdirSync(dir)
		.filter((f) => f.endsWith('.json') && !f.endsWith('.escalated.json'))
		.map((f) => {
			try {
				return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
			} catch {
				return null;
			}
		})
		.filter(Boolean);
}

export function scoreCells(critique) {
	const s = critique?.scores || {};
	const pick = (k) => (s[k] ?? s[k.toLowerCase()] ?? '—');
	return [pick('hierarchy'), pick('spacing'), pick('color'), pick('typography'), pick('a11y')];
}

export function renderMarkdown(critiques, { date, viewportNote }) {
	const lines = [];
	lines.push(`# UI Critique — ${date}${viewportNote ? ` (${viewportNote})` : ''}`);
	lines.push('');
	lines.push('| view | theme | H | S | C | T | A11y | top fix |');
	lines.push('|------|-------|---|---|---|---|------|---------|');
	const sorted = [...critiques].sort((a, b) => String(a.view).localeCompare(String(b.view)) || String(a.theme).localeCompare(String(b.theme)));
	for (const c of sorted) {
		if (c.needsReview) {
			lines.push(`| ${c.view} | ${c.theme} | — | — | — | — | — | needs manual review |`);
			continue;
		}
		const [h, s, col, t, a11y] = scoreCells(c.critique);
		const top = c.critique?.top3Fixes?.[0] || '—';
		lines.push(`| ${c.view} | ${c.theme} | ${h} | ${s} | ${col} | ${t} | ${a11y} | ${String(top).replace(/\|/g, '/').slice(0, 80)} |`);
	}
	lines.push('');
	for (const c of sorted) {
		lines.push(`## ${c.view} (${c.theme})`);
		lines.push('');
		if (c.needsReview) {
			lines.push('_Model returned non-JSON — needs manual review._');
			lines.push('');
			continue;
		}
		lines.push(`Model: \`${c.model}\` · png: \`${path.basename(c.png || '')}\``);
		if (c.tokens) lines.push(`Cost: ~$${Number(c.tokens.costUsd || 0).toFixed(4)} (${c.tokens.input} in / ${c.tokens.output} out)`);
		lines.push('');
		const issues = c.critique?.issues || [];
		if (issues.length) {
			lines.push('| severity | where | what | fix |');
			lines.push('|---|---|---|---|');
			for (const i of issues) {
				const cells = [i.severity, i.where, i.what, i.fix].map((v) => String(v || '—').replace(/\|/g, '/').replace(/\n/g, ' ').slice(0, 160));
				lines.push(`| ${cells.join(' | ')} |`);
			}
			lines.push('');
		}
		const wins = c.critique?.wins || [];
		if (wins.length) {
			lines.push(`Wins: ${wins.map((w) => String(w).slice(0, 120)).join('; ')}`);
			lines.push('');
		}
		const top3 = c.critique?.top3Fixes || [];
		if (top3.length) {
			lines.push('Top 3 fixes:');
			top3.forEach((f, i) => lines.push(`${i + 1}. ${String(f).slice(0, 200)}`));
			lines.push('');
		}
	}
	const total = sorted.reduce((sum, c) => sum + Number(c.tokens?.costUsd || 0), 0);
	lines.push(`---\nTotal estimated cost: $${total.toFixed(4)} · ${sorted.length} views · scores present: ${sorted.filter((c) => c.critique?.scores?.a11y != null).length}/${sorted.length} with a11y`);
	lines.push('');
	return lines.join('\n');
}

function defaultDir() {
	const cache = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
	return path.join(cache, 'grom/ui-critique', new Date().toISOString().slice(0, 10));
}

function isMain() {
	const here = new URL(import.meta.url).pathname;
	return process.argv[1] && path.resolve(process.argv[1]) === path.resolve(here);
}

if (isMain()) {
	let dir = null;
	let out = null;
	const argv = process.argv.slice(2);
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === '--dir') dir = argv[++i] || null;
		if (argv[i] === '--out') out = argv[++i] || null;
	}
	dir = dir || defaultDir();
	const critiques = loadCritiques(dir);
	if (!critiques.length) {
		console.error(`ERR no critique JSON in ${dir} — run critique.mjs first`);
		process.exit(1);
	}
	const date = path.basename(dir);
	const md = renderMarkdown(critiques, { date, viewportNote: 'both themes, 1440' });
	out = out || path.join(process.cwd(), `docs/brainstorms/ui-critique-${date}.md`);
	fs.writeFileSync(out, md);
	console.log(`wrote ${out} (${critiques.length} views)`);
}
