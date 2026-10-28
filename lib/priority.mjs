/**
 * Priority merge order: security-flagged first within tier, then oldest createdAt.
 * P1·SEC > P1 > P2·SEC > P2 > P3·SEC > P3 > none·SEC > none
 */

const PRIORITY_ORDER = { P1: 0, P2: 1, P3: 2, none: 3 };

function priorityRank(bug) {
  const tier = PRIORITY_ORDER[bug.priority] ?? 3;
  const sec = bug.isSecurityVulnerability ? 0 : 1;
  return [tier, sec];
}

export function compareBugs(a, b) {
  const [aTier, aSec] = priorityRank(a);
  const [bTier, bSec] = priorityRank(b);
  if (aTier !== bTier) return aTier - bTier;
  if (aSec !== bSec) return aSec - bSec;
  // oldest first
  return (a.createdAt ?? 0) - (b.createdAt ?? 0);
}

export function sortBugs(bugs) {
  return [...bugs].sort(compareBugs);
}

/**
 * Merge per-repo already-sorted lists into a globally sorted queue.
 * Each repo's list is assumed sorted by priority already (from Detail),
 * but we re-sort globally with security+age tie-breaker.
 */
export function mergeAndSort(allBugs) {
  return sortBugs(allBugs);
}
