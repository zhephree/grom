import { loadConfig, getScanConfig } from '../config.mjs';
import { getChangedFiles, expandRelatedFiles } from '../scan/diff.mjs';
import { listTrackedFiles, getNextChunkInfo } from '../scan/chunker.mjs';
import { runScan } from '../scan/runner.mjs';
import { stageFindings, readFindings, readHistory, getScanPaths, readPrState } from '../scan/store.mjs';
import { promoteFinding, promoteBatch } from '../scan/promote.mjs';
import { dismissFinding } from '../scan/dismiss.mjs';
import { runForCategory, maybeAutoPR, confidenceGte, sortByConfidenceHighFirst, DETECTOR_CATEGORIES } from '../scan/daemon.mjs';
import { meetsMinSeverity } from '../scan/risk.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { resolveRepoFilter } from './shared.mjs';

export async function cmdScan(flags, positionals, repoFilter = null) {
  const sub = positionals[1];
  const config0 = loadConfig();
  const repoFromFlags = await resolveRepoFilter(flags.repoFilter ?? repoFilter ?? null, config0);
  if (sub === 'promote') {
    const findingId = positionals[2];
    if (!findingId) throw new Error('Usage: grom scan promote <findingId> [--repo <owner/repo>] [--to <provider>]');
    // find repo for finding
    const config = loadConfig();
    let repo = repoFromFlags || positionals[3];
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
    else {
      const where = res.url || (res.target === 'grom' && res.id ? `local ${res.id}` : res.target);
      console.log(`promoted ${findingId} -> ${where} (${res.priority})`);
    }
    return res;
  }
  if (sub === 'dismiss') {
    const findingId = positionals[2];
    if (!findingId) throw new Error('Usage: grom scan dismiss <findingId> [--repo <owner/repo>] [--reason <reason>]');
    const config = loadConfig();
    let repo = repoFromFlags;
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
    const repo = repoFromFlags;
    if (!repo) throw new Error('Usage: grom scan history --repo <owner/repo> [--json]');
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
  if (repoFromFlags) repos = [repoFromFlags];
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
    let repoStagedThisRun = [];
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
      // For detectors, file list is ignored (they scan whole repo), but we still need to know if empty
      // For LLM categories, empty files means skip
      const isDetector = DETECTOR_CATEGORIES.has(cat);
      if (!isDetector && files.length === 0) { results.push({ repo, category: cat, skipped: 'no-files' }); continue; }
      if (flags.dryRun) {
        // dry-run: show what would run without staging or auto-PR
        if (isDetector) {
          results.push({ repo, category: cat, dryRun: true, files: files.length, note: 'detector would scan repo (no LLM prompt)' });
          if (flags.json) console.log(JSON.stringify({ repo, category: cat, dryRun: true, files: files.length }, null, 2));
          else console.log(`[dry-run] ${repo} ${cat} detector would scan ${expanded} (files:${files.length})`);
          continue;
        }
        const r = await runScan({ repo, files, category: cat, chunkIndex: chunkInfo.chunkIndex, totalChunks: chunkInfo.totalChunks, config, dryRun: true });
        results.push({ repo, category: cat, dryRun: true, files, prompt: r.prompt, invocation: r.invocation });
        if (flags.json) console.log(JSON.stringify(r, null, 2));
        else console.log(`[dry-run] ${repo} ${cat} chunk ${chunkInfo.chunkIndex}/${chunkInfo.totalChunks} files:${files.length}\nPrompt:\n${r.prompt.slice(0,500)}...`);
        continue;
      }
      if (!flags.json) console.log(`scan ${repo} ${cat} chunk ${chunkInfo.chunkIndex+1}/${chunkInfo.totalChunks} (${files.length} files) → running…`);
      try {
        const { findings, staged } = await runForCategory(repo, cat, catCfg, scanCfg, expanded, files, chunkInfo.chunkIndex, chunkInfo.totalChunks, { config });
        const stagedCount = staged?.length || 0;
        if (stagedCount) repoStagedThisRun.push(...staged);
        results.push({ repo, category: cat, ok: true, files: files.length, findings: findings?.length || 0, staged: stagedCount, chunkIndex: chunkInfo.chunkIndex });
        if (!flags.json) console.log(`  ✓ ${repo} ${cat}: ${findings?.length || 0} findings, staged ${stagedCount}`);
      } catch (e) {
        results.push({ repo, category: cat, ok: false, error: e.message });
        if (!flags.json) console.error(`  ✗ ${repo} ${cat} failed: ${e.message} (see ~/.cache/grom/scan/${repo.replaceAll('/','__')}/scan.log)`);
        try {
          const { logPath } = getScanPaths(repo);
          fs.mkdirSync(path.dirname(logPath), { recursive: true });
          fs.appendFileSync(logPath, `[${new Date().toISOString()}] scan ${cat} failed: ${e.message}\n`);
        } catch {}
      }
    }
    // --- auto-PR after staging for this repo (mirrors daemon tick) ---
    if (!flags.dryRun && repoStagedThisRun.length) {
      try {
        const allFindings = readFindings(repo).filter(f => f.status === 'staged');
        const stagedForPr = allFindings.filter(f => {
          const catCfg = scanCfg.categories?.[f.category];
          if (!catCfg) return false;
          if (catCfg.action !== 'pr') return false;
          const minConf = catCfg.minConfidence || 'medium';
          if (!confidenceGte(f.confidence || 'medium', minConf)) return false;
          return meetsMinSeverity(f.severity, catCfg.minSeverity);
        });
        if (stagedForPr.length) {
          const sorted = sortByConfidenceHighFirst(stagedForPr);
          const prState = readPrState(repo);
          const maxDay = scanCfg.limits?.maxPRsPerDay ?? 3;
          const maxTick = scanCfg.limits?.maxPRsPerTick ?? 2;
          const remainingDay = Math.max(0, maxDay - (prState.count || 0));
          if (remainingDay === 0) {
            if (!flags.json) console.log(`  ⊘ ${repo}: daily PR cap ${prState.count}/${maxDay} hit — ${stagedForPr.length} staged remain as internal issues`);
          } else {
            const remainingTick = Math.min(maxTick, remainingDay);
            const slice = sorted.slice(0, remainingTick);
            if (slice.length) {
              const scm = config.repos?.[repo]?.scm || config.defaults?.scm || 'github';
              if (!flags.json) console.log(`  → auto-PR for ${slice.length} finding(s) (of ${stagedForPr.length} eligible)…`);
              const res = await maybeAutoPR(repo, slice, { scm, scanCfg, config });
              const openedCount = res.opened?.length || 0;
              const skippedCount = res.skipped?.length || 0;
              results.push({ repo, autoPR: res });
              if (!flags.json) {
                if (openedCount) console.log(`  ✓ auto-PR opened ${openedCount}`);
                if (skippedCount) console.log(`  ⊘ auto-PR skipped ${skippedCount}: ${res.skipped.map(s=>s.reason).join(', ')}`);
              }
            }
          }
        }
      } catch (e) {
        try {
          const { logPath } = getScanPaths(repo);
          fs.mkdirSync(path.dirname(logPath), { recursive: true });
          fs.appendFileSync(logPath, `[${new Date().toISOString()}] auto-PR error: ${e.message}\n`);
        } catch {}
        results.push({ repo, autoPRError: e.message });
      }
    }
  }
  if (flags.json) console.log(JSON.stringify(results, null, 2));
  return results;
}
