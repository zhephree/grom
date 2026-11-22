// Bare repo-name resolution for MCP tools. Agents habitually pass just the
// repo name ("grom") or a key ("MBED") instead of owner/name — reject that
// only when the answer would be a guess. Candidates come from config.repos
// plus the cached overview; the cwd checkout is a last-resort tiebreak so a
// call made from inside a checkout still resolves even with an empty config.

import { isRepoString } from './bugs/provider.mjs';
import { buildKeyTable } from './repo-keys.mjs';
import { loadOverview } from './state.mjs';
import { inferRepoFromCwd } from './discover.mjs';

function knownRepos(config, opts) {
	const set = new Set();
	for (const k of Object.keys(config?.repos || {})) set.add(k);
	if (opts.overview !== false) {
		try {
			for (const r of loadOverview()?.repos || []) if (r?.repo) set.add(r.repo);
		} catch {}
	}
	return [...set];
}

function badRepo(input, known) {
	const shown = known.slice(0, 5).join(', ');
	const e = new Error(
		`repo must be "owner/name" — "${String(input).slice(0, 60)}" matches no known repo` +
			(shown ? ` (known: ${shown}${known.length > 5 ? ', …' : ''})` : ''),
	);
	e.code = 'BAD_ARGS';
	return e;
}

function ambiguousRepo(input, matches) {
	const e = new Error(`repo "${input}" matches ${matches.length} repos: ${matches.join(', ')} — pass owner/name`);
	e.code = 'AMBIGUOUS';
	e.repos = matches;
	return e;
}

// opts: overview:false skips the overview cache, cwd:false skips the cwd
// checkout probe, cwdRepo supplies the checkout fullName directly (tests).
export async function resolveRepoArg(input, config = {}, opts = {}) {
	const raw = String(input ?? '').trim();
	if (isRepoString(raw)) return raw;
	if (!raw) throw badRepo('""', []);
	const known = knownRepos(config, opts);
	const lower = raw.toLowerCase();
	// key match (explicit `repos[].key` or an unambiguous derived chip) and
	// repo-name suffix match union — if they disagree the answer is a guess
	const keyHit = buildKeyTable(known, config).byKey.get(raw.toUpperCase()) || null;
	const suffixHits = known.filter((r) => r.split('/').pop().toLowerCase() === lower);
	let matches = [...new Set([...(keyHit ? [keyHit] : []), ...suffixHits])];
	if (matches.length !== 1 && opts.cwd !== false) {
		let cwdRepo = typeof opts.cwdRepo === 'string' ? opts.cwdRepo : null;
		if (!cwdRepo) {
			try {
				cwdRepo = await inferRepoFromCwd(config);
			} catch {}
		}
		if (cwdRepo) {
			if (!matches.length && cwdRepo.split('/').pop().toLowerCase() === lower) matches = [cwdRepo];
			else if (matches.length > 1 && matches.includes(cwdRepo)) matches = [cwdRepo];
		}
	}
	if (matches.length === 1) return matches[0];
	if (matches.length > 1) throw ambiguousRepo(raw, matches);
	throw badRepo(raw, known);
}
