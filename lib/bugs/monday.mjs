import { BugProvider } from './provider.mjs';
import {
  normalizeStatus,
  coerceStatus,
  isTerminalStatus,
  statusLabelFor,
} from '../issues/status.mjs';
import { writeOverlay, clearOverlay, resolveScmStatus } from '../issues/overlay.mjs';
import {
  MONDAY_API_VERSION,
  getMondayConfig,
} from './monday-config.mjs';

const MONDAY_API_URL = 'https://api.monday.com/v2';
const ITEM_LIST_FIELDS = `id name url created_at updated_at state description { blocks(limit: 100) { type content } } column_values { id text value ... on StatusValue { is_done } }`;
const LIST_QUERY = `query MondayBoardItems($boardId: [ID!]) {
  boards(ids: $boardId) {
    id
    items_page(limit: 500) {
      cursor
      items { ${ITEM_LIST_FIELDS} }
    }
  }
}`;
const NEXT_QUERY = `query MondayNextItems($cursor: String!) {
  next_items_page(cursor: $cursor, limit: 500) {
    cursor
    items { ${ITEM_LIST_FIELDS} }
  }
}`;
const GET_QUERY = `query MondayItem($ids: [ID!]) {
  items(ids: $ids) { ${ITEM_LIST_FIELDS} }
}`;
const COMMENTS_QUERY = `query MondayItemUpdates($ids: [ID!]) {
  items(ids: $ids) {
    updates(limit: 100) {
      id
      body
      text_body
      created_at
      creator { name }
    }
  }
}`;
const COMMENT_MUTATION = `mutation MondayCreateUpdate($itemId: ID!, $body: String!) {
  create_update(item_id: $itemId, body: $body) { id }
}`;
const SET_COLUMN_MUTATION = `mutation MondaySetColumn($boardId: ID!, $itemId: ID!, $columnId: String!, $value: String!, $createLabels: Boolean) {
  change_simple_column_value(
    board_id: $boardId
    item_id: $itemId
    column_id: $columnId
    value: $value
    create_labels_if_missing: $createLabels
  ) { id }
}`;
const SET_DESCRIPTION_MUTATION = `mutation MondaySetDescription($itemId: ID!, $markdown: String!) {
  set_item_description_content(item_id: $itemId, markdown: $markdown) {
    success
    error
  }
}`;
const CREATE_ITEM_MUTATION = `mutation MondayCreateItem($boardId: ID!, $itemName: String!, $columnValues: JSON, $groupId: String, $createLabels: Boolean) {
  create_item(
    board_id: $boardId
    item_name: $itemName
    column_values: $columnValues
    group_id: $groupId
    create_labels_if_missing: $createLabels
  ) { id name url created_at }
}`;

function mondayError(message, code = 'PROVIDER_ERROR', extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

function requireMonday(repoFullName, opts = {}, { needToken = true } = {}) {
  const config = opts.config || null;
  const cfg = getMondayConfig(repoFullName, config);
  if (!cfg || !cfg.boardId) {
    throw mondayError(
      `monday board not configured for ${repoFullName} — set repos["${repoFullName}"].monday.boardId`,
      'MONDAY_NOT_CONFIGURED',
    );
  }
  const token = opts.token || process.env.MONDAY_API_TOKEN || process.env.MONDAY_TOKEN || '';
  if (needToken && !token) {
    throw mondayError(
      'monday API token missing — export MONDAY_API_TOKEN',
      'MONDAY_TOKEN_MISSING',
    );
  }
  return { cfg, token };
}

async function mondayGraphql(query, variables = {}, opts = {}) {
  const { token } = requireMonday(opts.repo || opts.repoFullName || '', opts);
  const fetchFn = opts.fetchFn || globalThis.fetch;
  if (typeof fetchFn !== 'function') throw mondayError('fetch is unavailable for monday API');
  let res;
  try {
    res = await fetchFn(MONDAY_API_URL, {
      method: 'POST',
      headers: {
        Authorization: token,
        'Content-Type': 'application/json',
        'API-Version': opts.apiVersion || MONDAY_API_VERSION,
      },
      body: JSON.stringify({ query, variables }),
      signal: opts.signal || (typeof AbortSignal !== 'undefined' && AbortSignal.timeout
        ? AbortSignal.timeout(opts.timeoutMs ?? 15000)
        : undefined),
    });
  } catch (e) {
    throw mondayError(`monday api request failed: ${e.message || String(e)}`);
  }
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    throw mondayError(
      `monday api ${res.status}${res.statusText ? ` ${res.statusText}` : ''}: ${text.slice(0, 300)}`,
      'PROVIDER_ERROR',
      { status: res.status },
    );
  }
  let json;
  try { json = text ? JSON.parse(text) : {}; } catch {
    throw mondayError('monday api returned invalid JSON');
  }
  if (Array.isArray(json.errors) && json.errors.length) {
    const first = json.errors[0]?.message || JSON.stringify(json.errors[0]);
    throw mondayError(`monday graphql: ${first}`, 'PROVIDER_ERROR', { graphqlErrors: json.errors });
  }
  return json.data || {};
}

function itemIdOf(bugId) {
  const s = String(bugId ?? '');
  return s.startsWith('monday-') ? s.slice('monday-'.length) : s;
}

function fullId(bugId) {
  const s = String(bugId ?? '');
  return s.startsWith('monday-') ? s : `monday-${s}`;
}

function parseJsonObject(text) {
  if (!text || typeof text !== 'string') return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? v : null;
  } catch { return null; }
}

function contentToText(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(contentToText).filter(Boolean).join('');
  if (typeof content === 'object') {
    if (typeof content.text === 'string') return content.text;
    if (content.content !== undefined) return contentToText(content.content);
    return Object.values(content).map(contentToText).filter(Boolean).join(' ');
  }
  return String(content);
}

function descriptionText(item) {
  const blocks = item?.description?.blocks;
  if (!Array.isArray(blocks)) return '';
  return blocks
    .slice()
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((b) => contentToText(b?.content))
    .filter(Boolean)
    .join('\n\n');
}

function columnText(item, columnId) {
  if (!columnId) return '';
  const cv = (item?.column_values || []).find((c) => String(c?.id) === String(columnId));
  if (!cv) return '';
  if (typeof cv.text === 'string' && cv.text) return cv.text;
  const parsed = parseJsonObject(cv.value);
  if (parsed) {
    if (typeof parsed.text === 'string') return parsed.text;
    if (typeof parsed.label === 'string') return parsed.label;
  }
  return typeof cv.value === 'string' && cv.value && !parsed ? cv.value : '';
}

function statusColumnValue(item, cfg) {
  return (item?.column_values || []).find((c) => String(c?.id) === String(cfg.statusColumnId)) || null;
}

function normalizeReadStatus(label, isDone, cfg) {
  const l = String(label || '').trim().toLowerCase();
  if (!l) return isDone ? 'resolved' : 'open';
  for (const [gromStatus, mapped] of Object.entries(cfg.statusLabels || {})) {
    const m = String(mapped || '').trim().toLowerCase();
    if (m && m === l) return gromStatus;
  }
  if (/cancel|dismiss|won.?t|wont|archive|reject/.test(l)) return 'dismissed';
  if (/block|stuck|hold|waiting/.test(l)) return 'blocked';
  if (/review|approv/.test(l)) return 'in_review';
  if (/progress|working|doing|started/.test(l)) return 'in_progress';
  if (/done|complete|resolv|closed|finish|fixed/.test(l)) return 'resolved';
  return isDone ? 'resolved' : 'open';
}

function readStatus(item, cfg) {
  const cv = statusColumnValue(item, cfg);
  const label = cv ? (cv.text || columnText(item, cfg.statusColumnId)) : '';
  return normalizeReadStatus(label, cv?.is_done === true, cfg);
}

function mondayLabelFor(cfg, status) {
  const st = coerceStatus(status);
  return String(cfg.statusLabels?.[st] ?? '');
}

function mapItemToBug(item, repoFullName, cfg, priorityLabels) {
  const status = readStatus(item, cfg);
  const statusLabel = columnText(item, cfg.statusColumnId);
  const priorityLabel = cfg.priorityColumnId ? columnText(item, cfg.priorityColumnId) : '';
  const columnLabels = (item?.column_values || []).map((c) => c?.text).filter((t) => typeof t === 'string' && t);
  const candidates = [statusLabel, priorityLabel, ...columnLabels].filter(Boolean);
  const priority = BugProvider.derivePriorityFromLabels(candidates, priorityLabels);
  const isSecurity = BugProvider.isSecurityFromLabels(candidates);
  const labels = [];
  for (const l of [statusLabel, priorityLabel]) {
    if (l && !labels.some((x) => x.toLowerCase() === l.toLowerCase())) labels.push(l);
  }
  const body = descriptionText(item);
  const createdAtRaw = item?.created_at || item?.createdAt || null;
  const createdAtMs = createdAtRaw ? new Date(createdAtRaw).getTime() : Date.now();
  return {
    id: fullId(item?.id ?? ''),
    number: item?.id ?? null,
    repo: repoFullName,
    status,
    title: item?.name || '',
    body,
    priority,
    isSecurityVulnerability: isSecurity,
    createdAt: Number.isFinite(createdAtMs) ? createdAtMs : Date.now(),
    created_at: createdAtRaw,
    updatedAt: item?.updated_at || null,
    url: item?.url || '',
    filePath: '',
    summary: body,
    labels,
    linkedIssues: [],
    source: 'monday',
    raw: item,
  };
}

function withOverlay(repoFullName, bug, opts = {}) {
  try {
    const resolutionLabels = [...(bug.labels || [])];
    const sl = statusLabelFor(bug.status);
    if (sl) resolutionLabels.push(sl);
    const { status, overlay, claimedByAgent } = resolveScmStatus(repoFullName, bug.id, {
      status: bug.status,
      labels: resolutionLabels,
      dataHome: opts?.dataHome,
    });
    const out = { ...bug, status, claimedByAgent: claimedByAgent === true };
    if (overlay) out._overlay = overlay;
    return out;
  } catch { return bug; }
}

function stripHtml(value) {
  return String(value || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function mapUpdateToComment(u) {
  return {
    id: u?.id ?? null,
    author: u?.creator?.name || u?.creator?.id || 'unknown',
    body: u?.text_body != null ? String(u.text_body) : stripHtml(u?.body || ''),
    createdAt: u?.created_at || null,
    url: null,
    _raw: u,
  };
}

export async function mondayBugsList(repoFullName, opts = {}) {
  const { cfg } = requireMonday(repoFullName, opts, { needToken: false });
  const data = await mondayGraphql(LIST_QUERY, { boardId: [cfg.boardId] }, { ...opts, repo: repoFullName });
  const board = Array.isArray(data.boards) ? data.boards[0] : null;
  if (!board) throw mondayError(`monday board ${cfg.boardId} not found`, 'MONDAY_BOARD_NOT_FOUND');
  let page = board.items_page || {};
  const items = [...(Array.isArray(page.items) ? page.items : [])];
  const seenCursors = new Set();
  while (page.cursor && !seenCursors.has(page.cursor)) {
    seenCursors.add(page.cursor);
    const nextData = await mondayGraphql(NEXT_QUERY, { cursor: page.cursor }, { ...opts, repo: repoFullName });
    page = nextData.next_items_page || {};
    if (Array.isArray(page.items)) items.push(...page.items);
  }
  return items.map((item) =>
    withOverlay(repoFullName, mapItemToBug(item, repoFullName, cfg, opts.priorityLabels || null), opts),
  );
}

export async function mondayBugShow(repoFullName, itemId, opts = {}) {
  const { cfg } = requireMonday(repoFullName, opts, { needToken: false });
  const id = itemIdOf(itemId);
  const data = await mondayGraphql(GET_QUERY, { ids: [id] }, { ...opts, repo: repoFullName });
  const item = Array.isArray(data.items) ? data.items[0] : null;
  if (!item) throw mondayError(`monday item ${id} not found in board ${cfg.boardId}`, 'NOT_FOUND');
  return withOverlay(repoFullName, mapItemToBug(item, repoFullName, cfg, opts.priorityLabels || null), opts);
}

async function setMondayColumn(repoFullName, itemId, columnId, value, opts = {}, { createLabels = false } = {}) {
  const { cfg } = requireMonday(repoFullName, opts, { needToken: false });
  const id = itemIdOf(itemId);
  if (opts.dryRun) {
    return {
      dryRun: true,
      cmd: `monday item ${id}: set ${columnId} to ${JSON.stringify(value)}`,
      itemId: id,
      columnId,
      value,
    };
  }
  await mondayGraphql(
    SET_COLUMN_MUTATION,
    { boardId: cfg.boardId, itemId: id, columnId, value: String(value ?? ''), createLabels },
    { ...opts, repo: repoFullName },
  );
  return { ok: true, itemId: id, columnId, value };
}

export async function mondaySetStatus(repoFullName, itemId, status, opts = {}) {
  const { cfg } = requireMonday(repoFullName, opts, { needToken: false });
  const st = normalizeStatus(status);
  const label = mondayLabelFor(cfg, st);
  const out = await setMondayColumn(repoFullName, itemId, cfg.statusColumnId, label, opts, {
    createLabels: Boolean(label),
  });
  if (opts.dryRun) return { ...out, status: st, label };
  return { ...out, status: st, label, set: true };
}

export async function mondayBugClose(repoFullName, itemId, opts = {}) {
  const st = coerceStatus(opts.state || opts.closeState || 'resolved');
  const out = await mondaySetStatus(repoFullName, itemId, st, opts);
  if (!opts.dryRun) {
    try { clearOverlay(repoFullName, fullId(itemId), { dataHome: opts.dataHome }); } catch {}
  }
  return { ...out, closed: true };
}

export async function mondayBugReopen(repoFullName, itemId, opts = {}) {
  const out = await mondaySetStatus(repoFullName, itemId, 'open', opts);
  if (!opts.dryRun) {
    try { clearOverlay(repoFullName, fullId(itemId), { dataHome: opts.dataHome }); } catch {}
  }
  return { ...out, reopened: true };
}

export async function mondayIssueComment(repoFullName, itemId, body, opts = {}) {
  const id = itemIdOf(itemId);
  requireMonday(repoFullName, opts, { needToken: false });
  if (opts.dryRun) return { dryRun: true, cmd: `monday update item ${id}: ${String(body).slice(0, 80)}` };
  const data = await mondayGraphql(COMMENT_MUTATION, { itemId: id, body: String(body ?? '') }, { ...opts, repo: repoFullName });
  return { commented: true, id: data?.create_update?.id ?? null };
}

export async function mondayIssueComments(repoFullName, itemId, opts = {}) {
  const id = itemIdOf(itemId);
  requireMonday(repoFullName, opts, { needToken: false });
  if (opts.dryRun) return [];
  const data = await mondayGraphql(COMMENTS_QUERY, { ids: [id] }, { ...opts, repo: repoFullName });
  const item = Array.isArray(data.items) ? data.items[0] : null;
  const updates = Array.isArray(item?.updates) ? item.updates : [];
  return updates
    .map(mapUpdateToComment)
    .sort((a, b) => {
      const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return ta - tb;
    });
}

export function parseBugIdFromBody(body) {
  if (!body) return null;
  const m = String(body).match(/monday-\d+/i) || String(body).match(/bug_[0-9a-f-]{8,}/i);
  return m ? m[0] : null;
}

export async function mondaySetDescription(repoFullName, itemId, markdown, opts = {}) {
  const id = itemIdOf(itemId);
  requireMonday(repoFullName, opts, { needToken: false });
  if (opts.dryRun) return { dryRun: true, cmd: `monday item ${id}: set description` };
  requireMonday(repoFullName, opts);
  const data = await mondayGraphql(
    SET_DESCRIPTION_MUTATION,
    { itemId: id, markdown: String(markdown ?? '') },
    { ...opts, repo: repoFullName },
  );
  const result = data?.set_item_description_content;
  if (result && result.success === false) {
    throw mondayError(`monday description update failed: ${result.error || 'unknown error'}`);
  }
  return { ok: true };
}

export class MondayBugs extends BugProvider {
  get name() { return 'monday'; }

  async listRepos() { return null; }

  async listBugs(a, b) {
    const { repo, opts } = this._forRepoList(a, b);
    return mondayBugsList(repo, opts);
  }

  async getBug(a, b, c) {
    const { repo, bugId, opts } = this._forRepoBug(a, b, c);
    return mondayBugShow(repo, bugId, opts);
  }

  async closeBug(a, b, c) {
    const { repo, bugId, opts } = this._forRepoBug(a, b, c);
    const st = coerceStatus(opts.state || opts.closeState || 'resolved');
    const out = await mondayBugClose(repo, bugId, { ...opts, state: st });
    if (!opts.dryRun) {
      try {
        if (st === 'dismissed') writeOverlay(repo, fullId(bugId), st, { dataHome: opts.dataHome });
        else clearOverlay(repo, fullId(bugId), { dataHome: opts.dataHome });
      } catch {}
    }
    return out;
  }

  async reopenBug(a, b, c) {
    const { repo, bugId, opts } = this._forRepoBug(a, b, c);
    try { clearOverlay(repo, fullId(bugId), { dataHome: opts.dataHome }); } catch {}
    return mondayBugReopen(repo, bugId, opts);
  }

  async commentBug(a, b, c, d) {
    const { repo, bugId, body, opts } = this._forRepoComment(a, b, c, d);
    return mondayIssueComment(repo, bugId, body, opts);
  }

  async listComments(a, b, c) {
    const { repo, bugId, opts } = this._forRepoBug(a, b, c);
    return mondayIssueComments(repo, bugId, opts);
  }

  parseBugId(body) { return parseBugIdFromBody(body); }

  parseLinkedIssueIds() { return []; }

  async createBug(repo, data, opts = {}) {
    if (typeof repo === 'object') { opts = data || {}; data = repo; repo = this.repo; }
    const r = repo || this.repo;
    data = data || {};
    const title = String(data.title || '').trim();
    if (!title) throw Object.assign(new Error('title required'), { code: 'BAD_ARGS' });
    if (title.length > 255) throw Object.assign(new Error('title must be at most 255 chars'), { code: 'BAD_ARGS' });
    let body = data.body || '';
    if (data.prompt) body += `\n\n---\nAgent prompt:\n${data.prompt}`;
    if (data.contextBundle) body += `\n\nContext: ${typeof data.contextBundle === 'string' ? data.contextBundle : JSON.stringify(data.contextBundle)}`;
    const { cfg } = requireMonday(r, opts, { needToken: false });
    const st = data.status !== undefined ? normalizeStatus(data.status) : 'open';
    const label = mondayLabelFor(cfg, st);
    const columnValues = {};
    if (label) columnValues[cfg.statusColumnId] = label;
    if (opts.dryRun) {
      return { dryRun: true, cmd: `monday create item on board ${cfg.boardId}: ${title}` };
    }
    requireMonday(r, opts);
    const variables = {
      boardId: cfg.boardId,
      itemName: title,
      columnValues: Object.keys(columnValues).length ? JSON.stringify(columnValues) : null,
      groupId: cfg.groupId || null,
      createLabels: Boolean(label),
    };
    const createdData = await mondayGraphql(CREATE_ITEM_MUTATION, variables, { ...opts, repo: r });
    const createdRaw = createdData?.create_item || {};
    const id = fullId(createdRaw.id ?? '');
    if (body) await mondaySetDescription(r, id, body, opts);
    const created = {
      id,
      number: createdRaw.id ?? null,
      repo: r,
      title,
      body,
      url: createdRaw.url || '',
      source: 'monday',
      status: st,
      priority: 'none',
      isSecurityVulnerability: false,
      createdAt: createdRaw.created_at ? new Date(createdRaw.created_at).getTime() : Date.now(),
      created_at: createdRaw.created_at || null,
      labels: label ? [label] : [],
      raw: createdRaw,
    };
    try { clearOverlay(r, id, { dataHome: opts.dataHome }); } catch {}
    return created;
  }

  async updateBug(repo, bugId, patch, opts = {}) {
    if (typeof repo !== 'string' || !repo.includes('/')) {
      opts = patch || {};
      patch = bugId;
      bugId = repo;
      repo = this.repo;
    }
    const r = repo || this.repo;
    const id = fullId(bugId);
    const itemId = itemIdOf(id);
    patch = patch || {};
    const rest = Object.keys(patch).filter(
      (k) => !['status', 'title', 'body', 'claimedByAgent'].includes(k) && patch[k] !== undefined,
    );
    if (rest.length) {
      throw Object.assign(new Error(`monday updateBug does not support: ${rest.join(', ')}`), {
        code: 'NOT_IMPLEMENTED',
      });
    }
    const { cfg } = requireMonday(r, opts, { needToken: false });
    let cur = null;
    if (!opts.dryRun) {
      try { cur = await this.getBug(r, id, opts); } catch {}
    }
    const st = patch.status !== undefined ? normalizeStatus(patch.status) : coerceStatus(cur?.status || 'open');
    const label = mondayLabelFor(cfg, st);
    let wantAgent = patch.claimedByAgent === true;
    if (patch.claimedByAgent === undefined) {
      wantAgent = patch.status !== undefined ? false : cur?.claimedByAgent === true;
    }
    if (opts.dryRun) {
      return {
        dryRun: true,
        cmd: `monday item ${itemId}: update ${Object.keys(patch).filter((k) => patch[k] !== undefined).join(', ') || 'nothing'}`,
        status: st,
        label,
        claimedByAgent: wantAgent,
        agent: patch.claimedByAgent === true ? 'add' : (patch.claimedByAgent === false || patch.status !== undefined ? 'remove' : 'keep'),
        fields: Object.keys(patch).filter((k) => patch[k] !== undefined),
      };
    }
    requireMonday(r, opts);
    try {
      if (patch.title !== undefined) {
        await setMondayColumn(r, itemId, 'name', String(patch.title), opts);
      }
      if (patch.body !== undefined) {
        await mondaySetDescription(r, itemId, String(patch.body), opts);
      }
      if (patch.status !== undefined) {
        await setMondayColumn(r, itemId, cfg.statusColumnId, label, opts, { createLabels: Boolean(label) });
      }
      if (wantAgent) writeOverlay(r, id, st, { dataHome: opts.dataHome, claimedByAgent: true });
      else if (patch.status !== undefined || patch.claimedByAgent === false) clearOverlay(r, id, { dataHome: opts.dataHome });
      return await this.getBug(r, id, opts);
    } catch (e) {
      if (patch.status !== undefined) {
        try { writeOverlay(r, id, st, { dataHome: opts.dataHome, claimedByAgent: wantAgent }); } catch {}
        return {
          ...(cur || { id, repo: r, source: 'monday' }),
          status: st,
          claimedByAgent: wantAgent,
          _overlayFallback: true,
          warning: String(e.message || e).slice(0, 300),
        };
      }
      throw e;
    }
  }
}

export const mondayProvider = new MondayBugs();
