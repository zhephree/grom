const HOT_PATTERNS = [
	/auth/i,
	/payment/i,
	/migration/i,
	/infra/i,
	/security/i,
	/deploy/i,
	/db\//i,
	/database/i,
	/\.env/i,
];

const MARKDOWN_RE = /\.md$/i;

export function isHotPath(file) {
	if (!file || typeof file !== 'string') return false;
	return HOT_PATTERNS.some((re) => re.test(file));
}

export function isMarkdownOnly(file) {
	if (!file || typeof file !== 'string') return false;
	return MARKDOWN_RE.test(file.trim());
}

export function scoreRisk(finding, repoPath, opts = {}) {
	const category = String(finding?.category || '').toLowerCase();
	const file = finding?.file || finding?.filePath || '';
	const factors = [];
	let score = 0;

	if (category === 'doc-drift') {
		score = 10;
		factors.push('doc-drift baseline low');
	} else if (category === 'dead-code') {
		score = 40;
		factors.push('dead-code baseline medium');
	} else if (category === 'security') {
		score = 60;
		factors.push('security baseline high');
	} else if (category === 'a11y') {
		score = 15;
		factors.push('a11y baseline low');
	} else if (category === 'defects') {
		score = 50;
		factors.push('defects baseline medium-high');
	} else {
		score = 40;
		factors.push('unknown category baseline medium');
	}

	const sev = normalizeSeverity(finding?.severity);
	if (sev === 'critical') {
		score = Math.max(score, 70);
		factors.push('severity critical → high');
	} else if (sev === 'high') {
		score += 20;
		factors.push('severity high +20');
	} else if (sev === 'medium') {
		score += 5;
		factors.push('severity medium +5');
	} else if (sev === 'low' || sev === 'info') {
		score -= 10;
		factors.push('severity ' + sev + ' -10');
	}

	if (isMarkdownOnly(file)) {
		score = Math.min(score, 15);
		factors.push('markdown-only → low');
	}

	const importerCount = opts.importerCount != null ? Number(opts.importerCount) : null;
	if (importerCount != null && Number.isFinite(importerCount)) {
		if (importerCount > 0) {
			score += Math.min(30, importerCount * 10);
			factors.push(`touches ${importerCount} importer${importerCount === 1 ? '' : 's'}`);
		} else {
			factors.push('touches 0 importers');
			score -= 5;
		}
	}

	const hot = opts.isHotPath != null ? !!opts.isHotPath : isHotPath(file);
	if (hot) {
		score += 30;
		factors.push('hot path (auth/payment/migration/infra)');
	}

	const hasTest = opts.hasAdjacentTest;
	if (hasTest === false) {
		score += 15;
		factors.push('no adjacent test');
	} else if (hasTest === true) {
		score -= 10;
		factors.push('adjacent test exists');
	}

	const fileCount = opts.fileCount != null ? Number(opts.fileCount) : 1;
	if (Number.isFinite(fileCount) && fileCount > 1) {
		score += Math.min(20, (fileCount - 1) * 10);
		factors.push(`${fileCount} files`);
	} else if (fileCount === 1) {
		factors.push('1 file');
	}

	const lineCount = opts.lineCount != null ? Number(opts.lineCount) : null;
	if (lineCount != null && Number.isFinite(lineCount)) {
		if (lineCount > 100) {
			score += 20;
			factors.push(`${lineCount} lines`);
		} else if (lineCount > 50) {
			score += 10;
			factors.push(`${lineCount} lines`);
		} else if (lineCount <= 10) {
			score -= 5;
			factors.push(`${lineCount} lines — small`);
		}
	}

	score = Math.max(0, Math.min(100, score));

	let risk;
	if (score <= 30) risk = 'low';
	else if (score <= 60) risk = 'medium';
	else risk = 'high';

	return { risk, score, factors };
}

export const SEVERITY_RANK = { info: 0, low: 1, medium: 2, high: 3, critical: 4 };

/**
 * Severity floor gate. Findings without a severity (doc-drift, dead-code, LLM
 * output that omitted it) pass — there is nothing to compare.
 */
export function meetsMinSeverity(severity, minSeverity) {
	const min = normalizeSeverity(minSeverity);
	if (!min) return true;
	const sev = normalizeSeverity(severity);
	if (!sev) return true;
	return SEVERITY_RANK[sev] >= SEVERITY_RANK[min];
}

export function normalizeSeverity(s) {
	if (s == null) return null;
	const v = String(s).trim().toLowerCase();
	return v === 'critical' || v === 'high' || v === 'medium' || v === 'low' || v === 'info' ? v : null;
}

const RISK_RANK = { low: 1, medium: 2, high: 3 };

export function normalizeRisk(r) {
	if (r == null) return null;
	const v = String(r).trim().toLowerCase();
	return v === 'low' || v === 'medium' || v === 'high' ? v : null;
}

export function isRiskAllowed(prRisk, threshold) {
	const t = String(threshold || '').trim().toLowerCase();
	if (!t || t === 'off') return false;
	const r = normalizeRisk(prRisk);
	if (!r) return false;
	if (!(t in RISK_RANK)) return false;
	return RISK_RANK[r] <= RISK_RANK[t];
}

export function parseRiskFooter(body) {
	if (!body || typeof body !== 'string') return null;
	const text = String(body);
	const re = /Risk:\s*(low|medium|high)\s*[—\-–]+\s*(.+)/gi;
	let last = null;
	let m;
	while ((m = re.exec(text)) !== null) {
		const risk = m[1].toLowerCase();
		let reason = String(m[2] || '').trim();
		reason = reason.replace(/^[*_\s]+/, '').replace(/[*_\s]+$/, '').trim();
		reason = reason.split('\n')[0].trim();
		if (reason.length > 160) reason = reason.slice(0, 157) + '...';
		if (risk && reason) last = { risk, reason };
	}
	return last;
}

export const PRIORITY_TIERS = ['P1', 'P2', 'P3'];
export const PRIORITY_LABELS = { P1: 'priority:high', P2: 'priority:medium', P3: 'priority:low' };

function clampTier(tier) {
	return Math.max(0, Math.min(PRIORITY_TIERS.length - 1, tier));
}

export function isSecurityFinding(finding) {
	const category = String(finding?.category || '').toLowerCase();
	return category === 'security' || finding?.isSecurityVulnerability === true;
}

/**
 * Deterministic severity -> priority. Severity leads; risk refines; a hot path
 * (auth/payment/migration/infra) floors at P2; low confidence demotes one tier
 * but never below P3. Security findings are always P1.
 */
export function derivePriorityForFinding(finding = {}) {
	const f = finding || {};
	const category = String(f.category || '').toLowerCase();
	const severity = normalizeSeverity(f.severity);
	const risk = normalizeRisk(f.risk);
	const confidence = String(f.confidence || '').toLowerCase();
	const file = f.file || f.filePath || '';

	let tier;
	if (severity === 'critical' || severity === 'high') tier = 0;
	else if (severity === 'medium') tier = 1;
	else if (severity === 'low' || severity === 'info') tier = 2;
	else if (category === 'security') tier = 0;
	else if (category === 'defects') tier = 1;
	else if (category === 'dead-code' || category === 'doc-drift' || category === 'a11y') tier = 2;
	else tier = 1;

	if (severity !== 'critical') {
		if (risk === 'high') tier = clampTier(tier - 1);
		else if (risk === 'low') tier = clampTier(tier + 1);
	}
	if (isHotPath(file)) tier = clampTier(Math.min(tier, 1));
	if (isSecurityFinding(f)) tier = 0;
	if (confidence === 'low' && tier > 0 && severity !== 'critical' && !isSecurityFinding(f)) tier = clampTier(tier + 1);
	return PRIORITY_TIERS[tier];
}

export function priorityLabelFor(priority) {
	return PRIORITY_LABELS[priority] || null;
}
