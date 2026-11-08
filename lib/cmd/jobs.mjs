export async function cmdJobs(flags) {
  const { listJobs } = await import('../jobs.mjs');
  const jobs = listJobs();
  if (flags.json) {
    console.log(JSON.stringify(jobs, null, 2));
    return;
  }
  if (!jobs.length) { console.log('No jobs.'); return; }
  console.log(`Jobs — ${jobs.length}`);
  console.log(`TYPE     TARGET                    STATUS    AGE            PID MONITOR`);
  for (const j of jobs) {
    const target = j.type === 'watch' ? `${j.repo}#${j.pr}` : (j.bugId || (j.repo ? `${j.repo}${j.pr ? `#${j.pr}` : ''}` : (j.id || '?')));
    const age = j.startedAt ? `${Math.round((Date.now() - new Date(j.startedAt).getTime())/1000)}s ago` : '?';
    const status = j.status + (j.reason ? `:${j.reason}` : '');
    let monitorStr = '-';
    if (j.monitor) {
      monitorStr = j.monitor.status;
      if (j.monitor.prFound) monitorStr += `:${j.monitor.prFound}`;
      else if (j.monitor.handedOff) monitorStr += ':handoff';
    }
    console.log(`${(j.type||'?').padEnd(8)} ${target.padEnd(25)} ${status.padEnd(9)} ${age.padEnd(12)} ${String(j.pid||'-').padEnd(6)} ${monitorStr}`);
  }
}
