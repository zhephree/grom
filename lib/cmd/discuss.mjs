import {
  createThread,
  listThreads,
  getThread,
  addMessage,
  resolveThread,
  normalizeRecord,
  recordRef,
} from '../discussions/store.mjs';

function parseRecordArg(arg) {
  const parts = String(arg || '').trim().split(':');
  if (parts.length < 3) return null;
  const kind = parts.shift();
  const repo = parts.shift();
  const id = parts.join(':');
  const norm = normalizeRecord({ kind, repo, id });
  return norm.ok ? norm.record : null;
}

function threadLine(t) {
  const msgs = (t.messages || []).length;
  return `${t.id}  ${t.state}  ${t.title}  [${recordRef(t.record)}] · ${msgs} message${msgs === 1 ? '' : 's'}`;
}

export async function cmdDiscuss(sub = 'list', rest = [], flags = {}) {
  if (sub === 'list') {
    const limit = flags.limit ? parseInt(flags.limit, 10) || 100 : 100;
    const threads = listThreads({ limit });
    if (flags.json) { console.log(JSON.stringify(threads, null, 2)); return; }
    if (!threads.length) { console.log('No discussion threads.'); return; }
    console.log(`Discussion threads — ${threads.length}`);
    for (const t of threads) console.log(threadLine(t));
    return;
  }
  if (sub === 'open') {
    const record = parseRecordArg(rest[0]);
    if (!record) throw new Error('Usage: grom discuss open <kind:owner/repo:id> --title "..." [--body "what needs deciding"] [--json]');
    if (!flags.title) throw new Error('--title is required to open a discussion thread');
    const r = createThread({ record, title: flags.title, ask: flags.body || null, by: flags.by || null });
    if (!r.ok) throw new Error(r.error || 'could not open thread');
    if (flags.json) { console.log(JSON.stringify(r, null, 2)); return; }
    console.log(r.created ? `Thread opened: ${r.thread.id} — ${r.thread.title}` : `Thread already open: ${r.thread.id} — ${r.thread.title}`);
    return;
  }
  if (sub === 'show') {
    const id = rest[0];
    if (!id) throw new Error('Usage: grom discuss show <thread-id> [--json]');
    const t = getThread(id);
    if (!t) throw new Error(`no discussion thread ${id}`);
    if (flags.json) { console.log(JSON.stringify(t, null, 2)); return; }
    console.log(`${t.title} — ${t.state}`);
    console.log(`record: ${recordRef(t.record)} · ${t.id}`);
    if (t.ask) console.log(`ask: ${t.ask}`);
    console.log(`opened by ${t.createdBy} at ${t.createdAt}`);
    for (const m of t.messages || []) console.log(`  [${m.createdAt}] ${m.author}${m.agent ? ' (agent)' : ''}: ${m.body}`);
    if (t.state === 'resolved') console.log(`resolved by ${t.resolvedBy} at ${t.resolvedAt}${t.resolution ? `: ${t.resolution}` : ''}`);
    return;
  }
  if (sub === 'comment' || sub === 'reply') {
    const id = rest[0];
    if (!id) throw new Error('Usage: grom discuss comment <thread-id> -m "message" [--json]');
    const r = addMessage(id, { body: flags.body, by: flags.by || (flags.agent ? flags.agent : null), agent: !!flags.agent });
    if (!r.ok) throw new Error(r.error || 'comment failed');
    if (flags.json) { console.log(JSON.stringify(r, null, 2)); return; }
    console.log(`Comment added to ${id}`);
    return;
  }
  if (sub === 'resolve' || sub === 'close') {
    const id = rest[0];
    if (!id) throw new Error('Usage: grom discuss resolve <thread-id> [-m "resolution"] [--by <name>] [--json]');
    const resolution = flags.resolution || flags.body || null;
    const r = resolveThread(id, { resolution, by: flags.by || null });
    if (!r.ok) throw new Error(r.error || 'resolve failed');
    if (flags.json) { console.log(JSON.stringify(r, null, 2)); return; }
    console.log(r.changed ? `Thread resolved: ${id}` : `Thread already resolved: ${id}`);
    return;
  }
  throw new Error(`unknown discuss subcommand "${sub}" (list|open|show|comment|resolve)`);
}
