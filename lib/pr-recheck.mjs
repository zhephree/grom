// pr-recheck.mjs — glue between the server routes and the provider seam.
// kept importable (no server) so the availability logic is unit-testable
// without the HTTP harness. dashboard never calls providers directly.
export async function getRecheckAvailable(provider) {
  try {
    return !!(await provider.supportsRecheck());
  } catch {
    return false;
  }
}

export async function runRecheck(provider, repo, num) {
  return provider.recheckPR(repo, num);
}
