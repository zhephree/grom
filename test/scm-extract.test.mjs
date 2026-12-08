import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractBugId as githubExtract } from '../lib/scm/github.mjs';
import { extractBugId as gitlabExtract } from '../lib/scm/gitlab.mjs';
import { extractBugId as bitbucketExtract } from '../lib/scm/bitbucket.mjs';
import { extractBugId as forgejoExtract } from '../lib/scm/forgejo.mjs';
import { GithubScm } from '../lib/scm/github.mjs';
import { GitlabScm } from '../lib/scm/gitlab.mjs';

const providers = {
  github: githubExtract,
  gitlab: gitlabExtract,
  bitbucket: bitbucketExtract,
  forgejo: forgejoExtract,
};

describe('scm extractBugId parity', () => {
  it('all providers extract scan- finding ids', () => {
    const body = 'Fixes scan-dead-code-a3f9c2';
    for (const [name, fn] of Object.entries(providers)) {
      assert.equal(fn(body), 'scan-dead-code-a3f9c2', name);
    }
  });
  it('all providers still extract legacy bug_ ids', () => {
    const body = 'Fixes bug_72f0e824-6f89-43f6-ad63-fe35a7c46219';
    for (const [name, fn] of Object.entries(providers)) {
      assert.equal(fn(body), 'bug_72f0e824-6f89-43f6-ad63-fe35a7c46219', name);
    }
  });
  it('all providers prefer the full bug_ UUID when a short prefix comes first', () => {
    // merge-time auto-close 404s on the truncated prefix (the agent puts
    // `bug_<8hex>` in the title line and the full id later) — the full
    // UUID must win regardless of order.
    const bodies = [
      'fix thing (bug_74f79b26)\n\nDetail bug: https://detail.dev/bugs/bug_74f79b26-30f2-4585-852a-63fbd2d92b10\n(bug_74f79b26-30f2-4585-852a-63fbd2d92b10)',
      'Detail bug: https://detail.dev/bugs/bug_74f79b26-30f2-4585-852a-63fbd2d92b10\nfix thing (bug_74f79b26)',
    ];
    for (const [name, fn] of Object.entries(providers)) {
      for (const body of bodies) {
        assert.equal(fn(body), 'bug_74f79b26-30f2-4585-852a-63fbd2d92b10', `${name}: ${body.slice(0, 40)}`);
      }
    }
  });
  it('all providers extract gh-<n> issue ids', () => {
    const body = 'Fixes gh-123 — see https://github.com/o/r/issues/123';
    for (const [name, fn] of Object.entries(providers)) {
      assert.equal(fn(body), 'gh-123', name);
    }
  });
  it('all providers extract gl-<n> issue ids (gitlab)', () => {
    const body = 'Fixes gl-42 — see https://gitlab.com/g/r/-/issues/42';
    for (const [name, fn] of Object.entries(providers)) {
      assert.equal(fn(body), 'gl-42', name);
    }
  });
  it('all providers extract grom-<n> issue ids case-insensitively (GROM-21)', () => {
    for (const [name, fn] of Object.entries(providers)) {
      assert.equal(fn('Closes grom-21'), 'grom-21', name);
      assert.equal(fn('Fixes GROM-21 — real work'), 'grom-21', name);
      assert.equal(fn('only `grom-21` in ticks'), null, name);
    }
  });
  it('returns null when no id present', () => {
    for (const [name, fn] of Object.entries(providers)) {
      assert.equal(fn(null), null, name);
      assert.equal(fn('no bug here'), null, name);
    }
  });
});

describe('scm keyed-ref linkage (GROM-g-84)', () => {
  // gap this fills: bodies referencing the canonical KEY-TT-N form (what
  // the dashboard shows and agents repeat) linked nothing — extractBugId
  // has no key vocabulary, so merge-time auto-close silently skipped them.
  const cfg = { repos: { 'zhephree/grom': { key: 'GROM' } }, defaults: {} };
  const keyed = { title: 'fix thing', body: 'Fixes GROM-GR-84 (queue pill clip)' };
  const legacy = { title: 'fix thing', body: 'Fixes GROM-g-84 (queue pill clip)' };
  for (const [name, Ctor] of Object.entries({ github: GithubScm, gitlab: GitlabScm })) {
    it(`${name}: keyed-only body resolves to the bare id`, () => {
      const p = new Ctor({ repo: 'zhephree/grom' });
      assert.equal(p.prLinkedBugId(keyed, { config: cfg, repo: 'zhephree/grom' }), 'grom-84');
      assert.equal(p.prLinkedBugId(legacy, { config: cfg, repo: 'zhephree/grom' }), 'grom-84');
    });
  }
  it('unknown keys and missing config resolve to null, never throw', () => {
    const p = new GithubScm({ repo: 'zhephree/grom' });
    assert.equal(p.prLinkedBugId({ body: 'Fixes XXX-g-1' }, { config: cfg }), null);
    assert.equal(p.prLinkedBugId(keyed, {}), null);
    assert.equal(p.prLinkedBugId(keyed), null);
  });
  it('explicit detailBugId still wins over a keyed ref', () => {
    const p = new GithubScm({ repo: 'zhephree/grom' });
    assert.equal(
      p.prLinkedBugId({ ...keyed, detailBugId: 'bug_abc' }, { config: cfg, repo: 'zhephree/grom' }),
      'bug_abc',
    );
  });
});
