import { execFileLogged as execFileAsync } from '../exec.mjs';
import { ScmProvider, stripMarkdownCode } from './provider.mjs';

export function deriveCi(statuses) {
  if (!statuses || statuses.length === 0) return 'unknown';
  const states = statuses.map(s => String(s.state || s.conclusion || s.status || '').toUpperCase());
  if (states.some(s => s === 'FAILED' || s === 'FAILURE' || s === 'ERROR')) return 'fail';
  if (states.some(s => s === 'PENDING' || s === 'IN_PROGRESS' || s === 'QUEUED' || s === 'WAITING')) return 'pending';
  if (states.every(s => s === 'SUCCESS' || s === 'SUCCESSFUL' || s === 'SKIPPED' || s === 'NEUTRAL')) return 'pass';
  return 'pending';
}

export function extractBugId(body) {
  if (!body) return null;
  const text = stripMarkdownCode(body);
  // full UUID first: bodies often carry the short `bug_<8hex>` form early
  // (title line) and the full id later — first-match would return the
  // truncated prefix, and merge-time auto-close would 404 on it silently.
  let m = text.match(/\bbug_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i)
    || text.match(/\bbug_[0-9a-f-]{8,}\b/i);
  if (m) return m[0];
  // GROM-21: `grom-21` (any case) is a bug id like `gh-123`.
  m = text.match(/(?<![\w-])scan-[a-z0-9-]+\b/i);
  if (m) return m[0];
  m = text.match(/\bgrom-\d+\b/i);
  if (m) return m[0].toLowerCase();
  m = text.match(/\bgl-\d+\b/i);
  if (m) return m[0];
  m = text.match(/\bgh-\d+\b/i);
  return m ? m[0] : null;
}

export function extractLinkedIssueIds(body) {
  if (!body) return [];
  const text = stripMarkdownCode(body);
  const ids = [...String(text).matchAll(/\b(?:closes?|closed|closing|fix(?:es|ed)?|fixing|resolv(?:e|es|ed|ing))\s*:?\s*#(\d+)/gi)].map(m => m[1]);
  // GROM-21: `Closes grom-21` is a close-linked grom issue, same as `Closes #N`.
  for (const m of String(text).matchAll(/\b(?:closes?|closed|closing|fix(?:es|ed)?|fixing|resolv(?:e|es|ed|ing))\s*:?\s*grom-(\d+)\b/gi))
    ids.push(`grom-${m[1].toLowerCase()}`);
  return ids;
}

// Bitbucket Cloud: use `bb` CLI if available, else fall back to `gh`? For now require `bb` or `git` + API.
// We wrap `bb pr list` similar to glab; if `bb` missing, give actionable error.
// Bitbucket Cloud API could also be used via curl, but CLI is simpler for open-source.

export async function bbPrList(repoFullName, opts = {}) {
  // Try `bb` first (https://bitbucket.org/blog/announcing-the-bitbucket-cli)
  const baseArgs = ['pr', 'list', '--repo', repoFullName, '--format', 'json'];
  // state:'all' callers (MCP list_prs) need MERGED/DECLINED too — ask for
  // every state unless the caller asked for open only. Not every bb build
  // knows --all, so fall back to the default (open) list instead of failing.
  const wantedAll = !opts.openOnly;
  const parse = (stdout) => {
    const prs = JSON.parse(stdout);
    const arr = Array.isArray(prs) ? prs : (prs.values || prs.data || []);
    return arr.map(pr => {
      const rawState = String(pr.state || '').toUpperCase();
      return {
      number: pr.id || pr.number,
      title: pr.title || '',
      headRefName: pr.source?.branch?.name || pr.source_branch || '',
      branch: pr.source?.branch?.name || pr.source_branch || '',
      body: pr.description || pr.body || '',
      state: rawState === 'DECLINED' ? 'CLOSED' : rawState,
      url: pr.links?.html?.href || pr.url || '',
      statusCheckRollup: pr.buildStatuses || [],
      ci: deriveCi(pr.buildStatuses || []),
      detailBugId: extractBugId(pr.description || pr.body || ''),
      linkedIssueIds: extractLinkedIssueIds(pr.description || pr.body || ''),
      mergeSha: pr.merge_commit?.hash || pr.mergeCommit?.hash || null,
      _raw: pr,
      };
    });
  };
  const run = async (a) => {
    const { stdout } = await execFileAsync('bb', a, { maxBuffer: 10 * 1024 * 1024, timeout: 15000 });
    return parse(stdout);
  };
  try {
    try {
      return await run(wantedAll ? [...baseArgs, '--all'] : baseArgs);
    } catch (e) {
      if (!wantedAll) throw e;
      if (e.code === 'ENOENT') throw e;
      if (!/unknown (flag|option)|unrecognized/i.test((e.stderr || e.message || '').toString())) throw e;
      return await run(baseArgs);
    }
  } catch (e) {
    if (e.code === 'ENOENT' || /not found/i.test(e.message)) {
      throw new Error(`bitbucket provider requires bb CLI (https://support.atlassian.com/bitbucket-cloud/docs/managing-commands/) or configure scm to github/gitlab for this repo; bb not found on PATH`);
    }
    // If bb exists but repo not bitbucket, surface original error with hint
    throw new Error(`bitbucket pr list failed for ${repoFullName}: ${e.message} — ensure bb is authenticated (bb auth login) and repo is on bitbucket.org`);
  }
}

export async function bbPrView(repoFullName, prNumber) {
  const { stdout } = await execFileAsync('bb', ['pr', 'view', String(prNumber), '--repo', repoFullName, '--format', 'json'], { maxBuffer: 5 * 1024 * 1024, timeout: 15000 });
  const pr = JSON.parse(stdout);
  const withSha = (p) => {
    if (!p || typeof p !== 'object') return p;
    const mergeSha = p.merge_commit?.hash || p.mergeCommit?.hash || null;
    if (String(p.state || '').toUpperCase() === 'DECLINED') {
      return { ...p, state: 'CLOSED', mergeSha, _raw: { ...(p._raw || {}), state: 'DECLINED' } };
    }
    return { ...p, mergeSha };
  };
  return Array.isArray(pr) ? pr.map(withSha) : withSha(pr);
}

export async function bbPrMerge(repoFullName, prNumber, strategy = 'squash', opts = {}) {
  // bb has no per-PR queue-when-green flag (pending-merge is a branch
  // setting, not something the seam can queue) — never merge immediately
  // and pretend it queued; fail loudly so callers don't misread ok:true.
  if (opts.auto) {
    const e = new Error(`auto-merge is not supported on bitbucket (repo ${repoFullName} uses bitbucket) — no per-PR queue-when-green flag exists; merge once checks are green or use force`);
    e.code = 'AUTO_MERGE_UNSUPPORTED';
    throw e;
  }
  const flag = strategy === 'rebase' ? '--rebase' : strategy === 'merge' ? '--merge' : '--squash';
  const args = ['pr', 'merge', String(prNumber), '--repo', repoFullName, flag];
  if (opts.dryRun) return { dryRun: true, cmd: `bb ${args.join(' ')}` };
  const { stdout, stderr } = await execFileAsync('bb', args, { maxBuffer: 5 * 1024 * 1024, timeout: 30000 });
  return { stdout, stderr };
}

export async function bbPrCancelAuto(repoFullName, prNumber, opts = {}) {
  if (opts.dryRun) return { dryRun: true, cmd: `# auto-merge is not supported on bitbucket (nothing to cancel for ${repoFullName}#${prNumber})` };
  const e = new Error(`auto-merge is not supported on bitbucket (repo ${repoFullName} uses bitbucket) — nothing to cancel`);
  e.code = 'AUTO_MERGE_UNSUPPORTED';
  throw e;
}

function bbStateOf(view) {
  const v = Array.isArray(view) ? view[0] : view;
  const rawState = String(v?.state || '').toUpperCase();
  // Bitbucket `decline` normalizes to CLOSED; keep original in _raw.state for debug
  const state = rawState === 'DECLINED' ? 'CLOSED' : rawState;
  return { raw: v || {}, state, rawState };
}

function bbBranchOf(view) {
  const v = Array.isArray(view) ? view[0] : view;
  return v?.source?.branch?.name || v?.source_branch || v?.headRefName || v?.branch || '';
}

export async function bbPrComment(repoFullName, prNumber, body, opts = {}) {
  const args = ['pr', 'comment', String(prNumber), '--repo', repoFullName, '-m', body];
  if (opts.dryRun) return { dryRun: true, cmd: `bb ${args.map(a => /\s/.test(a) ? JSON.stringify(a) : a).join(' ')}` };
  try {
    const { stdout } = await execFileAsync('bb', args, { maxBuffer: 5 * 1024 * 1024, timeout: 15000 });
    return { stdout, commented: true };
  } catch (e) {
    if (e.code === 'ENOENT' || /not found/i.test(e.message || '')) throw new Error(`bitbucket provider requires bb CLI (https://support.atlassian.com/bitbucket-cloud/docs/managing-commands/) or configure scm to github/gitlab for this repo; bb not found on PATH`);
    throw e;
  }
}

export async function bbDeleteBranch(repoFullName, branch, opts = {}) {
  if (!branch) return { deletedBranch: false };
  if (opts.dryRun) return { dryRun: true, cmd: `bb pr branch delete ${branch} --repo ${repoFullName} # or DELETE /2.0/repositories/${repoFullName}/refs/branches/${branch}` };
  // Prefer bb CLI; fall back to Cloud API when BITBUCKET credentials exist
  try {
    await execFileAsync('bb', ['pr', 'branch', 'delete', branch, '--repo', repoFullName], { maxBuffer: 2 * 1024 * 1024, timeout: 15000 });
    return { deletedBranch: true };
  } catch (e) {
    if (e.code === 'ENOENT') return { deletedBranch: false, warning: 'bb CLI not found — branch not deleted (PR action still succeeded)' };
    const user = process.env.BITBUCKET_USERNAME || process.env.BB_USERNAME;
    const pass = process.env.BITBUCKET_APP_PASSWORD || process.env.BB_APP_PASSWORD;
    if (user && pass) {
      try {
        const res = await fetch(`https://api.bitbucket.org/2.0/repositories/${repoFullName}/refs/branches/${encodeURIComponent(branch)}`, {
          method: 'DELETE',
          headers: { Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` },
        });
        if (res.ok || res.status === 404) return res.status === 404 ? { deletedBranch: false, warning: 'branch already gone (404)' } : { deletedBranch: true };
      } catch {}
    }
    return { deletedBranch: false, warning: `branch delete skipped: ${(e.message || '').slice(0, 200)}` };
  }
}

// decline is Bitbucket's word for close — closePR is an alias so the SCM seam stays uniform
export async function bbPrClose(repoFullName, prNumber, opts = {}) {
  return bbPrDecline(repoFullName, prNumber, opts);
}

export async function bbPrDecline(repoFullName, prNumber, opts = {}) {
  if (opts.dryRun) {
    const cmds = [];
    if (opts.comment) cmds.push(`bb pr comment ${prNumber} --repo ${repoFullName} -m ${JSON.stringify(opts.comment)}`);
    cmds.push(`bb pr decline ${prNumber} --repo ${repoFullName}`);
    if (opts.deleteBranch) cmds.push(`# delete branch <branch> via bb / API (swallow 403/404)`);
    return { dryRun: true, cmd: cmds.join(' && '), commands: cmds };
  }
  let state = '';
  let branch = '';
  try { const s = bbStateOf(await bbPrView(repoFullName, prNumber)); state = s.state; branch = bbBranchOf(s.raw); } catch {}
  if (state === 'MERGED') { const e = new Error(`PR #${prNumber} is already merged`); e.code = 'ALREADY_MERGED'; throw e; }
  if (state === 'CLOSED') return { closed: true, alreadyClosed: true };
  if (opts.comment) {
    try { await bbPrComment(repoFullName, prNumber, opts.comment); } catch (e) { throw e; }
  }
  try {
    const { stdout } = await execFileAsync('bb', ['pr', 'decline', String(prNumber), '--repo', repoFullName], { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
    let warning = null;
    let deletedBranch = false;
    if (opts.deleteBranch && branch) {
      const r = await bbDeleteBranch(repoFullName, branch);
      deletedBranch = !!r.deletedBranch;
      warning = r.warning || null;
    }
    return { closed: true, stdout, _raw: { state: 'DECLINED' }, deletedBranch, warning };
  } catch (e) {
    const msg = (e.stderr || e.message || '').toString();
    if (/already (closed|declined)/i.test(msg)) return { closed: true, alreadyClosed: true, _raw: { state: 'DECLINED' } };
    if (e.code === 'ENOENT' || /not found/i.test(e.message || '')) throw new Error(`bitbucket provider requires bb CLI (https://support.atlassian.com/bitbucket-cloud/docs/managing-commands/) or configure scm to github/gitlab for this repo; bb not found on PATH`);
    // API fallback when bb knows the repo but the subcommand differs
    try {
      const user = process.env.BITBUCKET_USERNAME || process.env.BB_USERNAME;
      const pass = process.env.BITBUCKET_APP_PASSWORD || process.env.BB_APP_PASSWORD;
      if (user && pass) {
        const res = await fetch(`https://api.bitbucket.org/2.0/repositories/${repoFullName}/pullrequests/${prNumber}/decline`, {
          method: 'POST',
          headers: { Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`, 'Content-Type': 'application/json' },
        });
        if (res.ok) return { closed: true, via: 'api', _raw: { state: 'DECLINED' } };
      }
    } catch {}
    throw new Error(`bitbucket pr decline failed for ${repoFullName}: ${(e.message || '').slice(0, 300)} — ensure bb is authenticated (bb auth login) and repo is on bitbucket.org`);
  }
}

export async function bbPrReopen(repoFullName, prNumber, opts = {}) {
  if (opts.dryRun) {
    const cmds = [`bb pr reopen ${prNumber} --repo ${repoFullName}`];
    if (opts.comment) cmds.push(`bb pr comment ${prNumber} --repo ${repoFullName} -m ${JSON.stringify(opts.comment)}`);
    return { dryRun: true, cmd: cmds.join(' && '), commands: cmds };
  }
  let state = '';
  try { state = bbStateOf(await bbPrView(repoFullName, prNumber)).state; } catch {}
  if (state === 'MERGED') { const e = new Error(`PR #${prNumber} is already merged`); e.code = 'ALREADY_MERGED'; throw e; }
  if (state === 'OPEN') return { reopened: true, alreadyOpen: true };
  try {
    const { stdout } = await execFileAsync('bb', ['pr', 'reopen', String(prNumber), '--repo', repoFullName], { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
    if (opts.comment) {
      try { await bbPrComment(repoFullName, prNumber, opts.comment); } catch {}
    }
    return { reopened: true, stdout };
  } catch (e) {
    if (e.code === 'ENOENT' || /not found/i.test(e.message || '')) throw new Error(`bitbucket provider requires bb CLI (https://support.atlassian.com/bitbucket-cloud/docs/managing-commands/) or configure scm to github/gitlab for this repo; bb not found on PATH`);
    throw new Error(`bitbucket pr reopen failed for ${repoFullName}: ${(e.message || '').slice(0, 300)} — ensure bb is authenticated (bb auth login)`);
  }
}

export async function bbPrReview(repoFullName, prNumber, opts = {}) {
  const event = String(opts.event || '').toUpperCase();
  if (!['REQUEST_CHANGES', 'APPROVE', 'COMMENT'].includes(event)) throw new Error(`review event must be REQUEST_CHANGES|APPROVE|COMMENT, got "${opts.event}"`);
  const body = opts.body || '';
  if (event === 'REQUEST_CHANGES' && !body.trim()) { const e = new Error('review body required for REQUEST_CHANGES'); e.code = 'EMPTY_BODY'; throw e; }
  if (opts.dryRun) return { dryRun: true, cmd: `bb pr comment ${prNumber} --repo ${repoFullName} -m ${JSON.stringify(body || event)}` };
  const prefix = event === 'REQUEST_CHANGES' ? '[CHANGES REQUESTED] ' : event === 'APPROVE' ? '[APPROVED] ' : '';
  await bbPrComment(repoFullName, prNumber, prefix + (body || event));
  return { reviewed: true, reviewDecision: event === 'REQUEST_CHANGES' ? 'CHANGES_REQUESTED' : event === 'APPROVE' ? 'APPROVED' : 'COMMENTED' };
}

export function normalizeBbActivities(activities) {
  if (!activities) return [];
  const arr = Array.isArray(activities) ? activities : (activities.values || activities.data || []);
  return arr
    .filter(a => a && a.comment)
    .map(a => {
      const c = a.comment;
      const rawBody = c.content?.raw ?? c.content?.html ?? c.body ?? '';
      return {
        id: c.id ?? null,
        author: c.user?.display_name || c.user?.nickname || 'unknown',
        body: String(rawBody).replace(/<[^>]*>/g, ''),
        createdAt: c.created_on || c.createdAt || null,
        url: c.links?.html?.href || null,
        _raw: a,
      };
    });
}

export async function bbPrComments(repoFullName, prNumber, opts = {}) {
  const args = ['pr', 'activities', String(prNumber), '--repo', repoFullName, '--format', 'json'];
  if (opts.dryRun) return { dryRun: true, cmd: `bb ${args.join(' ')}` };
  try {
    const { stdout } = await execFileAsync('bb', args, { maxBuffer: 10 * 1024 * 1024, timeout: 15000 });
    return normalizeBbActivities(JSON.parse(stdout));
  } catch (e) {
    if (e.code === 'ENOENT' || /not found/i.test(e.message || '')) throw new Error(`bitbucket provider requires bb CLI (https://support.atlassian.com/bitbucket-cloud/docs/managing-commands/) or configure scm to github/gitlab for this repo; bb not found on PATH — install bb or run bb auth login`);
    throw new Error(`bitbucket pr activities failed for ${repoFullName}: ${(e.message || '').slice(0, 300)}`);
  }
}

export async function bbIssueClose(repoFullName, issueNumber, opts = {}) {
  const args = ['issue', 'close', String(issueNumber), '--repo', repoFullName];
  if (opts.dryRun) return { dryRun: true, cmd: `bb ${args.join(' ')}` };
  const { stdout } = await execFileAsync('bb', args, { maxBuffer: 5 * 1024 * 1024 });
  return { stdout, closed: true };
}

function mapBbBranch(b) {
  const name = b?.name || '';
  const sha = b?.target?.hash || b?.target?.commit?.hash || '';
  const dateStr = b?.target?.date || b?.target?.commit?.date || null;
  let lastCommitAt = 0;
  if (dateStr) {
    const t = Date.parse(dateStr);
    if (Number.isFinite(t)) lastCommitAt = Math.floor(t / 1000);
  }
  return { name, displayName: name, lastCommitAt, commitSha: sha ? String(sha).slice(0, 7) : '', isRemote: true, source: 'api' };
}

export async function bbBranchList(repoFullName, opts = {}) {
  const fetchFn = opts.fetchFn || fetch;
  try {
    const user = process.env.BITBUCKET_USERNAME || process.env.BB_USERNAME;
    const pass = process.env.BITBUCKET_APP_PASSWORD || process.env.BB_APP_PASSWORD;
    const headers = { Accept: 'application/json' };
    if (user && pass) headers.Authorization = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
    const res = await fetchFn(`https://api.bitbucket.org/2.0/repositories/${repoFullName}/refs/branches?pagelen=50`, { headers });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`bitbucket branch list failed ${res.status}: ${text.slice(0, 300)}`);
    }
    const data = await res.json().catch(() => ({}));
    const arr = Array.isArray(data) ? data : (data.values || []);
    return arr.map(mapBbBranch).filter((b) => b.name);
  } catch (e) {
    if (e.code === 'PROVIDER_MISSING') throw e;
    throw e;
  }
}

export async function bbPrCreate(repoFullName, { head, base, title, body, draft } = {}, opts = {}) {
  if (!head || !base || !String(title || '').trim()) {
    const e = new Error('head, base, and title are required to create a PR');
    e.code = 'BAD_ARGS';
    throw e;
  }
  const warning = draft ? 'draft not supported on bitbucket (created as non-draft)' : null;
  const execFn = opts.execFn || ((args) => execFileAsync('bb', args, { maxBuffer: 5 * 1024 * 1024, timeout: 20000 }));
  const args = ['pr', 'create', '--repo', repoFullName, '--source', head, '--destination', base, '--title', String(title).trim()];
  if (body) args.push('--description', String(body));
  if (opts.dryRun) return { dryRun: true, cmd: `bb ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}${warning ? ` # ${warning}` : ''}`, ...(warning ? { warning } : {}) };
  try {
    const { stdout } = await execFn(args);
    const out = String(stdout || '').trim();
    let parsed = null;
    try { parsed = JSON.parse(out); } catch {}
    const v = Array.isArray(parsed) ? parsed[0] : parsed;
    const number = v?.id ?? v?.number ?? (() => { const m = out.match(/#?(\d+)/); return m ? Number(m[1]) : null; })();
    const url = v?.links?.html?.href || v?.url || (() => { const m = out.match(/https?:\/\/\S+/); return m ? m[0].replace(/[),.]*$/, '') : null; })();
    return { number, url, title: String(title).trim(), headRefName: head, baseRefName: base, isDraft: false, ...(warning ? { warning } : {}), _raw: parsed || { stdout: out } };
  } catch (e) {
    const missing = e.code === 'ENOENT' || /not found/i.test(e.message || '') || /unknown command|no such command/i.test((e.stderr || '') + ' ' + (e.message || ''));
    if (missing) {
      // Cloud API fallback when bb is missing or lacks the subcommand
      const user = process.env.BITBUCKET_USERNAME || process.env.BB_USERNAME;
      const pass = process.env.BITBUCKET_APP_PASSWORD || process.env.BB_APP_PASSWORD;
      if (user && pass) {
        try {
          const fetchFn = opts.fetchFn || fetch;
          const res = await fetchFn(`https://api.bitbucket.org/2.0/repositories/${repoFullName}/pullrequests`, {
            method: 'POST',
            headers: { Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: String(title).trim(), description: body || '', source: { branch: { name: head } }, destination: { branch: { name: base } } }),
          });
          const text = await res.text().catch(() => '');
          if (!res.ok) {
            if (/already exists|already.*open/i.test(text)) {
              const err = new Error(`a PR already exists for ${head} → ${base}`);
              err.code = 'ALREADY_EXISTS';
              throw err;
            }
            throw new Error(`bitbucket api create failed ${res.status}: ${text.slice(0, 300)}`);
          }
          let data = null;
          try { data = JSON.parse(text); } catch {}
          return { number: data?.id ?? null, url: data?.links?.html?.href || null, title: String(title).trim(), headRefName: head, baseRefName: base, isDraft: false, ...(warning ? { warning } : {}), _raw: data || { stdout: text }, via: 'api' };
        } catch (apiErr) {
          if (apiErr.code === 'ALREADY_EXISTS') throw apiErr;
          // fall through to actionable missing error below
        }
      }
      const err = new Error('bitbucket provider requires bb CLI (https://support.atlassian.com/bitbucket-cloud/docs/managing-commands/) or configure scm to github/gitlab for this repo; bb not found on PATH');
      err.code = 'PROVIDER_MISSING';
      throw err;
    }
    const msg = String(e.stderr || e.message || '');
    if (/already exists|already.*open/i.test(msg)) {
      const m = msg.match(/https?:\/\/\S+/);
      const existingUrl = m ? m[0].replace(/[),.]*$/, '') : null;
      const err = new Error(`a PR already exists for ${head} → ${base}${existingUrl ? `: ${existingUrl}` : ''}`);
      err.code = 'ALREADY_EXISTS';
      err.existingUrl = existingUrl;
      throw err;
    }
    throw e;
  }
}

export class BitbucketScm extends ScmProvider {
	get name() { return 'bitbucket'; }
	get hosts() { return ['bitbucket.org']; }

	normalizeActionLabel(action) {
		return action === 'close' ? 'decline' : action;
	}

	async listPRs(repoOrOpts, maybeOpts) {
		const { repo, opts } = this._forRepo(repoOrOpts, maybeOpts);
		return bbPrList(repo, opts);
	}
	async getPR(a, b, c) {
		const { repo, num } = this._forRepoNum(a, b, c);
		return bbPrView(repo, num);
	}
	async mergePR(a, b, c, d) {
		const { repo, num, strategy, opts } = this._forRepoMerge(a, b, c, d);
		return bbPrMerge(repo, num, strategy, opts);
	}
	async disableAutoMerge(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return bbPrCancelAuto(repo, num, opts);
	}
	async closePR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return bbPrClose(repo, num, opts);
	}
	async reopenPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return bbPrReopen(repo, num, opts);
	}
	async reviewPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return bbPrReview(repo, num, opts);
	}
	async listComments(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return bbPrComments(repo, num, opts);
	}
	async deleteBranch(a, b, c) {
		const { repo, branch, opts } = this._forRepoBranch(a, b, c);
		return bbDeleteBranch(repo, branch, opts);
	}
	async closeIssue(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return bbIssueClose(repo, num, opts);
	}
	extractBugId(body) { return extractBugId(body); }
	extractLinkedIssueIds(body) { return extractLinkedIssueIds(body); }
	deriveCi(data) { return deriveCi(data); }
	async createPR(a, b, c) {
		const { repo, params, opts } = this._forRepoCreate(a, b, c);
		return bbPrCreate(repo, params, opts);
	}
	async listBranches(repoOrOpts, maybeOpts) {
		const { repo, opts } = this._forRepo(repoOrOpts, maybeOpts);
		return bbBranchList(repo, opts);
	}
	async getDefaultBranch(repoOrOpts, maybeOpts) {
		const { repo, opts } = this._forRepo(repoOrOpts, maybeOpts);
		try {
			const fetchFn = opts.fetchFn || fetch;
			const user = process.env.BITBUCKET_USERNAME || process.env.BB_USERNAME;
			const pass = process.env.BITBUCKET_APP_PASSWORD || process.env.BB_APP_PASSWORD;
			const headers = { Accept: 'application/json' };
			if (user && pass) headers.Authorization = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
			const res = await fetchFn(`https://api.bitbucket.org/2.0/repositories/${repo}`, { headers });
			if (res.ok) {
				const j = await res.json().catch(() => ({}));
				if (j?.mainbranch?.name) return { name: j.mainbranch.name, source: 'api' };
			}
		} catch {}
		return { name: 'main', source: 'fallback' };
	}
}

export const bitbucketProvider = new BitbucketScm();
