// stacked.js — PR stack relationships derived from a repo's open PR list.
// A child PR is stacked when its base branch is another open PR's head.
function isOpenPr(p) {
	return String(p?.state || 'OPEN').toUpperCase() === 'OPEN';
}
export function prStackInfo(pr, repoPrs) {
	if (!pr || !isOpenPr(pr)) return { parent: null, children: [] };
	const me = String(pr.number);
	const siblings = (Array.isArray(repoPrs) ? repoPrs : []).filter(
		(p) => p && String(p.number) !== me && isOpenPr(p),
	);
	const base = String(pr.baseRefName || '');
	const head = String(pr.headRefName || pr.branch || '');
	const parent =
		(base &&
			siblings.find(
				(p) => String(p.headRefName || p.branch || '') === base,
			)) ||
		null;
	const children = head
		? siblings.filter((p) => String(p.baseRefName || '') === head)
		: [];
	return { parent, children };
}
export function stackShortText(info) {
	const parent = info?.parent;
	const kids = info?.children || [];
	const parts = [];
	if (parent) parts.push(`child of #${parent.number ?? '?'}`);
	if (kids.length === 1) parts.push(`parent of #${kids[0].number ?? '?'}`);
	else if (kids.length > 1) parts.push(`parent of ${kids.length} PRs`);
	return parts.join(' · ');
}
export function stackFullText(info) {
	const parent = info?.parent;
	const kids = info?.children || [];
	const parts = [];
	if (parent)
		parts.push(
			`child of #${parent.number ?? '?'}${parent.title ? ` — ${parent.title}` : ''}`,
		);
	if (kids.length)
		parts.push(
			`parent of ${kids
				.map(
					(k) =>
						`#${k.number ?? '?'}${k.title ? ` — ${k.title}` : ''}`,
				)
				.join(', ')}`,
		);
	return parts.join(' · ');
}
