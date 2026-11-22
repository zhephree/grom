// grom shell-log — read the central shell audit log.
import { readShellLog } from '../exec.mjs';

export async function cmdShellLog(
	flags = {},
	positionals = [],
	repoFilter = null,
) {
	const repo = flags.cmdRepo || flags.shellRepo || repoFilter || null;
	const cmd = flags.cmdFilter || null;
	const q = flags.query || null;
	const limitRaw = flags.limit != null ? Number(flags.limit) : 500;
	const limit = Number.isFinite(limitRaw)
		? Math.min(1000, Math.max(1, Math.floor(limitRaw)))
		: 500;
	const { entries, total, truncated } = readShellLog({ limit, repo, cmd, q });
	if (flags.json) {
		console.log(
			JSON.stringify({ entries, total, truncated, limit }, null, 2),
		);
		return;
	}
	if (!entries.length) {
		console.log('No shell audit entries yet');
		return;
	}
	for (const e of entries) {
		const args = Array.isArray(e.args) ? e.args.join(' ') : '';
		const where = e.cwd ? ` cwd=${e.cwd}` : '';
		const repoPart = e.repo ? ` ${e.repo}` : '';
		const taskPart = e.taskId ? ` task=${e.taskId}` : '';
		console.log(
			`${e.ts} ${e.trigger}${repoPart}${taskPart} ${e.cmd} ${args}${where} (${e.durationMs}ms exit=${e.exit == null ? '-' : e.exit}${e.signal ? '/' + e.signal : ''})`,
		);
	}
	if (truncated)
		console.error(
			`…truncated to last ${limit} of ${total} matching entries (use --limit)`,
		);
}
