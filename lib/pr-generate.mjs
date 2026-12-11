// PR title/body generation (GH #126) — Approach B: enriched diff-only, manual Generate.
// Pure helpers (detectAutoCloses, buildPrGenPrompt, parsePrGenOutput) plus the
// one-shot orchestration (collectPrGenContext, runPrGen) shared by the server
// route. Models: prGenerateModel / issueGenerateModel, each falling back to
// defaults.agent + autofixModel. Templates: ~/.config/grom/templates/{pr,issues}.md.

import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawnLogged as spawn } from './exec.mjs';
import { getAgentConfig, buildAgentInvocation, withOneShotModel, withEphemeralSession, deleteOpencodeSession } from './agent/index.mjs';

const PR_GEN_DIFF_MAX_CHARS = 2000;
const PR_GEN_DIFF_MAX_LINES = 200;
export const PR_GEN_LOG_MAX_LINES = 5;
export const PR_GEN_SNIPPET_MAX_CHARS = 2000;
// Issue bodies only need the section headings/tone from conventions — the dev
// instructions in AGENTS.md are dead weight on every Generate click.
const ISSUE_GEN_SNIPPET_MAX_CHARS = 900;
export const PR_GEN_TIMEOUT_MS = 120000;
export const PR_GEN_COLLECT_TIMEOUT_MS = 8000;

// Result cache (5min TTL): same content + template + model + agent -> same draft.
// Repeat Generate clicks return instantly without spawning the agent. Keyed on
// content hash, so any real change re-runs. Shared by pr + issue generation.
const resultCache = new Map();
const RESULT_CACHE_TTL_MS = 5 * 60 * 1000;
function resultKey({ repo, head, base, diff, log, template, model, agent }) {
	return crypto.createHash('sha256').update([repo, head, base, diff, log, template, model, agent].join('\0')).digest('hex');
}

// Head branch first, then the first closing keyword / bug id in the log.
// head "fix/bug_abc..." -> "Closes bug_..."; "feat/gh-42"/"feat/gl-7" -> "Closes #N";
// "fix/scan-..." -> "Closes scan-...". Log "Closes #123" wins over bare ids.
export function detectAutoCloses(head, logText) {
  const h = String(head || '');
  let m = h.match(/bug_[0-9a-f-]{8,}/i);
  if (m) return `Closes ${m[0]}`;
  m = h.match(/gh[-_]?(\d+)/i);
  if (m) return `Closes #${m[1]}`;
  m = h.match(/gl[-_]?(\d+)/i);
  if (m) return `Closes #${m[1]}`;
  m = h.match(/scan-[a-z0-9-]+/i);
  if (m) return `Closes ${m[0]}`;
  m = h.match(/grom[-_]?(\d+)/i);
  if (m) return `Closes grom-${m[1]}`;
  const log = String(logText || '');
  m = log.match(/\b(?:closes?|closed|closing|fix(?:es|ed)?|fixing|resolv(?:e|es|ed|ing))\s*:?\s*grom-(\d+)/i);
  if (m) return `Closes grom-${m[1].toLowerCase()}`;
  m = log.match(/\b(?:closes?|closed|closing|fix(?:es|ed)?|fixing|resolv(?:e|es|ed|ing))\s*:?\s*#(\d+)/i);
  if (m) return `Closes #${m[1]}`;
  m = log.match(/bug_[0-9a-f-]{8,}/i);
  if (m) return `Closes ${m[0]}`;
  m = log.match(/gh[-_]?(\d+)/i);
  if (m) return `Closes #${m[1]}`;
  m = log.match(/gl[-_]?(\d+)/i);
  if (m) return `Closes #${m[1]}`;
  m = log.match(/grom[-_]?(\d+)/i);
  if (m) return `Closes grom-${m[1]}`;
  return null;
}

// Prompt the agent stays one-shot: all context inline, JSON-only reply.
export function buildPrGenPrompt({ repo, head, base, log, stat, diff, snippet, autoCloses, truncated, template }) {
  const r = String(repo || '');
  const h = String(head || '');
  const b = String(base || '');
  const logText = String(log || '').split('\n').slice(0, PR_GEN_LOG_MAX_LINES).join('\n') || '(no commits ahead of base)';
  const statText = String(stat || '') || '(no stat)';
  const diffText = String(diff || '') || '(no diff available)';
  const snippetText = String(snippet || '') || '(no repo conventions found)';
  const closesLine = autoCloses ? `Footer: end the body with "${autoCloses}" on its own line.` : 'Footer: no auto-closes reference detected — do not invent one.';
  const truncNote = truncated ? '\nNote: the diff was truncated — focus on the visible part.' : '';
  const tmpl = String(template || '').trim();
  const bodySpec = tmpl
    ? `Template to follow for the body (use its headings/sections):\n---\n${tmpl}\n---\nFill it in from the diff/commits.`
    : 'Body sections: Summary (1-2 sentences), Changes (bullets from the diff), Testing (from the diff/commits, "not specified" if unknown). Closes: from the branch name and commit messages, determine whether this PR closes any bugs (bug_ ids, grom-N / gh-N / gl-N, scan- ids, or Closes #N references) — if so, end the body with the matching `Closes ...` line on its own line, otherwise omit it (never invent bug ids).';
  // stat is redundant when the diff itself is small — drop it to save tokens
  const statBlock = (diffText.length < PR_GEN_DIFF_MAX_CHARS && diffText !== '(no diff available)') ? '' : `Diff stat:\n${statText}\n\n`;
  return `Do not use any tools, skills, or subagents. Do not ask questions. Read only the text below and return ONLY the JSON object — no other output.
Generate a pull request title and body for ${r}, branch "${h}" into "${base}".

Commits (git log --oneline, max ${PR_GEN_LOG_MAX_LINES}):
${logText}

${statBlock}Diff (truncated to ${PR_GEN_DIFF_MAX_CHARS} chars):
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
	return `Do not use any tools, skills, or subagents. Do not ask questions. Read only the text below and return ONLY the JSON object — no other output.
Draft an issue body for ${r}. Issue title: "${t}".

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
					if (fs.existsSync(p)) { snippet = fs.readFileSync(p, 'utf8').slice(0, ISSUE_GEN_SNIPPET_MAX_CHARS); break; }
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
	if (effectiveModel) agent = withOneShotModel(agent, effectiveModel);
	// result cache: same title + template + model + agent reuses the draft.
	// Bypassed when tests inject fakes so cases stay isolated.
	const testMode = !!(opts.spawnFn || opts.collectFn || opts.deleteSessionFn);
	const key = testMode ? null : resultKey({ repo, head: '', base: '', diff: '', log: String(title || ''), template: template || '', model: effectiveModel || '', agent: JSON.stringify({ command: agent.command, args: agent.args }) });
	if (key) {
		const hit = resultCache.get(key);
		if (hit && (Date.now() - hit.at) < RESULT_CACHE_TTL_MS) {
			return { body: hit.body, cached: true, timings: { agentMs: 0, totalMs: Date.now() - t0 } };
		}
	}
	const { agent: ephemeral, sessionId } = withEphemeralSession(agent, undefined, { model: effectiveModel });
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
			// fire-and-forget: cleanup must not inflate agentMs
			try { Promise.resolve(deleteFn(sessionId)).catch(() => {}); } catch {}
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
	if (key) resultCache.set(key, { body: bodyText, at: Date.now() });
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

// In-memory collect cache (60s TTL) so a dashboard prefetch on modal-open
// warms the git context before the user clicks Generate. Agent-agnostic:
// works for every agent since it's just git log/stat/diff, no model call.
const collectCache = new Map();
const COLLECT_CACHE_TTL_MS = 60000;
function collectKey(repo, base, head, repoPath) { return `${repoPath || ''}\0${repo}\0${base}\0${head}`; }

// Cheap context for the one-shot prompt. Never throws — degrades to empties.
export async function collectPrGenContext({ repoPath, base, head, gitOpts = {}, repo = '' }) {
  const t0 = Date.now();
  const hasCheckout = !!(repoPath && fs.existsSync(repoPath) && fs.existsSync(path.join(repoPath, '.git')));
  if (!hasCheckout) {
    return { log: '', stat: '', diff: '', truncated: false, snippet: '', autoCloses: detectAutoCloses(head, ''), collectMs: Date.now() - t0 };
  }
  const key = collectKey(repo, base, head, repoPath);
  const hit = collectCache.get(key);
  if (hit && (Date.now() - hit.at) < COLLECT_CACHE_TTL_MS && hit.ctx) {
    return { ...hit.ctx, collectMs: 0, cached: true };
  }
  const { getBranchCommits, getBranchStat, getBranchDiff } = await import('./git/branches.mjs');
  const timeout = (p, ms) => Promise.race([p, new Promise((resolve) => setTimeout(() => resolve(null), ms))]);
  const [logRes, statRes, diffRes] = await Promise.all([
    timeout(getBranchCommits(repoPath, base, head, gitOpts).catch(() => ''), PR_GEN_COLLECT_TIMEOUT_MS),
    timeout(getBranchStat(repoPath, base, head, gitOpts).catch(() => ''), PR_GEN_COLLECT_TIMEOUT_MS),
    timeout(getBranchDiff(repoPath, base, head, { ...gitOpts, maxChars: PR_GEN_DIFF_MAX_CHARS, maxLines: PR_GEN_DIFF_MAX_LINES }).catch(() => ({ diff: '', truncated: false })), PR_GEN_COLLECT_TIMEOUT_MS),
  ]);
  const log = typeof logRes === 'string' ? logRes : '';
  const stat = typeof statRes === 'string' ? statRes : '';
  const diffObj = diffRes && typeof diffRes === 'object' ? diffRes : { diff: '', truncated: false };
  const snippet = readSnippet(repoPath);
  const out = {
    log,
    stat,
    diff: diffObj.diff || '',
    truncated: !!diffObj.truncated,
    snippet,
    autoCloses: detectAutoCloses(head, log),
    collectMs: Date.now() - t0,
  };
  collectCache.set(key, { ctx: out, at: Date.now() });
  return out;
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
    : await collectPrGenContext({ repoPath, base, head, gitOpts, repo });
  let template = null;
  try {
    const { getEffectivePrTemplate } = await import('./templates.mjs');
    if (opts.template !== undefined) template = opts.template;
    else template = getEffectivePrTemplate(repo);
  } catch {}
  const prompt = buildPrGenPrompt({ repo, head, base, log: ctx.log, stat: ctx.stat, diff: ctx.diff, snippet: '', autoCloses: ctx.autoCloses, truncated: ctx.truncated, template });
  // resolve agent: one-shot, no --auto — template carries the style
  let agent = getAgentConfig(repo, cfg);
  if (effectiveModel) agent = withOneShotModel(agent, effectiveModel);
  // result cache: identical content reuses the last draft, no agent spawn.
  // Bypassed when tests inject fakes (spawnFn/collectFn) so cases stay isolated.
  // Key includes the resolved agent so switching agents/models re-runs.
  const testMode = !!(opts.spawnFn || opts.collectFn || opts.deleteSessionFn);
  const key = testMode ? null : resultKey({ repo, head, base, diff: ctx.diff, log: ctx.log, template: template || '', model: effectiveModel || '', agent: JSON.stringify({ command: agent.command, args: agent.args }) });
  if (key) {
    const hit = resultCache.get(key);
    if (hit && (Date.now() - hit.at) < RESULT_CACHE_TTL_MS) {
      return { title: hit.title, body: hit.body, truncated: !!ctx.truncated, autoCloses: ctx.autoCloses || null, cached: true, timings: { collectMs: ctx.collectMs ?? 0, agentMs: 0, totalMs: Date.now() - t0 } };
    }
  }
  const { agent: ephemeral, sessionId } = withEphemeralSession(agent, undefined, { model: effectiveModel });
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
      // fire-and-forget: cleanup must not inflate agentMs
      try { Promise.resolve(deleteFn(sessionId)).catch(() => {}); } catch {}
    }
  }
  const agentMs = Date.now() - agentT0;
  const { title, body } = parsePrGenOutput(raw);
  if (key) resultCache.set(key, { title, body, at: Date.now() });
  return {
    title, body,
    truncated: !!ctx.truncated,
    autoCloses: ctx.autoCloses || null,
    timings: { collectMs: ctx.collectMs ?? 0, agentMs, totalMs: Date.now() - t0 },
  };
}
