import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateConfig } from '../lib/config.mjs';
import { normalizeMondayConfig, getMondayConfig, DEFAULT_MONDAY_STATUS_LABELS } from '../lib/bugs/monday-config.mjs';
import { MondayBugs } from '../lib/bugs/monday.mjs';
import { getBugSource, getBugSourceForRepo, inferSourceFromBugId } from '../lib/bugs/base.mjs';
import { readOverlay } from '../lib/issues/overlay.mjs';

const REPO = 'o/m';
const config = {
  repos: {
    [REPO]: {
      bugs: 'monday',
      monday: {
        boardId: '111',
        statusColumnId: 'status',
        priorityColumnId: 'prio',
      },
    },
  },
  defaults: { bugs: 'github', scm: 'github' },
};

function item(id, { name = `item ${id}`, status = '', isDone = false, priority = '', body = '', created = '2026-01-01T00:00:00Z' } = {}) {
  return {
    id: String(id),
    name,
    url: `https://monday.com/boards/111/pulses/${id}`,
    created_at: created,
    updated_at: created,
    state: 'active',
    description: body ? { blocks: [{ type: 'paragraph', content: { text: body } }] } : { blocks: [] },
    column_values: [
      { id: 'status', text: status, value: status ? JSON.stringify({ label: status }) : '{}', is_done: isDone },
      ...(priority ? [{ id: 'prio', text: priority, value: priority }] : []),
    ],
  };
}

function mockFetch(responses) {
  const calls = [];
  const fetchFn = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, init, body });
    const next = responses.shift();
    if (typeof next === 'function') return next(body, init);
    const status = next?.status ?? 200;
    const payload = next?.json ?? next ?? {};
    return {
      ok: status >= 200 && status < 300,
      status,
      statusText: status === 200 ? 'OK' : 'ERR',
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    };
  };
  return { fetchFn, calls };
}

describe('monday provider', () => {
  let prevToken;
  let prevToken2;
  before(() => {
    prevToken = process.env.MONDAY_API_TOKEN;
    prevToken2 = process.env.MONDAY_TOKEN;
    process.env.MONDAY_API_TOKEN = 'test-monday-token';
    delete process.env.MONDAY_TOKEN;
  });
  after(() => {
    if (prevToken === undefined) delete process.env.MONDAY_API_TOKEN;
    else process.env.MONDAY_API_TOKEN = prevToken;
    if (prevToken2 === undefined) delete process.env.MONDAY_TOKEN;
    else process.env.MONDAY_TOKEN = prevToken2;
  });

  it('validates config, merges status labels, and registers the source', () => {
    assert.equal(inferSourceFromBugId('monday-9876', 'github'), 'monday');
    assert.equal(getBugSource('monday').name, 'monday');
    assert.equal(getBugSourceForRepo(REPO, config).sourceName, 'monday');
    assert.deepEqual(validateConfig({ scanRoots: [], defaults: { bugs: 'monday' }, repos: {} }).some((e) => /cannot be monday/.test(e)), true);
    assert.ok(validateConfig({ scanRoots: [], repos: { 'o/x': { bugs: 'monday' } } }).some((e) => /requires monday\.boardId/.test(e)));
    assert.ok(validateConfig({ scanRoots: [], repos: { 'o/x': { bugs: 'monday', monday: { boardId: '1', statusLabels: { nope: 'x' } } } } }).some((e) => /statusLabels\.nope/.test(e)));
    assert.deepEqual(validateConfig({ scanRoots: [], repos: { [REPO]: { bugs: 'monday', monday: { boardId: 123 } } } }), []);
    const cfg = getMondayConfig(REPO, config);
    assert.equal(cfg.statusColumnId, 'status');
    assert.equal(cfg.statusLabels.resolved, DEFAULT_MONDAY_STATUS_LABELS.resolved);
    assert.equal(normalizeMondayConfig({ boardId: '1', statusLabels: { blocked: 'On hold' } }).statusLabels.blocked, 'On hold');
    assert.equal(normalizeMondayConfig({ boardId: '1', statusLabels: { blocked: 'On hold' } }).statusLabels.open, '');
  });

  it('lists items across pages with headers, mapping, description, priority and status', async () => {
    const { fetchFn, calls } = mockFetch([
      {
        data: {
          boards: [{
            id: '111',
            items_page: {
              cursor: 'c2',
              items: [item(100, { name: 'Fix login', status: 'Working on it', priority: 'p0', body: 'Details here' })],
            },
          }],
        },
      },
      {
        data: {
          next_items_page: {
            cursor: null,
            items: [item(200, { name: 'Old bug', status: 'Done', isDone: true })],
          },
        },
      },
    ]);
    const p = new MondayBugs({ config, repo: REPO, priorityLabels: null });
    const bugs = await p.listBugs(REPO, { config, fetchFn });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'https://api.monday.com/v2');
    assert.equal(calls[0].init.headers.Authorization, 'test-monday-token');
    assert.equal(calls[0].init.headers['API-Version'], '2026-10');
    assert.deepEqual(calls[0].body.variables, { boardId: ['111'] });
    assert.deepEqual(calls[1].body.variables, { cursor: 'c2' });
    assert.equal(bugs.length, 2);
    assert.equal(bugs[0].id, 'monday-100');
    assert.equal(bugs[0].title, 'Fix login');
    assert.equal(bugs[0].body, 'Details here');
    assert.equal(bugs[0].status, 'in_progress');
    assert.equal(bugs[0].priority, 'P1');
    assert.deepEqual(bugs[0].labels, ['Working on it', 'p0']);
    assert.equal(bugs[0].source, 'monday');
    assert.equal(bugs[0].number, '100');
    assert.equal(bugs[1].id, 'monday-200');
    assert.equal(bugs[1].status, 'resolved');
  });

  it('gets one item, reads and posts updates, and sorts comments chronologically', async () => {
    const { fetchFn, calls } = mockFetch([
      { data: { items: [item(300, { status: 'Blocked', body: 'Blocked note' })] } },
      {
        data: {
          items: [{
            updates: [
              { id: 'u2', body: '<p>second</p>', text_body: 'second', created_at: '2026-01-02T00:00:00Z', creator: { name: 'Ada' } },
              { id: 'u1', body: '<p>first &amp; done</p>', text_body: null, created_at: '2026-01-01T00:00:00Z', creator: { name: 'Grace' } },
            ],
          }],
        },
      },
      { data: { create_update: { id: 'u3' } } },
    ]);
    const p = new MondayBugs({ config, repo: REPO });
    const bug = await p.getBug(REPO, 'monday-300', { config, fetchFn });
    assert.equal(bug.status, 'blocked');
    assert.equal(bug.body, 'Blocked note');
    const comments = await p.listComments(REPO, 'monday-300', { config, fetchFn });
    assert.deepEqual(comments.map((c) => [c.id, c.author, c.body]), [
      ['u1', 'Grace', 'first & done'],
      ['u2', 'Ada', 'second'],
    ]);
    const posted = await p.commentBug(REPO, 'monday-300', 'hello', { config, fetchFn });
    assert.deepEqual(posted, { commented: true, id: 'u3' });
    assert.deepEqual(calls[2].body.variables, { itemId: '300', body: 'hello' });
  });

  it('close and reopen update the configured status column; dry-run stays offline', async () => {
    const { fetchFn, calls } = mockFetch([
      { data: { change_simple_column_value: { id: '100' } } },
      { data: { change_simple_column_value: { id: '100' } } },
    ]);
    const p = new MondayBugs({ config, repo: REPO });
    const dry = await p.closeBug(REPO, 'monday-100', { config, state: 'dismissed', dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.match(dry.cmd, /status/);
    const closed = await p.closeBug(REPO, 'monday-100', { config, state: 'dismissed', fetchFn });
    assert.equal(closed.closed, true);
    assert.equal(closed.label, 'Cancelled');
    assert.deepEqual(calls[0].body.variables, {
      boardId: '111',
      itemId: '100',
      columnId: 'status',
      value: 'Cancelled',
      createLabels: true,
    });
    const reopened = await p.reopenBug(REPO, 'monday-100', { config, fetchFn });
    assert.equal(reopened.reopened, true);
    assert.equal(reopened.label, '');
    assert.equal(calls[1].body.variables.value, '');
    assert.equal(calls[1].body.variables.createLabels, false);
  });

  it('creates an item with status and description, then updates title/body/status and agent claim', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-monday-'));
    try {
      const { fetchFn, calls } = mockFetch([
        { data: { create_item: { id: '555', name: 'New bug', url: 'https://monday.com/boards/111/pulses/555', created_at: '2026-01-03T00:00:00Z' } } },
        { data: { set_item_description_content: { success: true, error: null } } },
        { data: { items: [item(555, { name: 'New bug', status: 'Working on it', body: 'old body' })] } },
        { data: { change_simple_column_value: { id: '555' } } },
        { data: { set_item_description_content: { success: true, error: null } } },
        { data: { change_simple_column_value: { id: '555' } } },
        { data: { items: [item(555, { name: 'Renamed', status: 'Working on it', body: 'new body' })] } },
      ]);
      const p = new MondayBugs({ config, repo: REPO });
      const created = await p.createBug(REPO, { title: 'New bug', body: 'new body', status: 'in_progress' }, { config, fetchFn, dataHome: tmp });
      assert.equal(created.id, 'monday-555');
      assert.equal(created.status, 'in_progress');
      assert.equal(calls[0].body.variables.boardId, '111');
      assert.equal(JSON.parse(calls[0].body.variables.columnValues).status, 'Working on it');
      assert.deepEqual(calls[1].body.variables, { itemId: '555', markdown: 'new body' });

      const updated = await p.updateBug(REPO, 'monday-555', { title: 'Renamed', body: 'new body', status: 'in_progress', claimedByAgent: true }, { config, fetchFn, dataHome: tmp });
      assert.equal(updated.title, 'Renamed');
      assert.equal(updated.status, 'in_progress');
      assert.equal(updated.claimedByAgent, true);
      assert.equal(readOverlay(REPO, 'monday-555', { dataHome: tmp }).claimedByAgent, true);
      assert.deepEqual(calls[3].body.variables, { boardId: '111', itemId: '555', columnId: 'name', value: 'Renamed', createLabels: false });
      assert.deepEqual(calls[5].body.variables, { boardId: '111', itemId: '555', columnId: 'status', value: 'Working on it', createLabels: true });
      await assert.rejects(p.updateBug(REPO, 'monday-555', { labels: ['x'] }, { config, dryRun: true }), (e) => e.code === 'NOT_IMPLEMENTED');
      const dry = await p.updateBug(REPO, 'monday-555', { status: 'blocked', claimedByAgent: false }, { config, dryRun: true });
      assert.equal(dry.status, 'blocked');
      assert.equal(dry.agent, 'remove');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('surfaces missing config/token and GraphQL errors', async () => {
    const p = new MondayBugs({ config, repo: REPO });
    await assert.rejects(
      p.listBugs(REPO, { config: { repos: { [REPO]: { bugs: 'monday' } } }, fetchFn: async () => ({}) }),
      (e) => e.code === 'MONDAY_NOT_CONFIGURED',
    );
    const saved = process.env.MONDAY_API_TOKEN;
    delete process.env.MONDAY_API_TOKEN;
    try {
      await assert.rejects(p.getBug(REPO, 'monday-1', { config }), (e) => e.code === 'MONDAY_TOKEN_MISSING');
    } finally {
      process.env.MONDAY_API_TOKEN = saved;
    }
    const { fetchFn } = mockFetch([{ json: { errors: [{ message: 'boom' }] } }]);
    await assert.rejects(p.getBug(REPO, 'monday-1', { config, fetchFn }), (e) => e.code === 'PROVIDER_ERROR' && /boom/.test(e.message));
  });
});
