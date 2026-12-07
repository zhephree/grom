import { execFileLogged as execFileAsync } from '../exec.mjs';

function git(args, timeout = 10000) {
  return execFileAsync('git', args, { timeout, maxBuffer: 10 * 1024 * 1024 });
}

function tagErr(code, message, extra) {
  return Object.assign(new Error(message), { code, ...(extra || {}) });
}

// newest-created tag wins; ties break annotated-first, then lexical.
// for-each-ref creatordate is the tagger date for annotated tags,
// the committer date for lightweight ones.
function pickWinner(entries) {
  const sorted = [...entries].sort((a, b) => {
    if ((b.date || 0) !== (a.date || 0)) return (b.date || 0) - (a.date || 0);
    if (!!b.annotated !== !!a.annotated) return b.annotated ? 1 : -1;
    return String(a.name).localeCompare(String(b.name));
  });
  return sorted[0] || null;
}

export async function readAllTags(repoPath) {
  const { stdout } = await git(['-C', repoPath, 'for-each-ref', '--sort=-creatordate', "--format=%(refname:short)%00%(creatordate:unix)%00%(objecttype)", 'refs/tags']);
  const out = [];
  for (const line of String(stdout || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [name, unixStr, objecttype] = trimmed.split('\0');
    if (!name) continue;
    out.push({ name, date: Number(unixStr) || 0, annotated: objecttype === 'tag' });
  }
  return out;
}

export async function listTagNames(repoPath, { limit = 500 } = {}) {
  const { stdout } = await git(['-C', repoPath, 'tag', '--list']);
  return String(stdout || '').split('\n').map((s) => s.trim()).filter(Boolean).slice(0, limit);
}

export async function listTags(repoPath, { limit = 200 } = {}) {
  const all = await readAllTags(repoPath);
  return all.slice(0, limit).map(({ name, date }) => ({ name, date }));
}

// peeled commit sha per tag for the deploy modal's reuse check (same name +
// same target = already tagged, skip the create). Annotated tags peel via
// *objectname, lightweight tags use objectname directly.
export async function tagShas(repoPath) {
  const out = {};
  try {
    const { stdout } = await git(['-C', repoPath, 'for-each-ref', '--format=%(refname:short)%00%(objectname)%00%(*objectname)', 'refs/tags']);
    for (const line of String(stdout || '').split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const [name, object, peeled] = trimmed.split('\0');
      if (name) out[name] = peeled || object || null;
    }
  } catch {}
  return out;
}

// names pointing exactly at sha, newest-created first.
export async function tagsPointingAt(repoPath, sha) {
  try {
    const { stdout } = await git(['-C', repoPath, 'tag', '--points-at', String(sha)]);
    return String(stdout || '').split('\n').map((s) => s.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

// newest-created tag on exactly this commit, or null. Never throws for
// missing shas or tagless checkouts — absence of a tag is data, not an error.
export async function resolveTagForSha(repoPath, sha) {
  if (!sha) return null;
  try {
    const names = await tagsPointingAt(repoPath, sha);
    if (!names.length) return null;
    const all = await readAllTags(repoPath);
    const byName = new Map(all.map((t) => [t.name, t]));
    const entries = names.map((n) => byName.get(n) || { name: n, date: 0, annotated: false });
    const winner = pickWinner(entries);
    if (!winner) return null;
    const ordered = [...entries].sort((a, b) => {
      if ((b.date || 0) !== (a.date || 0)) return (b.date || 0) - (a.date || 0);
      return String(a.name).localeCompare(String(b.name));
    }).map((t) => t.name);
    return { current: winner.name, all: ordered };
  } catch {
    return null;
  }
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/;

export function suggestNextTag(names) {
  let best = null;
  for (const raw of names || []) {
    const m = String(raw || '').match(SEMVER_RE);
    if (!m) continue;
    const parts = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (!best) {
      best = { parts, prefix: String(raw).startsWith('v') ? 'v' : '' };
      continue;
    }
    for (let i = 0; i < 3; i++) {
      if (parts[i] !== best.parts[i]) {
        if (parts[i] > best.parts[i]) best = { parts, prefix: String(raw).startsWith('v') ? 'v' : '' };
        break;
      }
    }
  }
  if (!best) return null;
  return `${best.prefix}${best.parts[0]}.${best.parts[1]}.${best.parts[2] + 1}`;
}

// client-side shape check only — git check-ref-format is authoritative.
export function assertTagName(name) {
  const v = String(name || '').trim();
  if (!v) throw tagErr('BAD_NAME', 'tag name is required');
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(v) || v.includes('..') || /[/.]$/.test(v) || v.endsWith('.lock')) {
    throw tagErr('BAD_NAME', `invalid tag name "${v}" (letters, numbers, . _ / -; no spaces or ..)`);
  }
  return v;
}

export async function checkRefFormat(repoPath, name) {
  try {
    await git(['-C', repoPath, 'check-ref-format', `refs/tags/${name}`]);
    return true;
  } catch {
    throw tagErr('BAD_NAME', `invalid tag name "${name}"`);
  }
}

export async function shaExists(repoPath, sha) {
  try {
    const { stdout } = await git(['-C', repoPath, 'rev-parse', '--verify', '--quiet', `${sha}^{commit}`]);
    const out = String(stdout || '').trim();
    if (!out) throw tagErr('BAD_SHA', `unknown commit "${sha}"`);
    return out;
  } catch (e) {
    if (e && e.code === 'BAD_SHA') throw e;
    throw tagErr('BAD_SHA', `unknown commit "${sha}"`);
  }
}

export async function localTagExists(repoPath, name) {
  try {
    const { stdout } = await git(['-C', repoPath, 'rev-parse', '-q', '--verify', `refs/tags/${name}`]);
    return !!String(stdout || '').trim();
  } catch {
    return false;
  }
}

export async function createTag(repoPath, name, sha) {
  const v = assertTagName(name);
  await checkRefFormat(repoPath, v);
  const fullSha = await shaExists(repoPath, sha);
  if (await localTagExists(repoPath, v)) {
    // idempotent retry: same name + same target means an earlier attempt
    // already created it (e.g. push failed after create) — carry on.
    // A different target is a real conflict.
    const { stdout } = await git(['-C', repoPath, 'rev-parse', '--verify', '--quiet', `refs/tags/${v}^{commit}`]).catch(() => ({ stdout: '' }));
    if (String(stdout || '').trim() === fullSha) return { tag: v, sha: fullSha, reused: true };
    throw tagErr('TAG_EXISTS', `tag "${v}" already exists locally`, { tag: v });
  }
  try {
    await git(['-C', repoPath, 'tag', '-a', v, '-m', v, fullSha], 30000);
  } catch (e) {
    if (/already exists/i.test(e.message || '') || /already exists/i.test(e.stderr || '')) {
      throw tagErr('TAG_EXISTS', `tag "${v}" already exists locally`, { tag: v });
    }
    throw tagErr('TAG_CREATE_FAILED', `could not create tag "${v}": ${(e.stderr || e.message || '').toString().slice(0, 300)}`, { tag: v });
  }
  return { tag: v, sha: fullSha, reused: false };
}

export async function pushTag(repoPath, name) {
  const v = assertTagName(name);
  try {
    await git(['-C', repoPath, 'push', 'origin', v], 60000);
    return { tag: v, pushed: true };
  } catch (e) {
    const detail = `${e.stderr || ''}\n${e.message || ''}`;
    if (/already exists|\[rejected\].*\(fetch first\)|non-fast-forward/i.test(detail)) {
      throw tagErr('TAG_EXISTS', `tag "${v}" already exists on origin`, { tag: v, remote: true });
    }
    if (/permission denied|authentication failed|could not read|403|401|auth/i.test(detail)) {
      throw tagErr('TAG_AUTH', `push to origin failed: ${(e.stderr || e.message || '').toString().trim().split('\n')[0] || 'authentication failed'}`, { tag: v });
    }
    throw tagErr('TAG_PUSH_FAILED', `push of tag "${v}" failed: ${(e.stderr || e.message || '').toString().trim().split('\n')[0] || 'push failed'}`, { tag: v, stderr: (e.stderr || '').toString().slice(0, 500) });
  }
}

export async function getTagHead(repoPath, { getDefaultBranch } = {}) {
  let branch = 'main';
  if (typeof getDefaultBranch === 'function') {
    try {
      const r = await getDefaultBranch(repoPath);
      if (r && r.name) branch = String(r.name);
    } catch {}
  }
  const { stdout: shaOut } = await git(['-C', repoPath, 'rev-parse', `origin/${branch}`]);
  const sha = String(shaOut || '').trim();
  if (!sha) throw tagErr('NO_HEAD', `no origin/${branch} found locally`);
  let subject = '';
  try {
    const r = await git(['-C', repoPath, 'log', '-1', '--format=%s', sha]);
    subject = String(r.stdout || '').trim();
  } catch {}
  return { branch, sha, subject };
}
