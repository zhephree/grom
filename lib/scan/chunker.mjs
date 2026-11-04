import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Simple glob to regex for ignorePatterns.
 * Supports **, *, ?, and literal /. Does not support brace expansion.
 */
function globToRegExp(glob) {
  let re = '';
  let i = 0;
  while (i < glob.length) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i+1] === '*') {
        // ** 
        if (glob[i+2] === '/') {
          re += '(?:.*\\/)?';
          i += 3;
        } else {
          re += '.*';
          i += 2;
        }
      } else {
        re += '[^\\/]*';
        i++;
      }
    } else if (c === '?') {
      re += '[^\\/]';
      i++;
    } else if ('+.^$|()[]{}\\'.includes(c)) {
      re += '\\' + c;
      i++;
    } else {
      re += c;
      i++;
    }
  }
  return new RegExp('^' + re + '$');
}

function matchesIgnore(file, pattern) {
  // normalize: if pattern ends with /**, also match the directory itself
  const re = globToRegExp(pattern);
  if (re.test(file)) return true;
  // handle vendor/** should also match vendor
  if (pattern.endsWith('/**')) {
    const base = pattern.slice(0, -3);
    if (file === base) return true;
  }
  // handle pattern without slash: match basename? For simplicity, also test basename
  if (!pattern.includes('/')) {
    const base = file.split('/').pop();
    if (re.test(base)) return true;
  }
  return false;
}

export function isIgnored(file, ignorePatterns = []) {
  for (const p of ignorePatterns) {
    if (matchesIgnore(file, p)) return true;
  }
  return false;
}

/**
 * List tracked + untracked files (excluding ignored via .gitignore).
 * Returns stable sorted array of paths relative to repo.
 */
export async function listTrackedFiles(repoPath, ignorePatterns = []) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, '-c', 'core.quotepath=false', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], { timeout: 5000, maxBuffer: 10 * 1024 * 1024 });
    const files = stdout.split('\0').filter(Boolean).sort();
    if (!ignorePatterns || ignorePatterns.length === 0) return files;
    return files.filter(f => !isIgnored(f, ignorePatterns));
  } catch {
    return [];
  }
}

/**
 * Slice files into stable chunks.
 * @param {string[]} files - already sorted
 * @param {number} chunkSize
 * @returns {string[][]}
 */
export function getChunks(files, chunkSize) {
  if (!Array.isArray(files) || files.length === 0) return [];
  const size = Math.max(1, chunkSize|0);
  const out = [];
  for (let i = 0; i < files.length; i += size) out.push(files.slice(i, i+size));
  return out;
}

/**
 * Given files + chunkSize + cursor, return next chunk info.
 * Cursor: { chunkIndex, totalChunks } or null for first run.
 * Recalculates totalChunks from files.
 */
export function getNextChunkInfo(files, chunkSize, cursor) {
  const chunks = getChunks(files, chunkSize);
  const totalChunks = chunks.length;
  if (totalChunks === 0) return { chunkIndex: 0, files: [], totalChunks: 0, chunks };
  let idx = 0;
  if (cursor && Number.isInteger(cursor.chunkIndex)) {
    idx = (cursor.chunkIndex + 1) % totalChunks;
    // if totalChunks changed, clamp
    if (idx >= totalChunks) idx = 0;
  }
  return { chunkIndex: idx, files: chunks[idx] || [], totalChunks, chunks };
}

/**
 * Build the cursor object for a chunk that was just processed.
 * @param {number} nextIndex - chunk index that was just processed
 * @param {number} totalChunks - total chunks in this scan pass
 * @returns {{ chunkIndex: number, totalChunks: number, updatedAt: string }}
 */
export function advanceCursor(nextIndex, totalChunks) {
  return { chunkIndex: nextIndex, totalChunks, updatedAt: new Date().toISOString() };
}
