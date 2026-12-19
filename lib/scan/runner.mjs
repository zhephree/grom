import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnLogged as spawn } from '../exec.mjs';
import { getAgentConfig, buildAgentInvocation, withScanModel, withEphemeralSession, deleteOpencodeSession } from '../agent/index.mjs';
import { isAppleFmModel, probeAppleFoundationModel, runAppleFm } from '../apple-fm/index.mjs';
import { getScanConfig } from '../config.mjs';
import { reportActionRequiredFromError } from '../notifications/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function normalizeSummary(s) {
  return String(s || '')
    .replace(/[`]/g, '')
    .replace(/[‘’‛]/g, "'")
    .replace(/[“”‟]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .slice(0, 200);
}

export function extractSymbolFromSummary(s) {
  const m = String(s || '').match(/['`]([^'`]+)['`]/);
  if (m && m[1]) return m[1].trim().toLowerCase().slice(0, 100);
  return '';
}

export function buildCanonicalKey(category, file, summary) {
  const normalizedFile = normalizePath(file);
  const normSummary = normalizeSummary(summary);
  // dead-code: key on extracted symbol so reworded summaries for the same
  // symbol still collapse, while two dead symbols in one file stay distinct.
  if (category === 'dead-code') {
    const sym = extractSymbolFromSummary(summary);
    if (sym) return `${category}::${normalizedFile}::${sym}`;
  }
  return normSummary ? `${category}::${normalizedFile}::${normSummary}` : `${category}::${normalizedFile}`;
}

export function computeFingerprint(category, file, evidence, summaryOrOpts) {
  const normalizedFile = normalizePath(file);
  // Canonical fingerprint: category + file + normalized summary (not
  // evidence). Evidence rewording (verifier storms, LLM paraphrase) used to
  // fork a new sha per run -> twin PRs. Evidence is still stored separately
  // in evidenceHash for dismissed re-checks.
  // 4th arg accepts a summary string, { summary }, or nothing (fallback to
  // legacy evidence path for callers that haven't migrated yet).
  let summary = '';
  if (typeof summaryOrOpts === 'string') summary = summaryOrOpts;
  else if (summaryOrOpts && typeof summaryOrOpts === 'object' && typeof summaryOrOpts.summary === 'string') summary = summaryOrOpts.summary;
  if (summary) {
    const key = buildCanonicalKey(category, file, summary);
    const hash = crypto.createHash('sha256').update(key).digest('hex');
    return `sha256:${hash}`;
  }
  // legacy fallback (no summary supplied): keep old behavior so existing
  // callers/tests that only pass evidence don't crash. Doc-drift keeps its
  // line-number-stripped normalization.
  if (category === 'doc-drift') {
    const normEv = String(evidence || '')
      .replace(/:\d+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
      .slice(0, 200);
    const key = normEv ? `${category}::${normalizedFile}::${normEv}` : `${category}::${normalizedFile}`;
    const hash = crypto.createHash('sha256').update(key).digest('hex');
    return `sha256:${hash}`;
  }
  const normalized = `${category}::${normalizedFile}::${String(evidence || '').slice(0,200)}`;
  const hash = crypto.createHash('sha256').update(normalized).digest('hex');
  return `sha256:${hash}`;
}

function normalizePath(p) {
  return String(p || '').trim().replace(/\\/g, '/');
}

export function computeEvidenceHash(evidence) {
  return crypto.createHash('sha256').update(String(evidence || '').slice(0,500)).digest('hex');
}

export function renderMustache(template, vars) {
  return String(template).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => (vars[k] != null ? String(vars[k]) : ''));
}

export function loadPrompt(category) {
  const p = path.join(__dirname, 'prompts', `${category}.md`);
  try { return fs.readFileSync(p, 'utf8'); } catch { return null; }
}

export function buildPrompt({ repo, category, files, chunkIndex = 0, totalChunks = 1, diffFiles = [] }) {
  const tmpl = loadPrompt(category);
  if (!tmpl) throw new Error(`unknown scan category "${category}"`);
  const fileList = files.join(', ') || '(no files)';
  const diff = diffFiles.length ? `Changed files: ${diffFiles.join(', ')}` : '';
  const rendered = renderMustache(tmpl, {
    repo,
    category,
    fileList,
    fileCount: files.length,
    chunkIndex,
    totalChunks,
    diff,
  });
  // ensure JSON instruction appended if not already
  if (!rendered.includes('Return ONLY JSON')) {
    return rendered + '\nReturn ONLY JSON: { "findings": [{ "file": "...", "line": 42, "summary": "...", "evidence": "...", "confidence": "high|medium|low" }] }';
  }
  if (category === 'dead-code' || category === 'doc-drift') {
    if (!rendered.includes('fixHint')) {
      return rendered + '\nAlso return "fixHint" (1-2 sentences, imperative, e.g. "Delete unused export foo") and "testHint" (exact command, e.g. "node --test test/x.test.mjs"). Null if unsure.';
    }
  }
  if (category === 'a11y') {
    if (!rendered.includes('fixHint')) {
      return rendered + '\nAlso return "why" (1-2 sentences: what a screen reader or keyboard user experiences, e.g. with WCAG 1.1.1/1.3.1/4.1.2), "fixHint" (1-2 sentences, imperative, e.g. "Add alt=..."), and "testHint" (how to verify with keyboard + screen reader). Null if unsure.';
    }
  }
  return rendered;
}

export function normalizeSeverity(s) {
  if (s == null) return null;
  const v = String(s).trim().toLowerCase();
  return v === 'critical' || v === 'high' || v === 'medium' || v === 'low' || v === 'info' ? v : null;
}

export function parseFindings(rawStdout) {
  const text = String(rawStdout || '').trim();
  if (!text) throw new Error('empty agent output');
  // try to extract JSON block if agent wrapped it in markdown fences
  let jsonText = text;
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fenceMatch) jsonText = fenceMatch[1];
  // also try to find first { to last }
  const firstBrace = jsonText.indexOf('{');
  const lastBrace = jsonText.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace !== -1) jsonText = jsonText.slice(firstBrace, lastBrace + 1);
  let parsed;
  try { parsed = JSON.parse(jsonText); } catch (e) {
    throw new Error(`invalid JSON from agent: ${e.message}\nraw: ${text.slice(0,500)}`);
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.findings)) {
    throw new Error('agent output must be { findings: [...] }');
  }
  const findings = [];
  for (const f of parsed.findings) {
    if (!f || typeof f !== 'object') continue;
    const file = String(f.file || '').trim();
    const summary = String(f.summary || '').trim();
    if (!file || !summary) continue;
    const line = Number.isInteger(f.line) ? f.line : (parseInt(f.line, 10) || 0);
    const evidence = String(f.evidence || '').trim();
    const confidence = ['high','medium','low'].includes(f.confidence) ? f.confidence : 'medium';
    const severity = normalizeSeverity(f.severity);
    const out = { file, line, summary, evidence, confidence };
    if (severity) out.severity = severity;
    const why = typeof f.why === 'string' && f.why.trim() ? f.why.trim().slice(0, 500) : undefined;
    if (why) out.why = why;
    const fixHint = typeof f.fixHint === 'string' && f.fixHint.trim() ? f.fixHint.trim().slice(0, 500) : undefined;
    if (fixHint) out.fixHint = fixHint;
    const testHint = typeof f.testHint === 'string' && f.testHint.trim() ? f.testHint.trim().slice(0, 200) : undefined;
    if (testHint) out.testHint = testHint;
    findings.push(out);
  }
  return findings;
}

export function enrichFindings(findings, { repo, category }) {
  return findings.map(f => {
    const fingerprint = computeFingerprint(category, f.file, f.evidence, f.summary);
    const id = `scan-${category}-${fingerprint.slice(7, 13)}`;
    const out = {
      id,
      repo,
      category,
      file: f.file,
      line: f.line || 0,
      fingerprint,
      summary: f.summary,
      evidence: f.evidence,
      confidence: f.confidence,
      evidenceHash: computeEvidenceHash(f.evidence),
    };
    const sev = normalizeSeverity(f.severity);
    if (sev) out.severity = sev;
    if (typeof f.why === 'string' && f.why.trim()) out.why = f.why.trim().slice(0, 500);
    if (typeof f.fixHint === 'string' && f.fixHint.trim()) out.fixHint = f.fixHint.trim().slice(0, 500);
    if (typeof f.testHint === 'string' && f.testHint.trim()) out.testHint = f.testHint.trim().slice(0, 200);
    return out;
  });
}

const APPLE_PER_FILE_CHARS = 6000;

export function buildAppleScanPrompt({ prompt, files = [], repoPath, contextSize = 4096 }) {
  const budgetTokens = Math.max(512, contextSize - 1400 - 1024);
  let charBudget = Math.max(2000, Math.floor(budgetTokens * 3));
  const root = repoPath ? path.resolve(String(repoPath)) : null;
  const sections = [];
  let included = 0;
  let omitted = 0;
  let truncated = false;
  for (const rel of files) {
    if (charBudget <= 0) { omitted++; continue; }
    let content = '';
    try {
      if (!root) throw new Error('no checkout');
      const abs = path.resolve(root, String(rel));
      const inside = path.relative(root, abs);
      if (inside.startsWith('..') || path.isAbsolute(inside)) throw new Error('outside repo');
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size > 512 * 1024) throw new Error('not a file');
      content = fs.readFileSync(abs, 'utf8');
      if (content.includes('\0')) throw new Error('binary');
    } catch {
      omitted++;
      continue;
    }
    const numbered = content.split('\n').map((line, i) => `${i + 1}: ${line}`).join('\n');
    const cap = Math.min(charBudget, APPLE_PER_FILE_CHARS);
    const piece = numbered.length > cap ? numbered.slice(0, cap) : numbered;
    if (piece.length < numbered.length) truncated = true;
    charBudget -= piece.length;
    sections.push(`--- FILE: ${rel} ---\n${piece}${piece.length < numbered.length ? '\n… (truncated)' : ''}\n--- END FILE: ${rel} ---`);
    included++;
  }
  const notes = [];
  if (omitted) notes.push(`${omitted} file(s) from the file list have no contents included above`);
  if (truncated) notes.push('some file contents are truncated');
  if (!sections.length) notes.push('no file contents could be read — base findings only on the file list');
  return `${prompt}\n\nFile contents (this model has no tools, so file contents are inlined with line numbers; only these files are in scope):\n${sections.join('\n\n') || '(none)'}\n\n${notes.length ? `Note: ${notes.join('; ')}.\n` : ''}Use ONLY the file contents above (do not assume or invent unseen code) and report the real line numbers. Return ONLY JSON in the exact shape requested above.`;
}

/**
 * Run scan: build prompt, spawn agent, parse findings, enrich.
 * opts: { repo, files, category, chunkIndex, totalChunks, diffFiles, dryRun, spawnFn, runAppleFm, probeAppleFm }
 */
export async function runScan(opts) {
  const { repo, files, category, chunkIndex = 0, totalChunks = 1, diffFiles = [], dryRun = false } = opts;
  const config = opts.config || (await import('../config.mjs').then(m => m.loadConfig()));
  const scanCfg = getScanConfig(repo, config);
  const useApple = isAppleFmModel(scanCfg.model);
  // resolve filesystem path for worktree/cwd — not the "owner/repo" name
  let repoPath = opts.worktree || opts.repoPath || null;
  if (!repoPath) {
    const entry = config.repos?.[repo];
    const raw = entry?.path || '';
    repoPath = raw ? raw.replace(/^~/, process.env.HOME || '') : process.cwd();
  }
  // expand ~ if still present
  if (repoPath && repoPath.startsWith('~')) repoPath = repoPath.replace(/^~/, process.env.HOME || '');
  if (!repoPath) repoPath = process.cwd();
  let agentEphemeral = null;
  let sessionId = null;
  if (!useApple) {
    // resolve scan agent: scanCfg.agent already merged per plan (global + per-repo)
    let rawAgent = scanCfg.agent ?? config.defaults?.agent ?? 'opencode';
    // reuse getAgentConfig logic but with scan agent as default
    let agentRaw;
    if (typeof rawAgent === 'string') {
      const { AGENT_PRESETS: presets } = await import('../agent/index.mjs');
      const preset = presets[rawAgent];
      if (preset) agentRaw = { name: rawAgent, command: preset.command, args: [...preset.args], cwd: preset.cwd || '' };
      else {
        const { getDefaultAgentArgs } = await import('../agent/index.mjs');
        agentRaw = { name: null, command: rawAgent, args: getDefaultAgentArgs(rawAgent), cwd: rawAgent === 'opencode' ? '' : '{worktree}' };
      }
    } else if (rawAgent && typeof rawAgent === 'object' && !Array.isArray(rawAgent)) {
      const cmd = String(rawAgent.command || 'opencode');
      const { AGENT_PRESETS: presets2, getDefaultAgentArgs: gda2 } = await import('../agent/index.mjs');
      const preset = Object.values(presets2).find(p => p.command === cmd);
      const args = Array.isArray(rawAgent.args) ? rawAgent.args.map(String) : (preset ? [...preset.args] : gda2(cmd));
      const cwd = typeof rawAgent.cwd === 'string' ? rawAgent.cwd : (preset?.cwd || '{worktree}');
      agentRaw = { name: null, command: cmd, args, cwd };
    } else {
      agentRaw = { name: null, command: 'opencode', args: ['run', '--auto', '--title', '{title}', '{prompt}', '{worktree}'], cwd: '' };
    }
    // apply scan model
    const agentWithModel = withScanModel(agentRaw, scanCfg.model);
    // ephemeral opencode session (issue #112): control the session id up front
    // so we can delete it after the run instead of polluting `session list`
    const eph = withEphemeralSession(agentWithModel, undefined, { model: scanCfg.model });
    agentEphemeral = eph.agent;
    sessionId = eph.sessionId;
  }
  const basePrompt = buildPrompt({ repo, category, files, chunkIndex, totalChunks, diffFiles });
  const title = `scan ${category} ${repo} chunk ${chunkIndex+1}/${totalChunks}`;
  let prompt = basePrompt;
  let invocation;
  let appleStatus = null;
  if (useApple) {
    const probe = opts.probeAppleFm || probeAppleFoundationModel;
    appleStatus = await probe();
    if (!appleStatus.available && !dryRun) {
      const err = new Error(`Apple Foundation Models unavailable: ${appleStatus.reason}${appleStatus.error ? ` — ${appleStatus.error}` : ''}`);
      err.code = 'APPLE_FM_UNAVAILABLE';
      err.reason = appleStatus.reason;
      throw err;
    }
    prompt = buildAppleScanPrompt({ prompt: basePrompt, files, repoPath, contextSize: appleStatus.contextSize || 4096 });
    invocation = { command: 'apple-fm', args: ['<stdin>'], cwd: repoPath };
  } else {
    invocation = buildAgentInvocation(agentEphemeral, {
      prompt, title, worktree: repoPath, bugId: `scan-${category}`, repo, issueId: '', model: scanCfg.model || '',
    });
  }
  if (dryRun) {
    return { dryRun: true, prompt, invocation, files, category, repo, sessionId, ...(useApple ? { appleFm: true } : {}) };
  }
  let raw;
  try {
    if (useApple) {
      const run = opts.runAppleFm || ((p) => runAppleFm(p, { timeoutMs: 180000, ...(appleStatus ? { status: appleStatus } : {}) }));
      try {
        raw = await run(prompt);
      } catch (e) {
        if (e.code === 'APPLE_FM_CONTEXT' && appleStatus?.contextSize > 2048) {
          prompt = buildAppleScanPrompt({ prompt: basePrompt, files, repoPath, contextSize: Math.floor(appleStatus.contextSize / 2) });
          raw = await run(prompt);
        } else throw e;
      }
    } else {
      const spawnFn = opts.spawnFn || defaultSpawn;
      raw = await spawnFn(invocation);
    }
  } catch (e) {
    try {
      reportActionRequiredFromError(e, { source: 'scan', repo, model: scanCfg.model || null, taskId: null });
    } catch {}
    throw e;
  } finally {
    if (sessionId) {
      // deleteSessionFn is injectable for tests; defaults to best-effort opencode delete
      const deleteFn = opts.deleteSessionFn || ((id) => deleteOpencodeSession(id, { command: agentEphemeral.command, cwd: repoPath }));
      try {
        const res = await deleteFn(sessionId);
        if (res && res.ok === false && !res.skipped) {
          try {
            const { getScanPaths } = await import('./store.mjs');
            const { logPath } = getScanPaths(repo);
            fs.mkdirSync(path.dirname(logPath), { recursive: true });
            fs.appendFileSync(logPath, `[${new Date().toISOString()}] scan session cleanup failed ${sessionId}: ${res.error || 'unknown'}\n`);
          } catch {}
        }
      } catch {}
    }
  }
  const parsed = parseFindings(raw);
  const enriched = enrichFindings(parsed, { repo, category });
  return { raw, findings: enriched, prompt, invocation, sessionId };
}

function defaultSpawn(invocation) {
  return new Promise((resolve, reject) => {
    const child = spawn(invocation.command, invocation.args, { stdio: ['ignore', 'pipe', 'pipe'], cwd: invocation.cwd || undefined });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => stdout += d);
    child.stderr.on('data', d => stderr += d);
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0 && !stdout) return reject(new Error(`agent exited ${code}: ${stderr.slice(0,500)}`));
      resolve(stdout || stderr);
    });
    // timeout 180s — scan prompts are larger than autofix
    const to = setTimeout(() => { try { child.kill('SIGTERM'); } catch {} setTimeout(()=>{ try{ child.kill('SIGKILL'); }catch{} }, 5000); reject(new Error('agent timeout (180s) — check scan.log for stderr, or try --dry-run')); }, 180000);
    child.on('close', ()=> clearTimeout(to));
  });
}
