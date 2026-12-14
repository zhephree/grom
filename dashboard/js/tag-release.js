// tag-release.js — tagging UI + helpers.
// Standalone form (rail step-2b + repo card): input + suggestion + confirm +
// cancel, compact, no command dump. Deploy modal Tag field: helpers only
// (prefetchTags, nameProblem, submitTag, tagErrorCopy); the modal owns UI.
// check-ref-format is authoritative server-side.
import { esc } from './utils.js';
import { showToast } from './chrome.js';
import { load } from './overview-store.js';
import { skeletonFor } from './skeleton.js';
import { emptyState } from './empty-state.js';
import { S } from './state.js';
import { armCopyFeedback, copyWithFeedback } from './copy-feedback.js';
const tagInfoCache = new Map();

export function prefetchTags(repo, { ttlMs = 60000 } = {}) {
	const hit = tagInfoCache.get(repo);
	if (hit && Date.now() - hit.at < ttlMs) return hit.data;
	const data = fetch('/api/tags?repo=' + encodeURIComponent(repo))
		.then(async (r) => {
			const j = await r.json().catch(() => ({}));
			if (!r.ok) throw new Error(j.error || 'could not load tags');
			return j;
		})
		.catch((e) => {
			tagInfoCache.delete(repo);
			throw e;
		});
	tagInfoCache.set(repo, { at: Date.now(), data });
	while (tagInfoCache.size > 50)
		tagInfoCache.delete(tagInfoCache.keys().next().value);
	return data;
}

export function dropTagCache(repo) {
	if (repo) tagInfoCache.delete(repo);
	else tagInfoCache.clear();
}

// mirror of lib/git/tags.mjs assertTagName — check-ref-format is authoritative.
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
export function nameProblem(v) {
	const name = String(v || '').trim();
	if (!name) return '';
	if (
		!name.match(NAME_RE) ||
		name.includes('..') ||
		/[/.]$/.test(name) ||
		name.endsWith('.lock')
	) {
		return `"${name}" won't work — letters, numbers, . _ / -, no spaces or ..`;
	}
	return '';
}

export function tagErrorCopy(code, name, detail) {
	if (code === 'TAG_EXISTS' && detail?.remote)
		return `"${name}" already exists on origin — pick another name.`;
	if (code === 'TAG_EXISTS')
		return `"${name}" already exists — pick another name, or run: git tag -d ${name}`;
	if (code === 'TAG_AUTH')
		return `Push to origin failed (auth). Nothing was deployed — check credentials and retry.`;
	return detail || 'Tag push failed.';
}

// create + push, idempotent on retry: an existing tag at the same sha is
// reused (the server treats it as a no-op create), anything else surfaces.
// Throws {message, code, remote?, cleanup?}.
export async function submitTag(repo, name, sha) {
	const v = String(name || '').trim();
	const problem = nameProblem(v);
	if (problem) {
		throw Object.assign(new Error(problem), { code: 'BAD_NAME' });
	}
	let r;
	try {
		r = await fetch('/api/tags', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ repo, name: v, sha }),
		});
	} catch (e) {
		throw Object.assign(new Error(e.message || 'tag request failed'), {
			code: 'TAG_PUSH_FAILED',
		});
	}
	const j = await r.json().catch(() => ({}));
	if (!r.ok || !j.ok) {
		throw Object.assign(new Error(j.error || 'tag failed'), {
			code: j.code || 'TAG_PUSH_FAILED',
			remote: !!j.remote,
			cleanup: j.cleanup || `git tag -d ${v}`,
			detail: j,
		});
	}
	dropTagCache(repo);
	return { ok: true, tag: j.tag || v, sha: j.sha || sha, reused: !!j.reused };
}

// --- standalone tag form (rail step-2b + repo card) ---
// One input + suggestion + confirm/cancel. Compact: no command dump,
// no jargon. Prefetches on card/rail render so it opens instantly.

let formDraft = null;
let moArmed = false;

function draftKey() {
	try {
		if (S.view === 'pr' && S.selectedRepo)
			return `pr:${S.selectedRepo}#${S.selectedPR || ''}`;
		if (S.view === 'repo' && S.selectedRepo)
			return `repo:${S.selectedRepo}`;
	} catch {}
	return null;
}

function stashDraft() {
	try {
		const f = document.querySelector('[data-tag-form]');
		const key = draftKey();
		if (!f || !key) {
			if (!f) formDraft = null;
			return;
		}
		const input = f.querySelector('[data-tag-name]');
		formDraft = { view: S.view, key, name: input ? input.value : '' };
	} catch {}
}

async function restoreTagForm() {
	const d = formDraft;
	formDraft = null;
	if (!d) return;
	try {
		if (S.view !== d.view || draftKey() !== d.key) return;
		if (document.querySelector('[data-tag-form]')) return;
		const btn = document.querySelector('[data-tag-open], #railTag');
		if (!btn || btn.disabled) return;
		btn.click();
		for (let i = 0; i < 40; i++) {
			const f = document.querySelector('[data-tag-form]');
			if (f) {
				const input = f.querySelector('[data-tag-name]');
				if (input && d.name) input.value = d.name;
				if (document.activeElement === document.body) input?.focus();
				return;
			}
			await new Promise((r) => setTimeout(r, 50));
		}
	} catch {}
}

function armObserver() {
	if (moArmed) return;
	moArmed = true;
	try {
		const app = document.getElementById('app');
		if (!app || typeof MutationObserver === 'undefined') return;
		new MutationObserver(() => {
			try {
				if (document.querySelector('[data-tag-form]')) return;
				if (!formDraft) return;
				restoreTagForm();
			} catch {}
		}).observe(app, { childList: true, subtree: true });
	} catch {}
}

function formHtml({ targetLine, targetTitle, suggestion }) {
	const pre = suggestion ? esc(suggestion) : '';
	return `<div class="tag-form" data-tag-form><div class="mono tag-form__sub" title="${esc(targetTitle)}">${targetLine}</div><div><label class="config-label" for="tagReleaseName">Tag name</label><input id="tagReleaseName" data-tag-name class="config-input" placeholder="v0.1.0" autocomplete="off" spellcheck="false" value="${pre}" maxlength="200"></div><div class="tag-form__sub">${suggestion ? `Suggesting ${esc(suggestion)}.` : 'No tags yet — starting at v0.1.0.'}</div><div class="modal-row modal-row--spaced"><button class="btn btn--slim primary" data-tag-confirm title="Creates an annotated tag (author, date and message) and pushes it to origin">Tag &amp; push</button><button class="btn btn--slim" data-tag-cancel>Cancel</button></div><div class="mono field-err is-hidden" data-tag-error></div></div>`;
}

function setFormError(root, msg) {
	const err = root.querySelector('[data-tag-error]');
	if (!err) return;
	err.textContent = msg || '';
	err.classList.toggle('is-hidden', !msg);
}

export async function mountTagForm(container, { repo, targetNoun, invoker }) {
	armObserver();
	const cleanup = () => {
		formDraft = null;
		container.querySelector('[data-tag-form]')?.remove();
	};
	cleanup();
	const host = document.createElement('div');
	container.append(host);
	const prevLabel = invoker?.textContent;
	const restoreInvoker = () => {
		if (invoker && invoker.isConnected) {
			invoker.disabled = false;
			if (prevLabel != null) invoker.textContent = prevLabel;
		}
	};
	if (invoker) {
		invoker.disabled = true;
		invoker.textContent = 'Loading…';
	}
	host.innerHTML = skeletonFor('inline');
	let data = null;
	try {
		data = await prefetchTags(repo);
	} catch (e) {
		restoreInvoker();
		host.innerHTML = `<div class="tag-form" data-tag-form><div class="mono field-err">${esc(e.message || 'could not load tags')}</div><div class="modal-row modal-row--spaced"><button class="btn btn--slim" data-tag-cancel>Close</button></div></div>`;
		host.querySelector('[data-tag-cancel]')?.addEventListener(
			'click',
			() => {
				cleanup();
				if (invoker?.isConnected) invoker.focus();
			},
		);
		return;
	}
	restoreInvoker();
	const head = data.head || null;
	if (!head) {
		host.innerHTML = `<div class="tag-form" data-tag-form>${emptyState({ icon: 'git-branch', title: 'No origin head found', sub: 'Is the checkout fetched?', compact: true })}<div class="modal-row modal-row--spaced"><button class="btn btn--slim" data-tag-cancel>Close</button></div></div>`;
		host.querySelector('[data-tag-cancel]')?.addEventListener(
			'click',
			() => {
				cleanup();
				if (invoker?.isConnected) invoker.focus();
			},
		);
		return;
	}
	const suggestion = data.suggestion || null;
	host.innerHTML = formHtml({
		targetLine: `Tagging ${targetNoun} at ${esc(head.sha.slice(0, 7))}`,
		targetTitle: head.subject ? `${head.sha} — ${head.subject}` : head.sha,
		suggestion,
	});
	const root = host.querySelector('[data-tag-form]');
	const input = root.querySelector('[data-tag-name]');
	const confirmBtn = root.querySelector('[data-tag-confirm]');
	const close = (focusInvoker = true) => {
		cleanup();
		if (focusInvoker) {
			if (invoker?.isConnected) invoker.focus();
			else document.querySelector('[data-tag-open]')?.focus?.();
		}
	};
	const submit = async () => {
		const liveRoot = () =>
			document.querySelector('[data-tag-form]') || root;
		const liveInput = () =>
			liveRoot().querySelector('[data-tag-name]') || input;
		const liveConfirm = () =>
			liveRoot().querySelector('[data-tag-confirm]') || confirmBtn;
		const v = liveInput().value.trim();
		const problem = nameProblem(v);
		if (problem) {
			setFormError(liveRoot(), problem);
			liveInput().focus();
			return;
		}
		liveConfirm().disabled = true;
		liveConfirm().textContent = 'Tagging…';
		setFormError(liveRoot(), '');
		try {
			const r = await submitTag(repo, v, head.sha);
			tagInfoCache.delete(repo);
			showToast(
				r.reused
					? `Tag ${r.tag} already in place`
					: `Tagged ${r.tag} · pushed to origin`,
			);
			close();
			try {
				await load();
			} catch {}
		} catch (e) {
			const lr = liveRoot();
			if (!lr.isConnected) {
				showToast(`Tag failed: ${e.message || 'unknown error'}`);
				return;
			}
			setFormError(lr, '');
			const err = lr.querySelector('[data-tag-error]');
			err.textContent = tagErrorCopy(e.code, v, e.message);
			err.classList.remove('is-hidden');
			const row = document.createElement('div');
			row.className = 'modal-row modal-row--spaced';
			const retry = document.createElement('button');
			retry.className = 'btn btn--slim primary';
			retry.textContent = 'Retry push';
			retry.addEventListener('click', () => submit());
			const copy = document.createElement('button');
			copy.className = 'btn btn--slim';
			copy.textContent = 'Copy cleanup';
			const cleanupCmd = e.cleanup || `git tag -d ${v}`;
			armCopyFeedback(copy);
			copy.addEventListener('click', async () => {
				const ok = await copyWithFeedback(copy, cleanupCmd);
				showToast(
					ok ? 'Copied' : 'Copy failed — select the command manually',
				);
			});
			const cmdLine = document.createElement('div');
			cmdLine.className = 'mono';
			cmdLine.textContent = cleanupCmd;
			row.append(retry, copy);
			err.after(row, cmdLine);
			const lc = lr.querySelector('[data-tag-confirm]');
			if (lc) {
				lc.disabled = false;
				lc.innerHTML = 'Tag &amp; push';
			}
			retry.focus();
			return;
		}
	};
	input.addEventListener('input', () => {
		setFormError(root, '');
		stashDraft();
	});
	input.addEventListener('keydown', (e) => {
		if (e.key === 'Tab' && !input.value && suggestion) {
			e.preventDefault();
			input.value = suggestion;
			return;
		}
		if (e.key === 'Enter') {
			e.preventDefault();
			submit();
			return;
		}
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			close();
		}
	});
	root.querySelector('[data-tag-cancel]')?.addEventListener('click', () =>
		close(),
	);
	confirmBtn.addEventListener('click', submit);
	stashDraft();
	input.focus();
	if (suggestion) input.select();
}
