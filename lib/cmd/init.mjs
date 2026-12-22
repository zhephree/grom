import fs from 'node:fs';
import os from 'node:os';
import { getConfigPath, saveConfig, defaultConfig } from '../config.mjs';

const CANDIDATE_ROOTS = [
  '~/code',
  '~/src',
  '~/projects',
  '~/dev',
  '~/work',
  '~/repos',
  '~/git',
  '~/github',
  '~/Developer',
  '~/Documents/GitHub',
  '~/Documents/projects',
  '~/Documents/code',
];

function detectScanRoots() {
  const found = [];
  for (const root of CANDIDATE_ROOTS) {
    const expanded = root.replace(/^~(?=$|\/)/, os.homedir());
    try {
      if (fs.existsSync(expanded) && fs.statSync(expanded).isDirectory()) found.push(root);
    } catch {}
  }
  return found;
}

export async function cmdInit(flags = {}) {
  const configPath = getConfigPath();
  if (fs.existsSync(configPath) && !flags.force) {
    console.log(`Config already exists at ${configPath} — use --force to overwrite`);
    console.log(`Run: grom repos --json to see current matched repos`);
    return;
  }
  const cfg = defaultConfig();
  cfg.scanRoots = detectScanRoots();
  saveConfig(cfg);
  if (flags.json) {
    console.log(JSON.stringify(cfg, null, 2));
    return;
  }
  console.log(`Wrote config to ${configPath}`);
  if (cfg.scanRoots.length) {
    console.log(`Detected scan roots: ${cfg.scanRoots.join(', ')}`);
  } else {
    console.log(`No common checkout folders detected. Add scan roots in ${configPath} or Config → Discovery.`);
  }
  console.log('Next:');
  console.log('  grom doctor');
  console.log('  grom repos --json');
  console.log('  grom serve    # dashboard at http://127.0.0.1:4747');
  console.log('See config.example.json in the grom repo for all per-repo options.');
}
