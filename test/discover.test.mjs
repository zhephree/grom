import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseOrigin, matchRepos, getTrackedRepos } from '../lib/discover.mjs';

describe('parseOrigin', () => {
  it('https with .git', () => assert.equal(parseOrigin('https://github.com/zhephree/sideboard.git'), 'zhephree/sideboard'));
  it('https without .git', () => assert.equal(parseOrigin('https://github.com/zhephree/sideboard'), 'zhephree/sideboard'));
  it('ssh git@ with .git', () => assert.equal(parseOrigin('git@github.com:zhephree/splash.git'), 'zhephree/splash'));
  it('ssh git@ without .git', () => assert.equal(parseOrigin('git@github.com:zhephree/PoormansCache.git'), 'zhephree/PoormansCache'));
  it('ssh:// form', () => assert.equal(parseOrigin('ssh://git@github.com/zhephree/neutral-ground-parking.git'), 'zhephree/neutral-ground-parking'));
  it('calendar → sideboard mismatch (https)', () => assert.equal(parseOrigin('https://github.com/zhephree/sideboard.git'), 'zhephree/sideboard'));
  it('sprinkler → splash mismatch (ssh)', () => assert.equal(parseOrigin('git@github.com:zhephree/splash.git'), 'zhephree/splash'));
  it('parses non-github https to owner/repo (first two path segments)', () => assert.equal(parseOrigin('https://example.com/foo/bar'), 'foo/bar'));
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
  it('matches by origin not dirname', () => {
    const { matched, gaps } = matchRepos(detailRepos, localFindings, {});
    assert.equal(matched.length, 3);
    assert.equal(gaps.length, 0);
    assert.equal(matched.find(m=>m.fullName==='zhephree/sideboard').path, '/a/calendar');
    assert.equal(matched.find(m=>m.fullName==='zhephree/splash').path, '/a/sprinkler');
  });
  it('config override wins', () => {
    const config = { repos: { 'zhephree/wait-what': { path: '/custom/wait_what' } } };
    const { matched } = matchRepos(detailRepos, localFindings, config);
    assert.equal(matched.find(m=>m.fullName==='zhephree/wait-what').path, '/custom/wait_what');
    assert.equal(matched.find(m=>m.fullName==='zhephree/wait-what').source, 'config');
  });
  it('reports gaps for missing checkout', () => {
    const { matched, gaps } = matchRepos(detailRepos, localFindings.slice(0,1), {});
    assert.equal(matched.length, 1);
    assert.equal(gaps.length, 2);
  });
  it('reports ignored locals', () => {
    const withExtra = [...localFindings, { path: '/a/buzzers', fullName: 'zhephree/ripoff-buttons' }];
    const { ignored } = matchRepos(detailRepos, withExtra, {});
    assert.equal(ignored.length, 1);
    assert.equal(ignored[0].fullName, 'zhephree/ripoff-buttons');
  });
});

describe('getTrackedRepos gaps', () => {
  it('emits a gap for a config repo with no local checkout', () => {
    const config = { defaults: { bugs: 'github' }, repos: { 'ghost/missing-repo': {} } };
    const { matched, gaps } = getTrackedRepos([], config);
    assert.equal(matched.length, 1);
    assert.equal(matched[0].path, null);
    assert.equal(gaps.length, 1);
    assert.equal(gaps[0].fullName, 'ghost/missing-repo');
    assert.equal(gaps[0].reason, 'no local checkout found');
  });
  it('no gap when the config repo has a path or a discovered checkout', () => {
    const config = {
      defaults: { bugs: 'github' },
      repos: { 'ghost/has-path': { path: '/a/has-path' }, 'ghost/found': {} },
    };
    const locals = [{ path: '/a/found', fullName: 'ghost/found' }];
    const { gaps } = getTrackedRepos(locals, config);
    assert.equal(gaps.length, 0);
  });
});
