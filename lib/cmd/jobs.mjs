import { agentLabel } from '../agent/identity.mjs';

function jobTarget(j) {
  return j.type === 'watch' ? `${j.repo}#${j.pr}` : (j.bugId || (j.repo ? `${j.repo}${j.pr ? `#${j.pr}` : ''}` : (j.id || '?')));
}

export async function cmdJobs(flags) {
  const { listJobs } = await import('../jobs.mjs');
  const jobs = listJobs();
  if (flags.json) {
    console.log(JSON.stringify(jobs, null, 2));
    return;
  }
  if (!jobs.length) { console.log('No jobs.'); return; }
  console.log(`Jobs — ${jobs.length}`);
  console.log(`TYPE     TARGET                    STATUS    AGE            PID AGENT      OWNER      MONITOR`);
  for (const j of jobs) {
    const target = jobTarget(j);
    const age = j.startedAt ? `${Math.round((Date.now() - new Date(j.startedAt).getTime())/1000)}s ago` : '?';
    const status = j.status + (j.reason ? `:${j.reason}` : '');
    let monitorStr = '-';
    if (j.monitor) {
      monitorStr = j.monitor.status;
      if (j.monitor.prFound) monitorStr += `:${j.monitor.prFound}`;
      else if (j.monitor.handedOff) monitorStr += ':handoff';
    }
    const agentStr = agentLabel(j.agent) || '-';
    const ownerStr = j.owner || '-';
    console.log(`${(j.type||'?').padEnd(8)} ${target.padEnd(25)} ${status.padEnd(9)} ${age.padEnd(12)} ${String(j.pid||'-').padEnd(6)} ${agentStr.padEnd(10)} ${ownerStr.padEnd(10)} ${monitorStr}`);
  }
  const waiting = jobs.filter(j => j.handoff && j.handoff.state !== 'resolved');
  if (waiting.length) {
    console.log(`\nWaiting on a person — ${waiting.length}`);
    for (const j of waiting) {
      console.log(`${j.id}  ${jobTarget(j)}  ${j.handoff.state}  ${j.handoff.requestedBy || '-'} waiting on ${j.handoff.responder}  ${j.handoff.decision}`);
    }
    console.log('  ack with: grom jobs ack <id> [--by <name>]  ·  resolve with: grom jobs resolve <id> [--by <name>] [--resolution "..."]');
  }
}

export async function cmdJobsAck(id, flags = {}) {
  const { acknowledgeTaskHandoff } = await import('../tasks/store.mjs');
  const r = acknowledgeTaskHandoff(id, flags.by ? { by: flags.by } : {});
  if (flags.json) {
    console.log(JSON.stringify(r, null, 2));
    if (!r.ok) throw new Error(r.error || 'acknowledge failed');
    return;
  }
  if (!r.ok) throw new Error(r.error || 'acknowledge failed');
  const t = r.task;
  console.log(`Handoff acknowledged${r.changed ? '' : ' (already acknowledged)'} for ${jobTarget(t)} — waiting on ${t.handoff.responder}: ${t.handoff.decision}`);
}

export async function cmdJobsResolve(id, flags = {}) {
  const { resolveTaskHandoff } = await import('../tasks/store.mjs');
  const opts = {};
  if (flags.by) opts.by = flags.by;
  const resolution = flags.resolution || flags.body || null;
  if (resolution) opts.resolution = resolution;
  const r = resolveTaskHandoff(id, opts);
  if (flags.json) {
    console.log(JSON.stringify(r, null, 2));
    if (!r.ok) throw new Error(r.error || 'resolve failed');
    return;
  }
  if (!r.ok) throw new Error(r.error || 'resolve failed');
  const t = r.task;
  console.log(`Handoff resolved${r.changed ? '' : ' (already resolved)'} for ${jobTarget(t)}${t.handoff.resolution ? `: ${t.handoff.resolution}` : ''}`);
}
