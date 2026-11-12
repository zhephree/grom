import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyVerifierError, readVerifierHealth } from '../lib/scan/health.mjs';
import { getScanPaths } from '../lib/scan/store.mjs';

const created = [];
after(() => {
	for (const repo of created) {
		try { fs.rmSync(getScanPaths(repo).dir, { recursive: true, force: true }); } catch {}
	}
});

function writeLog(repo, lines) {
	created.push(repo);
	const { logPath, dir } = getScanPaths(repo);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(logPath, lines.join('\n') + '\n');
	return logPath;
}

describe('scan verifier health', () => {
	it('classifies quota, auth, model, timeout, other across vendors', () => {
		// opencode free tier
		assert.equal(classifyVerifierError('jev api 429: {"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached"}}', 429, ''), 'free_limit');
		// generic gateway 429 with quota language (openrouter-style)
		assert.equal(classifyVerifierError('request failed', 429, '{"error":{"message":"Rate limit exceeded for free models. Please add credits or upgrade."}}'), 'free_limit');
		// bare 429 without quota language is rate limiting, not quota
		assert.equal(classifyVerifierError('jev api 429: slow down', 429, ''), 'rate_limit');
		assert.equal(classifyVerifierError('jev opencode 401', 401, ''), 'unauthorized');
		assert.equal(classifyVerifierError('request failed', 403, '{"error":"Invalid API key"}'), 'unauthorized');
		assert.equal(classifyVerifierError('jev custom model_not_found', null, ''), 'model_not_found');
		assert.equal(classifyVerifierError('request failed', 404, '{"error":"No such model: foo"}'), 'model_not_found');
		assert.equal(classifyVerifierError('jev custom error: agent timeout (30000ms)', null, ''), 'timeout');
		assert.equal(classifyVerifierError('weird explosion', null, ''), 'other');
	});

	it('detects free-limit hit + fallback to Go model', () => {
		const repo = 'health/free-' + Date.now();
		const now = new Date().toISOString();
		writeLog(repo, [
			`[${now}] verifier: jev verify custom failed endpoint=https://opencode.ai/zen/v1/systemone model=jev-1.13-free error=jev api 429: {"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached"}}`,
			`[${now}] verifier: verify fallback retry batch 5 with scan.model=opencode-go/muse-spark-1.2-contributor#low reason=jev custom error`,
			`[${now}] verifier: fallback opencode batch 5 model=opencode-go/muse-spark-1.2-contributor#low completed`,
		]);
		const h = readVerifierHealth(repo);
		assert.equal(h.quotaHit, true);
		assert.equal(h.quotaCode, 'free_limit');
		assert.equal(h.lastError.code, 'free_limit');
		assert.equal(h.lastError.model, 'jev-1.13-free');
		assert.equal(h.fallbackAttempts, 1);
		assert.equal(h.fallbackModel, 'opencode-go/muse-spark-1.2-contributor#low');
		assert.equal(h.fallbackToPaid, true);
		assert.equal(h.fallbackIsGo, true);
		assert.equal(h.consecutiveFailures, 0); // success line resets
	});

	it('counts consecutive failures and ignores stale lines', () => {
		const repo = 'health/stale-' + Date.now();
		const old = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
		const now = new Date().toISOString();
		writeLog(repo, [
			`[${old}] verifier: jev verify custom failed endpoint=https://x model=jev-1.13-free error=jev api 429: FreeUsageLimitError old`,
			`[${now}] verifier: jev verify custom failed endpoint=https://x model=jev-1.13 error=jev api 500: boom`,
			`[${now}] verifier: jev verify custom failed endpoint=https://x model=jev-1.13 error=jev api 500: boom2`,
		]);
		const h = readVerifierHealth(repo);
		assert.equal(h.quotaHit, false); // stale free-limit outside 24h window ignored
		assert.equal(h.quotaCode, null);
		assert.equal(h.consecutiveFailures, 2);
		assert.equal(h.lastError.code, 'other');
		assert.equal(h.fallbackToPaid, false);
	});

	it('missing log returns no-data without throwing', () => {
		const h = readVerifierHealth('health/never-existed-' + Date.now());
		assert.equal(h.totalAttempts, 0);
		assert.equal(h.quotaHit, false);
		assert.equal(h.lastError, null);
	});

	it('paid jev success is healthy', () => {
		const repo = 'health/paid-' + Date.now();
		const now = new Date().toISOString();
		writeLog(repo, [
			`[${now}] verifier: jev verify batch 5 model=jev-1.13 via=custom:https://opencode.ai/zen/v1/systemone yes=2 no=3 uncertain=0`,
		]);
		const h = readVerifierHealth(repo);
		assert.equal(h.quotaHit, false);
		assert.equal(h.consecutiveFailures, 0);
		assert.ok(h.lastSuccessAt);
	});

	it('uncertain-noul fallbacks are tracked via retry reason', () => {
		const repo = 'health/uncertain-' + Date.now();
		const now = new Date().toISOString();
		writeLog(repo, [
			`[${now}] verifier: verify fallback retry batch 5 with scan.model=opencode-go/muse-spark-1.2-contributor#low reason=jev custom uncertain noul in batch`,
			`[${now}] verifier: fallback opencode batch 5 model=opencode-go/muse-spark-1.2-contributor#low completed`,
		]);
		const h = readVerifierHealth(repo);
		assert.equal(h.quotaHit, false);
		assert.equal(h.lastError, null);
		assert.equal(h.uncertainFallbacks, 1);
		assert.equal(h.lastFallback.reason, 'jev custom uncertain noul in batch');
		assert.equal(h.fallbackToPaid, true);
	});

	it('non-opencode harness: bare 429 is rate_limit, non-Go fallback is paid', () => {
		const repo = 'health/gateway-' + Date.now();
		const now = new Date().toISOString();
		writeLog(repo, [
			`[${now}] verifier: jev verify custom failed endpoint=https://openrouter.ai/api/alpha/decisions model=typesafe/jev-1.13 error=jev api 429: {"error":{"message":"slow down","code":429}}`,
			`[${now}] verifier: verify fallback retry batch 5 with scan.model=anthropic/claude-haiku-4.5 reason=jev custom error`,
		]);
		const h = readVerifierHealth(repo);
		assert.equal(h.lastError.code, 'rate_limit');
		assert.equal(h.quotaCode, 'rate_limit');
		assert.equal(h.quotaHit, true);
		assert.equal(h.fallbackToPaid, true);
		assert.equal(h.fallbackIsGo, false);
	});

	it('survives mid-line tail slice', () => {
		const repo = 'health/slice-' + Date.now();
		created.push(repo);
		const { logPath, dir } = getScanPaths(repo);
		fs.mkdirSync(dir, { recursive: true });
		const now = new Date().toISOString();
		const line = `[${now}] verifier: jev verify batch 5 model=jev-1.13 via=custom:https://x yes=5 no=0 uncertain=0\n`;
		fs.writeFileSync(logPath, 'x'.repeat(70000) + '\n' + line);
		const h = readVerifierHealth(repo);
		assert.ok(h.lastSuccessAt); // partial first line skipped, real line parsed
	});
});
