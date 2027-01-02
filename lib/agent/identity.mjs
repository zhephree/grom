// Agent identity + next-step ownership for task activity and handoffs
// (GROM-GR-146). Normalizes the agent shape stored on task/autofix jobs
// ({name, command, role, model}) and derives the current owner without
// reading logs: a waiting task's owner is its handoff responder; an active
// agent task's owner is the agent running it.
import path from 'node:path';

function cleanLine(value, max) {
  const v = String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return v.length > max ? v.slice(0, max - 1) + '…' : v;
}

function agentNameFor(value) {
  const command = String(value?.command || '').trim();
  const base = command ? path.basename(command.replaceAll('\\', '/')) : '';
  return cleanLine(value?.name, 60) || cleanLine(base, 60) || 'agent';
}

export function normalizeAgent(value) {
  if (!value) return null;
  if (typeof value === 'string') {
    const name = cleanLine(value, 60);
    return name ? { name, command: null, role: null, model: null } : null;
  }
  if (typeof value !== 'object') return null;
  const command = cleanLine(value.command, 200) || null;
  const name = agentNameFor(value);
  const role = cleanLine(value.role, 40) || null;
  const model = cleanLine(value.model, 160) || null;
  return { name, command, role, model };
}

export function agentIdentityFromConfig(cfg, { role = null, model = null } = {}) {
  if (!cfg) return null;
  return normalizeAgent({
    name: cfg.name || null,
    command: cfg.command || null,
    role,
    model,
  });
}

export function agentIdentityFromJob(value, { role = null } = {}) {
  if (!value) return null;
  if (typeof value === 'string') return normalizeAgent({ name: value, role });
  return normalizeAgent({
    name: value.name || null,
    command: value.command || null,
    role: value.role || role,
    model: value.model || null,
  });
}

// "chaperone (opencode)" — the role that acted plus the agent CLI.
export function agentLabel(agent) {
  const a = normalizeAgent(agent);
  if (!a) return '';
  return a.role && a.role !== a.name ? `${a.role} (${a.name})` : a.name;
}

// Attach normalized agent identity + derived owner to a task/job view.
export function decorateTaskActor(task) {
  if (!task || typeof task !== 'object') return task;
  const agent = agentIdentityFromJob(task.agent);
  const waiting = task.status === 'waiting-human' || task.status === 'needs-human';
  const active = task.status === 'running' || task.status === 'starting' || task.status === 'queued';
  let owner = null;
  if (waiting) owner = task.handoff?.responder || 'human';
  else if (active && agent) owner = agent.name;
  const out = { ...task };
  if (agent) out.agent = agent;
  else delete out.agent;
  if (owner) out.owner = owner;
  else delete out.owner;
  return out;
}
