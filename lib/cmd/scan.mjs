import { loadConfig, getScanConfig } from '../config.mjs';
import { getChangedFiles, expandRelatedFiles } from '../scan/diff.mjs';
import { listTrackedFiles, getNextChunkInfo } from '../scan/chunker.mjs';
import { runScan } from '../scan/runner.mjs';
import { stageFindings, readFindings, readHistory, getScanPaths } from '../scan/store.mjs';
import { promoteFinding, promoteBatch } from '../scan/promote.mjs';
import { dismissFinding } from '../scan/dismiss.mjs';
import fs from 'node:fs';

export async function cmdScan(flags, positionals) {
  const sub = positionals[1];
  if (sub === 'promote') {
    const findingId = positionals[2];
    if (!findingId) throw new Error('Usage: devflow scan promote <findingId> [--repo <owner/repo>] [--to <provider>]');
    // find repo for finding
    const config = loadConfig();
    let repo = flags.repoFilter || positionals[3];
    // if flag parsing didn't capture --repo for scan, try to find repo by scanning findings
    if (!repo) {
      // try to locate repo by finding id across all repos
      for (const r of Object.keys(config.repos || {})) {
        const findings = readFindings(r);
        if (findings.some(f => f.id === findingId)) { repo = r; break; }
      }
    }
    if (!repo) throw new Error(`--repo required (could not locate ${findingId})`);
    let target = null;
    const toPos = positionals.indexOf('--to');
    if (toPos !== -1 && positionals[toPos+1]) target = positionals[toPos+1];
    else {
      const eq = positionals.find(p => p.startsWith('--to='));
      if (eq) target = eq.split('=')[1];
    }
    const res = await promoteFinding(repo, findingId, { target, config });
    if (flags.json) console.log(JSON.stringify(res, null, 2));
    else console.log(`promoted ${findingId} -> ${res.url} (${res.target})`);
    return res;
  }
  if (sub === 'dismiss') {
    const findingId = positionals[2];
    if (!findingId) throw new Error('Usage: devflow scan dismiss <findingId> [--repo <owner/repo>] [--reason <reason>]');
    const config = loadConfig();
    let repo = flags.repoFilter;
    if (!repo) {
      for (const r of Object.keys(config.repos || {})) {
        const findings = readFindings(r);
        if (findings.some(f => f.id === findingId)) { repo = r; break; }
      }
    }
    if (!repo) throw new Error(`--repo required`);
    let reason = 'wontfix';
    const rPos = positionals.indexOf('--reason');
    if (rPos !== -1 && positionals[rPos+1]) reason = positionals[rPos+1];
    else {
      const eqR = positionals.find(p => p.startsWith('--reason='));
      if (eqR) reason = eqR.split('=')[1];
    }
    const res = dismissFinding(repo, findingId, reason);
    if (flags.json) console.log(JSON.stringify(res, null, 2));
    else console.log(`dismissed ${findingId} (${reason})`);
    return res;
  }
  if (sub === 'history') {
    const repo = flags.repoFilter;
    if (!repo) throw new Error('Usage: devflow scan history --repo <owner/repo> [--json]');
    const hist = readHistory(repo);
    const findings = readFindings(repo);
    const out = { repo, history: hist, findings };
    if (flags.json) console.log(JSON.stringify(out, null, 2));
    else {
      console.log(`history for ${repo}: ${Object.keys(hist.fingerprints || {}).length} fingerprints, cursor ${JSON.stringify(hist.cursor)}`);
      console.log(`${findings.length} findings`);
    }
    return out;
  }
  // default: run scan
  // parse extra flags passed as positionals by parseArgs: --category, --full, --chunk
  let category = null;
  let full = false;
  let chunkIdx = null;
  const args = positionals.slice(1); // after 'scan'
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--category' && args[i+1]) { category = args[++i]; }
    else if (args[i].startsWith('--category=')) { category = args[i].split('=')[1]; }
    else if (args[i] === '--full') { full = true; }
    else if (args[i] === '--chunk' && args[i+1]) { chunkIdx = parseInt(args[++i],10); }
    else if (args[i].startsWith('--chunk=')) { chunkIdx = parseInt(args[i].split('=')[1],10); }
    else if (args[i] === '--to' && args[i+1]) { /* handled in promote */ }
    else if (args[i].startsWith('--to=')) { /* handled */ }
    else if (args[i] === '--reason' && args[i+1]) { /* handled */ }
  }
  const config = loadConfig();
  let repos = [];
  if (flags.repoFilter) repos = [flags.repoFilter];
  else {
    repos = Object.keys(config.repos || {}).filter(r => getScanConfig(r, config).enabled);
    if (repos.length === 0) {
      // fallback to all repos with path
      repos = Object.keys(config.repos || {});
    }
  }
  if (repos.length === 0) throw new Error('no repos with scan.enabled — configure scan in repos or globally');
  const results = [];
  for (const repo of repos) {
    const scanCfg = getScanConfig(repo, config);
    if (!scanCfg.enabled) continue;
    const perRepo = config.repos?.[repo];
    const repoPath = perRepo?.path ? perRepo.path.replace(/^~/, process.env.HOME || '') : null;
    if (!repoPath) { results.push({ repo, skipped: 'no-path' }); continue; }
    const expanded = repoPath.replace(/^~/, process.env.HOME || '');
    const categories = category ? [category] : Object.entries(scanCfg.categories).filter(([k,v]) => v.enabled).map(([k])=>k);
    for (const cat of categories) {
      const catCfg = scanCfg.categories[cat];
      if (!catCfg) { results.push({ repo, category: cat, skipped: 'unknown-category' }); continue; }
      // respect schedule: if full flag not set, we are doing diff scan; skip full-only categories on diff
      if (!full && catCfg.schedule === 'full-only') {
        results.push({ repo, category: cat, skipped: 'full-only-skipped-on-diff' });
        continue;
      }
      if (full && catCfg.schedule === 'diff-only') {
        results.push({ repo, category: cat, skipped: 'diff-only-skipped-on-full' });
        continue;
      }
      let files = [];
      let chunkInfo = { chunkIndex: 0, totalChunks: 1 };
      if (full) {
        const allFiles = await listTrackedFiles(expanded, scanCfg.ignorePatterns);
        if (Number.isInteger(chunkIdx)) {
          const chunks = allFiles.reduce((acc, f, i) => { const c = Math.floor(i/scanCfg.daemon.chunkSize); if (!acc[c]) acc[c]=[]; acc[c].push(f); return acc; }, []);
          files = chunks[chunkIdx] || [];
          chunkInfo = { chunkIndex: chunkIdx, totalChunks: chunks.length };
        } else {
          const history = readHistory(repo);
          const info = getNextChunkInfo(allFiles, scanCfg.daemon.chunkSize, history.cursor);
          files = info.files;
          chunkInfo = { chunkIndex: info.chunkIndex, totalChunks: info.totalChunks };
        }
      } else {
        const changed = await getChangedFiles(expanded);
        files = await expandRelatedFiles(changed, expanded);
        if (files.length === 0) {
          // fallback to chunk 0 if no diff
          const all = await listTrackedFiles(expanded, scanCfg.ignorePatterns);
          const info = getNextChunkInfo(all, scanCfg.daemon.chunkSize, readHistory(repo).cursor);
          files = info.files.slice(0, 10);
          chunkInfo = { chunkIndex: info.chunkIndex, totalChunks: info.totalChunks };
        }
      }
      if (files.length === 0) { results.push({ repo, category: cat, skipped: 'no-files' }); continue; }
      if (flags.dryRun) {
        const r = await runScan({ repo, files, category: cat, chunkIndex: chunkInfo.chunkIndex, totalChunks: chunkInfo.totalChunks, config, dryRun: true });
        results.push({ repo, category: cat, dryRun: true, files, prompt: r.prompt, invocation: r.invocation });
        if (flags.json) console.log(JSON.stringify(r, null, 2));
        else console.log(`[dry-run] ${repo} ${cat} chunk ${chunkInfo.chunkIndex}/${chunkInfo.totalChunks} files:${files.length}\nPrompt:\n${r.prompt.slice(0,500)}...`);
        continue;
      }
      if (!flags.json) console.log(`scan ${repo} ${cat} chunk ${chunkInfo.chunkIndex+1}/${chunkInfo.totalChunks} (${files.length} files) → spawning agent…`);
      try {
        const runRes = await runScan({ repo, files, category: cat, chunkIndex: chunkInfo.chunkIndex, totalChunks: chunkInfo.totalChunks, config });
        let staged = null;
        if (runRes.findings && runRes.findings.length) {
          staged = stageFindings(repo, runRes.findings);
        }
        results.push({ repo, category: cat, ok: true, files: files.length, findings: runRes.findings?.length || 0, staged: staged?.staged?.length || 0, chunkIndex: chunkInfo.chunkIndex });
        if (!flags.json) console.log(`  ✓ ${repo} ${cat}: ${runRes.findings?.length || 0} findings, staged ${staged?.staged?.length || 0}`);
      } catch (e) {
        results.push({ repo, category: cat, ok: false, error: e.message });
        if (!flags.json) console.error(`  ✗ ${repo} ${cat} failed: ${e.message} (see ~/.cache/devflow/scan/${repo.replaceAll('/','__')}/scan.log)`);
      }
    }
  }
  if (flags.json) console.log(JSON.stringify(results, null, 2));
  return results;
}
