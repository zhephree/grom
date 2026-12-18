import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseOrigin, matchRepos, getTrackedRepos, findLocalRepos, filterFalseGaps, applyGapFilter, detailScopeRepos } from '../lib/discover.mjs';

describe('parseOrigin', () => {
  it('parses https/ssh/scp forms to owner/repo regardless of dirname', () => {
    for (const [url, want] of [
      ['https://github.com/zhephree/sideboard.git', 'zhephree/sideboard'],
      ['https://github.com/zhephree/sideboard', 'zhephree/sideboard'],
      ['git@github.com:zhephree/splash.git', 'zhephree/splash'],
      ['git@github.com:zhephree/PoormansCache.git', 'zhephree/PoormansCache'],
      ['ssh://git@github.com/zhephree/neutral-ground-parking.git', 'zhephree/neutral-ground-parking'],
      ['https://example.com/foo/bar', 'foo/bar'],
    ]) assert.equal(parseOrigin(url), want, url);
  });
});

describe('matchRepos', () => {
  const detailRepos = [
    { fullName: 'zhephree/sideboard' },
    { fullName: 'zhephree/splash' },
    { fullName: 'zhephree/wait-what' },
  ];
  const localFindings = [
    { path: '/a/calendar', fullName: 'zhephree/sideboard', origin: 'https://github.com/zhephree/sideboard.git' },
    { path: '/a/sprinkler', fullName: 'zhephree/splash', origin: 'git@github.com:zhephree/splash.git' },
    { path: '/a/wait_what/green', fullName: 'zhephree/wait-what', origin: 'git@github.com:zhephree/wait-what.git' },
  ];
  it('matches by origin, honors config, reports gaps and ignored locals', () => {
    const { matched, gaps } = matchRepos(detailRepos, localFindings, {});
    assert.equal(matched.length, 3);
    assert.equal(matched.find(m=>m.fullName==='zhephree/sideboard').path, '/a/calendar');
    const config = { repos: { 'zhephree/wait-what': { path: '/custom/wait_what' } } };
    const over = matchRepos(detailRepos, localFindings, config);
    assert.equal(over.matched.find(m=>m.fullName==='zhephree/wait-what').source, 'config');
    assert.equal(matchRepos(detailRepos, localFindings.slice(0,1), {}).gaps.length, 2);
    const withExtra = [...localFindings, { path: '/a/buzzers', fullName: 'zhephree/ripoff-buttons' }];
    assert.equal(matchRepos(detailRepos, withExtra, {}).ignored.length, 1);
  });
  it('detail mode keeps explicit non-detail config repos in scope', () => {
    const config = { defaults: { bugs: 'detail', scm: 'github' }, repos: {
      'zhephree/extra-bug': { path: '/x/extra', bugs: 'github', scm: 'github' },
      'zhephree/no-checkout': { bugs: 'grom' },
      'zhephree/wait-what': { path: '/custom/wait_what' },
      'ARMmbed/mbedtls': { bugs: 'detail', scm: 'github' },
    } };
    const locals = [...localFindings, { path: '/x/extra', fullName: 'zhephree/extra-bug' }, { path: '/x/stray', fullName: 'zhephree/stray' }, { path: '/a/mbedtls', fullName: 'ARMmbed/mbedtls' }];
    const { matched, gaps, ignored } = matchRepos(detailRepos, locals, config);
    assert.deepEqual(matched.map(m => m.fullName).sort(), ['zhephree/extra-bug', 'zhephree/no-checkout', 'zhephree/sideboard', 'zhephree/splash', 'zhephree/wait-what']);
    const extra = matched.find(m => m.fullName === 'zhephree/extra-bug');
    assert.deepEqual([extra.source, extra.path, extra.bugs, extra.scm], ['config', '/x/extra', 'github', 'github']);
    assert.equal(matched.find(m => m.fullName === 'zhephree/no-checkout').bugs, 'grom');
    assert.deepEqual(gaps.map(g => g.fullName), ['zhephree/no-checkout']);
    assert.deepEqual(ignored.map(f => f.fullName), ['zhephree/stray', 'ARMmbed/mbedtls']);
    assert.deepEqual(detailScopeRepos(detailRepos, config).sort(), ['zhephree/extra-bug', 'zhephree/no-checkout', 'zhephree/sideboard', 'zhephree/splash', 'zhephree/wait-what']);
  });
});

describe('getTrackedRepos gaps', () => {
  it('emits gaps only for config repos with no checkout', () => {
    const { matched, gaps } = getTrackedRepos([], { defaults: { bugs: 'github' }, repos: { 'ghost/missing-repo': {} } });
    assert.equal(matched[0].path, null);
    assert.equal(gaps[0].reason, 'no local checkout found');
    const ok = getTrackedRepos([{ path: '/a/found', fullName: 'ghost/found' }], {
      defaults: { bugs: 'github' },
      repos: { 'ghost/has-path': { path: '/a/has-path' }, 'ghost/found': {} },
    });
    assert.equal(ok.gaps.length, 0);
  });
});

describe('findLocalRepos cache', () => {
  it('serves second call from cache, bypass with env', async () => {
    const prevCache = process.env.XDG_CACHE_HOME;
    const prevBypass = process.env.GROM_NO_DISCOVERY_CACHE;
    const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-disc-cache-'));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-disc-root-'));
    try {
      process.env.XDG_CACHE_HOME = tmpCache;
      delete process.env.GROM_NO_DISCOVERY_CACHE;
      const first = await findLocalRepos([root], 1, {});
      assert.ok(Array.isArray(first));
      const cacheFile = path.join(tmpCache, 'grom/discovery.json');
      assert.ok(fs.existsSync(cacheFile));
      // remove root — cached second call still returns same result without scanning
      fs.rmSync(root, { recursive: true, force: true });
      const second = await findLocalRepos([root], 1, {});
      assert.deepEqual(second, first);
      process.env.GROM_NO_DISCOVERY_CACHE = '1';
      const fresh = await findLocalRepos([root], 1, {});
      assert.deepEqual(fresh, []);
    } finally {
      if (prevCache === undefined) delete process.env.XDG_CACHE_HOME;
      else process.env.XDG_CACHE_HOME = prevCache;
      if (prevBypass === undefined) delete process.env.GROM_NO_DISCOVERY_CACHE;
      else process.env.GROM_NO_DISCOVERY_CACHE = prevBypass;
      try { fs.rmSync(tmpCache, { recursive: true, force: true }); } catch {}
      try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
    }
  });
});

describe('filterFalseGaps', () => {
  it('drops gap claims for matched repos with a path, keeps genuine gaps', () => {
    const gaps = [
      { fullName: 'zhephree/vinyl-thing', reason: 'no local checkout found' },
      { fullName: 'zhephree/gone', reason: 'no local checkout found' },
    ];
    const matched = [
      { fullName: 'zhephree/vinyl-thing', path: '/Users/g/Documents/projects/vinyl_thing' },
      { fullName: 'zhephree/remote-only', path: null },
    ];
    assert.deepEqual(filterFalseGaps(gaps, matched), [gaps[1]]);
    assert.deepEqual(filterFalseGaps(gaps, []), gaps);
    assert.deepEqual(filterFalseGaps(gaps, [{ fullName: 'zhephree/gone', path: null }]), gaps);
    assert.deepEqual(filterFalseGaps([], [{ fullName: 'x/y', path: '/x' }]), []);
  });
});

describe('applyGapFilter', () => {
  it('reports suppressed gap claims', () => {
    const gaps = [
      { fullName: 'zhephree/vinyl-thing', reason: 'no local checkout found' },
      { fullName: 'zhephree/gone', reason: 'no local checkout found' },
    ];
    const r = applyGapFilter(gaps, [{ fullName: 'zhephree/vinyl-thing', path: '/Users/g/Documents/projects/vinyl_thing' }]);
    assert.deepEqual([r.gaps.length, r.gaps[0].fullName, r.suppressed], [1, 'zhephree/gone', 1]);
    assert.equal(applyGapFilter(gaps, []).suppressed, 0);
    assert.equal(applyGapFilter([], []).suppressed, 0);
    assert.deepEqual(applyGapFilter(null, []).gaps, []);
  });
});
