import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ghPrDiff, ghPrMerge } from './github.mjs';
const execFileAsync = promisify(execFile);
import { loadConfig, ensureDefaultConfig, validateConfig, saveConfig, getConfigPath } from './config.mjs';
import { findLocalRepos, matchRepos, getTrackedRepos } from './discover.mjs';
import { buildOverview } from './overview.mjs';
import { buildDeployCommands, runDeploy, probeDeployedSha } from './deploy.mjs';
import { loadOverview, mutateState } from './state.mjs';
import { VERSION } from './cmd/shared.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DASHBOARD_HTML = path.join(__dirname, '..', 'dashboard', 'index.html');

async function getOverviewCachedFirst() {
  return loadOverview();
}

async function buildLiveOverview() {
  const config = ensureDefaultConfig();
  const localFindings = await findLocalRepos(config.scanRoots, config);
  const wantsDetailRegistry = config.defaults?.bugs === 'detail';
  if (wantsDetailRegistry) {
    try {
      const { detailReposList } = await import('./bugs/detail.mjs');
      const detailRepos = await detailReposList();
      const { matched } = matchRepos(detailRepos, localFindings, config);
      const annotated = matched.map(m => ({
        ...m,
        scm: config.repos?.[m.fullName]?.scm || config.defaults?.scm || 'github',
        bugs: config.repos?.[m.fullName]?.bugs || config.defaults?.bugs || 'detail',
      }));
      return buildOverview(annotated, config);
    } catch (e) {
      // detail unavailable — fall through to hybrid with warning
      console.error(`buildLiveOverview detail failed: ${e.message} — falling back to hybrid`);
    }
  }
  const { matched } = getTrackedRepos(localFindings, config);
  return buildOverview(matched, config);
}

function sendJson(res, obj, status = 200) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function sendText(res, body, contentType = 'text/plain', status = 200) {
  res.writeHead(status, { 'Content-Type': contentType, 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

export function createServer(opts = {}) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const pathname = url.pathname;

    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

    try {
      if (pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, { ok: true, version: VERSION });
      }
      if (pathname === '/' || pathname === '/index.html' || pathname === '/queue' || pathname === '/config' || pathname.startsWith('/config/') || pathname === '/repos' || pathname.startsWith('/repos/') || pathname === '/prs' || pathname.startsWith('/prs/') || pathname.startsWith('/bugs/') || pathname.startsWith('/bug/')) {
        // querystring is ignored on purpose — ?repo= (global repo focus) is dashboard-only, applied client-side
        if (fs.existsSync(DASHBOARD_HTML)) {
          const html = fs.readFileSync(DASHBOARD_HTML, 'utf8');
          sendText(res, html, 'text/html');
        } else {
          sendText(res, '<h1>devflow dashboard</h1><p>dashboard/index.html not found</p>', 'text/html', 500);
        }
        return;
      }

      if (pathname === '/api/overview' && req.method === 'GET') {
        // Check ?live=1 query or if we want cached-first: return cached instantly, client will poll again?
        // Simple: if ?cached=1 returns cached, otherwise live. Default: live with cached fallback on error.
        // For fast render, client will first fetch with ?cached=1 then fetch live.
        if (url.searchParams.get('cached') === '1') {
          const cached = await getOverviewCachedFirst();
          if (cached) return sendJson(res, { ...cached, cached: true });
          // no cache, fall through to live
        }
        const live = await buildLiveOverview();
        return sendJson(res, { ...live, cached: false });
      }

      if (pathname.startsWith('/api/repos/') && req.method === 'GET') {
        // /api/repos/:owner/:repo  -> repo = owner/repo (contains slash)
        const repo = decodeURIComponent(pathname.slice('/api/repos/'.length));
        const live = await buildLiveOverview();
        const found = live.repos.find(r => r.repo === repo);
        if (!found) return sendJson(res, { error: `repo ${repo} not found` }, 404);
        return sendJson(res, found);
      }

      if (pathname.startsWith('/api/prs/') && pathname.endsWith('/diff') && req.method === 'GET') {
        // /api/prs/:owner/:repo/:n/diff  -> tricky: repo has slash, pr number after
        // pattern: /api/prs/<owner>/<repo>/<n>/diff
        const parts = pathname.split('/');
        // ['', 'api', 'prs', owner, repo, n, 'diff']
        if (parts.length !== 7) return sendJson(res, { error: 'bad path, expected /api/prs/:owner/:repo/:n/diff' }, 400);
        const owner = parts[3], repo = parts[4], n = parts[5];
        const full = `${owner}/${repo}`;
        const diff = await ghPrDiff(full, n);
        // truncate check
        if (diff.length > 500 * 1024) {
          const trunc = diff.slice(0, 500 * 1024) + '\n\n[truncated — >500KB, view on GitHub]';
          return sendText(res, trunc, 'text/plain');
        }
        return sendText(res, diff, 'text/plain');
      }

      if (pathname.startsWith('/api/prs/') && req.method === 'GET') {
        // /api/prs/:owner/:repo/:n  -> PR view (state, checks, etc)
        const parts = pathname.split('/');
        // ['', 'api', 'prs', owner, repo, n]
        if (parts.length === 6) {
          const owner = parts[3], repo = parts[4], n = parts[5];
          const full = `${owner}/${repo}`;
          try {
            const { ghPrView, deriveCi, extractBugId } = await import('./github.mjs');
            const pr = await ghPrView(full, n);
            pr.ci = deriveCi(pr.statusCheckRollup);
            pr.detailBugId = extractBugId(pr.body);
            pr.branch = pr.headRefName;
            return sendJson(res, pr);
          } catch (e) {
            return sendJson(res, { error: e.message||String(e) }, 404);
          }
        }
      }

      if (pathname.startsWith('/api/prs/') && pathname.endsWith('/conflicts') && req.method === 'GET') {
        // /api/prs/:owner/:repo/:n/conflicts — what files conflict with base?
        const parts = pathname.split('/');
        // ['', 'api', 'prs', owner, repo, n, 'conflicts']
        if (parts.length !== 7) return sendJson(res, { error: 'bad path, expected /api/prs/:owner/:repo/:n/conflicts' }, 400);
        const owner = parts[3], repoPart = parts[4], n = parts[5];
        const full = `${owner}/${repoPart}`;
        try {
          const { ghPrView } = await import('./github.mjs');
          const pr = await ghPrView(full, n);
          const baseRef = pr.baseRefName || 'main';
          const headRef = pr.headRefName;
          if (!headRef) return sendJson(res, { error: 'PR has no headRefName' }, 400);
          const config = ensureDefaultConfig();
          const localFindings = await findLocalRepos(config.scanRoots, config);
          // use hybrid matching (detail registry when defaults.bugs===detail, else config+discovered) — same as buildLiveOverview
          let matched = [];
          const wantsDetail = config.defaults?.bugs === 'detail';
          if (wantsDetail) {
            try {
              const { detailReposList } = await import('./bugs/detail.mjs');
              const detailRepos = await detailReposList();
              const res = matchRepos(detailRepos, localFindings, config);
              matched = res.matched;
            } catch {}
          }
          if (!matched.length) {
            const res = getTrackedRepos(localFindings, config);
            matched = res.matched;
          }
          const m = matched.find(x => x.fullName === full);
          const repoPath = m?.path || localFindings.find(f => f.fullName === full)?.path;
          if (!repoPath || !fs.existsSync(repoPath)) return sendJson(res, { error: `no local checkout for ${full} (set repos.${full}.path)` }, 400);
          await execFileAsync('git', ['-C', repoPath, 'fetch', 'origin'], { timeout: 15000 }).catch(()=>{});
          let baseSha = '';
          try {
            const r = await execFileAsync('git', ['-C', repoPath, 'merge-base', `origin/${baseRef}`, `origin/${headRef}`], { timeout: 5000 });
            baseSha = r.stdout.trim();
          } catch {
            // fallback: try without origin/ prefix
            const r = await execFileAsync('git', ['-C', repoPath, 'merge-base', baseRef, headRef], { timeout: 5000 });
            baseSha = r.stdout.trim();
          }
          const { stdout } = await execFileAsync('git', ['-C', repoPath, 'merge-tree', baseSha, `origin/${headRef}`, `origin/${baseRef}`], { maxBuffer: 10*1024*1024, timeout: 10000 }).catch(async () => {
            // fallback without origin/
            return execFileAsync('git', ['-C', repoPath, 'merge-tree', baseSha, headRef, baseRef], { maxBuffer: 10*1024*1024, timeout: 10000 });
          });
          const conflicts = [];
          const blocks = stdout.split('changed in both');
          for (let i=1; i<blocks.length; i++) {
            const block = blocks[i];
            if (block.includes('<<<<<<<')) {
              const mm = block.match(/^\s*base\s+\d+\s+[0-9a-f]+\s+(.+)$/m);
              if (mm) conflicts.push(mm[1].trim());
              else {
                const mm2 = block.match(/^\s*our\s+\d+\s+[0-9a-f]+\s+(.+)$/m);
                if (mm2) conflicts.push(mm2[1].trim());
              }
            }
          }
          if (conflicts.length===0 && stdout.includes('<<<<<<<')) {
            const re = /changed in both\s+base\s+\d+\s+[0-9a-f]+\s+(.+)/g;
            let mm; while ((mm=re.exec(stdout))) conflicts.push(mm[1].trim());
          }
          const allChangedInBoth = [];
          {
            const re2 = /changed in both\s+base\s+\d+\s+[0-9a-f]+\s+(.+)/g;
            let mm; while ((mm=re2.exec(stdout))) allChangedInBoth.push(mm[1].trim());
          }
          return sendJson(res, { repo: full, pr: n, baseRef, headRef, mergeable: pr.mergeable, mergeStateStatus: pr.mergeStateStatus, conflicts, allChangedInBoth, rawPreview: stdout.slice(0, 8000) });
        } catch (e) {
          return sendJson(res, { error: e.message||String(e), stack: e.stack }, 500);
        }
      }

      if (pathname === '/api/merge' && req.method === 'POST') {
        const body = await readJson(req);
        const { repo, pr, strategy, force, deleteBranch } = body;
        if (!repo || !pr) return sendJson(res, { error: 'repo and pr required' }, 400);
        const config = ensureDefaultConfig();
        let strat = strategy || config.repos?.[repo]?.merge || 'squash';
        // green gate: refuse unless force or ci === pass
        if (!force) {
          try {
            const { ghPrView, deriveCi } = await import('./github.mjs');
            const prInfo = await ghPrView(repo, pr);
            const stateUpper = String(prInfo.state || '').toUpperCase();
            if (stateUpper === 'MERGED') {
              return sendJson(res, { ok: true, alreadyMerged: true, state: prInfo.state, strategy: strat });
            }
            if (stateUpper === 'CLOSED') {
              return sendJson(res, { ok: false, error: `PR #${pr} is already closed (${prInfo.state}).`, state: prInfo.state, retryable: false }, 409);
            }
            const ci = deriveCi(prInfo.statusCheckRollup);
            if (ci !== 'pass' && ci !== 'unknown') {
              const failing = (prInfo.statusCheckRollup || [])
                .filter(r => {
                  const s = (r.conclusion || r.state || '').toUpperCase();
                  return s === 'FAILURE' || s === 'FAILED' || s === 'ERROR';
                })
                .map(r => r.name || r.workflowName || 'unknown')
                .filter(Boolean);
              // if no explicit failures but still not pass, list pending
              const pending = ci === 'pending' ? (prInfo.statusCheckRollup || [])
                .filter(r => {
                  const s = (r.conclusion || r.state || '').toUpperCase();
                  return s === 'PENDING' || s === 'IN_PROGRESS' || s === 'QUEUED' || s === 'WAITING' || s === 'ACTION_REQUIRED';
                })
                .map(r => r.name || r.workflowName || 'unknown') : [];
              const details = failing.length ? `Failing: ${failing.join(', ')}` : pending.length ? `Pending: ${pending.join(', ')}` : `CI ${ci}`;
              return sendJson(res, { ok: false, error: `CI is ${ci} — not green. ${details}. Use force:true to override.`, ci, failing, pending, state: prInfo.state }, 409);
            }
          } catch (gateErr) {
            // if gate check itself failed with 409 already sent, don't continue; otherwise if fetch error, allow merge attempt but log
            if (gateErr && gateErr._sent) throw gateErr;
            // if GH fetch failed, don't block — proceed to merge (will surface error)
          }
        }
        try {
          const result = await ghPrMerge(repo, pr, strat, { deleteBranch: !!deleteBranch });
          return sendJson(res, { ok: true, strategy: strat, result });
        } catch (e) {
          const raw = e.stderr ? e.stderr.toString() : (e.message || String(e));
          const is504 = /504|Unicorn|Gateway Timeout/i.test(raw);
          // check if PR actually merged despite the error (GitHub 504 often succeeds)
          try {
            const { ghPrView } = await import('./github.mjs');
            const prInfo = await ghPrView(repo, pr);
            if (String(prInfo.state||'').toUpperCase() === 'MERGED') {
              return sendJson(res, { ok: true, alreadyMerged: true, state: prInfo.state, strategy: strat, warning: is504 ? 'GitHub returned 504 Unicorn but PR is now merged — treating as success (transient).' : undefined });
            }
            if (String(prInfo.state||'').toUpperCase() === 'CLOSED') {
              // closed without merge — surface that
              return sendJson(res, { ok: false, error: `PR #${pr} is already closed (${prInfo.state}).`, state: prInfo.state, retryable: false }, 409);
            }
          } catch {}
          // friendly error without dumping HTML
          const stripped = raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
          const friendly = is504
            ? `GitHub hiccup (504 Unicorn) — GitHub didn't respond in time. The PR may have still merged. Refresh the page and check https://github.com/${repo}/pull/${pr} ; if it's still open, retry in a few seconds.`
            : stripped.slice(0, 900) || 'Merge failed';
          return sendJson(res, { ok: false, error: friendly, raw: raw.slice(0, 3000), retryable: is504 || /timeout/i.test(raw) }, is504 ? 502 : 500);
        }
      }

      if (pathname === '/api/deploy' && req.method === 'POST') {
        const body = await readJson(req);
        const { repo } = body;
        if (!repo) return sendJson(res, { error: 'repo required' }, 400);
        const config = ensureDefaultConfig();
        const info = buildDeployCommands(repo, config);
        if (!info) return sendJson(res, { error: `No deploy configured for ${repo}` }, 400);
        const wantsStream = url.searchParams.get('stream') === '1';
        if (wantsStream) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
            'X-Accel-Buffering': 'no',
          });
          let closed = false;
          req.on('close', () => { closed = true; });
          try {
            const { runDeployStreaming } = await import('./deploy.mjs');
            res.write(`data: ${JSON.stringify({ type: 'start', info })}\n\n`);
            const result = await runDeployStreaming(repo, config, {
              onData: (chunk, stream) => {
                if (closed) return;
                res.write(`data: ${JSON.stringify({ type: stream, chunk })}\n\n`);
              },
            });
            if (closed) return;
            mutateState(draft => { draft.lastRun[repo] = { at: new Date().toISOString(), deployType: info.type, ok: true }; });
            res.write(`data: ${JSON.stringify({ type: 'done', ok: true, info, result: { stdout: result.stdout.slice(-4000), stderr: result.stderr.slice(-4000), code: result.code } })}\n\n`);
            res.end();
          } catch (e) {
            if (closed) return;
            mutateState(draft => { draft.lastRun[repo] = { at: new Date().toISOString(), deployType: info.type, ok: false, error: e.message }; });
            res.write(`data: ${JSON.stringify({ type: 'error', error: e.message, info })}\n\n`);
            res.end();
          }
          return;
        }
        try {
          const result = await runDeploy(repo, config);
          // record
          mutateState(draft => { draft.lastRun[repo] = { at: new Date().toISOString(), deployType: info.type, ok: true }; });
          return sendJson(res, { ok: true, info, result });
        } catch (e) {
          mutateState(draft => { draft.lastRun[repo] = { at: new Date().toISOString(), deployType: info.type, ok: false, error: e.message }; });
          return sendJson(res, { ok: false, error: e.message, info }, 500);
        }
      }

      if (pathname === '/api/close' && req.method === 'POST') {
        const body = await readJson(req);
        const { bugId, state: closeState } = body;
        if (!bugId) return sendJson(res, { error: 'bugId required' }, 400);
        const { closeBugAndIssues } = await import('./close.mjs');
        try {
          const result = await closeBugAndIssues(bugId, closeState || 'resolved');
          return sendJson(res, result);
        } catch (e) {
          return sendJson(res, { error: e.message || String(e) }, 500);
        }
      }

      if (pathname === '/api/config' && req.method === 'GET') {
        const config = loadConfig();
        const errors = validateConfig(config);
        return sendJson(res, { config, errors, path: getConfigPath() });
      }

      if (pathname === '/api/agent-presets' && req.method === 'GET') {
        const { AGENT_PRESETS, AGENT_PLACEHOLDERS, AGENT_PLACEHOLDER_HELP } = await import('./agent/index.mjs');
        return sendJson(res, { presets: AGENT_PRESETS, placeholders: AGENT_PLACEHOLDERS, help: AGENT_PLACEHOLDER_HELP });
      }

      if (pathname.startsWith('/api/bugs/') && req.method === 'GET') {
        const bugId = decodeURIComponent(pathname.slice('/api/bugs/'.length));
        if (!bugId || bugId.includes('/')) return sendJson(res, { error: 'bad bug id' }, 400);
        try {
          // try overview first (works for both github and detail)
          try {
            const live = await buildLiveOverview();
            for (const r of live.repos) {
              const found = (r.pendingBugs || []).find(b => b.id === bugId);
              if (found) return sendJson(res, found);
            }
          } catch {}
          // try detail if needed
          if (bugId.startsWith('bug_') || bugId.includes('-')) {
            try {
              const { detailBugShow, detailReposList } = await import('./bugs/detail.mjs');
              const bug = await detailBugShow(bugId);
              try {
                const detailRepos = await detailReposList();
                const match = detailRepos.find(r => r.id === bug.repoId);
                if (match) bug.repo = match.fullName;
              } catch {}
              return sendJson(res, bug);
            } catch {}
          }
          // try github as fallback: search matched repos
          const config = ensureDefaultConfig();
          const localFindings = await findLocalRepos(config.scanRoots, config);
          let matched = [];
          if (config.defaults?.bugs === 'detail') {
            try { const { detailReposList } = await import('./bugs/detail.mjs'); const dr = await detailReposList(); matched = matchRepos(dr, localFindings, config).matched; } catch {}
          }
          if (!matched.length) matched = getTrackedRepos(localFindings, config).matched;
          for (const m of matched) {
            try {
              const { getBugSourceForRepo } = await import('./bugs/base.mjs');
              const { provider } = getBugSourceForRepo(m.fullName, config);
              const b = await provider.getBug(m.fullName, bugId);
              if (b) return sendJson(res, b);
            } catch {}
          }
          return sendJson(res, { error: 'bug not found' }, 404);
        } catch (e) {
          return sendJson(res, { error: e.message || String(e) }, 404);
        }
      }

      if (pathname === '/api/worktree' && req.method === 'POST') {
        const body = await readJson(req);
        const bugId = body.bugId || body.bug_id || body.id;
        if (!bugId) return sendJson(res, { error: 'bugId required' }, 400);
        try {
          const { createWorktree } = await import('./worktree.mjs');
          let bug = null;
          let repoFullName = body.repo || null;
          // try overview first to find repo quickly
          try {
            const live = await buildLiveOverview();
            for (const r of live.repos) {
              const found = (r.pendingBugs || []).find(b => b.id === bugId);
              if (found) { bug = found; repoFullName = r.repo; break; }
            }
          } catch {}
          if (!bug && !repoFullName) {
            // try provider search
            const cfg = ensureDefaultConfig();
            const lf = await findLocalRepos(cfg.scanRoots, cfg);
            let matched = [];
            if (cfg.defaults?.bugs === 'detail') {
              try { const { detailReposList } = await import('./bugs/detail.mjs'); const dr = await detailReposList(); matched = matchRepos(dr, lf, cfg).matched; } catch {}
            }
            if (!matched.length) matched = getTrackedRepos(lf, cfg).matched;
            for (const m of matched) {
              try {
                const { getBugSourceForRepo } = await import('./bugs/base.mjs');
                const { provider } = getBugSourceForRepo(m.fullName, cfg);
                const b = await provider.getBug(m.fullName, bugId);
                if (b) { bug = b; repoFullName = m.fullName; break; }
              } catch {}
            }
            if (!bug) {
              try {
                const { detailBugShow, detailReposList } = await import('./bugs/detail.mjs');
                bug = await detailBugShow(bugId);
                const dr = await detailReposList();
                const mm = dr.find(r => r.id === bug.repoId);
                if (mm) repoFullName = mm.fullName;
                else repoFullName = bug.repo || bug.fullName;
              } catch {}
            }
          }
          if (!repoFullName) return sendJson(res, { error: `cannot resolve repo for bug ${bugId}` }, 400);
          const config = ensureDefaultConfig();
          const localFindings = await findLocalRepos(config.scanRoots, config);
          let matched = [];
          if (config.defaults?.bugs === 'detail') {
            try { const { detailReposList } = await import('./bugs/detail.mjs'); const dr = await detailReposList(); matched = matchRepos(dr, localFindings, config).matched; } catch {}
          }
          if (!matched.length) matched = getTrackedRepos(localFindings, config).matched;
          const m = matched.find(x => x.fullName === repoFullName);
          if (!m) return sendJson(res, { error: `no local checkout for ${repoFullName} (set repos.${repoFullName}.path)` }, 400);
          const { createWorktree: cw } = await import('./worktree.mjs');
          const resWt = await cw(m.path, repoFullName, bugId);
          return sendJson(res, { ok: true, repo: repoFullName, bugId, path: resWt.path, resumed: resWt.resumed, sync: resWt.sync, message: resWt.message, primary: resWt.primary, ahead: resWt.ahead, behind: resWt.behind, dirty: resWt.dirty, warning: resWt.warning, error: resWt.error, manual: resWt.manual });
        } catch (e) {
          return sendJson(res, { error: e.message || String(e) }, 500);
        }
      }

      if (pathname === '/api/autofix' && req.method === 'POST') {
        const body = await readJson(req);
        const bugId = body.bugId || body.bug_id || body.id;
        if (!bugId) return sendJson(res, { error: 'bugId required' }, 400);
        try {
          const { startAutofix } = await import('./autofix.mjs');
          const result = await startAutofix(bugId);
          return sendJson(res, result);
        } catch (e) {
          return sendJson(res, { error: e.message || String(e), stack: e.stack }, 500);
        }
      }

      if (pathname.startsWith('/api/autofix/') && req.method === 'GET') {
        const bugId = decodeURIComponent(pathname.slice('/api/autofix/'.length).split('/')[0]);
        if (!bugId) return sendJson(res, { error: 'bugId required' }, 400);
        const { getJobWithLog } = await import('./autofix.mjs');
        const job = getJobWithLog(bugId);
        if (!job) return sendJson(res, { error: 'no job for ' + bugId }, 404);
        return sendJson(res, job);
      }

      if (pathname === '/api/autofix' && req.method === 'GET') {
        const { listJobs } = await import('./autofix.mjs');
        const jobs = listJobs();
        return sendJson(res, { jobs });
      }

      if (pathname === '/api/autofix-conflict' && req.method === 'POST') {
        const body = await readJson(req);
        const { repo, pr, bugId, baseRef, headRef } = body;
        if (!repo || !pr) return sendJson(res, { error: 'repo and pr required' }, 400);
        try {
          let conflictedFiles = [];
          try {
            const { ghPrView } = await import('./github.mjs');
            const prInfo = await ghPrView(repo, pr);
            const base = baseRef || prInfo.baseRefName || 'main';
            const head = headRef || prInfo.headRefName;
            const config = ensureDefaultConfig();
            const localFindings = await findLocalRepos(config.scanRoots, config);
            let matched = [];
            if (config.defaults?.bugs === 'detail') {
              try { const { detailReposList } = await import('./bugs/detail.mjs'); const dr = await detailReposList(); matched = matchRepos(dr, localFindings, config).matched; } catch {}
            }
            if (!matched.length) matched = getTrackedRepos(localFindings, config).matched;
            const m = matched.find(x => x.fullName === repo);
            const repoPath = m?.path || localFindings.find(f => f.fullName === repo)?.path;
            if (repoPath && fs.existsSync(repoPath)) {
              await execFileAsync('git', ['-C', repoPath, 'fetch', 'origin'], { timeout: 15000 }).catch(()=>{});
              let baseSha = '';
              try {
                const r = await execFileAsync('git', ['-C', repoPath, 'merge-base', `origin/${base}`, `origin/${head}`], { timeout: 5000 });
                baseSha = r.stdout.trim();
              } catch {
                const r = await execFileAsync('git', ['-C', repoPath, 'merge-base', base, head], { timeout: 5000 });
                baseSha = r.stdout.trim();
              }
              const { stdout } = await execFileAsync('git', ['-C', repoPath, 'merge-tree', baseSha, `origin/${head}`, `origin/${base}`], { maxBuffer: 10*1024*1024, timeout: 10000 }).catch(async () => {
                return execFileAsync('git', ['-C', repoPath, 'merge-tree', baseSha, head, base], { maxBuffer: 10*1024*1024, timeout: 10000 });
              });
              const blocks = stdout.split('changed in both');
              for (let i=1; i<blocks.length; i++) {
                const block = blocks[i];
                if (block.includes('<<<<<<<')) {
                  const mm = block.match(/^\s*base\s+\d+\s+[0-9a-f]+\s+(.+)$/m);
                  if (mm) conflictedFiles.push(mm[1].trim());
                }
              }
            }
          } catch {}
          const { startConflictAutofix } = await import('./autofix.mjs');
          const result = await startConflictAutofix({ repo, pr, bugId, baseRef, headRef, conflictedFiles });
          return sendJson(res, result);
        } catch (e) {
          return sendJson(res, { error: e.message || String(e), stack: e.stack }, 500);
        }
      }

      if ((pathname === '/api/config' && (req.method === 'PUT' || req.method === 'POST'))) {
        const body = await readJson(req);
        // body is expected to be the config object directly or {config: {...}}
        const incoming = body.config || body;
        // normalize: ensure scanRoots is array, repos is object
        if (incoming.scanRoots && typeof incoming.scanRoots === 'string') {
          // allow comma/newline separated string
          incoming.scanRoots = incoming.scanRoots.split(/[\n,]+/).map(s=>s.trim()).filter(Boolean);
        }
        // defensive merge: old dashboard builds sent partial defaults (e.g. only agent) when
        // saving from Scanning/Repos tabs, which wiped bugs/scm back to github+github. Merge
        // with existing so missing keys don't clobber user settings. Client fix in
        // dashboard/index.html now sends full defaults, this is the server-side safety net.
        let toSave = incoming;
        try {
          const existing = loadConfig();
          const hasIncomingDefaults = incoming.defaults && typeof incoming.defaults === 'object';
          const hasIncomingScanRoots = Array.isArray(incoming.scanRoots);
          const hasIncomingRepos = incoming.repos && typeof incoming.repos === 'object';
          if (!hasIncomingDefaults || !hasIncomingScanRoots || !hasIncomingRepos) {
            toSave = {
              scanRoots: hasIncomingScanRoots ? incoming.scanRoots : existing.scanRoots,
              repos: hasIncomingRepos ? incoming.repos : existing.repos,
              defaults: hasIncomingDefaults ? { ...existing.defaults, ...incoming.defaults } : existing.defaults,
            };
            // preserve any extra top-level keys the client sent (future-proof)
            for (const k of Object.keys(incoming)) {
              if (!['scanRoots','repos','defaults'].includes(k)) toSave[k] = incoming[k];
            }
          }
        } catch {}
        const errors = validateConfig(toSave);
        if (errors.length) {
          return sendJson(res, { ok: false, errors }, 400);
        }
        saveConfig(toSave);
        return sendJson(res, { ok: true, config: toSave });
      }

      // Static assets under dashboard folder
      if (pathname.startsWith('/assets/')) {
        const f = path.join(path.dirname(DASHBOARD_HTML), pathname.slice(1));
        if (fs.existsSync(f)) {
          const ext = path.extname(f);
          const ct = ext === '.css' ? 'text/css' : ext === '.js' ? 'text/javascript' : 'application/octet-stream';
          return sendText(res, fs.readFileSync(f, 'utf8'), ct);
        }
      }

      sendJson(res, { error: 'not found', path: pathname }, 404);
    } catch (e) {
      console.error(e);
      sendJson(res, { error: e.message || String(e), stack: e.stack }, 500);
    }
  });
  return server;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      if (!body) return resolve({});
      try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}
