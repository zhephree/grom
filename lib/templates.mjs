import fs from 'node:fs';
import path from 'node:path';
import { getXdgConfigHomeExported } from './config.mjs';

export const TEMPLATES_DIR = path.join(getXdgConfigHomeExported(), 'grom/templates');
export const PR_TEMPLATE_FILE = path.join(TEMPLATES_DIR, 'pr.md');
export const ISSUES_TEMPLATE_FILE = path.join(TEMPLATES_DIR, 'issues.md');
export const TEMPLATE_MAX_CHARS = 50000;

function readTemplateFile(file) {
	try {
		if (!fs.existsSync(file)) return null;
		const raw = fs.readFileSync(file, 'utf8');
		const trimmed = String(raw || '').trim();
		return trimmed ? raw.slice(0, TEMPLATE_MAX_CHARS) : null;
	} catch { return null; }
}

function writeTemplateFile(file, content) {
	const text = String(content ?? '');
	if (!text.trim()) {
		try { if (fs.existsSync(file)) fs.unlinkSync(file); } catch {}
		return { ok: true, deleted: true };
	}
	if (text.length > TEMPLATE_MAX_CHARS) {
		const e = new Error(`template too large (max ${TEMPLATE_MAX_CHARS} chars)`);
		e.code = 'CONTENT_TOO_LARGE';
		throw e;
	}
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, text);
	fs.renameSync(tmp, file);
	return { ok: true };
}

export function getPrTemplate() { return readTemplateFile(PR_TEMPLATE_FILE); }
export function getIssueTemplate() { return readTemplateFile(ISSUES_TEMPLATE_FILE); }
// Built-in defaults — mirror the no-template sections in lib/pr-generate.mjs
// so the dashboard can prefill the editors with something concrete to edit.
// Generation itself is untouched: blank still means built-in.
export const DEFAULT_PR_TEMPLATE = '## Summary\n\n## Changes\n\n## Testing';
export const DEFAULT_ISSUES_TEMPLATE = '## Description\n\n## Expected vs actual\n\n## Repro';
export function savePrTemplate(content) { return writeTemplateFile(PR_TEMPLATE_FILE, content); }
export function saveIssueTemplate(content) { return writeTemplateFile(ISSUES_TEMPLATE_FILE, content); }

// v1: global-only. Per-repo override can slot in here later without callers changing.
export function getEffectivePrTemplate(_repo) { return getPrTemplate(); }
export function getEffectiveIssueTemplate(_repo) { return getIssueTemplate(); }
