import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig, getScanConfig, getXdgCacheHomeExported } from '../config.mjs';
import { listTrackedFiles, getNextChunkInfo } from './chunker.mjs';
import { runScan } from './runner.mjs';
import { stageFindings, readHistory, getScanPaths } from './store.mjs';
import { findLocalRepos } from '../discover.mjs';

// Determine if category should run on full (chunked) tick
function shouldRunOnFull(schedule) {
  return schedule === 'full-only' || schedule === 'diff-and-full';
}

function isDue(lastTickAt, intervalMinutes) {
  if (!lastTickAt) return true;
  const elapsed = Date.now() - new Date(lastTickAt).getTime();
  return elapsed >= intervalMinutes * 60 * 1000;
}

async function tickOneRepo(repoFullName, scanCfg, opts = {}) {
  const runScanFn = opts.runScanFn || runScan;
  const listFilesFn = opts.listFilesFn || listTrackedFiles;
  const repoPath = opts.repoPath || null; // if not provided, try to resolve via config then discovery
  let resolvedPath = repoPath;
  if (!resolvedPath) {
    // try to find path from config
    const cfg = opts.config || loadConfig();
    const entry = cfg.repos?.[repoFullName];
    resolvedPath = entry?.path ? entry.path.replace(/^~/, process.env.HOME || '') : null;
    if (!resolvedPath) {
      // fallback: discovered checkout via scanRoots (covers repos like zhephree/504comedy that have no explicit path but have a local clone)
      try {
        if (opts.localByName) {
          resolvedPath = opts.localByName.get(repoFullName) || null;
        } else {
          const findFn = opts.findLocalReposFn || findLocalRepos;
          const locals = await findFn(cfg.scanRoots || [], cfg);
          const filtered = (() => {
            const sorted = [...locals].filter(l => l.fullName).sort((a, b) => a.path.length - b.path.length);
            const kept = [];
            for (const loc of sorted) {
              if (!kept.some(k => loc.path === k.path || loc.path.startsWith(k.path + '/'))) kept.push(loc);
            }
            return kept;
          })();
          const map = new Map(filtered.map(l => [l.fullName, l.path]));
          resolvedPath = map.get(repoFullName) || null;
        }
      } catch {}
    }
    if (!resolvedPath) return { repo: repoFullName, skipped: 'no-path' };
  }
  const expanded = resolvedPath.startsWith('~') ? resolvedPath.replace(/^~/, process.env.HOME || '') : resolvedPath;
  const files = await listFilesFn(expanded, scanCfg.ignorePatterns);
  const history = readHistory(repoFullName);
  const cursor = history.cursor || { chunkIndex: -1, totalChunks: 0 };
  const { chunkIndex, files: chunkFiles, totalChunks } = getNextChunkInfo(files, scanCfg.daemon.chunkSize, cursor);
  // if no files
  if (chunkFiles.length === 0) {
    const newHistory = { ...history, cursor: { chunkIndex, totalChunks, updatedAt: new Date().toISOString() } };
    // persist cursor
    const { historyPath } = getScanPaths(repoFullName);
    try {
      fs.mkdirSync(path.dirname(historyPath), { recursive: true });
      fs.writeFileSync(historyPath + '.tmp', JSON.stringify(newHistory, null, 2));
      fs.renameSync(historyPath + '.tmp', historyPath);
    } catch {}
    return { repo: repoFullName, chunkIndex, totalChunks, files: [], skipped: 'empty' };
  }
  const results = [];
  for (const [cat, catCfg] of Object.entries(scanCfg.categories || {})) {
    if (!catCfg.enabled) continue;
    if (!shouldRunOnFull(catCfg.schedule)) continue;
    try {
      const runRes = await runScanFn({ repo: repoFullName, files: chunkFiles, category: cat, chunkIndex, totalChunks, diffFiles: [], config: opts.config });
      if (runRes.findings && runRes.findings.length) {
        stageFindings(repoFullName, runRes.findings);
      }
      results.push({ category: cat, findings: runRes.findings?.length || 0, ok: true });
    } catch (e) {
      results.push({ category: cat, ok: false, error: e.message });
      // log to scan.log
      try {
        const { logPath } = getScanPaths(repoFullName);
        fs.mkdirSync(path.dirname(logPath), { recursive: true });
        fs.appendFileSync(logPath, `[${new Date().toISOString()}] daemon ${cat} failed: ${e.message}\n`);
      } catch {}
    }
  }
  // advance cursor after all categories for this chunk
  const newHistory2 = readHistory(repoFullName);
  newHistory2.cursor = { chunkIndex, totalChunks, updatedAt: new Date().toISOString() };
  const { historyPath: hp2 } = getScanPaths(repoFullName);
  try {
    fs.mkdirSync(path.dirname(hp2), { recursive: true });
    fs.writeFileSync(hp2 + '.tmp', JSON.stringify(newHistory2, null, 2));
    fs.renameSync(hp2 + '.tmp', hp2);
  } catch {}
  // update daemon.json lastTick
  try {
    const { daemonPath } = getScanPaths(repoFullName);
    let daemon = {};
    try { daemon = JSON.parse(fs.readFileSync(daemonPath, 'utf8')); } catch {}
    daemon.lastTickAt = new Date().toISOString();
    daemon.lastChunk = chunkIndex;
    fs.mkdirSync(path.dirname(daemonPath), { recursive: true });
    fs.writeFileSync(daemonPath + '.tmp', JSON.stringify(daemon, null, 2));
    fs.renameSync(daemonPath + '.tmp', daemonPath);
  } catch {}
  return { repo: repoFullName, chunkIndex, totalChunks, results };
}

export async function tick(globalConfig, opts = {}) {
  const config = globalConfig || loadConfig();
  const daemonResults = [];
  // lazily-built local checkout map for fallback path resolution (avoid scanning on every repo)
  let localByName = opts.localByName || null;
  const findFn = opts.findLocalReposFn || findLocalRepos;
  async function ensureLocalMap() {
    if (localByName) return localByName;
    try {
      const locals = await findFn(config.scanRoots || [], config);
      // filter out nested checkouts (e.g. submodules like micropython/lib/mbedtls inside micropython)
      // keep outermost only so we don't scan dependencies as top-level repos
      const filtered = (() => {
        const sorted = [...locals].filter(l => l.fullName).sort((a, b) => a.path.length - b.path.length);
        const kept = [];
        for (const loc of sorted) {
          if (!kept.some(k => loc.path === k.path || loc.path.startsWith(k.path + '/'))) kept.push(loc);
        }
        return kept;
      })();
      localByName = new Map(filtered.map(l => [l.fullName, l.path]));
    } catch {
      localByName = new Map();
    }
    return localByName;
  }
  for (const repoFullName of Object.keys(config.repos || {})) {
    if (config.repos[repoFullName]?.enabled === false) continue;
    const scanCfg = getScanConfig(repoFullName, config);
    if (!scanCfg.enabled) continue;
    // check if any category wants full
    const wantsFull = Object.values(scanCfg.categories || {}).some(c => c.enabled && shouldRunOnFull(c.schedule));
    if (!wantsFull) continue;
    // check interval
    const { daemonPath } = getScanPaths(repoFullName);
    let lastTickAt = null;
    try { lastTickAt = JSON.parse(fs.readFileSync(daemonPath, 'utf8')).lastTickAt; } catch {}
    if (!isDue(lastTickAt, scanCfg.daemon.intervalMinutes)) {
      daemonResults.push({ repo: repoFullName, skipped: 'interval' });
      continue;
    }
    // resolve path via opts/config/discovery — share local map across repos in this tick
    let map = localByName;
    if (!opts.repoPath) {
      const entry = config.repos?.[repoFullName];
      const hasExplicitPath = !!(entry?.path && entry.path.trim());
      if (!hasExplicitPath) map = await ensureLocalMap();
    } else {
      map = localByName; // already set if needed
    }
    const r = await tickOneRepo(repoFullName, scanCfg, { ...opts, config, localByName: map });
    daemonResults.push(r);
  }
  return daemonResults;
}

export function startDaemon() {
  const modulePath = fileURLToPath(import.meta.url);
  const cacheBase = getXdgCacheHomeExported();
  const dir = path.join(cacheBase, 'devflow/scan');
  fs.mkdirSync(dir, { recursive: true });
  const logPath = path.join(dir, 'daemon.log');
  try { fs.appendFileSync(logPath, `[daemon spawn ${new Date().toISOString()}]\n`); } catch {}
  const outFd = fs.openSync(logPath, 'a');
  const child = spawn(process.execPath, [modulePath, '--internal-daemon'], { stdio: ['ignore', outFd, outFd], detached: true });
  child.unref();
  try { fs.closeSync(outFd); } catch {}
  return { pid: child.pid, logPath };
}

// internal daemon entry
if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const idx = process.argv.indexOf('--internal-daemon');
  if (idx !== -1) {
    const intervalMs = 30_000; // check every 30s
    async function loop() {
      try { await tick(); } catch (e) { console.error(e); }
      setTimeout(loop, intervalMs);
    }
    loop();
  }
}
