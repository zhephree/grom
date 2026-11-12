import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getAgentConfig, buildAgentInvocation, withScanModel, withEphemeralSession, deleteOpencodeSession } from '../agent/index.mjs';
import { getScanPaths } from './store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const NOUL_YES = 0.7;
const NOUL_NO = 0.3;
const BATCH_SIZE = 5;
const TIMEOUT_MS = 30000;
const JEVER_API = 'https://api.typesafe.ai/v1/systemone';
const OPENCODE_SYSTEMONE_API = 'https://opencode.ai/inference/systemone/v1/systemone';
const OPENCODE_ZEN_SYSTEMONE_API = 'https://opencode.ai/zen/v1/systemone';

function loadVerifierPrompt() {
  try { return fs.readFileSync(path.join(__dirname, 'prompts', 'verifier.md'), 'utf8'); } catch { return 'Verify these findings. Return ONLY JSON: { "results": [{ "id": "c0", "isReal": true, "confidence": "high|medium|low" }] }'; }
}

function renderMustache(template, vars) {
  return String(template).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => (vars[k] != null ? String(vars[k]) : ''));
}

function batchCandidates(candidates, size = BATCH_SIZE) {
  const out = [];
  for (let i = 0; i < candidates.length; i += size) out.push(candidates.slice(i, i + size));
  return out;
}

function logToFile(repoFullName, msg) {
  try {
    const { logPath } = getScanPaths(repoFullName || 'unknown');
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] verifier: ${msg}\n`);
  } catch {}
}

export function normalizeJevModel(model, forOpencode = false) {
  const raw = String(model || '').trim();
  if (!raw) return raw;
  const lower = raw.toLowerCase();
  if (!lower.startsWith('jev')) return raw;
  if (forOpencode) {
    // opencode console only serves jev-1.13 and jev-1.13-free (see https://opencode.ai/v2/docs/console/models/#jev)
    if (lower === 'jev' || lower === 'jev-latest' || lower === 'jev-preview') return 'jev-1.13';
    if (lower === 'jev-1.13' || lower === 'jev-1.13-free') return lower;
    if (lower.startsWith('jev-1.14')) return 'jev-1.13';
    return raw;
  }
  if (lower === 'jev') return 'jev-latest';
  return raw;
}

function buildJevQuestionsAndState(batch) {
  const questions = {};
  for (let i = 0; i < batch.length; i++) {
    const c = batch[i];
    questions[`c${i}`] = { type: 'noul', instructions: `This finding is real and should be fixed. Evidence: ${String(c.evidence || c.summary || '').slice(0, 300)}` };
  }
  const state = batch.length === 1 ? String(batch[0].evidence || '').slice(0, 500) : JSON.stringify(batch.map((c, i) => ({ id: `c${i}`, file: c.file, evidence: String(c.evidence || '').slice(0, 200) }))).slice(0, 2000);
  return { questions, state };
}

async function callSystemOne({ endpoint, apiKey, model, state, questions }) {
  const controller = new AbortController();
  const to = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
      body: JSON.stringify({ model, state, questions }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const err = new Error(`jev api ${res.status}: ${text.slice(0, 500)}`);
      err.status = res.status;
      err.body = text;
      if (res.status === 401 || text.includes('unknown model') || text.includes('model_not_found')) {
        err.code = res.status === 401 ? 'unauthorized' : 'model_not_found';
      }
      throw err;
    }
    const data = await res.json();
    const answers = data.answers || data.result || data;
    return { answers, data };
  } finally {
    clearTimeout(to);
  }
}

async function callJevDirect(batch, model, extra = {}) {
  const apiKey = process.env.TYPESAFE_API_KEY || process.env.JEV_API_KEY || '';
  if (!apiKey) throw new Error('missing TYPESAFE_API_KEY');
  const norm = normalizeJevModel(model, false);
  const { questions, state } = buildJevQuestionsAndState(batch);
  return callSystemOne({ endpoint: JEVER_API, apiKey, model: norm, state, questions });
}

async function callJevViaOpencode(batch, model, extra = {}) {
  const apiKey = process.env.OPENCODE_API_KEY || '';
  if (!apiKey) throw new Error('missing OPENCODE_API_KEY');
  const norm = normalizeJevModel(model, true);
  const { questions, state } = buildJevQuestionsAndState(batch);
  try {
    return await callSystemOne({ endpoint: OPENCODE_SYSTEMONE_API, apiKey, model: norm, state, questions });
  } catch (e) {
    // zen endpoint is an alias some workspaces use — retry once if first endpoint 404s
    const msg = String(e.message || '');
    if (e.status === 404 || msg.includes('404')) {
      return callSystemOne({ endpoint: OPENCODE_ZEN_SYSTEMONE_API, apiKey, model: norm, state, questions });
    }
    throw e;
  }
}

async function callJevCustom(batch, model, endpoint, apiKeyEnv, extra = {}) {
  const envName = String(apiKeyEnv || '').trim();
  let apiKey = '';
  if (envName) apiKey = process.env[envName] || '';
  // fallback to known keys if custom env not set (e.g. user sets endpoint but relies on TYPESAFE_API_KEY)
  if (!apiKey) apiKey = process.env.TYPESAFE_API_KEY || process.env.JEV_API_KEY || process.env.OPENCODE_API_KEY || process.env.OPENROUTER_API_KEY || '';
  if (!apiKey) throw new Error(`missing api key for custom endpoint (env ${envName || 'TYPESAFE_API_KEY|OPENCODE_API_KEY'})` );
  const ep = String(endpoint).trim();
  if (!ep) throw new Error('missing verifierEndpoint');
  const { questions, state } = buildJevQuestionsAndState(batch);
  // custom provider: normalize bare jev aliases for known opencode endpoints, otherwise pass through (e.g. typesafe/jev-1.13)
  let outModel = String(model).trim();
  const epLower = ep.toLowerCase();
  if (epLower.includes('opencode.ai') && outModel.toLowerCase().startsWith('jev')) {
    outModel = normalizeJevModel(outModel, true);
  } else if (outModel.toLowerCase() === 'jev') {
    outModel = 'jev-latest';
  }
  return callSystemOne({ endpoint: ep, apiKey, model: outModel, state, questions });
}

function spawnAgent(invocation, timeoutMs = TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const child = spawn(invocation.command, invocation.args, { stdio: ['ignore', 'pipe', 'pipe'], cwd: invocation.cwd || undefined });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => stdout += d);
    child.stderr.on('data', d => stderr += d);
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0 && !stdout) return reject(new Error(`agent exited ${code}: ${stderr.slice(0, 500)}`));
      resolve(stdout || stderr);
    });
    const to = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
      setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 5000);
      reject(new Error(`agent timeout (${timeoutMs}ms)`));
    }, timeoutMs);
    child.on('close', () => clearTimeout(to));
  });
}

function parseVerifierJson(raw) {
  const text = String(raw || '').trim();
  if (!text) throw new Error('empty verifier output');
  let jsonText = text;
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fenceMatch) jsonText = fenceMatch[1];
  const firstBrace = jsonText.indexOf('{');
  const lastBrace = jsonText.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace !== -1) jsonText = jsonText.slice(firstBrace, lastBrace + 1);
  let parsed;
  try { parsed = JSON.parse(jsonText); } catch (e) { throw new Error(`invalid JSON from verifier: ${e.message}\nraw: ${text.slice(0, 500)}`); }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.results)) throw new Error('verifier output must be { results: [...] }');
  return parsed.results;
}

export async function callOpencodeBatch(batch, verifierModel, scanCfg, extra = {}) {
  const repo = extra.repo || 'unknown';
  const repoPath = extra.repoPath || process.cwd();
  const category = extra.category || batch[0]?.category || 'doc-drift';
  // Build prompt from template
  const tmpl = loadVerifierPrompt();
  const candidateList = batch.map((c, i) => `- id: c${i}\n  file: ${c.file}:${c.line}\n  summary: ${c.summary}\n  evidence: ${String(c.evidence || '').slice(0, 200)}\n  confidence: ${c.confidence}`).join('\n');
  const rendered = renderMustache(tmpl, { repo, category, count: batch.length, candidates: candidateList });
  const title = `scan verify ${category} ${repo} (${batch.length} candidates)`;
  // resolve agent for verifierModel
  let rawAgent = scanCfg?.agent ?? 'opencode';
  let agentRaw;
  if (typeof rawAgent === 'string') {
    const { AGENT_PRESETS } = await import('../agent/index.mjs');
    const preset = AGENT_PRESETS[rawAgent];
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
  const agentWithModel = withScanModel(agentRaw, verifierModel);
  // ephemeral opencode session (issue #112) — same as runner.mjs
  const { agent: agentEphemeral, sessionId } = withEphemeralSession(agentWithModel);
  const invocation = buildAgentInvocation(agentEphemeral, { prompt: rendered, title, worktree: repoPath, bugId: `scan-verify-${category}`, repo, issueId: '', model: verifierModel || '' });
  const spawnFn = extra.spawnFn || ((inv) => spawnAgent(inv, TIMEOUT_MS));
  const deleteFn = extra.deleteSessionFn || ((id) => deleteOpencodeSession(id, { command: agentEphemeral.command, cwd: repoPath }));
  let raw;
  try {
    raw = await spawnFn(invocation);
  } finally {
    if (sessionId) {
      try {
        const res = await deleteFn(sessionId);
        if (res && res.ok === false && !res.skipped) logToFile(repo, `session cleanup failed ${sessionId}: ${res.error || 'unknown'}`);
      } catch {}
    }
  }
  const results = parseVerifierJson(raw);
  return results;
}

function mapJevAnswersToResults(batch, answers) {
  const out = [];
  for (let i = 0; i < batch.length; i++) {
    const key = `c${i}`;
    const ans = answers[key] || answers[String(i)] || answers[i];
    let noul = null;
    if (ans && typeof ans === 'object') {
      if (typeof ans.noul === 'number') noul = ans.noul;
      else if (typeof ans.score === 'number') noul = ans.score;
      else if (typeof ans.value === 'number') noul = ans.value;
    } else if (typeof ans === 'number') noul = ans;
    if (noul == null) {
      out.push({ id: key, isReal: null, confidence: null, noul: null, raw: ans, uncertain: true });
      continue;
    }
    if (noul > NOUL_YES) out.push({ id: key, isReal: true, confidence: 'high', noul, uncertain: false });
    else if (noul < NOUL_NO) out.push({ id: key, isReal: false, confidence: 'high', noul, uncertain: false });
    else out.push({ id: key, isReal: null, confidence: null, noul, uncertain: true });
  }
  return out;
}

/**
 * Verify candidates with dual backend (Jev direct or opencode), batched, fallback to scan.model.
 * @param {Array} candidates - [{file,line,summary,evidence,confidence, ...}]
 * @param {Object} verifierCfg - {model, batch, agent?}
 * @param {Object|string|null} fallback - scanCfg or fallbackModel string
 * @param {Object} extra - {repo, repoPath, category, scanCfg}
 */
export async function verifyCandidates(candidates, verifierCfg = {}, fallback = null, extra = {}) {
  // normalize args — support legacy 3-arg where fallback is string or scanCfg object
  let fallbackModel = null;
  let scanCfg = null;
  let repoInfo = extra;
  if (typeof fallback === 'string' || fallback === null) {
    fallbackModel = fallback;
    scanCfg = extra.scanCfg || extra || null;
    repoInfo = extra;
  } else if (fallback && typeof fallback === 'object' && (fallback.model !== undefined || fallback.agent !== undefined || fallback.limits !== undefined)) {
    // fallback is actually scanCfg
    scanCfg = fallback;
    fallbackModel = scanCfg.model || null;
    repoInfo = verifierCfg.repo ? verifierCfg : extra;
    // verifierCfg may have already been the real config
    if (!verifierCfg.model && scanCfg.verifierModel) verifierCfg = { model: scanCfg.verifierModel, batch: scanCfg.verifierBatch, ...verifierCfg };
  } else if (fallback && typeof fallback === 'object') {
    // extra object
    repoInfo = fallback;
  }

  // also support verifierCfg being passed as {model, batch} plus extra fields
  const model = verifierCfg.model ?? verifierCfg.verifierModel ?? null;
  const batchFlag = verifierCfg.batch ?? verifierCfg.verifierBatch ?? true;
  const repo = verifierCfg.repo || repoInfo.repo || candidates[0]?.repo || 'unknown';
  const repoPath = verifierCfg.repoPath || repoInfo.repoPath || null;
  const category = verifierCfg.category || repoInfo.category || candidates[0]?.category || 'doc-drift';
  // if verifierCfg contains agent, use it; else from scanCfg
  const agentForOpencode = verifierCfg.agent || scanCfg?.agent || repoInfo.agent || 'opencode';
  // test hooks + session cleanup pass-through (issue #112)
  const spawnFnHook = verifierCfg.spawnFn || repoInfo.spawnFn || extra.spawnFn || null;
  const deleteSessionFnHook = verifierCfg.deleteSessionFn || repoInfo.deleteSessionFn || extra.deleteSessionFn || null;

  if (!candidates || candidates.length === 0) return { yes: [], no: [], uncertain: [], fallbackUsed: false };
  if (!model) return { yes: candidates, no: [], uncertain: [], fallbackUsed: false };

  const isJev = String(model).toLowerCase().startsWith('jev');
  const hasJevDirectKey = !!(process.env.TYPESAFE_API_KEY || process.env.JEV_API_KEY);
  const hasJevOpencodeKey = !!process.env.OPENCODE_API_KEY;
  // custom System One endpoint (any provider) — takes precedence over auto
  const customEndpoint = verifierCfg.endpoint ?? verifierCfg.verifierEndpoint ?? scanCfg?.verifierEndpoint ?? repoInfo?.verifierEndpoint ?? null;
  const customApiKeyEnv = verifierCfg.apiKeyEnv ?? verifierCfg.verifierApiKeyEnv ?? scanCfg?.verifierApiKeyEnv ?? repoInfo?.verifierApiKeyEnv ?? null;
  const hasCustomEndpoint = !!(customEndpoint && String(customEndpoint).trim());
  const batches = batchCandidates(candidates, BATCH_SIZE);

  const yes = [];
  const no = [];
  const uncertain = [];
  let fallbackUsed = false;
  let totalJevCalls = 0;
  let totalOpencodeCalls = 0;

  for (const batch of batches) {
    let batchResults = null;
    let shouldFallback = false;
    let fallbackReason = '';
    // Custom endpoint (any System One provider: OpenRouter, Vercel, Cloudflare, etc.) takes precedence
    if (hasCustomEndpoint) {
      try {
        totalJevCalls++;
        const { answers } = await callJevCustom(batch, model, customEndpoint, customApiKeyEnv, { repo });
        const mapped = mapJevAnswersToResults(batch, answers);
        const hasUncertain = mapped.some(r => r.uncertain);
        if (hasUncertain) {
          shouldFallback = true;
          fallbackReason = `jev custom uncertain noul in batch`;
          for (let i = 0; i < batch.length; i++) {
            const r = mapped[i];
            if (!r.uncertain) {
              if (r.isReal) yes.push(batch[i]); else no.push(batch[i]);
            }
          }
          const uncertainItems = batch.filter((_, i) => mapped[i].uncertain);
          batchResults = { mapped, uncertainItems };
        } else {
          for (let i = 0; i < batch.length; i++) {
            const r = mapped[i];
            if (r.isReal) yes.push(batch[i]); else no.push(batch[i]);
          }
          logToFile(repo, `jev verify batch ${batch.length} model=${model} via=custom:${customEndpoint} yes=${mapped.filter(x=>x.isReal).length} no=${mapped.filter(x=>!x.isReal && !x.uncertain).length} uncertain=${mapped.filter(x=>x.uncertain).length}`);
          continue;
        }
      } catch (e) {
        const msg = e.message || String(e);
        const isAuth = e.status === 401 || e.code === 'unauthorized' || msg.includes('401');
        const isModelNotFound = e.code === 'model_not_found' || msg.includes('unknown model') || msg.includes('model_not_found');
        const isTimeout = msg.includes('timeout') || e.name === 'AbortError';
        logToFile(repo, `jev verify custom failed endpoint=${customEndpoint} model=${model} error=${msg.slice(0, 300)} ${isAuth?'401':''} ${isModelNotFound?'model_not_found':''}`);
        shouldFallback = true;
        fallbackReason = isAuth ? 'jev custom 401' : isModelNotFound ? 'jev custom model_not_found' : isTimeout ? 'jev custom timeout' : `jev custom error: ${msg.slice(0, 100)}`;
      }
    } else if (isJev) {
      let jevSucceeded = false;
      // 1) direct TypeSafe if key present
      if (hasJevDirectKey) {
        try {
          totalJevCalls++;
          const { answers } = await callJevDirect(batch, model, { repo });
          const mapped = mapJevAnswersToResults(batch, answers);
          const hasUncertain = mapped.some(r => r.uncertain);
          if (hasUncertain) {
            shouldFallback = true;
            fallbackReason = `jev uncertain noul in batch`;
            for (let i = 0; i < batch.length; i++) {
              const r = mapped[i];
              if (!r.uncertain) {
                if (r.isReal) yes.push(batch[i]);
                else no.push(batch[i]);
              }
            }
            const uncertainItems = batch.filter((_, i) => mapped[i].uncertain);
            batchResults = { mapped, uncertainItems };
          } else {
            for (let i = 0; i < batch.length; i++) {
              const r = mapped[i];
              if (r.isReal) yes.push(batch[i]); else no.push(batch[i]);
            }
            logToFile(repo, `jev verify batch ${batch.length} model=${model} via=typesafe yes=${mapped.filter(x=>x.isReal).length} no=${mapped.filter(x=>!x.isReal && !x.uncertain).length} uncertain=${mapped.filter(x=>x.uncertain).length}`);
            jevSucceeded = true;
            continue;
          }
        } catch (e) {
          const msg = e.message || String(e);
          const isAuth = e.status === 401 || e.code === 'unauthorized' || msg.includes('401');
          const isModelNotFound = e.code === 'model_not_found' || msg.includes('unknown model') || msg.includes('model_not_found');
          const isTimeout = msg.includes('timeout') || e.name === 'AbortError';
          logToFile(repo, `jev verify direct failed model=${model} error=${msg.slice(0, 300)} ${isAuth?'401':''} ${isModelNotFound?'model_not_found':''}`);
          // if direct fails but opencode key exists, try opencode before falling back to generative
          if (hasJevOpencodeKey && (isAuth || isModelNotFound)) {
            try {
              totalJevCalls++;
              const { answers } = await callJevViaOpencode(batch, model, { repo });
              const mapped = mapJevAnswersToResults(batch, answers);
              const hasUncertain = mapped.some(r => r.uncertain);
              if (hasUncertain) {
                shouldFallback = true;
                fallbackReason = `jev opencode uncertain noul in batch`;
                for (let i = 0; i < batch.length; i++) {
                  const r = mapped[i];
                  if (!r.uncertain) {
                    if (r.isReal) yes.push(batch[i]); else no.push(batch[i]);
                  }
                }
                const uncertainItems = batch.filter((_, i) => mapped[i].uncertain);
                batchResults = { mapped, uncertainItems };
              } else {
                for (let i = 0; i < batch.length; i++) {
                  const r = mapped[i];
                  if (r.isReal) yes.push(batch[i]); else no.push(batch[i]);
                }
                logToFile(repo, `jev verify batch ${batch.length} model=${model} via=opencode yes=${mapped.filter(x=>x.isReal).length} no=${mapped.filter(x=>!x.isReal && !x.uncertain).length} uncertain=${mapped.filter(x=>x.uncertain).length}`);
                jevSucceeded = true;
                continue;
              }
            } catch (e2) {
              const msg2 = e2.message || String(e2);
              const isAuth2 = e2.status === 401 || e2.code === 'unauthorized' || msg2.includes('401');
              const isModelNotFound2 = e2.code === 'model_not_found' || msg2.includes('unknown model') || msg2.includes('model_not_found');
              const isTimeout2 = msg2.includes('timeout') || e2.name === 'AbortError';
              logToFile(repo, `jev verify opencode failed model=${model} error=${msg2.slice(0, 300)} ${isAuth2?'401':''} ${isModelNotFound2?'model_not_found':''}`);
              shouldFallback = true;
              fallbackReason = isAuth2 ? 'jev opencode 401' : isModelNotFound2 ? 'jev opencode model_not_found' : isTimeout2 ? 'jev opencode timeout' : `jev opencode error: ${msg2.slice(0, 100)}`;
            }
          } else {
            shouldFallback = true;
            fallbackReason = isAuth ? 'jev 401' : isModelNotFound ? 'jev model_not_found' : isTimeout ? 'jev timeout/error' : `jev error: ${msg.slice(0, 100)}`;
          }
        }
      } else if (hasJevOpencodeKey) {
        // no direct key, try opencode System One
        try {
          totalJevCalls++;
          const { answers } = await callJevViaOpencode(batch, model, { repo });
          const mapped = mapJevAnswersToResults(batch, answers);
          const hasUncertain = mapped.some(r => r.uncertain);
          if (hasUncertain) {
            shouldFallback = true;
            fallbackReason = `jev opencode uncertain noul in batch`;
            for (let i = 0; i < batch.length; i++) {
              const r = mapped[i];
              if (!r.uncertain) {
                if (r.isReal) yes.push(batch[i]); else no.push(batch[i]);
              }
            }
            const uncertainItems = batch.filter((_, i) => mapped[i].uncertain);
            batchResults = { mapped, uncertainItems };
          } else {
            for (let i = 0; i < batch.length; i++) {
              const r = mapped[i];
              if (r.isReal) yes.push(batch[i]); else no.push(batch[i]);
            }
            logToFile(repo, `jev verify batch ${batch.length} model=${model} via=opencode yes=${mapped.filter(x=>x.isReal).length} no=${mapped.filter(x=>!x.isReal && !x.uncertain).length} uncertain=${mapped.filter(x=>x.uncertain).length}`);
            continue;
          }
        } catch (e) {
          const msg = e.message || String(e);
          const isAuth = e.status === 401 || e.code === 'unauthorized' || msg.includes('401');
          const isModelNotFound = e.code === 'model_not_found' || msg.includes('unknown model') || msg.includes('model_not_found');
          const isTimeout = msg.includes('timeout') || e.name === 'AbortError';
          logToFile(repo, `jev verify opencode failed model=${model} error=${msg.slice(0, 300)} ${isAuth?'401':''} ${isModelNotFound?'model_not_found':''}`);
          shouldFallback = true;
          fallbackReason = isAuth ? 'jev opencode 401' : isModelNotFound ? 'jev opencode model_not_found' : isTimeout ? 'jev opencode timeout' : `jev opencode error: ${msg.slice(0, 100)}`;
        }
      } else {
        // isJev but no key for either backend — cannot call System One, fall back to generative scan.model
        logToFile(repo, `jev verify no key for model=${model} — falling back to scan.model=${fallbackModel || 'none'} (needs TYPESAFE_API_KEY or OPENCODE_API_KEY)`);
        shouldFallback = true;
        fallbackReason = 'jev no key (needs TYPESAFE_API_KEY or OPENCODE_API_KEY)';
      }
      if (jevSucceeded) continue;
    } else if (model) {
      // non-Jev generative verifier (e.g. haiku) — JSON prompt via opencode
      try {
        totalOpencodeCalls++;
        const results = await callOpencodeBatch(batch, model, { agent: agentForOpencode, model: fallbackModel }, { repo, repoPath, category, ...(spawnFnHook ? { spawnFn: spawnFnHook } : {}), ...(deleteSessionFnHook ? { deleteSessionFn: deleteSessionFnHook } : {}) });
        const byId = new Map(results.map(r => [String(r.id), r]));
        let hasUncertain = false;
        for (let i = 0; i < batch.length; i++) {
          const r = byId.get(`c${i}`) || results[i];
          if (!r || r.isReal == null) { hasUncertain = true; break; }
          if (typeof r.isReal !== 'boolean') { hasUncertain = true; break; }
          if (r.confidence && !['high','medium','low'].includes(r.confidence)) { hasUncertain = true; break; }
        }
        if (hasUncertain) {
          shouldFallback = true;
          fallbackReason = 'opencode verifier parse/uncertain';
        } else {
          for (let i = 0; i < batch.length; i++) {
            const r = byId.get(`c${i}`) || results[i];
            if (r.isReal) yes.push(batch[i]); else no.push(batch[i]);
          }
          logToFile(repo, `verifier opencode batch ${batch.length} model=${model} yes=${results.filter(x=>x.isReal).length} no=${results.filter(x=>!x.isReal).length}`);
          continue;
        }
      } catch (e) {
        const msg = e.message || String(e);
        logToFile(repo, `verifier opencode failed model=${model} error=${msg.slice(0, 300)}`);
        shouldFallback = true;
        fallbackReason = `opencode verifier failed: ${msg.slice(0, 100)}`;
      }
    }

    // Fallback path — retry uncertain/failed batch with scan.model (generative)
    if (shouldFallback) {
      const fallbackItems = batchResults?.uncertainItems || batch;
      if (!fallbackModel) {
        logToFile(repo, `verify fallback skipped (no scan.model) reason=${fallbackReason} dropping ${fallbackItems.length} candidates`);
        continue;
      }
      fallbackUsed = true;
      const nouls = batchResults?.mapped ? ` nouls=[${batchResults.mapped.map(r => r.noul ?? '?').join(',')}]` : '';
      logToFile(repo, `verify fallback retry batch ${fallbackItems.length} with scan.model=${fallbackModel} reason=${fallbackReason}${nouls}`);
      try {
        const results = await callOpencodeBatch(fallbackItems, fallbackModel, { agent: agentForOpencode, model: fallbackModel }, { repo, repoPath, category, ...(spawnFnHook ? { spawnFn: spawnFnHook } : {}), ...(deleteSessionFnHook ? { deleteSessionFn: deleteSessionFnHook } : {}) });
        const byId = new Map(results.map(r => [String(r.id), r]));
        for (let i = 0; i < fallbackItems.length; i++) {
          const r = byId.get(`c${i}`) || byId.get(String(i)) || results[i];
          if (!r || r.isReal == null) {
            logToFile(repo, `fallback still uncertain for ${fallbackItems[i].file} — dropping`);
            continue;
          }
          if (r.isReal) yes.push(fallbackItems[i]); else no.push(fallbackItems[i]);
        }
        logToFile(repo, `fallback opencode batch ${fallbackItems.length} model=${fallbackModel} completed`);
      } catch (e) {
        const msg = e.message || String(e);
        logToFile(repo, `fallback opencode failed model=${fallbackModel} error=${msg.slice(0, 300)} — dropping batch`);
      }
    }
  }

  return { yes, no, uncertain, fallbackUsed, stats: { jevCalls: totalJevCalls, opencodeCalls: totalOpencodeCalls } };
}

export default verifyCandidates;
