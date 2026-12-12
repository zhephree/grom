// GROM-GR-108: tag suggestions are local + deterministic — same corpus and
// draft must always yield the same ordered list (this suite is the contract).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	tokenize,
	suggestTags,
	findMostSimilar,
	inferPriority,
} from '../dashboard/js/nlp.js';

const NOW = Date.UTC(2026, 11, 10);
const day = 86400000;
const item = (id, labels, title, body, age) => ({
	id,
	labels,
	title,
	body,
	createdAt: NOW - age * day,
});
const corpus = [
	item('grom-1', ['ui', 'bug'], 'Button padding is off in the settings modal', 'The button inside the settings modal has extra padding.', 1),
	item('grom-2', ['ui'], 'Tooltip overlaps the sidebar', 'The tooltip layout overlaps the navigation.', 2),
	item('grom-3', ['bug'], 'Queue crashes on null labels', 'Crash: cannot read properties of null.', 3),
	item('grom-4', ['bug', 'scan'], 'Scan throws when a finding file is missing', 'Error thrown while reading the finding.', 4),
	item('grom-5', ['docs'], 'README typo in install section', 'Documentation typo in the readme.', 5),
];

test('suggestions follow the draft wording, deterministically', () => {
	// tokenizer contract: identifier/path split, plural fold, stopwords dropped
	assert.deepEqual(tokenize('createIssueLabels'), ['create', 'issue', 'label']);
	assert.deepEqual(tokenize('Queue crashes on null'), ['queue', 'crash', 'null']);
	assert.deepEqual(tokenize('the a of it x'), []);
	for (const [draft, want] of [
		['button style overlap in the modal', 'ui'],
		['queue crashes when labels are null', 'bug'],
	]) {
		const first = suggestTags(draft, corpus, { now: NOW });
		assert.equal(first[0].tag, want);
		assert.equal(first[0].source, 'match');
		assert.ok(first[0].why.length, 'explains the match');
		assert.deepEqual(suggestTags(draft, corpus, { now: NOW }), first);
		// insertion order must never leak into the result
		assert.deepEqual(suggestTags(draft, [...corpus].reverse(), { now: NOW }), first);
	}
});

test('ties break on name, list caps, machine labels stay out', () => {
	const tie = [
		item('a', ['zeta'], 'widget', '', 0),
		item('b', ['alpha'], 'widget', '', 0),
		item('c', ['priority:low'], 'widget', '', 0),
	];
	assert.deepEqual(suggestTags('widget', tie, { now: NOW }).map((s) => s.tag), ['alpha', 'zeta']);
	const capped = suggestTags('button crash typo null style', corpus, { now: NOW, limit: 2 });
	assert.equal(capped.length, 2);
	assert.equal(new Set(capped.map((s) => s.tag)).size, 2);
});
test('cold start and no-match fallbacks', () => {
	assert.equal(suggestTags('the app crashes and is broken', [], { now: NOW })[0].tag, 'bug');
	assert.equal(suggestTags('the app crashes and is broken', [], { now: NOW })[0].source, 'hint');
	assert.equal(suggestTags('button styles look off', [], { now: NOW })[0].tag, 'ui');
	assert.deepEqual(suggestTags('zzz qqq', [], { now: NOW }), []);
	// a draft matching nothing still falls back to the repo's usual tags
	assert.equal(suggestTags('zzz qqq', corpus, { now: NOW, limit: 3 }).length, 3);
});

test('findMostSimilar flags a near duplicate only', () => {
	const hit = findMostSimilar(corpus, 'Button padding wrong in settings modal', { threshold: 0.5 });
	assert.equal(hit?.item?.id, 'grom-1');
	assert.equal(findMostSimilar(corpus, 'zzz qqq unrelated', { threshold: 0.5 }), null);
});

// GROM-GR-115: `priority: auto` resolves through deterministic keyword tiers.
test('inferPriority resolves auto from wording, P2 fallback', () => {
	for (const [text, want] of [
		['App crashes on launch, losing user data', 'P1'],
		['Login is broken, throws an error on submit', 'P2'],
		['Typo in the readme install section', 'P3'],
		['Queue order looks odd on Tuesdays', 'P2'],
		['Nothing is saving to files, changes are lost', 'P1'],
		['The app crashed on launch', 'P1'],
		['Request timed out after 30s', 'P2'],
		['Server is down for all users', 'P1'],
		['Avatar shows a blank box for new users', 'P2'],
		['Session tokens in plaintext logs can hijack accounts', 'P1'],
		['Show app version in the config output', 'P3'],
		['', 'P2'],
	]) assert.equal(inferPriority(text).priority, want);
	assert.equal(inferPriority('').confidence, 'low');
	assert.equal(inferPriority('Crash on startup, data loss in prod').confidence, 'high');
});
