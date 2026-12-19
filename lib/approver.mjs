import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnLogged as spawn } from './exec.mjs';
import { ensureDefaultConfig } from './config.mjs';
import { getAgentConfig, buildAgentInvocation, withOneShotModel, withEphemeralSession, deleteAgentSession } from './agent/index.mjs';
import { isAppleFmModel, runAppleFm } from './apple-fm/index.mjs';
import { readApprovalsPolicy, evaluateApprovals, viewAuthor, resolveRepoCheckout, recordApprovalDecision } from './approvals.mjs';

const APPROVER_TIMEOUT_MS = 120 * 1000;
const DIFF_MAX_CHARS = 9000;
const DIFF_MAX_LINES = 220;
const FINDINGS_MAX = 12;

function trimDiff(raw) {
  const full = String(raw || '');
  if (!full.trim()) return { text: '', truncated: false };
  const lines = full.split('\n');
  const cutByLines = lines.length > DIFF_MAX_LINES;
  let text = cutByLines ? lines.slice(0, DIFF_MAX_LINES).join('\n') : full;
  const cutByChars = text.length > DIFF_MAX_CHARS;
  if (cutByChars) text = text.slice(0, DIFF_MAX_CHARS);
  return { text, truncated: cutByLines || cutByChars };
}

export function buildApproverPrompt({ repoFullName, pr, view = {}, files = [], reviews = [], diff = '' }) {
  const v = Array.isArray(view) ? view[0] : view || {};
  const filesText = (files || []).slice(0, 100).join('\n') || '(unknown)';
  const reviewsText = (reviews || [])
    .filter((r) => r && String(r.body || '').trim())
    .slice(0, 10)
    .map((r) => `- ${r.author || 'reviewer'} (${r.state || 'COMMENT'}): ${String(r.body || '').slice(0, 600)}`)
    .join('\n') || '(none)';
  const d = trimDiff(diff);
  return `Do not use any tools, skills, or subagents. Do not modify files, run commands, or ask questions. Read only the text below and return ONLY the JSON object — no other output.
You are an independent code reviewer for PR #${pr} in ${repoFullName}. Review the change for correctness, security, and regressions. Do not suggest broad rewrites; report only concrete issues.
PR title: ${String(v.title || '')}
PR description:
${String(v.body || v.description || '').slice(0, 3000) || '(no description)'}

Changed files:
${filesText}

Existing reviews/comments:
${reviewsText}

Diff${d.truncated ? ' (truncated)' : ''}:
${d.text || '(no diff available — review from the files and description)'}

Return ONLY JSON {"verdict":"approve|comment|block","summary":"...","findings":[{"file":"...","issue":"...","severity":"low|medium|high"}]}.
Use "approve" when there are no blocking findings, "comment" for non-blocking notes, and "block" when there is a correctness, security, or data-loss problem.`;
}

export function parseApproverVerdict(stdout) {
  const text = String(stdout || '').trim();
  if (!text) throw new Error('agent returned empty output');
  let jsonText = text;
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fence) jsonText = fence[1];
  const first = jsonText.indexOf('{');
  const last = jsonText.lastIndexOf('}');
  if (first === -1 || last === -1 || last <= first) throw new Error('agent returned no JSON verdict');
  let parsed;
  try { parsed = JSON.parse(jsonText.slice(first, last + 1)); } catch (e) { throw new Error(`invalid verdict JSON: ${e.message || e}`); }
  const verdict = String(parsed?.verdict || '').trim().toLowerCase();
  if (!['approve', 'comment', 'block'].includes(verdict)) throw new Error(`verdict must be approve|comment|block (got "${parsed?.verdict}")`);
  const findings = (Array.isArray(parsed.findings) ? parsed.findings.slice(0, FINDINGS_MAX) : [])
    .map((f) => ({
      file: String(f?.file || '').slice(0, 240),
      issue: String(f?.issue || '').slice(0, 600),
      severity: ['low', 'medium', 'high'].includes(String(f?.severity || '').toLowerCase()) ? String(f.severity).toLowerCase() : 'medium',
    }))
    .filter((f) => f.issue);
  return { verdict, summary: String(parsed.summary || '').slice(0, 2000), findings };
}

function resolveApproverModel(repo, config) {
  for (const key of ['approverModel', 'prGenerateModel', 'autofixModel']) {
    const perRepo = config?.repos?.[repo]?.[key];
    if (typeof perRepo === 'string' && perRepo.trim()) return perRepo.trim();
    const def = config?.defaults?.[key];
    if (typeof def === 'string' && def.trim()) return def.trim();
  }
  return null;
}

export function approverReviewAuth(scmName, env = process.env) {
  const token = String(env?.GROM_APPROVER_TOKEN || '').trim();
  if (!token) return null;
  if (scmName === 'github') return { env: { ...env, GH_TOKEN: token } };
  if (scmName === 'gitlab') return { env: { ...env, GITLAB_TOKEN: token, GLAB_TOKEN: token } };
  if (scmName === 'forgejo') return { token };
  return null;
}

function spawnApproverAgent(invocation, timeoutMs = APPROVER_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(invocation.command, invocation.args, { stdio: ['ignore', 'pipe', 'pipe'], cwd: invocation.cwd || undefined });
    } catch (e) {
      const err = new Error(`agent spawn failed: ${e.message || e}`);
      if (e.code === 'ENOENT') err.code = 'PROVIDER_MISSING';
      reject(err);
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const done = (fn, val) => { if (!settled) { settled = true; clearTimeout(to); fn(val); } };
    child.stdout?.on('data', (d) => { stdout += d; });
    child.stderr?.on('data', (d) => { stderr += d; });
    child.on('error', (e) => {
      const err = new Error(`agent spawn failed: ${e.message || e}`);
      if (e.code === 'ENOENT') err.code = 'PROVIDER_MISSING';
      done(reject, err);
    });
    child.on('close', (code) => {
      if (code !== 0 && !stdout) return done(reject, new Error(`agent exited ${code}: ${String(stderr || '').slice(0, 500)}`));
      done(resolve, stdout || stderr);
    });
    const to = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
      setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 5000);
      const err = new Error(`agent timeout (${timeoutMs}ms)`);
      err.code = 'APPROVER_TIMEOUT';
      done(reject, err);
    }, timeoutMs);
  });
}

export async function runApprover({ repo, pr, view = null, config = null, provider = null, repoPath = null, forceShadow = false, record = true, deps = {} } = {}) {
  let cfg = config;
  let prov = provider;
  if (!cfg || !prov) {
    try {
      const { resolveScmForRepo } = await import('./tasks/handlers/close.mjs');
      const scm = await resolveScmForRepo(repo);
      cfg = cfg || scm.config;
      prov = prov || scm.provider;
    } catch {}
  }
  if (!cfg) cfg = ensureDefaultConfig();
  if (!prov) return { ok: false, skipped: 'no-provider', error: `could not resolve SCM provider for ${repo}` };
  let v = view;
  if (!v) {
    try { v = await prov.getPR(repo, pr); } catch (e) { return { ok: false, skipped: 'pr-not-found', error: e.message || String(e) }; }
  }
  v = Array.isArray(v) ? v[0] : v || {};
  if (String(v.state || 'OPEN').toUpperCase() !== 'OPEN') return { ok: false, skipped: 'not-open' };
  const checkout = repoPath || await resolveRepoCheckout(repo, cfg);
  if (!checkout) return { ok: false, skipped: 'no-checkout' };
  const loaded = await readApprovalsPolicy(checkout);
  if (!loaded.exists && !loaded.errors?.length) return { ok: false, skipped: 'no-policy' };
  if (loaded.errors?.length) return { ok: false, skipped: 'invalid-policy', errors: loaded.errors };
  const policy = loaded.policy;
  let files = [];
  let reviews = [];
  try { const list = await prov.listChangedFiles(repo, pr, { config: cfg }); if (Array.isArray(list)) files = list.map((f) => (typeof f === 'string' ? f : f?.path || '')).filter(Boolean); } catch {}
  try { const list = await prov.listReviews(repo, pr, { config: cfg }); if (Array.isArray(list)) reviews = list; } catch {}
  const author = viewAuthor(v);
  const decision = evaluateApprovals({ policy, files, reviews, author, reviewClean: false });
  if (!decision.canApprove) {
    return { ok: false, skipped: decision.action === 'block' ? 'blocked' : decision.action === 'comment' ? 'comment-only' : 'not-allowed', code: decision.code, decision };
  }
  if (decision.code === 'APPROVED') return { ok: true, skipped: 'already-approved', decision };
  if (decision.seats + 1 < decision.requiredSeats) return { ok: false, skipped: 'seats-needed', code: 'NEED_SEATS', decision };
  let diff = '';
  if (typeof prov.diffPR === 'function') {
    try { diff = String(await prov.diffPR(repo, pr, { config: cfg }) || ''); } catch {}
  }
  const prompt = buildApproverPrompt({ repoFullName: repo, pr, view: v, files, reviews, diff });
  const model = resolveApproverModel(repo, cfg);
  const useApple = isAppleFmModel(model);
  const timeoutMs = Number(deps.timeoutMs) > 0 ? Number(deps.timeoutMs) : APPROVER_TIMEOUT_MS;
  let agent = null;
  if (!useApple) {
    agent = withOneShotModel(getAgentConfig(repo, cfg), model);
  }
  const { agent: ephemeral, sessionId } = useApple ? { agent: null, sessionId: null } : withEphemeralSession(agent, undefined, { model: model || undefined });
  const tmpDir = useApple ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'grom-approver-'));
  let stdout = '';
  try {
    if (useApple) {
      const run = deps.runAppleFm || ((p) => runAppleFm(p, { timeoutMs }));
      stdout = await run(prompt);
    } else {
      const invocation = buildAgentInvocation(ephemeral, {
        title: `approver ${repo}#${pr}`, prompt, worktree: tmpDir, bugId: `approver-${pr}`, repo, issueId: '', model: model || '',
      });
      const spawnFn = deps.spawnFn || ((inv) => spawnApproverAgent(inv, timeoutMs));
      stdout = await spawnFn(invocation);
    }
  } catch (e) {
    return { ok: false, code: e?.code || 'APPROVER_FAILED', error: e?.message || String(e), decision };
  } finally {
    if (tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
    if (sessionId) {
      const del = deps.deleteSessionFn || ((id) => deleteAgentSession(ephemeral.command, id));
      try { await del(sessionId); } catch {}
    }
  }
  let verdict;
  try {
    verdict = parseApproverVerdict(stdout);
  } catch (e) {
    return { ok: false, code: 'BAD_VERDICT', error: e.message || String(e), decision };
  }
  const shadow = forceShadow === true || policy.mode !== 'enforce';
  const auth = approverReviewAuth(prov.name, process.env);
  let approved = false;
  let writeError = null;
  if (!shadow && verdict.verdict === 'approve' && decision.canApprove) {
    try {
      const reviewOpts = { event: 'APPROVE', body: verdict.summary || 'Approved' };
      if (auth?.env) reviewOpts.env = auth.env;
      if (auth?.token) reviewOpts.token = auth.token;
      await prov.reviewPR(repo, pr, reviewOpts);
      approved = true;
    } catch (e) {
      writeError = e?.message || String(e);
      if (!auth && /own (pull request|merge request)/i.test(writeError)) writeError += ' — set GROM_APPROVER_TOKEN to a separate reviewer-account token';
    }
  }
  const decision2 = evaluateApprovals({ policy, files, reviews, author, reviewClean: verdict.verdict === 'approve' });
  const stored = {
    ...decision2,
    mode: policy.mode,
    ref: loaded.ref,
    at: new Date().toISOString(),
    prUpdatedAt: v.updatedAt || null,
    approver: {
      verdict: verdict.verdict,
      summary: verdict.summary,
      findings: verdict.findings,
      shadow,
      approved,
      ...(writeError ? { writeError } : {}),
      at: new Date().toISOString(),
    },
  };
  if (record) recordApprovalDecision(repo, pr, stored);
  return {
    ok: !writeError,
    ...(writeError ? { code: 'APPROVER_WRITE_FAILED', error: writeError } : {}),
    approved,
    shadow,
    ...(shadow ? { skipped: 'shadow' } : {}),
    verdict,
    decision: stored,
  };
}
