// PR title/body generation (GH #126) — Approach B: enriched diff-only, manual Generate.
// Pure helpers (detectAutoCloses, buildPrGenPrompt, parsePrGenOutput) plus the
// one-shot orchestration (collectPrGenContext, runPrGen) shared by the server
// route. Models: prGenerateModel / issueGenerateModel, each falling back to
// defaults.agent + autofixModel. Templates: ~/.config/grom/templates/{pr,issues}.md.

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { getAgentConfig, buildAgentInvocation, withScanModel, withEphemeralSession, deleteOpencodeSession } from './agent/index.mjs';

export const PR_GEN_DIFF_MAX_CHARS = 15000;
export const PR_GEN_DIFF_MAX_LINES = 400;
export const PR_GEN_SNIPPET_MAX_CHARS = 2000;
export const PR_GEN_TIMEOUT_MS = 120000;
export const PR_GEN_COLLECT_TIMEOUT_MS = 8000;

// Head branch first, then the first closing keyword / bug id in the log.
// head "fix/bug_abc..." -> "Closes bug_..."; "feat/gh-42" -> "Closes #42";
// "fix/scan-..." -> "Closes scan-...". Log "Closes #123" wins over bare ids.
export function detectAutoCloses(head, logText) {
  const h = String(head || '');
  let m = h.match(/bug_[0-9a-f-]{8,}/i);
  if (m) return `Closes ${m[0]}`;
  m = h.match(/gh[-_]?(\d+)/i);
  if (m) return `Closes #${m[1]}`;
  m = h.match(/scan-[a-z0-9-]+/i);
  if (m) return `Closes ${m[0]}`;
  const log = String(logText || '');
  m = log.match(/\b(?:closes?|closed|closing|fix(?:es|ed)?|fixing|resolv(?:e|es|ed|ing))\s*:?\s*#(\d+)/i);
  if (m) return `Closes #${m[1]}`;
  m = log.match(/bug_[0-9a-f-]{8,}/i);
  if (m) return `Closes ${m[0]}`;
  m = log.match(/gh[-_]?(\d+)/i);
  if (m) return `Closes #${m[1]}`;
  return null;
}

// Prompt the agent stays one-shot: all context inline, JSON-only reply.
export function buildPrGenPrompt({ repo, head, base, log, stat, diff, snippet, autoCloses, truncated, template }) {
  const r = String(repo || '');
  const h = String(head || '');
  const b = String(base || '');
  const logText = String(log || '') || '(no commits ahead of base)';
  const statText = String(stat || '') || '(no stat)';
  const diffText = String(diff || '') || '(no diff available)';
  const snippetText = String(snippet || '') || '(no repo conventions found)';
  const closesLine = autoCloses ? `Footer: end the body with "${autoCloses}" on its own line.` : 'Footer: no auto-closes reference detected — do not invent one.';
  const truncNote = truncated ? '\nNote: the diff was truncated (400 lines / 15k chars) — focus on the visible part.' : '';
  const tmpl = String(template || '').trim();
  const bodySpec = tmpl
    ? `Template to follow for the body (use its headings/sections):\n---\n${tmpl}\n---\nFill it in from the diff/commits.`
    : 'Body sections: Summary (1-2 sentences), Changes (bullets from the diff), Testing (from the diff/commits, "not specified" if unknown).';
  return `Generate a pull request title and body for ${r}, branch "${h}" into "${base}".

Commits (git log --oneline, max 20):
${logText}

Diff stat:
${statText}

Diff (truncated to 15k chars / 400 lines):
${diffText}

Repo conventions (AGENTS.md / CLAUDE.md snippet):
${snippetText}
${truncNote}
${closesLine}

Return ONLY JSON {"title":"...","body":"..."}. Title ≤72 chars, imperative mood, no trailing period. ${bodySpec}`;
}

// Strip ``` fences, slice first {...}, JSON.parse, validate. Throws on garbage
// so the server can map to 500 PARSE_ERROR.
export function parsePrGenOutput(stdout) {
  const text = String(stdout || '').trim();
  if (!text) throw new Error('agent returned empty output');
  let jsonText = text;
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fence) jsonText = fence[1];
  const first = jsonText.indexOf('{');
  const last = jsonText.lastIndexOf('}');
  if (first !== -1 && last !== -1) jsonText = jsonText.slice(first, last + 1);
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (e) {
    throw new Error(`agent returned non-JSON: ${e.message}\nraw: ${text.slice(0, 500)}`);
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('agent returned non-JSON object');
  let title = String(parsed.title || '').trim();
  let body = parsed.body != null ? String(parsed.body) : '';
  // fallback: usable body but missing title — first line becomes the title
  if (!title && body.trim()) {
    title = body.trim().split('\n')[0].trim().slice(0, 120);
  }
  if (!title || title.length > 120) throw new Error('agent returned unusable title (want 1..120 chars)');
  return { title, body };
}

// Templates steer the body; missing/blank means the built-in sections.
export function buildIssueGenPrompt({ repo, title, snippet, template }) {
	const r = String(repo || '');
	const t = String(title || '');
	const snippetText = String(snippet || '') || '(no repo conventions found)';
	const tmpl = String(template || '').trim();
	const bodySpec = tmpl
		? `Template to follow for the body (use its headings/sections):\n---\n${tmpl}\n---\nFill it in from the title/context.`
		: 'Body sections: Description (what is wrong, 1-2 sentences), Expected vs actual (if inferable, else omit), Repro / context (short bullets or "not specified"). No invented specifics — mark unknowns as unknown.';
	return `Draft an issue body for ${r}. Issue title: "${t}".

Repo conventions (AGENTS.md / CLAUDE.md snippet):
${snippetText}

Return ONLY JSON {"body":"..."}. ${bodySpec}`;
}

// One-shot issue body draft from a title. Reuses the agent/timeout/session
// machinery of runPrGen via dependency injection-friendly shape.
export async function runIssueGen({ repo, title, repoPath, config, model } = {}, opts = {}) {
	const t0 = Date.now();
	const timeoutMs = resolveTimeoutMs(opts.timeoutMs);
	const cfg = config || {};
	const effectiveModel = model !== undefined ? model : getIssueGenerateModel(repo, cfg);
	let snippet = '';
	try {
		if (repoPath) {
			for (const name of ['AGENTS.md', 'CLAUDE.md']) {
				try {
					const p = path.join(repoPath, name);
					if (fs.existsSync(p)) { snippet = fs.readFileSync(p, 'utf8').slice(0, PR_GEN_SNIPPET_MAX_CHARS); break; }
				} catch {}
			}
		}
	} catch {}
	let template = null;
	try {
		const { getEffectiveIssueTemplate } = await import('./templates.mjs');
		if (opts.template !== undefined) template = opts.template;
		else template = getEffectiveIssueTemplate(repo);
	} catch {}
	const prompt = buildIssueGenPrompt({ repo, title, snippet, template });
	let agent = getAgentConfig(repo, cfg);
	if (effectiveModel) agent = withScanModel(agent, effectiveModel);
	const { agent: ephemeral, sessionId } = withEphemeralSession(agent);
	const invocation = buildAgentInvocation(ephemeral, {
		prompt, title: `issue-gen ${String(title || '').slice(0, 60)}`, worktree: repoPath || '', bugId: '', repo, issueId: '', model: effectiveModel || '',
	});
	const spawnFn = opts.spawnFn || ((inv) => spawnPrGenAgent(inv, timeoutMs));
	const deleteFn = opts.deleteSessionFn || ((id) => deleteOpencodeSession(id, { command: ephemeral.command, cwd: repoPath || undefined }));
	const agentT0 = Date.now();
	let raw;
	try {
		raw = await spawnFn(invocation);
	} finally {
		if (sessionId) {
			try { await deleteFn(sessionId); } catch {}
		}
	}
	const agentMs = Date.now() - agentT0;
	let bodyText = String(raw || '').trim();
	try {
		const fence = bodyText.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
		let jt = fence ? fence[1] : bodyText;
		const first = jt.indexOf('{'), last = jt.lastIndexOf('}');
		if (first !== -1 && last !== -1) jt = jt.slice(first, last + 1);
		const parsed = JSON.parse(jt);
		if (parsed && typeof parsed.body === 'string' && parsed.body.trim()) bodyText = parsed.body;
		else if (parsed && typeof parsed.title === 'string' && !bodyText) bodyText = parsed.title;
	} catch { /* raw text body is fine */ }
	return { body: bodyText, timings: { agentMs, totalMs: Date.now() - t0 } };
}
function resolveGenerateModel(repoFullName, config, key) {
	const perRepo = config?.repos?.[repoFullName]?.[key];
	if (typeof perRepo === 'string' && perRepo.trim()) return perRepo.trim();
	const def = config?.defaults?.[key];
	if (typeof def === 'string' && def.trim()) return def.trim();
	const perRepoAuto = config?.repos?.[repoFullName]?.autofixModel;
	if (typeof perRepoAuto === 'string' && perRepoAuto.trim()) return perRepoAuto.trim();
	const defAuto = config?.defaults?.autofixModel;
	if (typeof defAuto === 'string' && defAuto.trim()) return defAuto.trim();
	return null;
}
export function getPrGenerateModel(repoFullName, config) { return resolveGenerateModel(repoFullName, config, 'prGenerateModel'); }
export function getIssueGenerateModel(repoFullName, config) { return resolveGenerateModel(repoFullName, config, 'issueGenerateModel'); }
export function getPrGenModel(repoFullName, config) { return getPrGenerateModel(repoFullName, config); }

function readSnippet(repoPath) {
  if (!repoPath) return '';
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    try {
      const p = path.join(repoPath, name);
      if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8').slice(0, PR_GEN_SNIPPET_MAX_CHARS);
    } catch {}
  }
  return '';
}

// Cheap context for the one-shot prompt. Never throws — degrades to empties.
export async function collectPrGenContext({ repoPath, base, head, gitOpts = {} }) {
  const t0 = Date.now();
  const hasCheckout = !!(repoPath && fs.existsSync(repoPath) && fs.existsSync(path.join(repoPath, '.git')));
  if (!hasCheckout) {
    return { log: '', stat: '', diff: '', truncated: false, snippet: '', autoCloses: detectAutoCloses(head, ''), collectMs: Date.now() - t0 };
  }
  const { getBranchCommits, getBranchStat, getBranchDiff } = await import('./git/branches.mjs');
  const timeout = (p, ms) => Promise.race([p, new Promise((resolve) => setTimeout(() => resolve(null), ms))]);
  const [logRes, statRes, diffRes] = await Promise.all([
    timeout(getBranchCommits(repoPath, base, head, gitOpts).catch(() => ''), PR_GEN_COLLECT_TIMEOUT_MS),
    timeout(getBranchStat(repoPath, base, head, gitOpts).catch(() => ''), PR_GEN_COLLECT_TIMEOUT_MS),
    timeout(getBranchDiff(repoPath, base, head, gitOpts).catch(() => ({ diff: '', truncated: false })), PR_GEN_COLLECT_TIMEOUT_MS),
  ]);
  const log = typeof logRes === 'string' ? logRes : '';
  const stat = typeof statRes === 'string' ? statRes : '';
  const diffObj = diffRes && typeof diffRes === 'object' ? diffRes : { diff: '', truncated: false };
  const snippet = readSnippet(repoPath);
  return {
    log,
    stat,
    diff: diffObj.diff || '',
    truncated: !!diffObj.truncated,
    snippet,
    autoCloses: detectAutoCloses(head, log),
    collectMs: Date.now() - t0,
  };
}

function spawnPrGenAgent(invocation, timeoutMs = PR_GEN_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const child = spawn(invocation.command, invocation.args, { stdio: ['ignore', 'pipe', 'pipe'], cwd: invocation.cwd || undefined });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const done = (fn, val) => { if (!settled) { settled = true; clearTimeout(to); fn(val); } };
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => {
      const err = new Error(`agent spawn failed: ${e.message || e}`);
      if (e.code === 'ENOENT') err.code = 'PROVIDER_MISSING';
      done(reject, err);
    });
    child.on('close', (code) => {
      if (code !== 0 && !stdout) {
        const err = new Error(`agent exited ${code}: ${String(stderr || '').slice(0, 500)}`);
        return done(reject, err);
      }
      done(resolve, stdout || stderr);
    });
    const to = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
      setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 5000);
      const err = new Error(`agent timeout (${timeoutMs}ms)`);
      err.code = 'PR_GEN_TIMEOUT';
      done(reject, err);
    }, timeoutMs);
  });
}

function resolveTimeoutMs(optsTimeoutMs) {
  if (Number.isFinite(Number(optsTimeoutMs)) && Number(optsTimeoutMs) > 0) return Number(optsTimeoutMs);
  const env = Number(process.env.GROM_PR_GEN_TIMEOUT_MS);
  if (Number.isFinite(env) && env > 0) return env;
  return PR_GEN_TIMEOUT_MS;
}

// One-shot run: collect -> prompt -> spawn -> parse -> cleanup. spawnFn and
// deleteSessionFn are injectable for tests (same pattern as scan/runner.mjs).
export async function runPrGen({ repo, head, base, repoPath, config, model, gitOpts = {} } = {}, opts = {}) {
  const t0 = Date.now();
  const timeoutMs = resolveTimeoutMs(opts.timeoutMs);
  const cfg = config || {};
  const effectiveModel = model !== undefined ? model : getPrGenerateModel(repo, cfg);
  const collectFn = opts.collectFn || null;
  const ctx = collectFn
    ? await collectFn()
    : await collectPrGenContext({ repoPath, base, head, gitOpts });
  let template = null;
  try {
    const { getEffectivePrTemplate } = await import('./templates.mjs');
    if (opts.template !== undefined) template = opts.template;
    else template = getEffectivePrTemplate(repo);
  } catch {}
  const prompt = buildPrGenPrompt({ repo, head, base, log: ctx.log, stat: ctx.stat, diff: ctx.diff, snippet: ctx.snippet, autoCloses: ctx.autoCloses, truncated: ctx.truncated, template });
  // resolve agent: repo config wins, then defaults (same as autofix/scan)
  let agent = getAgentConfig(repo, cfg);
  if (effectiveModel) agent = withScanModel(agent, effectiveModel);
  const { agent: ephemeral, sessionId } = withEphemeralSession(agent);
  const invocation = buildAgentInvocation(ephemeral, {
    prompt, title: `pr-gen ${head} into ${base}`, worktree: repoPath || '', bugId: '', repo, issueId: ctx.autoCloses || '', model: effectiveModel || '',
  });
  const spawnFn = opts.spawnFn || ((inv) => spawnPrGenAgent(inv, timeoutMs));
  const deleteFn = opts.deleteSessionFn || ((id) => deleteOpencodeSession(id, { command: ephemeral.command, cwd: repoPath || undefined }));
  const agentT0 = Date.now();
  let raw;
  try {
    raw = await spawnFn(invocation);
  } finally {
    if (sessionId) {
      try { await deleteFn(sessionId); } catch {}
    }
  }
  const agentMs = Date.now() - agentT0;
  const { title, body } = parsePrGenOutput(raw);
  return {
    title, body,
    truncated: !!ctx.truncated,
    autoCloses: ctx.autoCloses || null,
    timings: { collectMs: ctx.collectMs ?? 0, agentMs, totalMs: Date.now() - t0 },
  };
}
