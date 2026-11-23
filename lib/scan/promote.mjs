import { execFileLogged as execFileAsync } from '../exec.mjs';
import { loadConfig, getScanConfig } from '../config.mjs';
import { getBugSourceForRepo } from '../bugs/base.mjs';
import { getScmProvider } from '../scm/base.mjs';
import { readFindings, updateFindingStatus, getStagedFindings } from './store.mjs';
import { meetsMinSeverity } from './risk.mjs';


function escapeBody(text) {
  return String(text || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function getPromoteTarget(repoFullName, config) {
  const { sourceName } = getBugSourceForRepo(repoFullName, config);
  if (sourceName === 'detail') {
    // detail has no createIssue, fall back to SCM
    const perRepo = config?.repos?.[repoFullName];
    const scmName = perRepo?.scm || config?.defaults?.scm || 'github';
    return scmName;
  }
  return sourceName;
}

async function createGithubIssue(repo, finding) {
  const title = `[scan:${finding.category}] ${finding.summary.slice(0, 80)}`;
  const body = `**Category:** ${finding.category}
**File:** \`${finding.file}:${finding.line}\`
**Confidence:** ${finding.confidence}
**Evidence:** ${finding.evidence}

${escapeBody(finding.summary)}

---
Fingerprint: \`${finding.fingerprint}\` (scan:${finding.category})

*Created automatically by grom scan*`;
  const baseArgs = ['issue', 'create', '--repo', repo, '--title', title, '--body', body];
  // try with label, fall back without if label doesn't exist
  try {
    const args = [...baseArgs, '--label', `scan:${finding.category}`];
    const { stdout } = await execFileAsync('gh', args, { maxBuffer: 5 * 1024 * 1024, timeout: 15000 });
    return { url: stdout.trim(), provider: 'github' };
  } catch (e) {
    const msg = e.stderr?.toString() || e.message || '';
    if (/could not add label|label.*not found/i.test(msg)) {
      // label missing is not fatal — create without it and ensure label exists for next time
      try {
        await execFileAsync('gh', ['label', 'create', `scan:${finding.category}`, '--repo', repo, '--description', `scan category ${finding.category}`, '--color', '111111'], { timeout: 5000 });
      } catch {}
      const { stdout } = await execFileAsync('gh', baseArgs, { maxBuffer: 5 * 1024 * 1024, timeout: 15000 });
      return { url: stdout.trim(), provider: 'github' };
    }
    throw e;
  }
}

async function createForgejoIssue(repo, finding, opts = {}) {
  const { resolveForgejoBase, getForgejoToken } = await import('../forgejo-base.mjs');
  // per-repo resolution: the token must only travel to the repo's own instance —
  // never the first forgejo host in config, never a blind codeberg.org fallback
  const forgejoBase = await resolveForgejoBase(repo, opts);
  const token = getForgejoToken() || '';
  const title = `[scan:${finding.category}] ${finding.summary.slice(0, 80)}`;
  const body = `**Category:** ${finding.category}\n**File:** \`${finding.file}:${finding.line}\`\n**Evidence:** ${finding.evidence}\n\n${finding.summary}\n\n---\nFingerprint: \`${finding.fingerprint}\`\n\n*Created automatically by grom scan*`;
  const url = `${forgejoBase}/api/v1/repos/${repo}/issues`;
  // try with label first, fall back without if label missing
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `token ${token}` } : {}) },
      body: JSON.stringify({ title, body, labels: [`scan:${finding.category}`] }),
    });
    if (!res.ok && res.status === 422) {
      const txt = await res.text().catch(()=> '');
      if (/label/i.test(txt)) {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `token ${token}` } : {}) },
          body: JSON.stringify({ title, body }),
        });
      }
    }
  } catch (e) {
    // network, retry without labels
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `token ${token}` } : {}) },
      body: JSON.stringify({ title, body }),
    });
  }
  if (!res) throw new Error('forgejo create issue failed: no response');
  if (!res.ok) {
    const t = await res.text().catch(()=>'');
    throw new Error(`forgejo create issue failed ${res.status}: ${t.slice(0,500)}`);
  }
  const data = await res.json();
  return { url: data.html_url || data.url || `${forgejoBase}/${repo}/issues/${data.number}`, provider: 'forgejo', data };
}

async function createIssueForProvider(providerName, repo, finding, opts = {}) {
  if (providerName === 'github') return createGithubIssue(repo, finding);
  if (providerName === 'forgejo') return createForgejoIssue(repo, finding, opts);
  throw new Error(`promote not implemented for provider "${providerName}" — only github and forgejo supported in v1`);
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
    const existingUrl = finding.promotedUrl || `https://github.com/${repoFullName}/issues`;
    return { ok: true, findingId, repo: repoFullName, target: getPromoteTarget(repoFullName, config), url: existingUrl, alreadyPromoted: true };
  }
  if (finding.status !== 'staged') throw new Error(`finding ${findingId} status ${finding.status} not promotable`);
  const catCfg = getScanConfig(repoFullName, config).categories?.[finding.category];
  if (!meetsMinSeverity(finding.severity, catCfg?.minSeverity)) {
    throw new Error(`finding ${findingId} severity ${finding.severity} is below ${finding.category} minSeverity ${catCfg.minSeverity}`);
  }
  const target = opts.target || getPromoteTarget(repoFullName, config);
  // allow injection for tests (extra opts arg is ignored by (target, repo, finding) fns)
  const creator = opts.createIssueFn || createIssueForProvider;
  const creatorOpts = { config, host: opts.host || opts.forgejoHost || null, repoPath: opts.repoPath || null };
  const result = await creator(target, repoFullName, finding, creatorOpts);
  updateFindingStatus(repoFullName, findingId, 'promoted', { promotedAt: new Date().toISOString(), promotedUrl: result.url });
  return { ok: true, findingId, repo: repoFullName, target, url: result.url };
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
