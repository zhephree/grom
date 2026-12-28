#!/usr/bin/env node
// release.mjs — small release helper for grom.
// usage:
//   npm run release -- --suggest
//   npm run release -- patch|minor|major|X.Y.Z [--dry-run] [--skip-tests] [--publish]
// Guards: clean tree, main == origin/main, package.json version == highest git tag,
// target semver > current and tag does not exist. Tags are plain <version> (no v).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';

export function parseVersion(value) {
  const m = String(value || '').trim().match(SEMVER_RE);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) throw new Error(`invalid semver: ${!pa ? a : b}`);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

export function bumpVersion(current, level) {
  const p = parseVersion(current);
  if (!p) throw new Error(`invalid current version: ${current}`);
  const [major, minor, patch] = p;
  if (level === 'major') return `${major + 1}.0.0`;
  if (level === 'minor') return `${major}.${minor + 1}.0`;
  if (level === 'patch') return `${major}.${minor}.${patch + 1}`;
  throw new Error(`unknown bump level "${level}" (expected major|minor|patch)`);
}

function isBreaking(subject) {
  const s = String(subject || '').trim();
  return /\bBREAKING[ -]CHANGE\b/i.test(s) || /^[A-Za-z][\w-]*(?:\([^)]+\))?!:/.test(s);
}

function isFeat(subject) {
  return /^feat(?:\([^)]+\))?:/i.test(String(subject || '').trim());
}

export function suggestBump(subjects) {
  let level = 'patch';
  for (const subject of subjects || []) {
    if (isBreaking(subject)) level = 'major';
    else if (level !== 'major' && isFeat(subject)) level = 'minor';
  }
  return level;
}

function git(args, { allowFail = false } = {}) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (r.error) throw new Error(`git ${args[0]} failed: ${r.error.message}`);
  if (!allowFail && r.status !== 0) {
    throw new Error(`git ${args.slice(0, 2).join(' ')} failed${r.stderr ? `: ${r.stderr.trim()}` : ''}`);
  }
  return r;
}

function run(cmd, args, { inherit = false } = {}) {
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
  });
  if (r.error) throw new Error(`${cmd} ${args[0] || ''} failed: ${r.error.message}`);
  if (r.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed${r.stderr ? `: ${r.stderr.trim()}` : ''}`);
  }
  return r;
}

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
}

function readRaw(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function writeRaw(rel, raw) {
  fs.writeFileSync(path.join(ROOT, rel), raw);
}

function versionTags() {
  return git(['tag', '--list'])
    .stdout.split(/\r?\n/)
    .map((t) => t.trim())
    .filter((t) => SEMVER_RE.test(t))
    .sort(compareVersions);
}

function commitsSince(tag) {
  const args = ['log', '--format=%s'];
  if (tag) args.push(`${tag}..HEAD`);
  const out = git(args).stdout.trim();
  return out ? out.split(/\r?\n/) : [];
}

function checkCi(head) {
  const gh = spawnSync(
    'gh',
    [
      'run', 'list', '--repo', 'zhephree/grom', '--branch', 'main', '--limit', '20',
      '--json', 'headSha,status,conclusion,workflowName,event,databaseId',
    ],
    { cwd: ROOT, encoding: 'utf8' },
  );
  if (gh.error || gh.status !== 0) {
    const why = gh.error ? gh.error.message : (gh.stderr || '').trim().split(/\r?\n/).slice(-1)[0] || `exit ${gh.status}`;
    console.warn(`WARNING: could not verify CI for ${head.slice(0, 7)} (${why}) — continuing without CI verification`);
    return null;
  }
  let runs;
  try {
    runs = JSON.parse(gh.stdout);
  } catch {
    console.warn(`WARNING: could not parse gh run list output for ${head.slice(0, 7)} — continuing without CI verification`);
    return null;
  }
  const run = (Array.isArray(runs) ? runs : []).find(
    (r) => String(r.headSha) === head && r.workflowName === 'ci' && r.event === 'push',
  );
  if (!run) throw new Error(`no CI run found for ${head.slice(0, 7)} on main — push main and wait for CI to pass first`);
  if (run.status !== 'completed') throw new Error(`CI run ${run.databaseId} for ${head.slice(0, 7)} is still ${run.status} — wait for it to finish green`);
  if (run.conclusion !== 'success') throw new Error(`CI run ${run.databaseId} for ${head.slice(0, 7)} concluded ${run.conclusion} — fix main before releasing`);
  console.log(`CI green: run ${run.databaseId} (${head.slice(0, 7)})`);
  return run;
}

export function createGithubRelease(tag, spawn = spawnSync) {
  const gh = spawn(
    'gh',
    ['release', 'create', tag, '--repo', 'zhephree/grom', '--title', tag, '--generate-notes'],
    { cwd: ROOT, encoding: 'utf8' },
  );
  if (gh.error || gh.status !== 0) {
    const why = gh.error ? gh.error.message : (gh.stderr || '').trim().split(/\r?\n/).slice(-1)[0] || `exit ${gh.status}`;
    console.warn(`WARNING: could not create GitHub release for ${tag} (${why}) — create it with "gh release create ${tag} --title ${tag} --generate-notes"`);
    return null;
  }
  return (gh.stdout || '').trim();
}

function usage() {
  console.log(`usage:
  npm run release -- --suggest
      look at the highest semver git tag + commits since it and suggest a bump
  npm run release -- patch|minor|major|X.Y.Z [--dry-run] [--publish]
      bump package.json + package-lock.json, run npm test, commit "chore: release X",
      tag X, atomically push main + tag, then create the GitHub release with generated
      notes. --publish runs "npm stage publish" (then you approve it with 2FA in
      Staged Packages); otherwise it prints the staging command.
      --dry-run prints the plan without changes.

guards before touching anything:
  origin is zhephree/grom, package name is @zhephree/grom, clean working tree, on main,
  main in sync with origin/main, CI for HEAD on main is completed + green (when gh is
  available), package.json version equals highest git tag, target > current, tag not taken`);
}

function main() {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.includes('--help') || rawArgs.includes('-h')) {
    usage();
    return;
  }
  const wantsSuggest = rawArgs.includes('--suggest') || rawArgs.length === 0;
  const dryRun = rawArgs.includes('--dry-run');
  const publish = rawArgs.includes('--publish');
  const positionals = rawArgs.filter((a) => !a.startsWith('-'));
  if (positionals.length > 1) throw new Error('only one target version or bump level is allowed');
  if (wantsSuggest && positionals.length) throw new Error('--suggest takes no version argument');

  if (!wantsSuggest) {
    const origin = git(['remote', 'get-url', 'origin'], { allowFail: true });
    const originUrl = origin.status === 0 ? origin.stdout.trim() : '';
    if (!/(?:^|[:/])zhephree\/grom(?:\.git)?\/?$/i.test(originUrl)) {
      throw new Error(`origin is "${originUrl || '(missing)'}" — refusing to release from a repo that is not zhephree/grom`);
    }
    // fetch first so tags/origin checks use fresh refs
    git(['fetch', '--tags', '--quiet', 'origin']);
  }

  const pkg = readJson('package.json');
  const current = pkg.version;
  if (!parseVersion(current)) throw new Error(`package.json version "${current}" is not strict semver`);
  const tags = versionTags();
  const latestTag = tags.length ? tags[tags.length - 1] : null;
  const subjects = commitsSince(latestTag);

  if (wantsSuggest) {
    if (latestTag !== current) {
      console.error(`package.json version ${current} does not match highest tag ${latestTag || '(none)'} — fix that first`);
      process.exit(1);
    }
    const level = suggestBump(subjects);
    const next = bumpVersion(current, level);
    const breaking = subjects.filter(isBreaking).length;
    const feats = subjects.filter((s) => !isBreaking(s) && isFeat(s)).length;
    console.log(`current: ${current} (tag ${latestTag || '(none)'})`);
    if (!subjects.length) {
      console.log(`no commits since ${latestTag || 'the beginning'} — nothing to release`);
      return;
    }
    console.log(`${subjects.length} commit${subjects.length === 1 ? '' : 's'} since ${latestTag || 'start'} (${breaking} breaking, ${feats} feat, ${subjects.length - breaking - feats} other):`);
    for (const s of subjects.slice(0, 20)) console.log(`  - ${s}`);
    if (subjects.length > 20) console.log(`  ... +${subjects.length - 20} more`);
    console.log(`suggested: ${level} -> ${next}`);
    console.log(`run: npm run release -- ${next}`);
    return;
  }

  if (pkg.name !== '@zhephree/grom') {
    throw new Error(`package.json name is "${pkg.name}" — only @zhephree/grom can be released by this script`);
  }
  if (latestTag !== current) {
    throw new Error(`package.json version ${current} does not match highest tag ${latestTag || '(none)'} — reconcile before releasing`);
  }
  if (tags.includes(current)) {
    // expected: current is tagged; no-op check shows the baseline is consistent
  }

  const targetArg = positionals[0];
  if (!targetArg) throw new Error('missing version or bump level (patch|minor|major|X.Y.Z); try --suggest');
  let target;
  if (['major', 'minor', 'patch'].includes(targetArg)) target = bumpVersion(current, targetArg);
  else if (parseVersion(targetArg)) target = targetArg;
  else throw new Error(`"${targetArg}" is not a version or bump level (expected major|minor|patch|X.Y.Z)`);

  if (compareVersions(target, current) <= 0) throw new Error(`target ${target} must be greater than current ${current}`);
  if (tags.includes(target) || git(['rev-parse', `refs/tags/${target}`], { allowFail: true }).status === 0) {
    throw new Error(`tag ${target} already exists`);
  }

  const status = git(['status', '--porcelain']).stdout.trim();
  if (status) throw new Error(`working tree is not clean:\n${status}`);
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  if (branch !== 'main') throw new Error(`must be on main (currently on ${branch})`);
  const head = git(['rev-parse', 'HEAD']).stdout.trim();
  const upstream = git(['rev-parse', 'origin/main'], { allowFail: true });
  if (upstream.status !== 0) throw new Error('origin/main not found — fetch origin first');
  if (head !== upstream.stdout.trim()) throw new Error('main is not in sync with origin/main — pull/push first');
  checkCi(head);

  if (dryRun) {
    console.log(`[dry-run] would bump ${current} -> ${target}`);
    console.log('[dry-run] update package.json + package-lock.json');
    console.log('[dry-run] would run npm test');
    console.log('[dry-run] git add package.json package-lock.json');
    console.log(`[dry-run] git commit -m "chore: release ${target}"`);
    console.log(`[dry-run] git tag -a ${target} -m ${target}`);
    console.log(`[dry-run] git push --atomic origin main ${target}`);
    console.log(`[dry-run] gh release create ${target} --title ${target} --generate-notes`);
    console.log(`[dry-run] ${publish ? 'npm stage publish (then approve with 2FA in Staged Packages)' : `next: ${NPM} stage publish + approve in Staged Packages`}`);
    return;
  }

  const pkgRaw = readRaw('package.json');
  const lockRaw = readRaw('package-lock.json');
  const lock = JSON.parse(lockRaw);
  pkg.version = target;
  lock.version = target;
  if (lock.packages && lock.packages['']) lock.packages[''].version = target;
  writeRaw('package.json', JSON.stringify(pkg, null, 2) + '\n');
  writeRaw('package-lock.json', JSON.stringify(lock, null, 2) + '\n');

  console.log(`running npm test before committing ${target}...`);
  const t = spawnSync(NPM, ['test'], { cwd: ROOT, stdio: 'inherit' });
  if (t.status !== 0) {
    // restore working tree so a failed release leaves nothing staged/modified
    writeRaw('package.json', pkgRaw);
    writeRaw('package-lock.json', lockRaw);
    throw new Error('npm test failed — reverted the version bump');
  }

  run('git', ['add', 'package.json', 'package-lock.json']);
  run('git', ['commit', '-m', `chore: release ${target}`]);
  run('git', ['tag', '-a', target, '-m', target]);
  run('git', ['push', '--atomic', 'origin', 'main', target]);
  console.log(`released ${target} locally and pushed main + tag ${target}`);

  const releaseUrl = createGithubRelease(target);
  if (releaseUrl) console.log(`GitHub release: ${releaseUrl}`);

  if (publish) {
    const p = spawnSync(NPM, ['stage', 'publish'], { cwd: ROOT, stdio: 'inherit' });
    if (p.status !== 0) {
      throw new Error(`npm stage publish failed — commit and tag ${target} are already pushed; fix and run "npm stage publish" again`);
    }
    console.log(`staged ${target} — approve it with 2FA: npm stage list && npm stage approve <stage-id> (or npmjs.com Staged Packages)`);
  } else {
    console.log(`next: ${NPM} stage publish, then approve it with 2FA in Staged Packages`);
  }
}

const isEntry = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isEntry) {
  try {
    main();
  } catch (e) {
    console.error(`release: ${e.message}`);
    process.exit(1);
  }
}
