import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
	STATUSES,
	normalizeStatus,
	coerceStatus,
	isActiveStatus,
	isTerminalStatus,
	parseStatusFromLabels,
	statusLabelFor,
	otherStatusLabels,
	AGENT_LABEL,
	claimedByAgentFromLabels,
} from '../lib/issues/status.mjs';
import { getIssueStore } from '../lib/issues/store.mjs';
import { readOverlay, writeOverlay, clearOverlay, resolveScmStatus } from '../lib/issues/overlay.mjs';

describe('issue statuses', () => {
	it('normalizes variants, rejects unknown with BAD_STATUS', () => {
		assert.equal(normalizeStatus('open'), 'open');
		assert.equal(normalizeStatus('In Progress'), 'in_progress');
		assert.equal(normalizeStatus('in-progress'), 'in_progress');
		assert.equal(normalizeStatus('review'), 'in_review');
		assert.equal(normalizeStatus('closed'), 'resolved');
		assert.equal(normalizeStatus('BLOCKED'), 'blocked');
		assert.equal(normalizeStatus('dismissed'), 'dismissed');
		assert.throws(() => normalizeStatus('staged'), e => e.code === 'BAD_STATUS');
		assert.throws(() => normalizeStatus(''), e => e.code === 'BAD_STATUS');
		assert.throws(() => normalizeStatus('pending'), e => e.code === 'BAD_STATUS');
		assert.deepEqual(STATUSES, ['open', 'in_progress', 'blocked', 'in_review', 'resolved', 'dismissed']);
	});

	it('coerce never throws; active vs terminal sets', () => {
		assert.equal(coerceStatus('garbage'), 'open');
		assert.equal(coerceStatus(undefined), 'open');
		assert.equal(coerceStatus('In-Review'), 'in_review');
		for (const s of ['open', 'in_progress', 'blocked', 'in_review']) {
			assert.ok(isActiveStatus(s), s);
			assert.ok(!isTerminalStatus(s), s);
		}
		for (const s of ['resolved', 'dismissed']) {
			assert.ok(isTerminalStatus(s), s);
			assert.ok(!isActiveStatus(s), s);
		}
	});

	it('parses status labels case-insensitively, first wins', () => {
		assert.equal(parseStatusFromLabels([]), 'open');
		assert.equal(parseStatusFromLabels(['bug']), 'open');
		assert.equal(parseStatusFromLabels(['status:in_progress']), 'in_progress');
		assert.equal(parseStatusFromLabels(['Status:Blocked']), 'blocked');
		assert.equal(parseStatusFromLabels(['status:in-review']), 'in_review');
		assert.equal(parseStatusFromLabels([{ name: 'status:in_progress' }]), 'in_progress');
		assert.equal(parseStatusFromLabels(['status:blocked', 'status:in_progress']), 'blocked');
	});

	it('label helpers only emit the single status label', () => {
		assert.equal(statusLabelFor('in_progress'), 'status:in_progress');
		assert.equal(statusLabelFor('blocked'), 'status:blocked');
		assert.equal(statusLabelFor('in_review'), 'status:in_review');
		assert.equal(statusLabelFor('open'), null);
		assert.equal(statusLabelFor('resolved'), null);
		assert.deepEqual(otherStatusLabels('blocked').sort(), ['status:in_progress', 'status:in_review']);
		assert.deepEqual(otherStatusLabels('open').sort(), ['status:blocked', 'status:in_progress', 'status:in_review']);
	});

	it('overlay write/read/clear round-trips, rejects bad status', () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-overlay-'));
		assert.equal(readOverlay('acme/app', 'gh-1', { dataHome: tmp }), null);
		writeOverlay('acme/app', 'gh-1', 'in_progress', { dataHome: tmp });
		const ov = readOverlay('acme/app', 'gh-1', { dataHome: tmp });
		assert.equal(ov.status, 'in_progress');
		assert.ok(ov.updatedAt);
		assert.ok(fs.existsSync(path.join(tmp, 'grom/overlays/acme__app/gh-1.json')));
		assert.throws(() => writeOverlay('acme/app', 'gh-1', 'nope', { dataHome: tmp }), e => e.code === 'BAD_STATUS');
		assert.equal(clearOverlay('acme/app', 'gh-1', { dataHome: tmp }), true);
		assert.equal(readOverlay('acme/app', 'gh-1', { dataHome: tmp }), null);
		assert.equal(clearOverlay('acme/app', 'gh-1', { dataHome: tmp }), false);
	});

	it('resolveScmStatus: labels win, else overlay; terminal overlay beats closed', () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-resolve-'));
		// no overlay anywhere: closed maps to resolved
		assert.deepEqual(resolveScmStatus('a/b', 'gh-1', { status: 'closed', labels: [] }).status, 'resolved');
		assert.deepEqual(resolveScmStatus('a/b', 'gh-1', { status: 'open', labels: [] }).status, 'open');
		// status label wins even with overlay present
		writeOverlay('a/b', 'gh-2', 'blocked', { dataHome: tmp });
		assert.equal(resolveScmStatus('a/b', 'gh-2', { status: 'open', labels: ['status:in_progress'], dataHome: tmp }).status, 'in_progress');
		// overlay wins when labels are silent
		assert.equal(resolveScmStatus('a/b', 'gh-2', { status: 'open', labels: ['bug'], dataHome: tmp }).status, 'blocked');
		// terminal overlay wins over natively-closed (remembers dismissed)
		writeOverlay('a/b', 'gh-3', 'dismissed', { dataHome: tmp });
		assert.equal(resolveScmStatus('a/b', 'gh-3', { status: 'closed', labels: [], dataHome: tmp }).status, 'dismissed');
		// stale active overlay loses to natively-closed
		writeOverlay('a/b', 'gh-4', 'in_progress', { dataHome: tmp });
		assert.equal(resolveScmStatus('a/b', 'gh-4', { status: 'closed', labels: [], dataHome: tmp }).status, 'resolved');
	});

	it('store: create/update with status, free transitions, closedAt bookkeeping', () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-status-'));
		const store = getIssueStore('acme/app', { dataHome: tmp });
		const a = store.createIssue({ title: 't', status: 'in_progress' });
		assert.equal(a.status, 'in_progress');
		const b = store.createIssue({ title: 'u' });
		assert.equal(b.status, 'open');
		assert.throws(() => store.createIssue({ title: 'v', status: 'nope' }), e => e.code === 'BAD_STATUS');
		// free transition open -> blocked -> in_review -> resolved -> open
		for (const s of ['blocked', 'in_review', 'resolved', 'open']) {
			store.updateIssue(a.id, { status: s });
			assert.equal(store.getIssue(a.id).status, s);
		}
		assert.ok(!('closedAt' in store.getIssue(a.id)) || !store.getIssue(a.id).closedAt);
		store.updateIssue(a.id, { status: 'dismissed' });
		const closed = store.getIssue(a.id);
		assert.equal(closed.status, 'dismissed');
		assert.ok(closed.closedAt);
		assert.throws(() => store.updateIssue(a.id, { status: 'staged' }), e => e.code === 'BAD_STATUS');
		store.closeIssue(b.id, { state: 'resolved' });
		assert.equal(store.getIssue(b.id).status, 'resolved');
		assert.ok(store.getIssue(b.id).closedAt);
	});

	it('agent claim: label parse, overlay round-trip, resolve precedence', () => {
		assert.equal(AGENT_LABEL, 'agent');
		assert.equal(claimedByAgentFromLabels(['agent']), true);
		assert.equal(claimedByAgentFromLabels(['Agent']), true);
		assert.equal(claimedByAgentFromLabels([{ name: 'agent' }]), true);
		assert.equal(claimedByAgentFromLabels(['bug', 'status:in_progress']), false);
		assert.equal(claimedByAgentFromLabels(null), false);
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-agent-'));
		// overlay persists the flag beside the status
		writeOverlay('a/b', 'gh-1', 'in_progress', { dataHome: tmp, claimedByAgent: true });
		assert.equal(readOverlay('a/b', 'gh-1', { dataHome: tmp }).claimedByAgent, true);
		writeOverlay('a/b', 'gh-1', 'in_progress', { dataHome: tmp });
		assert.equal(readOverlay('a/b', 'gh-1', { dataHome: tmp }).claimedByAgent, false);
		// resolve: labels win, else overlay; terminals never carry the claim
		assert.equal(resolveScmStatus('a/b', 'gh-9', { status: 'open', labels: ['agent'] }).claimedByAgent, true);
		writeOverlay('a/b', 'gh-9', 'in_progress', { dataHome: tmp, claimedByAgent: true });
		assert.equal(resolveScmStatus('a/b', 'gh-9', { status: 'open', labels: ['bug'], dataHome: tmp }).claimedByAgent, true);
		assert.equal(resolveScmStatus('a/b', 'gh-9', { status: 'open', labels: ['bug'], dataHome: tmp }).status, 'in_progress');
		writeOverlay('a/b', 'gh-9', 'dismissed', { dataHome: tmp, claimedByAgent: true });
		const term = resolveScmStatus('a/b', 'gh-9', { status: 'closed', labels: [], dataHome: tmp });
		assert.equal(term.status, 'dismissed');
		assert.equal(term.claimedByAgent, false);
	});

	it('store: claimedByAgent set on in_progress, cleared on exit', () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-agent-store-'));
		const store = getIssueStore('acme/app', { dataHome: tmp });
		const a = store.createIssue({ title: 't' });
		assert.equal(a.claimedByAgent ?? false, false);
		store.updateIssue(a.id, { status: 'in_progress', claimedByAgent: true });
		assert.equal(store.getIssue(a.id).claimedByAgent, true);
		store.updateIssue(a.id, { claimedByAgent: false });
		assert.equal(store.getIssue(a.id).claimedByAgent, false);
		store.updateIssue(a.id, { claimedByAgent: true });
		// any status away from in_progress drops the claim
		store.updateIssue(a.id, { status: 'blocked' });
		assert.equal(store.getIssue(a.id).claimedByAgent, false);
		store.updateIssue(a.id, { status: 'in_progress', claimedByAgent: true });
		store.updateIssue(a.id, { status: 'resolved' });
		assert.equal(store.getIssue(a.id).claimedByAgent, false);
		// close/reopen clear it too
		store.updateIssue(a.id, { status: 'in_progress', claimedByAgent: true });
		store.closeIssue(a.id, { state: 'resolved' });
		assert.equal(store.getIssue(a.id).claimedByAgent, false);
		store.reopenIssue(a.id);
		assert.equal(store.getIssue(a.id).status, 'open');
		assert.equal(store.getIssue(a.id).claimedByAgent, false);
	});
});
