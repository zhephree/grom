import { updateFindingStatus, readFindings } from './store.mjs';

export function dismissFinding(repoFullName, findingId, reason = 'wontfix') {
  const findings = readFindings(repoFullName);
  const f = findings.find(x => x.id === findingId);
  if (!f) throw new Error(`finding ${findingId} not found`);
  if (f.status === 'dismissed') return { ok: true, alreadyDismissed: true, findingId };
  return updateFindingStatus(repoFullName, findingId, 'dismissed', { dismissReason: reason, dismissedAt: new Date().toISOString() });
}
