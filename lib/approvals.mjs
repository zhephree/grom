import fs from 'node:fs';
import os from 'node:os';
import { execFileLogged as execFileAsync } from './exec.mjs';
import { mutateState, loadState } from './state.mjs';

export const APPROVALS_FILE = '.grom/approvals.json';
export const APPROVAL_ACTIONS = ['approve', 'comment', 'block'];

function actionRank(action) {
  return action === 'block' ? 2 : action === 'comment' ? 1 : 0;
}

function expandHome(p) {
  return String(p || '').replace(/^~(?=$|\/)/, os.homedir());
}

// Read .grom/approvals.json from the default branch (self-authorizing edits on
// a PR branch must never count). Never throws; returns null policy when absent.
export async function readApprovalsPolicy(repoPath, opts = {}) {
  if (!repoPath) return { ref: null, exists: false, policy: null, errors: [] };
  let ref = opts.ref || null;
  if (!ref) {
    try {
      const { stdout } = await execFileAsync('git', ['-C', repoPath, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { timeout: 3000 });
      ref = String(stdout || '').trim() || null;
    } catch {}
  }
  if (!ref) {
    for (const cand of ['origin/main', 'origin/master', 'main', 'master']) {
      try {
        await execFileAsync('git', ['-C', repoPath, 'rev-parse', '--verify', cand], { timeout: 3000 });
        ref = cand;
        break;
      } catch {}
    }
  }
  if (!ref) ref = 'HEAD';
  let text = null;
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'show', `${ref}:${APPROVALS_FILE}`], { timeout: 5000, maxBuffer: 1024 * 1024 });
    text = String(stdout || '');
  } catch (e) {
    const msg = String(e?.stderr || e?.message || e);
    if (/does not exist|exists on disk, but not in|bad object|unknown revision|path .* does not exist|fatal: path/i.test(msg)) {
      return { ref, exists: false, policy: null, errors: [] };
    }
    return { ref, exists: false, policy: null, errors: [`could not read ${APPROVALS_FILE} from ${ref}: ${msg.slice(0, 200)}`] };
  }
  const parsed = parseApprovalsPolicy(text);
  return { ref, exists: true, policy: parsed.policy, errors: parsed.errors, raw: text };
}

export function parseApprovalsPolicy(text) {
  let raw;
  try {
    raw = JSON.parse(String(text || ''));
  } catch (e) {
    return { policy: null, errors: [`invalid JSON in ${APPROVALS_FILE}: ${e.message || e}`] };
  }
  return normalizeApprovalsPolicy(raw);
}

export function normalizeApprovalsPolicy(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { policy: null, errors: [`${APPROVALS_FILE} must be a JSON object`] };
  }
  const mode = raw.mode === 'enforce' ? 'enforce' : 'shadow';
  if (raw.mode != null && !['shadow', 'enforce'].includes(raw.mode)) errors.push('mode must be shadow|enforce');
  let minSeats = raw.minSeats == null ? 1 : raw.minSeats;
  if (!Number.isInteger(minSeats) || minSeats < 0 || minSeats > 10) {
    errors.push('minSeats must be an integer 0-10');
    minSeats = 1;
  }
  const rules = [];
  const inputRules = Array.isArray(raw.rules) ? raw.rules : [];
  if (!Array.isArray(raw.rules)) errors.push('rules must be an array');
  inputRules.forEach((r, i) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) {
      errors.push(`rules[${i}] must be an object`);
      return;
    }
    const name = String(r.name || `rule-${i + 1}`);
    const paths = Array.isArray(r.paths) ? r.paths.map((p) => String(p || '').trim()).filter(Boolean) : [];
    if (!paths.length) errors.push(`rule "${name}": paths must be a non-empty array`);
    const action = String(r.action || '').toLowerCase();
    if (!APPROVAL_ACTIONS.includes(action)) errors.push(`rule "${name}": action must be approve|comment|block`);
    const seats = r.seats == null ? 1 : r.seats;
    if (!Number.isInteger(seats) || seats < 0 || seats > 10) errors.push(`rule "${name}": seats must be an integer 0-10`);
    let override = null;
    if (r.override != null) {
      const o = r.override;
      if (!o || typeof o !== 'object' || Array.isArray(o)) errors.push(`rule "${name}": override must be an object`);
      else {
        if (o.seats != null && (!Number.isInteger(o.seats) || o.seats < 0 || o.seats > 10)) errors.push(`rule "${name}": override.seats must be an integer 0-10`);
        if (o.when != null && o.when !== 'review-clean') errors.push(`rule "${name}": override.when must be review-clean`);
        override = { ...(o.seats != null ? { seats: o.seats } : {}), ...(o.when ? { when: o.when } : {}) };
      }
    }
    rules.push({ name, paths, action, seats, ...(override ? { override } : {}) });
  });
  return {
    policy: { mode, minSeats, rules },
    errors,
  };
}

export function approvalPathMatches(pattern, file) {
  let pat = String(pattern || '').trim().replace(/\\/g, '/');
  const f = String(file || '').trim().replace(/^\.\/+/, '').replace(/\\/g, '/');
  if (!pat || !f) return false;
  if (pat.endsWith('/')) pat += '**';
  let re = '';
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i];
    if (c === '*') {
      if (pat[i + 1] === '*') {
        i++;
        if (pat[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  try {
    return new RegExp(`^${re}$`).test(f);
  } catch {
    return false;
  }
}

function effectiveSeats(rule, policy, ctx) {
  let seats = Number.isInteger(rule.seats) ? rule.seats : 1;
  const ov = rule.override;
  if (ov && Number.isInteger(ov.seats)) {
    const applies = !ov.when || (ov.when === 'review-clean' && ctx.reviewClean === true);
    if (applies) seats = Math.min(seats, ov.seats);
  }
  const floor = Number.isInteger(policy.minSeats) ? policy.minSeats : 1;
  return Math.max(seats, floor);
}

export function evaluateApprovals({ policy, files = [], reviews = [], author = null, reviewClean = false } = {}) {
  const noPolicy = !policy || !Array.isArray(policy.rules) || !policy.rules.length;
  if (noPolicy) {
    return { ok: true, code: 'NO_POLICY', action: null, requiredSeats: 0, seats: 0, signers: [], uncovered: [], files: [], warnings: [], reason: 'no approval policy' };
  }
  const ctx = { reviewClean: reviewClean === true, minSeats: policy.minSeats };
  const normalizedFiles = (Array.isArray(files) ? files : []).map((f) => (typeof f === 'string' ? f : f?.path || '')).map((s) => String(s || '').trim()).filter(Boolean);
  if (!normalizedFiles.length) {
    return { ok: false, code: 'NO_FILES', action: null, requiredSeats: 0, seats: 0, signers: [], uncovered: [], files: [], canApprove: false, warnings: [], reason: 'changed files unavailable — cannot verify approval coverage' };
  }
  const uncovered = [];
  const perFile = [];
  let strictest = null;
  for (const file of normalizedFiles) {
    const matches = [];
    for (const rule of policy.rules) {
      if (!rule.paths.some((p) => approvalPathMatches(p, file))) continue;
      const seats = effectiveSeats(rule, policy, ctx);
      matches.push({ rule: rule.name, action: rule.action, seats });
    }
    if (!matches.length) {
      uncovered.push(file);
      perFile.push({ path: file, matched: [] });
      continue;
    }
    matches.sort((a, b) => actionRank(b.action) - actionRank(a.action) || b.seats - a.seats || a.rule.localeCompare(b.rule));
    perFile.push({ path: file, matched: matches });
    const top = matches[0];
    if (!strictest || actionRank(top.action) > actionRank(strictest.action) || (actionRank(top.action) === actionRank(strictest.action) && top.seats > strictest.seats)) {
      strictest = top;
    }
  }
  const approved = new Set(
    (Array.isArray(reviews) ? reviews : [])
      .filter((r) => String(r?.state || '').toUpperCase() === 'APPROVED')
      .map((r) => String(r?.author || '').trim().toLowerCase())
      .filter(Boolean),
  );
  const authorName = String(author || '').trim().toLowerCase();
  const signers = [...approved];
  if (authorName && !approved.has(authorName)) signers.push(authorName);
  const requiredSeats = strictest ? strictest.seats : 0;
  const action = strictest ? strictest.action : null;
  const covered = uncovered.length === 0;
  const seatsMet = signers.length >= requiredSeats;
  let code = 'APPROVED';
  let reason = `approvals ok (${signers.length}/${requiredSeats} seats)`;
  if (!covered) {
    code = 'UNCOVERED';
    reason = `no approval rule covers: ${uncovered.slice(0, 8).join(', ')}${uncovered.length > 8 ? ` (+${uncovered.length - 8} more)` : ''}`;
  } else if (action === 'block') {
    code = 'BLOCKED';
    reason = `approval rule "${strictest.rule}" blocks merging for this path — force required`;
  } else if (!seatsMet) {
    code = 'NEED_SEATS';
    reason = `requires ${requiredSeats} seat${requiredSeats === 1 ? '' : 's'}, has ${signers.length} (${signers.join(', ') || 'none'})`;
  }
  // action block is a hard merge-gate block (force-only), independent of seats.
  const ok = covered && action !== 'block' && seatsMet;
  const warnings = [];
  if (requiredSeats === 0) warnings.push('seats 0 — auto-merge could land with no sign-off');
  return {
    ok, code, action,
    requiredSeats, seats: signers.length, signers, uncovered,
    files: perFile,
    canApprove: covered && action === 'approve',
    warnings,
    reason,
  };
}

export function viewAuthor(view) {
  const v = Array.isArray(view) ? view[0] : view || {};
  return (
    v.author?.login || v.author?.username || v.author?.name ||
    v.user?.login || v.user?.username || v.user?.name ||
    v._raw?.author?.username || v._raw?.author?.name ||
    v._raw?.user?.login || v._raw?.user?.username || v._raw?.user?.name ||
    null
  );
}

export async function resolveRepoCheckout(repo, config) {
  const raw = config?.repos?.[repo]?.path;
  if (raw) {
    const expanded = expandHome(raw);
    if (fs.existsSync(expanded)) return expanded;
  }
  try {
    const { findLocalRepos } = await import('./discover.mjs');
    const hits = await findLocalRepos(config?.scanRoots || [], config);
    return hits.find((h) => h.fullName === repo)?.path || null;
  } catch {
    return null;
  }
}

export function isApprovalDecisionStale(decision, view) {
  if (!decision || typeof decision !== 'object') return false;
  const updatedAt = view?.updatedAt || null;
  if (!updatedAt) return false;
  if (decision.prUpdatedAt) return decision.prUpdatedAt !== updatedAt;
  const at = Date.parse(decision.at || '');
  const upd = Date.parse(updatedAt);
  return Number.isFinite(at) && Number.isFinite(upd) && upd > at;
}

export function recordApprovalDecision(repo, pr, decision) {
  try {
    mutateState((draft) => {
      if (!draft.approvals || typeof draft.approvals !== 'object') draft.approvals = {};
      draft.approvals[`${repo}#${pr}`] = decision;
    });
  } catch {}
}

export async function checkApprovals({ repo, pr, view = null, provider = null, config = null, repoPath = null, force = false, opts = {} } = {}) {
  if (force) return { ok: true, skipped: 'force' };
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
  const checkout = repoPath || await resolveRepoCheckout(repo, cfg);
  if (!checkout) return { ok: true, skipped: 'no-checkout' };
  const loaded = await readApprovalsPolicy(checkout, { ref: opts.ref });
  if (!loaded.exists && !loaded.errors?.length) return { ok: true, skipped: 'no-policy' };
  if (loaded.errors?.length) {
    const er = { mode: loaded.policy?.mode || 'shadow', valid: false, errors: loaded.errors, at: new Date().toISOString(), prUpdatedAt: view?.updatedAt || null };
    recordApprovalDecision(repo, pr, er);
    return { ok: false, code: 'APPROVALS_INVALID', error: `${APPROVALS_FILE}: ${loaded.errors.join('; ')}`, decision: er };
  }
  const policy = loaded.policy;
  let files = [];
  let reviews = [];
  if (prov && typeof prov.listChangedFiles === 'function') {
    try { const list = await prov.listChangedFiles(repo, pr, { config: cfg }); if (Array.isArray(list)) files = list.map((f) => (typeof f === 'string' ? f : f?.path || '')).filter(Boolean); } catch {}
  }
  if (prov && typeof prov.listReviews === 'function') {
    try { const list = await prov.listReviews(repo, pr, { config: cfg }); if (Array.isArray(list)) reviews = list; } catch {}
  }
  let prior = null;
  try { prior = loadState().approvals?.[`${repo}#${pr}`] || null; } catch {}
  const samePr = !!(prior?.approver && prior.prUpdatedAt && view?.updatedAt && prior.prUpdatedAt === view.updatedAt);
  const reviewClean = opts.reviewClean === true || (prior?.approver?.verdict === 'approve' && (samePr || (!prior.prUpdatedAt && !view?.updatedAt)));
  const result = evaluateApprovals({ policy, files, reviews, author: viewAuthor(view), reviewClean });
  const decision = {
    mode: policy.mode, ref: loaded.ref, at: new Date().toISOString(), ...result,
    prUpdatedAt: view?.updatedAt || null,
    ...(samePr ? { approver: prior.approver } : {}),
  };
  recordApprovalDecision(repo, pr, decision);
  if (policy.mode !== 'enforce') return { ok: true, shadow: true, decision };
  if (!result.ok) {
    const hint = result.code === 'BLOCKED' ? 'use force to override.' : 'resolve the approval requirement or use force to override.';
    return {
      ok: false,
      code: `APPROVALS_${result.code}`,
      error: `approvals: ${result.reason} — ${hint}`,
      decision,
    };
  }
  return { ok: true, decision };
}
