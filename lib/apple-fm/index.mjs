// Local Apple Foundation Models bridge (macOS 26+, Apple Intelligence on).
// The Swift source is compiled once into ~/.cache/grom/bin and invoked per
// prompt over stdin so prompts never show up in argv or the shell audit log.
// Prompts may set a model field to "apple-fm" (aliases: apple, apple-local)
// to route one-shot and scan work to the on-device model instead of an agent.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileLogged as execFileAsync, spawnLogged as spawn } from '../exec.mjs';
import { getXdgCacheHomeExported } from '../config.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HELPER_SOURCE = path.join(__dirname, 'helper.swift');
const PROBE_TTL_MS = 60000;

export const APPLE_FM_MODEL = 'apple-fm';
const MODEL_ALIASES = new Set([
  'apple-fm',
  'apple',
  'apple-local',
  'apple-foundation-model',
  'apple-foundation-models',
]);

export function isAppleFmModel(model) {
  if (typeof model !== 'string') return false;
  return MODEL_ALIASES.has(model.trim().toLowerCase());
}

export function configUsesAppleFm(config) {
  if (!config || typeof config !== 'object') return false;
  const models = [];
  const push = (v) => models.push(v);
  push(config.defaults?.prGenerateModel);
  push(config.defaults?.issueGenerateModel);
  push(config.defaults?.approverModel);
  push(config.defaults?.autofixModel);
  push(config.scan?.model);
  push(config.scan?.verifierModel);
  for (const cat of Object.values(config.scan?.categories || {})) push(cat?.verifierModel);
  for (const repo of Object.values(config.repos || {})) {
    if (!repo || typeof repo !== 'object') continue;
    push(repo.prGenerateModel);
    push(repo.issueGenerateModel);
    push(repo.approverModel);
    push(repo.autofixModel);
    push(repo.scan?.model);
    push(repo.scan?.verifierModel);
    for (const cat of Object.values(repo.scan?.categories || {})) push(cat?.verifierModel);
  }
  return models.some(isAppleFmModel);
}

let cachedOsVersion = null;
let helperBuildPromise = null;
let cachedHelper = null;
let probeCache = null;

export function resetAppleFmCache() {
  cachedOsVersion = null;
  helperBuildPromise = null;
  cachedHelper = null;
  probeCache = null;
}

function shortError(err) {
  if (!err) return '';
  const out = err.stderr || err.stdout || '';
  const text = String(out || err.message || err).trim();
  return text.slice(0, 500);
}

async function macosVersion(opts = {}) {
  if (opts.osVersion) {
    const version = String(opts.osVersion);
    return { version, major: parseInt(version.split('.')[0], 10) || null };
  }
  if (cachedOsVersion) {
    return { version: cachedOsVersion, major: parseInt(cachedOsVersion.split('.')[0], 10) || null };
  }
  try {
    const execFn = opts.execFn || execFileAsync;
    const { stdout } = await execFn('sw_vers', ['-productVersion'], { timeout: 2000 });
    cachedOsVersion = String(stdout || '').trim() || null;
    return { version: cachedOsVersion, major: cachedOsVersion ? parseInt(cachedOsVersion.split('.')[0], 10) || null : null };
  } catch {
    return { version: null, major: null };
  }
}

async function ensureHelper(opts = {}) {
  const source = fs.readFileSync(HELPER_SOURCE);
  const hash = crypto.createHash('sha256').update(source).digest('hex');
  const binDir = opts.binDir || path.join(getXdgCacheHomeExported(), 'grom', 'bin');
  const outPath = path.join(binDir, `apple-fm-${hash.slice(0, 12)}`);
  if (cachedHelper && cachedHelper.hash === hash && cachedHelper.path === outPath && fs.existsSync(outPath)) {
    return { ok: true, path: outPath };
  }
  if (fs.existsSync(outPath)) {
    cachedHelper = { hash, path: outPath };
    return { ok: true, path: outPath };
  }
  if (helperBuildPromise) return helperBuildPromise;
  helperBuildPromise = (async () => {
    const tmp = `${outPath}.tmp-${process.pid}-${Date.now()}`;
    try {
      await fs.promises.mkdir(binDir, { recursive: true });
      const swiftc = opts.swiftc || process.env.GROM_SWIFTC || 'swiftc';
      const execFn = opts.execFn || execFileAsync;
      await execFn(swiftc, ['-O', '-parse-as-library', '-o', tmp, HELPER_SOURCE], { timeout: 120000, maxBuffer: 4 * 1024 * 1024 });
      await fs.promises.chmod(tmp, 0o755).catch(() => {});
      await fs.promises.rename(tmp, outPath);
      cachedHelper = { hash, path: outPath };
      return { ok: true, path: outPath };
    } catch (e) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      const missing = e?.code === 'ENOENT';
      return {
        ok: false,
        reason: missing ? 'swift_toolchain_missing' : 'helper_build_failed',
        error: missing ? 'swiftc not found (install Xcode Command Line Tools)' : shortError(e),
      };
    } finally {
      helperBuildPromise = null;
    }
  })();
  return helperBuildPromise;
}

async function probeUncached(opts = {}) {
  const platform = opts.platform ?? process.platform;
  if (platform !== 'darwin') {
    return { available: false, ok: false, reason: 'platform', error: 'Apple Foundation Models are macOS only' };
  }
  const osInfo = await macosVersion(opts);
  if (osInfo.major != null && osInfo.major < 26) {
    return { available: false, ok: false, reason: 'macos_too_old', error: `macOS 26+ required (found ${osInfo.version})` };
  }
  const built = await ensureHelper(opts);
  if (!built.ok) {
    return { available: false, ok: false, reason: built.reason, error: built.error };
  }
  try {
    const execFn = opts.execFn || execFileAsync;
    const { stdout } = await execFn(built.path, ['--check'], { timeout: opts.timeoutMs ?? 15000, maxBuffer: 1024 * 1024 });
    const lastLine = String(stdout || '').trim().split('\n').filter(Boolean).pop() || '{}';
    const parsed = JSON.parse(lastLine);
    const available = parsed.available === true;
    return {
      available,
      ok: true,
      reason: available ? null : (parsed.reason || 'unavailable'),
      contextSize: Number(parsed.contextSize) > 0 ? Number(parsed.contextSize) : 4096,
      variant: parsed.variant || null,
      osVersion: parsed.osVersion || osInfo.version || null,
      localeSupported: parsed.supportsCurrentLocale !== false,
      helperPath: built.path,
    };
  } catch (e) {
    return { available: false, ok: false, reason: 'helper_probe_failed', error: shortError(e) };
  }
}

/**
 * Probe whether the local Apple Foundation Model can be used right now.
 * Result is cached briefly; pass { force: true } to re-check.
 */
export async function probeAppleFoundationModel(opts = {}) {
  const cacheable = !opts.force && !opts.execFn && !opts.binDir && !opts.osVersion && !opts.platform;
  if (cacheable && probeCache && Date.now() - probeCache.at < PROBE_TTL_MS) return probeCache.value;
  const value = await probeUncached(opts);
  if (cacheable) probeCache = { at: Date.now(), value };
  return value;
}

const HELPER_CODE_MAP = {
  context_size_exceeded: 'APPLE_FM_CONTEXT',
  guardrail_violation: 'APPLE_FM_GUARDRAIL',
  refusal: 'APPLE_FM_REFUSAL',
  rate_limited: 'APPLE_FM_RATE_LIMITED',
  timeout: 'APPLE_FM_TIMEOUT',
  unsupported_language: 'APPLE_FM_UNSUPPORTED_LANGUAGE',
  unsupported_capability: 'APPLE_FM_UNSUPPORTED',
  unsupported_guide: 'APPLE_FM_UNSUPPORTED',
  unsupported_content: 'APPLE_FM_UNSUPPORTED',
  unavailable: 'APPLE_FM_UNAVAILABLE',
};

function parseHelperError(stderr) {
  const text = String(stderr || '').trim();
  const lines = text ? text.split('\n').filter(Boolean) : [];
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const obj = JSON.parse(lines[i]);
      if (obj && typeof obj === 'object' && (obj.code || obj.error)) {
        const { code: rawCode, error, ...detail } = obj;
        return {
          code: HELPER_CODE_MAP[rawCode] || 'APPLE_FM_ERROR',
          message: String(error || rawCode || '').slice(0, 500),
          detail: Object.keys(detail).length ? detail : null,
        };
      }
    } catch {}
  }
  return { code: null, message: text.slice(0, 500), detail: null };
}

/**
 * Run one prompt through the local Apple Foundation Model.
 * Throws Error with code APPLE_FM_* on unavailable/failure/timeout.
 */
export async function runAppleFm(prompt, opts = {}) {
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 120000;
  const status = opts.status || await probeAppleFoundationModel();
  if (!status.available) {
    const err = new Error(`Apple Foundation Models unavailable: ${status.reason}${status.error ? ` — ${status.error}` : ''}`);
    err.code = 'APPLE_FM_UNAVAILABLE';
    err.reason = status.reason;
    throw err;
  }
  const helperPath = status.helperPath;
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(helperPath, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      const err = new Error(`apple-fm spawn failed: ${e.message || e}`);
      err.code = e?.code === 'ENOENT' ? 'APPLE_FM_UNAVAILABLE' : 'APPLE_FM_ERROR';
      reject(err);
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    let to = null;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      if (to) clearTimeout(to);
      fn(val);
    };
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => {
      const err = new Error(`apple-fm failed: ${e.message || e}`);
      err.code = 'APPLE_FM_ERROR';
      done(reject, err);
    });
    child.on('close', (code) => {
      if (code === 0) return done(resolve, stdout);
      const parsed = parseHelperError(stderr);
      const err = new Error(parsed.message || `apple-fm exited ${code}${stderr ? `: ${String(stderr).slice(0, 500)}` : ''}`);
      err.code = parsed.code || 'APPLE_FM_ERROR';
      err.exitCode = code;
      if (parsed.detail) Object.assign(err, parsed.detail);
      done(reject, err);
    });
    to = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
      setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 5000);
      const err = new Error(`apple-fm timeout (${timeoutMs}ms)`);
      err.code = 'APPLE_FM_TIMEOUT';
      done(reject, err);
    }, timeoutMs);
    child.stdin.on('error', () => {});
    try {
      child.stdin.write(String(prompt ?? ''));
      child.stdin.end();
    } catch {}
  });
}
