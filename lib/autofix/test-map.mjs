const RULES = [
	{ re: /^dashboard\//, cmd: null, reason: 'dashboard-only: no DOM harness covers dashboard/js — syntax-check changed files, no npm test' },
	{ re: /^lib\/scan\//, cmd: 'node --test test/scan-*.test.mjs test/detectors-*.test.mjs', reason: 'scan change' },
	{ re: /^lib\/autofix\//, cmd: 'node --test test/autofix-*.test.mjs test/worktree.test.mjs', reason: 'autofix change' },
	{ re: /^lib\/worktree\.mjs$/, cmd: 'node --test test/worktree.test.mjs test/autofix-*.test.mjs', reason: 'worktree change' },
	{ re: /^lib\/tasks\//, cmd: 'node --test test/tasks.test.mjs test/merge.test.mjs', reason: 'tasks change' },
	{ re: /^lib\/bugs\//, cmd: 'node --test test/bugs-*.test.mjs test/bug-close-reopen.test.mjs', reason: 'bugs change' },
	{ re: /^lib\/scm\//, cmd: 'node --test test/forgejo*.test.mjs test/close-scm-routing.test.mjs test/dashboard-pr*.test.mjs', reason: 'scm change' },
	{ re: /^dashboard\/styles\//, cmd: 'npm run format:check', reason: 'css-only change' },
];

export function selectTestCommand(changedFiles) {
	const files = (Array.isArray(changedFiles) ? changedFiles : []).filter(f => typeof f === 'string' && f.trim()).map(f => f.trim());
	if (!files.length) return { cmd: 'npm test', reason: 'unknown scope — full suite' };
	if (files.every(f => /^dashboard\//.test(f))) {
		const js = files.filter(f => f.endsWith('.js'));
		const checks = js.length ? `node --check ${js.join(' && node --check ')}` : null;
		return { cmd: checks || 'npm run format:check', reason: 'dashboard-only: syntax-check, no backend tests cover it' };
	}
	if (files.every(f => f.endsWith('.md'))) {
		return { cmd: null, reason: 'prose-only: no tests needed' };
	}
	const cmds = [];
	for (const { re, cmd, reason } of RULES) {
		if (!cmd) continue;
		if (files.some(f => re.test(f))) cmds.push(cmd);
	}
	const shared = files.some(f => /^(lib\/(config|state|discover|overview)\.mjs|lib\/server\.mjs)$/.test(f));
	if (shared || !cmds.length) return { cmd: 'npm test', reason: shared ? 'shared core touched — full suite' : 'unmapped area — full suite' };
	const uniq = [...new Set(cmds)];
	return { cmd: uniq.join(' '), reason: 'targeted by changed files' };
}

export function testSelectionPrompt() {
	return `Test selection (run MINIMAL, not full suite):
1. Run: git diff --name-only origin/main...HEAD (or main...HEAD)
2. Pick by changed files:
   - dashboard/** only → node --check each changed .js file. Do NOT run npm test (no DOM harness covers dashboard/js; full suite wastes ~55s).
   - *.md only → no tests.
   - lib/scan/** → node --test test/scan-*.test.mjs test/detectors-*.test.mjs
   - lib/autofix/** or lib/worktree.mjs → node --test test/autofix-*.test.mjs test/worktree.test.mjs
   - shared core (lib/config.mjs, lib/state.mjs, lib/discover.mjs, lib/overview.mjs, lib/server.mjs) or unmapped → npm test (full suite).
3. Escalate to npm test only if targeted fails or you touched shared core.`;
}
