// Structured handoff for a task that stopped and is waiting on a person.
// Keeps the ask explicit instead of overloading `reason`: what decision is
// needed, who is expected to respond, and how it was acknowledged or resolved.

export const HANDOFF_STATES = ['open', 'acknowledged', 'resolved'];

function clean(value, max) {
  const v = String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return v.length > max ? v.slice(0, max - 1) + '…' : v;
}

function iso(value, fallback = null) {
  if (!value) return fallback;
  const t = Date.parse(String(value));
  return Number.isNaN(t) ? fallback : new Date(t).toISOString();
}

export function normalizeHandoff(input) {
  if (!input || typeof input !== 'object') return null;
  const decision = clean(input.decision, 240);
  if (!decision) return null;
  return {
    state: HANDOFF_STATES.includes(input.state) ? input.state : 'open',
    decision,
    responder: clean(input.responder, 120) || 'human',
    requestedAt: iso(input.requestedAt, new Date().toISOString()),
    requestedBy: clean(input.requestedBy, 80) || 'grom',
    acknowledgedAt: iso(input.acknowledgedAt),
    acknowledgedBy: input.acknowledgedBy ? clean(input.acknowledgedBy, 80) : null,
    resolvedAt: iso(input.resolvedAt),
    resolvedBy: input.resolvedBy ? clean(input.resolvedBy, 80) : null,
    resolution: input.resolution ? clean(input.resolution, 400) : null,
  };
}

export function createHandoff({ decision, responder = 'human', requestedBy = 'grom', requestedAt = null } = {}) {
  return normalizeHandoff({ decision, responder, requestedBy, requestedAt, state: 'open' });
}

export function isHandoffOpen(handoff) {
  return !!handoff && handoff.state !== 'resolved';
}

export function acknowledgeHandoff(handoff, { by = 'human', at = null } = {}) {
  const h = normalizeHandoff(handoff);
  if (!h) return { handoff: null, changed: false };
  if (h.state !== 'open') return { handoff: h, changed: false };
  return {
    handoff: {
      ...h,
      state: 'acknowledged',
      acknowledgedAt: iso(at, new Date().toISOString()),
      acknowledgedBy: clean(by, 80) || 'human',
    },
    changed: true,
  };
}

export function resolveHandoff(handoff, { by = 'human', at = null, resolution = null } = {}) {
  const h = normalizeHandoff(handoff);
  if (!h) return { handoff: null, changed: false };
  if (h.state === 'resolved') return { handoff: h, changed: false };
  const when = iso(at, new Date().toISOString());
  return {
    handoff: {
      ...h,
      state: 'resolved',
      resolvedAt: when,
      resolvedBy: clean(by, 80) || 'human',
      resolution: resolution ? clean(resolution, 400) : null,
    },
    changed: true,
  };
}
