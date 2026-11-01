import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConfigPath, loadConfig, saveConfig, ensureDefaultConfig } from '../config.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function cmdInit(flags) {
  const configPath = getConfigPath();
  if (fs.existsSync(configPath) && !flags.force) {
    console.log(`Config already exists at ${configPath} — use --force to overwrite`);
    console.log(`Run: devflow repos --json to see current matched repos`);
    return;
  }
  // Copy example or ensure defaults
  const examplePath = path.join(path.dirname(__dirname), '..', 'config.example.json');
  let cfg = null;
  if (fs.existsSync(examplePath)) {
    try {
      cfg = JSON.parse(fs.readFileSync(examplePath, 'utf8'));
    } catch {}
  }
  if (!cfg) {
    cfg = ensureDefaultConfig();
  } else {
    saveConfig(cfg);
  }
  console.log(`Wrote config to ${configPath}`);
  if (flags.json) console.log(JSON.stringify(cfg, null, 2));
  else {
    console.log(`Edit ${configPath} to set scanRoots and repos. Defaults: bugs=github, scm=github, agent=opencode, autoDiscover=true`);
    console.log(`See config.example.json for per-repo overrides (bugs/scm, agent, priorityLabels, deploy).`);
  }
}
