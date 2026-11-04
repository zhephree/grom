import fs from 'node:fs';
import { getBugSourceForRepo } from '../bugs/base.mjs';
import { createWorktree } from '../worktree.mjs';
import { getConfigPath } from '../config.mjs';
import { getMatchedRepos } from './shared.mjs';

async function findBugInRepo(repo, bugId, config) {
  const { provider, opts } = getBugSourceForRepo(repo, config);
  // direct fetch first (cheap for github/forgejo: single issue)
  try {
    const b = provider.name === 'detail'
      ? await provider.getBug(bugId)
      : await provider.getBug(repo, bugId, opts);
    if (b) {
      // detail getBug is global — only accept when it belongs to this repo
      if (provider.name !== 'detail' || !b.repo || b.repo === repo) return b;
    }
  } catch {}
  // fall back to list + match (repo-scoped for every provider)
  try {
    const bugs = await provider.listBugs(repo, opts);
    const found = (bugs || []).find(b => b.id === bugId);
    if (found) return found;
  } catch {}
  return null;
}

export async function resolveWorktreeBug(bugId, matched, config) {
  for (const m of matched) {
    try {
      const found = await findBugInRepo(m.fullName, bugId, config);
      if (found) return { ownerRepo: m, bug: found };
    } catch {}
  }
  return { ownerRepo: null, bug: null };
}

export async function findBugHomeRepo(bugId) {
  // detail registry fallback: the bug may belong to a repo with no local checkout.
  // guarded — github-only setups may not have the detail CLI installed.
  try {
    const { detailReposList, detailBugsList } = await import('../bugs/detail.mjs');
    const detailRepos = await detailReposList();
    for (const r of detailRepos) {
      try {
        const bugs = await detailBugsList(r.fullName);
        if ((bugs || []).some(b => b.id === bugId)) return r.fullName;
      } catch {}
    }
  } catch {}
  return null;
}

export async function cmdWorktree(bugId, flags) {
  if (!bugId) { console.error('Usage: devflow worktree <bug_id>'); process.exit(1); }
  const { config, matched } = await getMatchedRepos();
  const { ownerRepo, bug } = await resolveWorktreeBug(bugId, matched, config);
  if (!ownerRepo) {
    const home = await findBugHomeRepo(bugId);
    if (home) {
      console.error(`Bug ${bugId} belongs to ${home} but no local checkout found. Configure repos["${home}"].path in ${getConfigPath()}`);
      process.exit(1);
    }
    console.error(`Bug ${bugId} not found in any pending bugs.`);
    process.exit(1);
  }
  if (!fs.existsSync(ownerRepo.path)) {
    console.error(`Local path for ${ownerRepo.fullName} does not exist: ${ownerRepo.path}`);
    process.exit(1);
  }
  const res = await createWorktree(ownerRepo.path, ownerRepo.fullName, bugId, { dryRun: flags.dryRun });
  if (flags.json) console.log(JSON.stringify({ bugId, repo: ownerRepo.fullName, ...res, bug }, null, 2));
  else {
    if (res.dryRun) {
      if (res.resumed) {
        console.log(res.message || `[dry-run] would resume at ${res.path} sync=${res.sync}`);
        if (res.manual) console.log(res.manual);
        if (res.fetchError) console.error(`fetch warning: ${res.fetchError}`);
      } else {
        console.log(`[dry-run] ${res.cmd}`);
      }
      console.log(`Branch: fix/${bugId}  Repo: ${ownerRepo.fullName}  Path: ${res.path}`);
    } else if (res.resumed) {
      console.log(`Resumed worktree at ${res.path}`);
      if (res.message) console.log(res.message);
      if (res.warning) console.error(`warning: ${res.warning}`);
      if (res.error) console.error(res.error);
      if (res.manual) console.log(res.manual);
      console.log(`Branch: fix/${bugId}  Repo: ${ownerRepo.fullName}`);
    } else {
      console.log(`Created worktree at ${res.path}`);
      console.log(`Branch: fix/${bugId}  Repo: ${ownerRepo.fullName}`);
    }
  }
}
