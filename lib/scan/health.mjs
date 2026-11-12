import fs from 'node:fs';
import path from 'node:path';
import { getXdgCacheHomeExported, getScanConfig } from '../config.mjs';
import { getScanPaths } from './store.mjs';

const TAIL_BYTES = 64 * 1024;
const MAX_LINES = 200;

// Matches the log shapes written by verifier.mjs logToFile():
//   jev verify custom failed endpoint=… model=… error=jev api 429: {…FreeUsageLimitError…}
//   verify fallback retry batch N with scan.model=… reason=…
//   fallback opencode batch N model=… completed
//   jev verify batch N model=… via=… yes=… no=… uncertain=…
//   verifier opencode batch N model=… yes=… no=…
const LINE_RE = /^\[(?<at>[^\]]+)\]\s+verifier:\s+(?<msg>.*)$/;

function tailLines(logPath, tailBytes = TAIL_BYTES, maxLines = MAX_LINES) {
	try {
		const st = fs.statSync(logPath);
		if (!st.isFile() || st.size === 0) return [];
		const start = Math.max(0, st.size - tailBytes);
		const fd = fs.openSync(logPath, 'r');
		try {
			const buf = Buffer.alloc(st.size - start);
			fs.readSync(fd, buf, 0, buf.length, start);
			let text = buf.toString('utf8');
			// drop a possibly-partial first line when we sliced mid-line
			if (start > 0) {
				const nl = text.indexOf('\n');
				if (nl !== -1) text = text.slice(nl + 1);
				else return [];
			}
			const lines = text.split('\n').filter(l => l.trim());
			return lines.slice(-maxLines);
		} finally {
			try { fs.closeSync(fd); } catch {}
		}
	} catch { return []; }
}

// Vendor-neutral: different harnesses gateways (OpenCode, OpenRouter, Vercel,
// direct TypeSafe, custom agents) all surface quota/auth failures differently.
// Classify on status codes + family phrases, never on one vendor's string.
const QUOTA_PHRASES = /free.?usage|free.?tier|free.?limit|quota|subscribe|upgrade.?plan|insufficient.?credit|out.?of.?credit|billing|rate.?limit|too many requests|capacity|overloaded/i;
const AUTH_PHRASES = /unauthori[sz]ed|invalid.?api.?key|invalid.?key|bad.?credentials|authentication|forbidden|access.?denied/i;
const MODEL_PHRASES = /unknown model|model_not_found|model not found|model.?unavailable|no such model/i;

export function classifyVerifierError(msg, status, body) {
	const hay = `${msg || ''} ${body || ''}`;
	if (status === 429 || /429|too many requests/i.test(hay)) {
		return QUOTA_PHRASES.test(hay) ? 'free_limit' : 'rate_limit';
	}
	if (status === 401 || status === 403 || AUTH_PHRASES.test(hay)) return 'unauthorized';
	if (status === 404 || MODEL_PHRASES.test(hay)) return 'model_not_found';
	if (/timeout|abort/i.test(hay)) return 'timeout';
	return 'other';
}

function parseKv(msg, key) {
	const m = String(msg).match(new RegExp(`${key}=([^\\s]+)`));
	return m ? m[1] : null;
}

function errorFromLine(msg) {
	const endpoint = parseKv(msg, 'endpoint');
	const model = parseKv(msg, 'model');
	// status may be embedded as `jev api 429`, `error 403`, `status 500`, or a bare 4xx/5xx
	const statusM = String(msg).match(/(?:api|error|status)[^\d]{0,10}([45]\d{2})/i) || String(msg).match(/\b([45]\d{2})\b/);
	const status = statusM ? parseInt(statusM[1], 10) : null;
	const errM = String(msg).match(/error=([\s\S]*)$/);
	const message = errM ? errM[1].slice(0, 300) : String(msg).slice(0, 300);
	return { endpoint, model, status, message, code: classifyVerifierError(msg, status, message) };
}

/**
 * Summarize recent verifier activity for one repo from its scan.log tail.
 * Never throws — returns a no-data shape when the log is missing/empty.
 */
export function readVerifierHealth(repoFullName, opts = {}) {
	const windowMs = opts.windowMs ?? 24 * 60 * 60 * 1000;
	const now = opts.now ?? Date.now();
	const cutoff = now - windowMs;
	let logPath = null;
	try { logPath = getScanPaths(repoFullName).logPath; } catch {}
	const empty = {
		repo: repoFullName, windowMs, totalAttempts: 0, jevAttempts: 0, fallbackAttempts: 0,
		fallbackRate: 0, consecutiveFailures: 0, uncertainFallbacks: 0,
		quotaHit: false, quotaCode: null, fallbackToPaid: false,
		fallbackModel: null, lastError: null, lastFallback: null, lastSuccessAt: null,
	};
	if (!logPath) return empty;
	const lines = tailLines(logPath, opts.tailBytes ?? TAIL_BYTES, opts.maxLines ?? MAX_LINES);
	let jevAttempts = 0, fallbackAttempts = 0, fallbackModel = null, uncertainFallbacks = 0;
	let lastError = null, lastFallback = null, lastSuccessAt = null, consecutiveFailures = 0;
	let inWindow = 0;
	for (const line of lines) {
		const m = line.match(LINE_RE);
		if (!m) continue;
		const at = Date.parse(m.groups.at);
		if (!Number.isFinite(at) || at < cutoff) continue;
		const msg = m.groups.msg;
		inWindow++;
		if (/jev verify .* failed|verifier opencode failed|fallback opencode failed|jev verify no key/.test(msg)) {
			jevAttempts++;
			consecutiveFailures++;
			lastError = { at: new Date(at).toISOString(), ...errorFromLine(msg) };
		} else if (/verify fallback retry/.test(msg)) {
			fallbackAttempts++;
			const fm = String(msg).match(/scan\.model=([^\s]+)/);
			if (fm) fallbackModel = fm[1];
			// uncertain-noul (and similar soft) fallbacks never log a failure
			// line — the retry reason is the only signal. Keep it so doctor /
			// banner can say why instead of "last: undefined".
			const rs = String(msg).match(/reason=([\s\S]*)$/);
			const reason = rs ? rs[1].trim().slice(0, 200) : '';
			lastFallback = { at: new Date(at).toISOString(), reason, model: fm ? fm[1] : null };
			if (/uncertain/i.test(reason)) uncertainFallbacks++;
		} else if (/jev verify batch|verifier opencode batch|fallback opencode batch .* completed/.test(msg)) {
			consecutiveFailures = 0;
			lastSuccessAt = new Date(at).toISOString();
			if (/fallback opencode batch/.test(msg)) {
				const fm = String(msg).match(/model=([^\s]+)/);
				if (fm) fallbackModel = fm[1];
			}
		}
	}
	const freeLimitHit = !!(lastError && lastError.code === 'free_limit');
	const rateLimitHit = !!(lastError && lastError.code === 'rate_limit');
	const totalAttempts = jevAttempts + fallbackAttempts;
	return {
		repo: repoFullName, windowMs, totalAttempts, jevAttempts, fallbackAttempts,
		fallbackRate: totalAttempts ? fallbackAttempts / totalAttempts : 0,
		consecutiveFailures,
		freeLimitHit, rateLimitHit,
		quotaHit: freeLimitHit || rateLimitHit,
		quotaCode: freeLimitHit ? 'free_limit' : rateLimitHit ? 'rate_limit' : null,
		// any non-free fallback model costs paid usage, whatever the provider
		fallbackToPaid: !!fallbackModel && !/free/i.test(fallbackModel),
		fallbackIsGo: !!fallbackModel && /^opencode-go\//i.test(fallbackModel),
		fallbackModel, uncertainFallbacks, lastError, lastFallback, lastSuccessAt,
	};
}

/**
 * Health for every scan-enabled repo with a non-null verifierModel.
 * Skips repos where scan is disabled or verifierModel is null (nothing to monitor).
 */
export function readAllVerifierHealth(config, opts = {}) {
	const perRepo = [];
	try {
		const repos = Object.keys(config?.repos || {});
		// include repos from scanRoots discovery? doctor only knows config repos;
		// scan cache dirs may include repos not in config — sweep those too.
		const seen = new Set(repos);
		try {
			const base = path.join(getXdgCacheHomeExported(), 'grom/scan');
			for (const d of fs.readdirSync(base)) {
				const full = d.replaceAll('__', '/');
				if (!seen.has(full)) { seen.add(full); repos.push(full); }
			}
		} catch {}
		for (const repo of repos) {
			let scanCfg = null;
			try { scanCfg = getScanConfig(repo, config); } catch {}
			if (scanCfg && (scanCfg.enabled === false || !scanCfg.verifierModel)) continue;
			const h = readVerifierHealth(repo, opts);
			if (h.totalAttempts === 0 && !h.lastSuccessAt) continue;
			perRepo.push(h);
		}
	} catch {}
	perRepo.sort((a, b) => Number(b.quotaHit) - Number(a.quotaHit) || b.fallbackAttempts - a.fallbackAttempts);
	const totalAttempts = perRepo.reduce((n, h) => n + h.totalAttempts, 0);
	const totalFallbacks = perRepo.reduce((n, h) => n + h.fallbackAttempts, 0);
	return {
		perRepo,
		summary: {
			totalAttempts, totalFallbacks,
			anyQuotaHit: perRepo.some(h => h.quotaHit),
			generatedAt: new Date().toISOString(),
		},
	};
}
