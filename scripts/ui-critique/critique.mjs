// critique.mjs — send PNGs to a vision model, write JSON sidecars.
// usage: node scripts/ui-critique/critique.mjs [--model <id>] [--free] [--escalate] [--view queue,pr-detail] [--theme both] [--dir <cacheDir>]
// Never commits PNGs. One-shot opencode run with ephemeral session cleanup.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { MODELS, estimateCostUsd, parseCommonArgs } from './views.mjs';
import { getAgentConfig, buildAgentInvocation, withOneShotModel, withEphemeralSession, deleteOpencodeSession } from '../../lib/agent/index.mjs';

export function parseCritiqueArgs(argv) {
	const common = parseCommonArgs(argv);
	let model = MODELS.primary;
	let dir = null;
	let escalate = false;
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === '--model') model = argv[++i] || model;
		if (argv[i] === '--free') model = MODELS.free;
		if (argv[i] === '--escalate') escalate = true;
		if (argv[i] === '--dir') dir = argv[++i] || null;
	}
	return { ...common, model, dir, escalate };
}

export function loadPrompt() {
	const p = new URL('./prompt.md', import.meta.url).pathname;
	return fs.readFileSync(p, 'utf8');
}

export function loadTokensExcerpt(maxChars = 2000) {
	try {
		const p = path.join(process.cwd(), 'dashboard/styles/tokens.css');
		const raw = fs.readFileSync(p, 'utf8');
		return raw.slice(0, maxChars);
	} catch {
		return '';
	}
}

export function buildUserText({ viewKey, viewport, theme, tokens }) {
	return [
		`view=${viewKey} viewport=${viewport} theme=${theme}`,
		tokens ? `tokens.css excerpt:\n${tokens}` : '',
		'Respond JSON only.',
	].filter(Boolean).join('\n');
}

export function extractJson(raw) {
	if (!raw || typeof raw !== 'string') return null;
	// straight parse first
	try {
		return JSON.parse(raw);
	} catch {}
	// fenced block
	const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
	if (fence) {
		try {
			return JSON.parse(fence[1].trim());
		} catch {}
	}
	// bare object span
	const start = raw.indexOf('{');
	const end = raw.lastIndexOf('}');
	if (start !== -1 && end > start) {
		try {
			return JSON.parse(raw.slice(start, end + 1));
		} catch {}
	}
	return null;
}

export function isLowScore(critique) {
	try {
		const scores = Object.values(critique.scores || {});
		if (!scores.length) return false;
		return Math.min(...scores.map(Number)) < 3;
	} catch {
		return false;
	}
}

function runOpencode(prompt, model, timeoutMs = 120000) {
	return new Promise((resolve, reject) => {
		let agent;
		try {
			agent = getAgentConfig('ui-critique/ui', { defaults: { agent: 'opencode' } });
		} catch (e) {
			reject(e);
			return;
		}
		const withModel = withOneShotModel(agent, model);
		const { agent: withSession, sessionId } = withEphemeralSession(withModel, undefined, { model });
		const inv = buildAgentInvocation(withSession, { title: 'ui-critique', prompt, worktree: process.cwd(), model });
		execFile(inv.command, inv.args, { timeout: timeoutMs, cwd: process.cwd(), maxBuffer: 4 * 1024 * 1024 }, async (err, stdout, stderr) => {
			if (sessionId) await deleteOpencodeSession(sessionId).catch(() => {});
			if (err) {
				err.stderr = stderr;
				reject(err);
				return;
			}
			resolve(stdout);
		});
	});
}

export async function critiquePng({ pngPath, viewKey, viewport, theme, model }) {
	const prompt = loadPrompt();
	const tokens = loadTokensExcerpt();
	const userText = buildUserText({ viewKey, viewport, theme, tokens });
	// opencode run takes text; image path is passed so the model can read it.
	// Keep the preamble first — without it opencode enters its skill loop.
	const fullPrompt = `You are filling a template. No tools, no questions, no skill loop. Read the image at ${pngPath} and respond JSON only.\n\n${prompt}\n\n${userText}`;
	let raw;
	try {
		raw = await runOpencode(fullPrompt, model);
	} catch (e) {
		throw new Error(`model run failed for ${viewKey}-${theme}: ${e.message}`);
	}
	let parsed = extractJson(raw);
	if (!parsed) {
		// one retry with stricter suffix
		try {
			raw = await runOpencode(`${fullPrompt}\n\nRespond JSON only. No prose.`, model);
			parsed = extractJson(raw);
		} catch {}
	}
	if (!parsed) {
		return { view: viewKey, theme, viewport, model, png: pngPath, needsReview: true, raw: String(raw).slice(0, 2000) };
	}
	const inputTokens = Math.round((fullPrompt.length + 1500) / 4);
	const outputTokens = Math.round(JSON.stringify(parsed).length / 4);
	return {
		view: viewKey,
		theme,
		viewport,
		model,
		png: pngPath,
		critique: parsed,
		tokens: { input: inputTokens, output: outputTokens, costUsd: estimateCostUsd(model, inputTokens, outputTokens) },
	};
}

function defaultDir() {
	const cache = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
	const today = new Date().toISOString().slice(0, 10);
	return path.join(cache, 'grom/ui-critique', today);
}

function isMain() {
	const here = new URL(import.meta.url).pathname;
	return process.argv[1] && path.resolve(process.argv[1]) === path.resolve(here);
}

if (isMain()) {
	const opts = parseCritiqueArgs(process.argv.slice(2));
	const dir = opts.dir || defaultDir();
	const promptExists = fs.existsSync(path.join(dir));
	if (!promptExists) {
		console.error(`ERR no captures in ${dir} — run capture.mjs first`);
		process.exit(1);
	}
	const pngs = fs.readdirSync(dir).filter((f) => f.endsWith('.png'));
	const wanted = opts.views;
	const filtered = wanted && wanted.length
		? pngs.filter((f) => wanted.some((v) => f.startsWith(`${v}-`)))
		: pngs;
	// theme filter
	const themeFiltered = opts.themes.length === 2 ? filtered : filtered.filter((f) => opts.themes.some((t) => f.endsWith(`-${t}.png`)));
	let total = 0;
	for (const file of themeFiltered) {
		const m = file.match(/^(.+)-(\d+)-(light|dark)\.png$/);
		if (!m) continue;
		const [, viewKey, width, theme] = m;
		const viewport = width === '375' ? 'mobile' : 'desktop';
		const pngPath = path.join(dir, file);
		console.log(`critiquing ${file} with ${opts.model}...`);
		try {
			const result = await critiquePng({ pngPath, viewKey, viewport, theme, model: opts.model });
			const sidecar = path.join(dir, file.replace(/\.png$/, '.json'));
			fs.writeFileSync(sidecar, JSON.stringify(result, null, 2));
			total += result.tokens?.costUsd || 0;
			console.log(`wrote ${path.basename(sidecar)}`);
			if (opts.escalate && result.critique && isLowScore(result.critique)) {
				console.log(`low score — escalating ${file} to ${MODELS.escalate}`);
				const esc = await critiquePng({ pngPath, viewKey, viewport, theme, model: MODELS.escalate });
				fs.writeFileSync(sidecar.replace(/\.json$/, '.escalated.json'), JSON.stringify(esc, null, 2));
				total += esc.tokens?.costUsd || 0;
			}
		} catch (e) {
			console.warn(`WARN ${e.message}`);
		}
		await new Promise((r) => setTimeout(r, 1000));
	}
	console.log(`done. estimated cost $${total.toFixed(4)}`);
}
