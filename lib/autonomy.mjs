import { getAutonomy, normalizeAutonomy } from './config.mjs';

// pure resolution: per-issue job override wins over repo/default config.
export function resolveEffectiveAutonomy(config, repoFullName, jobAutonomy) {
	if (jobAutonomy != null && jobAutonomy !== '') return normalizeAutonomy(jobAutonomy);
	return getAutonomy(repoFullName, config);
}

// reads the autofix job.json for the bug (if any) to find a per-issue override.
export async function getEffectiveAutonomy(bugId, repoFullName, config) {
	let jobAutonomy = null;
	if (bugId) {
		try {
			const { getJobAutonomy } = await import('./autofix.mjs');
			jobAutonomy = getJobAutonomy(bugId);
		} catch {}
	}
	return resolveEffectiveAutonomy(config, repoFullName, jobAutonomy);
}
