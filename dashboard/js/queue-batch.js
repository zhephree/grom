// Queue bulk task state derived from /api/tasks: progress.current is the item
// running now, the not-yet-settled rest are queued behind it. Pure so both
// the queue renderer and the tasks poll share one definition.
export const QUEUE_BATCH_TYPES = new Set([
	'batch-autofix',
	'bulk-bug-close',
	'bulk-bug-reopen',
]);

const isActive = (t) =>
	!!t &&
	(t.status === 'running' ||
		t.status === 'queued' ||
		t.status === 'starting');

const itemId = (it) => String(it?.bugId ?? it?.id ?? '');

export function queueBatchState(bugId, tasks = []) {
	if (bugId == null) return null;
	const id = String(bugId);
	for (const t of tasks || []) {
		if (!isActive(t) || !QUEUE_BATCH_TYPES.has(t.type)) continue;
		const queuedIds = (t.payload?.items || []).map(itemId);
		if (!queuedIds.includes(id)) continue;
		const settled = new Set((t.items || []).map(itemId));
		if (settled.has(id)) continue;
		const cur = t.progress?.current?.bugId;
		return {
			state: cur != null && String(cur) === id ? 'current' : 'queued',
			type: t.type,
			taskId: t.id || null,
		};
	}
	return null;
}

export function queueBatchSignature(tasks = []) {
	return (tasks || [])
		.filter((t) => QUEUE_BATCH_TYPES.has(t.type) && isActive(t))
		.map((t) => {
			const items = (t.payload?.items || []).map(itemId).join(',');
			const done = (t.items || [])
				.map((i) => `${itemId(i)}:${i?.status || ''}`)
				.join(',');
			return `${t.id}:${t.status}:${t.progress?.done || 0}:${t.progress?.current?.bugId || ''}:${items}:${done}`;
		})
		.join('|');
}

export function queueBatchProgressed(prevTasks = [], nextTasks = []) {
	const prev = new Map(
		(prevTasks || [])
			.filter((t) => QUEUE_BATCH_TYPES.has(t.type) && isActive(t))
			.map((t) => [t.id, t.progress?.done || 0]),
	);
	for (const t of nextTasks || []) {
		if (!QUEUE_BATCH_TYPES.has(t.type) || !prev.has(t.id)) continue;
		if ((t.progress?.done || 0) > prev.get(t.id) || !isActive(t))
			return true;
	}
	return false;
}
