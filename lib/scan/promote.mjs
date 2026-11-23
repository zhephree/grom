import fs from 'node:fs';
import path from 'node:path';
import { execFileLogged as execFileAsync } from '../exec.mjs';
import { loadConfig, getScanConfig } from '../config.mjs';
import { getBugSource, getBugSourceForRepo, normalizeBugs } from '../bugs/base.mjs';
import { readFindings, updateFindingStatus, getStagedFindings } from './store.mjs';
import { meetsMinSeverity, normalizeSeverity, normalizeRisk, isHotPath } from './risk.mjs';

const ISSUE_SOURCES = new Set(['github', 'gitlab', 'forgejo', 'grom']);
const PRIORITY_TIERS = ['P1', 'P2', 'P3'];
const PRIORITY_LABELS = { P1: 'priority:high', P2: 'priority:medium', P3: 'priority:low' };

const LABEL_ERROR_RE = /could not add label|label.{0,40}not found|unknown label|no such label|label.{0,20}does not exist|invalid label/i;

const MAX_SNIPPET_BYTES = 500 * 1024;
const MAX_SNIPPET_LINE_CHARS = 400;
const SNIPPET_CONTEXT = 6;

const LANG_BY_EXT = {
  '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'jsx',
  '.ts': 'ts', '.tsx': 'tsx',
  '.py': 'python', '.php': 'php', '.rb': 'ruby',
  '.css': 'css', '.scss': 'scss', '.less': 'less',
  '.html': 'html', '.htm': 'html', '.json': 'json', '.md': 'md',
  '.go': 'go', '.rs': 'rust', '.java': 'java',
  '.yml': 'yaml', '.yaml': 'yaml', '.sh': 'sh',
};

function esc(text) {
  return String(text == null ? '' : text).replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function clampTier(tier) {
  return Math.max(0, Math.min(PRIORITY_TIERS.length - 1, tier));
}

function isSecurityFinding(finding) {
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

/**
 * Labels a promoted issue carries: the scan category, the priority label that
 * `derivePriorityFromLabels` maps back to P1/P2/P3 on every provider, and
 * `security` for security findings (which also drives queue sort order).
 */
export function labelsForFinding(finding = {}) {
  const f = finding || {};
  const labels = [`scan:${f.category || 'unknown'}`];
  const prio = priorityLabelFor(derivePriorityForFinding(f));
  if (prio) labels.push(prio);
  if (isSecurityFinding(f)) labels.push('security');
  return labels;
}

export function inferLang(file) {
  return LANG_BY_EXT[path.extname(String(file || '')).toLowerCase()] || '';
}

function inlineMarker(lang) {
  if (lang === 'python' || lang === 'sh' || lang === 'ruby' || lang === 'yaml') return { open: '# ', close: '' };
  if (lang === 'css' || lang === 'scss' || lang === 'less') return { open: '/* ', close: ' */' };
  if (lang === 'html' || lang === 'md') return { open: '<!-- ', close: ' -->' };
  return { open: '// ', close: '' };
}

/**
 * Best-effort source excerpt around the finding's line. Never throws: a
 * missing checkout, missing file, binary file, or oversized file all yield null
 * so the body falls back to the Evidence block.
 */
export function readSnippet(repoPath, finding = {}, opts = {}) {
  const f = finding || {};
  if (!repoPath || !f.file) return null;
  const root = path.resolve(repoPath);
  const abs = path.resolve(root, String(f.file));
  if (abs !== root && !abs.startsWith(root + path.sep)) return null;
  let stat;
  try { stat = fs.statSync(abs); } catch { return null; }
  if (!stat.isFile() || stat.size > MAX_SNIPPET_BYTES) return null;
  let text;
  try { text = fs.readFileSync(abs, 'utf8'); } catch { return null; }
  if (text.includes('\u0000')) return null;
  const lines = text.split('\n');
  const target = Number(f.line) || 0;
  if (!target) return null;
  const context = opts.context ?? SNIPPET_CONTEXT;
  const start = Math.max(1, target - context);
  const end = Math.min(lines.length, target + context);
  const lang = inferLang(f.file);
  const marker = inlineMarker(lang);
  const code = [];
  for (let i = start; i <= end; i++) {
    const raw = lines[i - 1] ?? '';
    const original = raw.length > MAX_SNIPPET_LINE_CHARS ? `${raw.slice(0, MAX_SNIPPET_LINE_CHARS)} …` : raw;
    if (i === target && original.trim()) {
      code.push(`${original}  ${marker.open}<-- BUG 🔴${marker.close}`);
    } else {
      code.push(original);
    }
  }
  return { start, end, lang, code: code.join('\n') };
}

function categoryContext(category) {
  switch (String(category || '').toLowerCase()) {
    case 'dead-code': return 'code that appears unreferenced — dead exports, unused selectors, or unreachable modules.';
    case 'doc-drift': return 'documentation that no longer matches the code it describes.';
    case 'security': return 'a potential security weakness in this code path.';
    case 'a11y': return 'an accessibility problem in this UI surface.';
    case 'defects': return 'a likely defect in this code path.';
    default: return `a ${category || 'code'} issue flagged by the static scanner.`;
  }
}

function riskLine(finding) {
  const risk = normalizeRisk(finding.risk);
  const factors = Array.isArray(finding.riskFactors) ? finding.riskFactors.filter(Boolean) : [];
  if (risk) return `\`${risk}\`${factors.length ? ` — ${factors.join(', ')}` : ''}`;
  return 'unrated (heuristic baseline)';
}

/**
 * Detail-style issue body. Structured like a Detail bug report (Summary with
 * context/bug/expectation/impact, annotated Code with Bug, Explanation,
 * Recommended Fix) but limited to what a static scan can know — no git blame
 * history and no build-dependent failing test.
 */
export function buildPromoteBody(finding = {}, opts = {}) {
  const f = finding || {};
  const category = String(f.category || 'unknown');
  const file = String(f.file || f.filePath || '');
  const line = Number(f.line) || 0;
  const loc = file ? (line ? `${file}:${line}` : file) : '(unknown)';
  const confidence = String(f.confidence || 'medium');
  const severity = normalizeSeverity(f.severity);
  const priority = derivePriorityForFinding(f);
  const summary = f.summary || '(no summary)';
  const evidence = f.evidence || '';
  const fixHint = typeof f.fixHint === 'string' ? f.fixHint.trim() : '';
  const testHint = typeof f.testHint === 'string' ? f.testHint.trim() : '';
  const snippet = readSnippet(opts.repoPath, f);

  const expected = fixHint || `the ${category} issue at \`${loc}\` is removed or fixed`;
  const actual = evidence || summary;

  const parts = [];
  parts.push('# Summary');
  parts.push(`- **Context**: ${esc(categoryContext(category))} Flagged at \`${esc(loc)}\`.`);
  parts.push(`- **Bug**: ${esc(summary)}`);
  parts.push(`- **Actual vs expected**: Expected: ${esc(expected)} — actual: ${esc(actual)}`);
  parts.push(`- **Impact**: risk ${esc(riskLine(f))}.`);

  parts.push('');
  parts.push('# Code with Bug');
  if (snippet) {
    parts.push('```' + snippet.lang);
    parts.push(snippet.code);
    parts.push('```');
  } else {
    parts.push('No source snippet available (no checkout, missing file, or unreadable); showing the recorded evidence instead.');
    parts.push('');
    parts.push(`> ${esc(evidence || summary)}`);
  }

  parts.push('');
  parts.push('# Explanation');
  parts.push(`- **Category**: \`${esc(category)}\` · **Confidence**: \`${esc(confidence)}\` · **Severity**: \`${esc(severity || 'n/a')}\` · **Priority**: \`${esc(priority)}\``);
  parts.push(`- **Location**: \`${esc(loc)}\``);
  parts.push(`- **Risk**: ${esc(riskLine(f))}`);
  if (evidence) parts.push(`- **Evidence**: ${esc(evidence)}`);
  parts.push(`- **Fingerprint**: \`${esc(f.fingerprint || '')}\` (\`scan:${esc(category)}\`) — dedup key \`${esc(category)}::file::normalized-summary\``);

  parts.push('');
  parts.push('# Recommended Fix');
  parts.push(fixHint || `Remove or fix the flagged ${category} at \`${loc}\` per the evidence above.`);
  if (testHint) {
    parts.push('');
    parts.push(`**Verify**: \`${testHint}\``);
  }

  parts.push('');
  parts.push('---');
  parts.push(`*Created automatically by grom scan — finding \`${esc(f.id || '')}\` · priority \`${esc(priority)}\` · confidence \`${esc(confidence)}\` · severity \`${esc(severity || 'n/a')}\` · risk \`${esc(normalizeRisk(f.risk) || 'n/a')}\`*`);

  return parts.join('\n');
}

export function promoteTitle(finding = {}) {
  const f = finding || {};
  return `[scan:${f.category || 'unknown'}] ${String(f.summary || '').slice(0, 80)}`;
}

function isLabelError(e) {
  const msg = [e?.message, e?.stderr ? String(e.stderr) : ''].filter(Boolean).join(' ');
  return LABEL_ERROR_RE.test(msg);
}

async function ensureLabels(providerName, repo, labels, opts = {}) {
  if (!labels?.length) return;
  if (providerName === 'github') {
    for (const name of labels) {
      try {
        await execFileAsync('gh', ['label', 'create', name, '--repo', repo, '--description', `grom scan ${name}`, '--color', '111111'], { timeout: 5000 });
      } catch (e) {
        const msg = `${e?.stderr ? String(e.stderr) : ''} ${e?.message || ''}`;
        if (/already exists/i.test(msg)) continue;
      }
    }
    return;
  }
  if (providerName === 'forgejo') {
    const { resolveForgejoBase, getForgejoToken } = await import('../forgejo-base.mjs');
    const base = await resolveForgejoBase(repo, opts);
    const token = getForgejoToken() || '';
    for (const name of labels) {
      try {
        await fetch(`${base.replace(/\/$/, '')}/api/v1/repos/${repo}/labels`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `token ${token}` } : {}) },
          body: JSON.stringify({ name, color: '#111111' }),
        });
      } catch {}
    }
  }
  // gitlab auto-creates labels on first use; grom's store keeps any string.
}

/**
 * Create the tracker issue through the bug-provider seam so github, gitlab,
 * forgejo, and the local grom store all behave the same. Label creation is
 * best-effort: a provider that rejects an unknown label gets one retry without
 * labels rather than losing the finding.
 */
async function createIssueForProvider(providerName, repo, finding, opts = {}) {
  const config = opts.config || loadConfig();
  const ctx = {
    config,
    repo,
    priorityLabels: opts.priorityLabels || config?.repos?.[repo]?.priorityLabels,
  };
  let provider;
  try {
    provider = getBugSource(providerName, ctx);
  } catch (e) {
    throw Object.assign(new Error(`promote target "${providerName}" is not an issue source grom can create (${e.message})`), { code: 'PROMOTE_UNSUPPORTED' });
  }
  const labels = labelsForFinding(finding);
  const data = {
    title: promoteTitle(finding),
    body: buildPromoteBody(finding, { repoPath: opts.repoPath }),
    labels,
    priority: derivePriorityForFinding(finding),
  };
  await ensureLabels(providerName, repo, labels, opts).catch(() => null);
  let created;
  try {
    created = await provider.createBug(repo, data, opts);
  } catch (e) {
    if (!isLabelError(e)) throw e;
    created = await provider.createBug(repo, { ...data, labels: [] }, opts);
  }
  return { url: created?.url || '', id: created?.id || null, provider: providerName, labels: created?.labels || labels };
}

export function getPromoteTarget(repoFullName, config) {
  const { sourceName } = getBugSourceForRepo(repoFullName, config);
  if (sourceName === 'detail') {
    // detail cannot host scan findings; use the repo's SCM when it has an issue
    // API grom can write to, otherwise fall back to the local grom store.
    const perRepo = config?.repos?.[repoFullName];
    const scmName = normalizeBugs(perRepo?.scm || config?.defaults?.scm || 'github');
    return ISSUE_SOURCES.has(scmName) ? scmName : 'grom';
  }
  return sourceName;
}

function resolveRepoPath(repoFullName, config, opts = {}) {
  if (opts.repoPath) return opts.repoPath;
  const raw = config?.repos?.[repoFullName]?.path || '';
  if (!raw) return null;
  return raw.startsWith('~') ? raw.replace(/^~/, process.env.HOME || '') : raw;
}

/**
 * Promote a single staged finding to the issue tracker.
 */
export async function promoteFinding(repoFullName, findingId, opts = {}) {
  const config = opts.config || loadConfig();
  const findings = readFindings(repoFullName);
  const finding = findings.find(f => f.id === findingId);
  if (!finding) throw new Error(`finding ${findingId} not found in ${repoFullName}`);
  if (finding.status === 'dismissed') throw new Error(`finding ${findingId} is dismissed and cannot be promoted`);
  if (finding.status === 'promoted') {
    // idempotent — already promoted, return existing url
    const existingUrl = finding.promotedUrl || '';
    return {
      ok: true,
      findingId,
      repo: repoFullName,
      target: getPromoteTarget(repoFullName, config),
      url: existingUrl,
      id: finding.promotedIssueId || null,
      priority: derivePriorityForFinding(finding),
      labels: labelsForFinding(finding),
      alreadyPromoted: true,
    };
  }
  if (finding.status !== 'staged') throw new Error(`finding ${findingId} status ${finding.status} not promotable`);
  const catCfg = getScanConfig(repoFullName, config).categories?.[finding.category];
  if (!meetsMinSeverity(finding.severity, catCfg?.minSeverity)) {
    throw new Error(`finding ${findingId} severity ${finding.severity} is below ${finding.category} minSeverity ${catCfg.minSeverity}`);
  }
  const target = opts.target || getPromoteTarget(repoFullName, config);
  // allow injection for tests
  const creator = opts.createIssueFn || createIssueForProvider;
  const creatorOpts = {
    config,
    host: opts.host || opts.forgejoHost || null,
    repoPath: resolveRepoPath(repoFullName, config, opts),
    dataHome: opts.dataHome,
    priorityLabels: config?.repos?.[repoFullName]?.priorityLabels,
  };
  const result = await creator(target, repoFullName, finding, creatorOpts);
  const url = result?.url || '';
  const issueId = result?.id || null;
  updateFindingStatus(repoFullName, findingId, 'promoted', {
    promotedAt: new Date().toISOString(),
    promotedUrl: url || null,
    ...(issueId ? { promotedIssueId: issueId } : {}),
  });
  return {
    ok: true,
    findingId,
    repo: repoFullName,
    target,
    url,
    id: issueId,
    priority: derivePriorityForFinding(finding),
    labels: labelsForFinding(finding),
  };
}

/**
 * Promote batch: pick top staged sorted by confidence, up to maxFindingsPerScan or limit.
 * Returns array of results.
 */
export async function promoteBatch(repoFullName, opts = {}) {
  const config = opts.config || loadConfig();
  const scanCfg = getScanConfig(repoFullName, config);
  const limit = opts.limit ?? scanCfg.maxFindingsPerScan ?? 5;
  const staged = getStagedFindings(repoFullName).filter(f => meetsMinSeverity(f.severity, scanCfg.categories?.[f.category]?.minSeverity)).sort((a,b) => {
    const order = { high:0, medium:1, low:2 };
    return (order[a.confidence] ?? 1) - (order[b.confidence] ?? 1) || new Date(a.createdAt) - new Date(b.createdAt);
  });
  const toPromote = staged.slice(0, limit);
  const results = [];
  for (const f of toPromote) {
    try {
      const r = await promoteFinding(repoFullName, f.id, opts);
      results.push(r);
    } catch (e) {
      results.push({ ok:false, findingId: f.id, error: e.message });
    }
  }
  return results;
}
