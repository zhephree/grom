import { queueOverview } from './handlers/queue.mjs';
import { listBugs, getBug, listBugComments, createBug, updateBug, commentBug, closeBug, reopenBug } from './handlers/bugs.mjs';
import { listPrs, getPr, listPrComments, commentPr, createPr, reviewPr, closePr, reopenPr } from './handlers/prs.mjs';

const REPO = { type: 'string', description: 'owner/name — a bare repo name or key also resolves when unambiguous (e.g. "grom" → "zhephree/grom")', minLength: 3, maxLength: 200 };
const OPT = (s) => ({ ...s, additionalProperties: false });

export const TOOLS = [
	{
		name: 'queue_overview',
		description: 'Capped per-repo bug/PR counts + top items. Start triage here.',
		inputSchema: OPT({ type: 'object', properties: { limitPerRepo: { type: 'integer', minimum: 1, maximum: 50, description: 'top items per repo' }, includePRs: { type: 'boolean' } }, additionalProperties: false }),
		handler: queueOverview,
	},
	{
		name: 'list_bugs',
		description: 'List bugs for a repo via its configured bug source.',
		inputSchema: OPT({ type: 'object', properties: { repo: REPO, limit: { type: 'integer', minimum: 1, maximum: 50 }, state: { type: 'string', enum: ['open', 'all'] } }, required: ['repo'], additionalProperties: false }),
		handler: listBugs,
	},
	{
		name: 'get_bug',
		description: 'Get one bug by id (gh-N, gl-N, forgejo-N, grom-N, bug_*, scan-*).',
		inputSchema: OPT({ type: 'object', properties: { repo: REPO, id: { type: 'string', minLength: 1, maxLength: 200 } }, required: ['repo', 'id'], additionalProperties: false }),
		handler: getBug,
	},
	{
		name: 'list_bug_comments',
		description: 'List comments on a bug (capped, newest last).',
		inputSchema: OPT({ type: 'object', properties: { repo: REPO, id: { type: 'string', minLength: 1, maxLength: 200 }, limit: { type: 'integer', minimum: 1, maximum: 100 } }, required: ['repo', 'id'], additionalProperties: false }),
		handler: listBugComments,
	},
	{
		name: 'create_bug',
		description: 'Create a bug in the repo tracker.',
		inputSchema: OPT({ type: 'object', properties: { repo: REPO, title: { type: 'string', minLength: 1, maxLength: 240 }, body: { type: 'string', maxLength: 20000 }, status: { type: 'string', enum: ['open', 'in_progress', 'blocked', 'in_review', 'resolved', 'dismissed'] } }, required: ['repo', 'title'], additionalProperties: false }),
		handler: createBug,
	},
	{
		name: 'update_bug',
		description: 'Update title/body/status on a bug. Pass agent:true when an agent claims the work.',
		inputSchema: OPT({ type: 'object', properties: { repo: REPO, id: { type: 'string', minLength: 1, maxLength: 200 }, title: { type: 'string', minLength: 1, maxLength: 240 }, body: { type: 'string', maxLength: 20000 }, status: { type: 'string', enum: ['open', 'in_progress', 'blocked', 'in_review', 'resolved', 'dismissed'] }, agent: { type: 'boolean' } }, required: ['repo', 'id'], additionalProperties: false }),
		handler: updateBug,
	},
	{
		name: 'comment_bug',
		description: 'Post a comment on a bug. Pass agent to mark it as agent-posted (grom issues store it, hosted trackers get a footer).',
		inputSchema: OPT({ type: 'object', properties: { repo: REPO, id: { type: 'string', minLength: 1, maxLength: 200 }, body: { type: 'string', minLength: 1, maxLength: 20000 }, agent: { type: 'string', maxLength: 24, description: 'agent name, e.g. scan|autofix|pr|close' } }, required: ['repo', 'id', 'body'], additionalProperties: false }),
		handler: commentBug,
	},
	{
		name: 'close_bug',
		description: 'Close a bug (resolved|dismissed) with optional comment. Never deletes branches.',
		inputSchema: OPT({ type: 'object', properties: { repo: REPO, id: { type: 'string', minLength: 1, maxLength: 200 }, state: { type: 'string', enum: ['resolved', 'dismissed'] }, comment: { type: 'string', maxLength: 20000 } }, required: ['repo', 'id'], additionalProperties: false }),
		handler: closeBug,
	},
	{
		name: 'reopen_bug',
		description: 'Reopen a closed bug with optional comment.',
		inputSchema: OPT({ type: 'object', properties: { repo: REPO, id: { type: 'string', minLength: 1, maxLength: 200 }, comment: { type: 'string', maxLength: 20000 } }, required: ['repo', 'id'], additionalProperties: false }),
		handler: reopenBug,
	},
	{
		name: 'list_prs',
		description: 'List PRs for a repo via its SCM provider.',
		inputSchema: OPT({ type: 'object', properties: { repo: REPO, limit: { type: 'integer', minimum: 1, maximum: 50 }, state: { type: 'string', enum: ['open', 'all'] } }, required: ['repo'], additionalProperties: false }),
		handler: listPrs,
	},
	{
		name: 'get_pr',
		description: 'Get one PR. Diff is opt-in and capped.',
		inputSchema: OPT({ type: 'object', properties: { repo: REPO, number: { type: 'integer', minimum: 1 }, includeDiff: { type: 'boolean' }, maxDiffLines: { type: 'integer', minimum: 1, maximum: 500 } }, required: ['repo', 'number'], additionalProperties: false }),
		handler: getPr,
	},
	{
		name: 'list_pr_comments',
		description: 'List comments on a PR (capped).',
		inputSchema: OPT({ type: 'object', properties: { repo: REPO, number: { type: 'integer', minimum: 1 }, limit: { type: 'integer', minimum: 1, maximum: 100 } }, required: ['repo', 'number'], additionalProperties: false }),
		handler: listPrComments,
	},
	{
		name: 'comment_pr',
		description: 'Post a comment on a PR. Pass agent to tag it as agent-posted (footer on the host).',
		inputSchema: OPT({ type: 'object', properties: { repo: REPO, number: { type: 'integer', minimum: 1 }, body: { type: 'string', minLength: 1, maxLength: 20000 }, agent: { type: 'string', maxLength: 24, description: 'agent name, e.g. scan|autofix|pr|close' } }, required: ['repo', 'number', 'body'], additionalProperties: false }),
		handler: commentPr,
	},
	{
		name: 'create_pr',
		description: 'Create a PR (draft by default). Validates branches first.',
		inputSchema: OPT({ type: 'object', properties: { repo: REPO, head: { type: 'string', minLength: 1, maxLength: 200 }, base: { type: 'string', minLength: 1, maxLength: 200 }, title: { type: 'string', minLength: 1, maxLength: 240 }, body: { type: 'string', maxLength: 20000 }, draft: { type: 'boolean' } }, required: ['repo', 'head', 'base', 'title'], additionalProperties: false }),
		handler: createPr,
	},
	{
		name: 'review_pr',
		description: 'Post a COMMENT review on a PR (no approve/request-changes in v1).',
		inputSchema: OPT({ type: 'object', properties: { repo: REPO, number: { type: 'integer', minimum: 1 }, body: { type: 'string', minLength: 1, maxLength: 20000 } }, required: ['repo', 'number', 'body'], additionalProperties: false }),
		handler: reviewPr,
	},
	{
		name: 'close_pr',
		description: 'Close a PR with optional comment. Never deletes branches.',
		inputSchema: OPT({ type: 'object', properties: { repo: REPO, number: { type: 'integer', minimum: 1 }, comment: { type: 'string', maxLength: 20000 } }, required: ['repo', 'number'], additionalProperties: false }),
		handler: closePr,
	},
	{
		name: 'reopen_pr',
		description: 'Reopen a closed PR with optional comment.',
		inputSchema: OPT({ type: 'object', properties: { repo: REPO, number: { type: 'integer', minimum: 1 }, comment: { type: 'string', maxLength: 20000 } }, required: ['repo', 'number'], additionalProperties: false }),
		handler: reopenPr,
	},
];

const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));

export function listTools() {
	return TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
}

export function getTool(name) {
	return TOOL_MAP.get(name) || null;
}
