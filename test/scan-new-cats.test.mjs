import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { findSecurityCandidates } from '../lib/scan/detectors/security.mjs';
import { findA11yCandidates } from '../lib/scan/detectors/a11y.mjs';
import { findDefectCandidates } from '../lib/scan/detectors/defects.mjs';
import { isStdlib, isImportLine, isMemberAccess, getLanguageForFile, getLanguageForFence } from '../lib/scan/languages.mjs';
import { parseFindings, enrichFindings } from '../lib/scan/runner.mjs';
import { scoreRisk } from '../lib/scan/risk.mjs';
import { runDetectors } from '../lib/scan/daemon.mjs';

function mkTmp() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-newcats-'));
	fs.execSync ? null : null;
	return dir;
}

describe('security detector', () => {
	it('flags innerHTML sink with severity', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-sec-'));
		try {
			fs.writeFileSync(path.join(dir, 'a.js'), 'el.innerHTML = req.query.q;');
			const res = await findSecurityCandidates(dir, []);
			assert.ok(res.length >= 1);
			const f = res.find(r => r.file === 'a.js');
			assert.ok(f);
			assert.equal(f.severity, 'high');
			assert.ok(['medium', 'high'].includes(f.confidence));
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it('returns empty when clean', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-sec-clean-'));
		try {
			fs.writeFileSync(path.join(dir, 'b.js'), 'console.log("hello");');
			const res = await findSecurityCandidates(dir, []);
			assert.deepEqual(res, []);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('a11y detector', () => {
	it('flags img without alt with why + fix guidance', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-a11y-'));
		try {
			fs.writeFileSync(path.join(dir, 'p.html'), '<img src="x.png">');
			const res = await findA11yCandidates(dir, []);
			assert.ok(res.length >= 1);
			assert.equal(res[0].severity, 'medium');
			assert.ok(res[0].why && res[0].why.includes('Screen reader'), 'a11y finding must explain user impact');
			assert.ok(res[0].fixHint && res[0].fixHint.includes('alt='), 'a11y finding must suggest a fix');
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it('returns empty when labelled', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-a11y-clean-'));
		try {
			fs.writeFileSync(path.join(dir, 'q.html'), '<img src="x.png" alt="photo"><h1>t</h1><h2>s</h2>');
			const res = await findA11yCandidates(dir, []);
			assert.deepEqual(res, []);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('severity plumbing', () => {
	it('parse + enrich preserve valid severity, drop invalid', () => {
		const raw = JSON.stringify({ findings: [{ file: 'a.js', line: 1, summary: 'x', evidence: 'e', confidence: 'high', severity: 'critical' }, { file: 'b.js', line: 2, summary: 'y', evidence: 'e2', confidence: 'high', severity: 'bogus' }] });
		const parsed = parseFindings(raw);
		assert.equal(parsed[0].severity, 'critical');
		assert.ok(!('severity' in parsed[1]));
		const enriched = enrichFindings(parsed, { repo: 'o/r', category: 'security' });
		assert.equal(enriched[0].severity, 'critical');
		assert.ok(!('severity' in enriched[1]));
	});

	it('parse + enrich carry fixHint/testHint, missing stays undefined', () => {
		const raw = JSON.stringify({ findings: [
			{ file: 'a.js', line: 3, summary: 'unused foo', evidence: 'e', confidence: 'high', fixHint: 'Delete unused export foo', testHint: 'node --test test/a.test.mjs' },
			{ file: 'b.js', line: 4, summary: 'drift', evidence: 'e2', confidence: 'medium' },
		] });
		const parsed = parseFindings(raw);
		assert.equal(parsed[0].fixHint, 'Delete unused export foo');
		assert.equal(parsed[0].testHint, 'node --test test/a.test.mjs');
		assert.ok(!('fixHint' in parsed[1]));
		const enriched = enrichFindings(parsed, { repo: 'o/r', category: 'dead-code' });
		assert.equal(enriched[0].fixHint, 'Delete unused export foo');
		assert.ok(!('fixHint' in enriched[1]));
		// fingerprint stable with/without hints
		const noHint = enrichFindings([{ file: 'a.js', line: 3, summary: 'unused foo', evidence: 'different wording', confidence: 'high' }], { repo: 'o/r', category: 'dead-code' });
		assert.equal(noHint[0].fingerprint, enriched[0].fingerprint);
	});

	it('critical severity floors risk at high', () => {
		const { risk } = scoreRisk({ category: 'a11y', file: 'p.html', severity: 'critical' });
		assert.equal(risk, 'high');
		const low = scoreRisk({ category: 'security', file: 'a.js', severity: 'info' });
		assert.ok(['low', 'medium'].includes(low.risk));
	});
});

describe('daemon routes new detectors', () => {
	it('runDetectors dispatches security + a11y', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-route-'));
		try {
			fs.writeFileSync(path.join(dir, 'a.js'), 'el.innerHTML = x;');
			fs.writeFileSync(path.join(dir, 'p.html'), '<img src=x>');
			const sec = await runDetectors(dir, 'security', { ignorePatterns: [] });
			const a11y = await runDetectors(dir, 'a11y', { ignorePatterns: [] });
			assert.ok(sec.length >= 1);
			assert.ok(a11y.length >= 1);
			const defects = await runDetectors(dir, 'defects', { ignorePatterns: [] });
			assert.deepEqual(defects, []);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it('runDetectors dispatches defects for fail-open delete shape', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-route-def-'));
		try {
			fs.writeFileSync(path.join(dir, 'clean.js'), 'async function isWorktreeDir(p) { try { await x(); return true; } catch { return false; } }\nfs.rmSync(p, { recursive: true, force: true });');
			const defects = await runDetectors(dir, 'defects', { ignorePatterns: [] });
			assert.ok(defects.some(d => d.summary.includes('Fail-open probe')));
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('defects detector (generic)', () => {
	it('flags fail-open probe before destructive delete', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-def-'));
		try {
			fs.writeFileSync(path.join(dir, 'a.js'), 'async function probe(p) { try { await check(p); return true; } catch { return false; } }\nif (!probe) { fs.rmSync(p, { recursive: true, force: true }); }');
			const res = await findDefectCandidates(dir, []);
			assert.ok(res.some(r => r.summary.includes('Fail-open probe')));
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it('returns empty when clean', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-def-clean-'));
		try {
			fs.writeFileSync(path.join(dir, 'b.js'), 'export function add(a, b) { return a + b; }\n');
			const res = await findDefectCandidates(dir, []);
			assert.deepEqual(res, []);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('language registry (generic extension point)', () => {
	it('maps extensions/fences and filters stdlib/import/member', () => {
		assert.equal(getLanguageForFile('a.ts'), 'js');
		assert.equal(getLanguageForFile('app.py'), 'python');
		assert.equal(getLanguageForFence('TS'), 'js');
		assert.ok(isStdlib('js', 'console') && isStdlib('js', 'log'));
		assert.ok(!isStdlib('js', 'listBugs'));
		assert.ok(isImportLine('js', 'import { x } from "y";'));
		assert.ok(isMemberAccess('console.log(', 8));
		assert.ok(!isMemberAccess('log(', 0));
	});
});

describe('security dynamic import + doc-drift stdlib filter', () => {
	it('flags dynamic child_process import', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-sec-dyn-'));
		try {
			fs.writeFileSync(path.join(dir, 'n.js'), "const { execFileSync } = await import('node:child_process');\nexecFileSync('ls');");
			const res = await findSecurityCandidates(dir, []);
			assert.ok(res.some(r => r.summary.includes('Dynamic child_process')));
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
