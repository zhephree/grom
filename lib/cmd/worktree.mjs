import fs from 'node:fs';
import { detailBugsList, detailReposList } from '../detail.mjs';
import { createWorktree } from '../worktree.mjs';
import { getConfigPath } from '../config.mjs';
import { getMatchedRepos } from './shared.mjs';

export async function cmdWorktree(bugId, flags) {
  if (!bugId) { console.error('Usage: devflow worktree <bug_id>'); process.exit(1); }
  const { config, matched } = await getMatchedRepos();
  let ownerRepo = null;
  let bug = null;
  for (const m of matched) {
    try {
      const bugs = await detailBugsList(m.fullName);
      const found = bugs.find(b => b.id === bugId);
      if (found) { ownerRepo = m; bug = found; break; }
    } catch {}
  }
  if (!ownerRepo) {
    const detailRepos = await detailReposList();
    for (const r of detailRepos) {
      try {
        const bugs = await detailBugsList(r.fullName);
        const found = bugs.find(b => b.id === bugId);
        if (found) {
          console.error(`Bug ${bugId} belongs to ${r.fullName} but no local checkout found. Configure repos["${r.fullName}"].path in ${getConfigPath()}`);
          process.exit(1);
        }
      } catch {}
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
