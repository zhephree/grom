import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Static contract for the refresh countdown ring: the ticking
// "refreshed Ns ago" text is gone, replaced by a conic-gradient
// perimeter ring on #refreshBtn driven by --refresh-p.
// (No DOM here — these pin the markup/CSS/JS markers the ring depends on.)
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HTML = fs.readFileSync(path.join(__dirname, '..', 'dashboard/index.html'), 'utf8');
const JS_DIR = path.join(__dirname, '..', 'dashboard/js');
const readJs = (f) => fs.readFileSync(path.join(JS_DIR, f), 'utf8');
const APP = readJs('app.js');
const CHROME = readJs('chrome.js');
const STORE = readJs('overview-store.js');
const STATE = readJs('state.js');
const RING = readJs('refresh-ring.js');
const BUTTONS = fs.readFileSync(
  path.join(__dirname, '..', 'dashboard/styles/components/buttons.css'),
  'utf8',
);
const TOKENS = fs.readFileSync(
  path.join(__dirname, '..', 'dashboard/styles/tokens.css'),
  'utf8',
);

describe('dashboard refresh countdown ring', () => {
  it('topbar has no refreshed-ago text, button carries ring class + a11y hooks', () => {
    assert.ok(!HTML.includes('refreshedAgo'), 'span#refreshedAgo must be gone');
    assert.match(HTML, /id="refreshBtn"/);
    assert.match(HTML, /btn--countdown/);
    assert.match(HTML, /aria-label="Refresh, auto-refreshes every 60 seconds"/);
  });

  it('ring CSS sweeps the perimeter via --refresh-p with fallback + reduced-motion', () => {
    assert.match(BUTTONS, /\.btn--countdown\s*\{[^}]*--refresh-p:\s*0/);
    assert.match(BUTTONS, /@keyframes refresh-sweep/);
    assert.match(BUTTONS, /\.btn--countdown\.is-ticking::after/);
    assert.match(BUTTONS, /animation:\s*refresh-sweep 60s linear/);
    assert.match(BUTTONS, /\.btn--countdown::after/);
    assert.match(BUTTONS, /conic-gradient/);
    assert.match(BUTTONS, /var\(--refresh-p\)/);
    assert.match(BUTTONS, /@supports not \(background: conic-gradient/);
    assert.match(BUTTONS, /prefers-reduced-motion: reduce/);
    // ring block uses semantic tokens only
    const ringCss = BUTTONS.slice(BUTTONS.indexOf('.btn--countdown'));
    assert.ok(!/#[0-9a-fA-F]{3,6}/.test(ringCss), 'no raw hex in ring CSS');
    assert.match(ringCss, /var\(--refresh-ring-color\)/);
    assert.match(
      TOKENS,
      /--violet-700:\s*#6e0ff6;/,
      'raw violet-700 token carries the requested purple',
    );
    assert.match(TOKENS, /--refresh-ring-color:\s*var\(--violet-700\)/);
    assert.match(TOKENS, /--refresh-ring-color:\s*var\(--violet-400\)/);
  });

  it('helper owns one clock: reset on success, hold on failure', () => {
    assert.match(RING, /export const REFRESH_INTERVAL_MS = 60000/);
    assert.match(RING, /export function resetRefreshClock/);
    assert.match(RING, /export function markRefreshFailed/);
    assert.match(RING, /export function updateRefreshRing/);
    assert.match(RING, /setProperty\('--refresh-p'/);
    assert.match(RING, /is-ticking/);
    assert.match(RING, /refresh failed — retrying/);
    assert.match(STATE, /lastRefreshAt: null/);
    assert.match(STATE, /refreshFailed: false/);
  });

  it('writers consolidated: chrome delegates, ticker ticks the ring', () => {
    assert.ok(!/refreshedAgo/.test(APP + CHROME), 'no refreshedAgo writers remain');
    assert.ok(!/refreshed \$\{/.test(APP + CHROME), 'no per-second textContent write remains');
    assert.match(CHROME, /updateRefreshRing\(\)/);
    assert.match(APP, /updateRefreshRing\(\)/);
    assert.match(APP, /visibilitychange/);
  });

  it('load() settles the clock: reset on live success, failed on catch', () => {
    assert.match(STORE, /resetRefreshClock\(\)/);
    assert.match(STORE, /markRefreshFailed\(\)/);
    assert.match(STORE, /from '\.\/refresh-ring\.js'/);
  });

  it('manual refresh marks busy state around load()', () => {
    assert.match(APP, /btn\.classList\.add\('is-refreshing'\)/);
    assert.match(APP, /btn\.classList\.remove\('is-refreshing'\)/);
  });
});
