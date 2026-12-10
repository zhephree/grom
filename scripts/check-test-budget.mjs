// check-test-budget.mjs — single source of truth for the test LOC budget.
// usage: node scripts/check-test-budget.mjs [--verbose]
// called from package.json#pretest and .github/workflows/ci.yml so local
// `npm test` fails the same way CI does. limit lives in test/BUDGET.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const budgetPath = path.join(root, 'test', 'BUDGET.json');
const testDir = path.join(root, 'test');

function loadBudget() {
  let raw;
  try {
    raw = fs.readFileSync(budgetPath, 'utf8');
  } catch {
    console.error(`test budget: missing ${budgetPath} — restore it, the limit lives there`);
    process.exit(1);
  }
  let budget;
  try {
    budget = JSON.parse(raw);
  } catch {
    console.error('test budget: test/BUDGET.json is not valid JSON');
    process.exit(1);
  }
  if (typeof budget.limit !== 'number' || !Number.isInteger(budget.limit) || budget.limit <= 0) {
    console.error('test budget: test/BUDGET.json needs an integer "limit"');
    process.exit(1);
  }
  if (typeof budget.rationale !== 'string' || !budget.rationale.trim()) {
    console.error('test budget: test/BUDGET.json needs a non-empty "rationale" — bumping the cap without one is not allowed');
    process.exit(1);
  }
  if (!Array.isArray(budget.history) || budget.history.length === 0) {
    console.error('test budget: test/BUDGET.json needs a non-empty "history" array');
    process.exit(1);
  }
  return budget;
}

// same semantics as `cat test/*.test.mjs | wc -l`: total newline chars.
function countLines() {
  const files = fs.readdirSync(testDir).filter((f) => f.endsWith('.test.mjs')).sort();
  let total = 0;
  const perFile = [];
  for (const f of files) {
    const content = fs.readFileSync(path.join(testDir, f), 'utf8');
    const lines = (content.match(/\n/g) || []).length;
    const its = (content.match(/(^|\s)it\(/g) || []).length;
    total += lines;
    perFile.push({ file: f, lines, its });
  }
  return { total, perFile: perFile.sort((a, b) => b.lines - a.lines) };
}

const budget = loadBudget();
const { total, perFile } = countLines();
const verbose = process.argv.includes('--verbose') || process.argv.includes('-v');

if (verbose || total > budget.limit) {
  for (const { file, lines, its } of perFile.slice(0, 10)) {
    console.log(`  ${String(lines).padStart(5)} lines  ${String(its).padStart(3)} it()  ${file}`);
  }
  const candidates = perFile.filter((r) => r.its >= 6).slice(0, 5);
  if (candidates.length) {
    console.log('collapse candidates (>=6 it() — fold into describe.each tables):');
    for (const { file, its } of candidates) console.log(`  ${file} (${its} it())`);
  }
}

if (total > budget.limit) {
  console.error(`test LOC ${total}/${budget.limit} — over budget by ${total - budget.limit}. collapse into tables or justify and bump test/BUDGET.json (rationale + history, reviewer sign-off)`);
  process.exit(1);
}

console.log(`test LOC ${total}/${budget.limit} — ok`);
