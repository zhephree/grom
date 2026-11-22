import fs from 'node:fs';
import { spawnLogged as spawn } from '../exec.mjs';

export async function cmdLogs(id, flags) {
  if (!id) { console.error('Usage: grom logs <id> [--tail]  (id is repo#pr or bugId)'); process.exit(1); }
  const { getJobLog } = await import('../jobs.mjs');
  const res = getJobLog(id);
  if (!res) {
    const { getJobWithLog } = await import('../autofix.mjs');
    const aj = getJobWithLog(id);
    if (aj) {
      if (flags.json) console.log(JSON.stringify(aj, null, 2));
      else {
        console.log(`Autofix ${id} — ${aj.status} pid=${aj.pid}`);
        console.log(aj.log || '(no log)');
      }
      return;
    }
    console.error(`No job found for ${id}`);
    process.exit(1);
  }
  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  console.log(`Job ${id} — ${res.job.type} ${res.job.status} pid=${res.job.pid}`);
  if (res.job.logPath) console.log(`Log: ${res.job.logPath}`);
  if (res.job.monitor) console.log(`Monitor: ${res.job.monitor.status} pid=${res.job.monitor.pid||'-'}${res.job.monitor.prFound ? ` pr=${res.job.monitor.prFound}` : ''}${res.job.monitor.handedOff ? ' handedOff' : ''}`);
  console.log('---');
  if (flags.tail) {
    const logPath = res.job.logPath;
    if (logPath && fs.existsSync(logPath)) {
      console.log(res.log);
      const tail = spawn('tail', ['-f', logPath], { stdio: 'inherit' });
      tail.on('close', () => process.exit(0));
      process.on('SIGINT', () => { tail.kill(); process.exit(0); });
      return;
    }
  }
  console.log(res.log || '(empty)');
}
