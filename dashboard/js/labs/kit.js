// components-lab-kit.js — small DOM/control builders shared by /components labs.
// Labs are dev-only and build their own sidebar + preview markup on load.
import { esc } from '../utils.js';

export function head(title, sub) {
	return `<div><div class="tester-head"><h1>${esc(title)}</h1></div><div class="tester-sub">${sub}</div></div>`;
}

export function group(title, body) {
	return `<div class="control-group"><div class="control-group__title">${esc(title)}</div>${body}</div>`;
}

export function hint(html) {
	return `<div class="hint">${html}</div>`;
}

export function textField({
	id,
	label,
	value = '',
	placeholder = '',
	type = 'text',
}) {
	return `<label class="field-col"><span class="field-label">${esc(label)}</span><input id="${esc(id)}" class="filter-input" type="${esc(type)}" value="${esc(value)}" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false"/></label>`;
}

export function textareaField({ id, label, value = '', rows = 3 }) {
	return `<label class="field-col"><span class="field-label">${esc(label)}</span><textarea id="${esc(id)}" class="config-input" rows="${rows}">${esc(value)}</textarea></label>`;
}

export function selectField({ id, label, options, value }) {
	const opts = (options || [])
		.map(([v, text]) => {
			const sel = String(v) === String(value) ? ' selected' : '';
			return `<option value="${esc(v)}"${sel}>${esc(text)}</option>`;
		})
		.join('');
	return `<label class="field-col"><span class="field-label">${esc(label)}</span><select id="${esc(id)}" class="filter-select">${opts}</select></label>`;
}

export function checkField({ id, label, checked = false }) {
	return `<label class="modal-check"><input type="checkbox" id="${esc(id)}"${checked ? ' checked' : ''}/> ${esc(label)}</label>`;
}

export function rangeField({ id, label, min, max, step, value }) {
	return `<label class="field-col"><span class="field-label lab-field__label"><span>${esc(label)}</span><span class="lab-value" data-range-for="${esc(id)}"></span></span><input type="range" id="${esc(id)}" min="${min}" max="${max}" step="${step}" value="${value}"/></label>`;
}

export function actions(html) {
	return `<div class="lab-actions">${html}</div>`;
}

export function row(html) {
	return `<div class="control-row">${html}</div>`;
}

export function bindRange(id, format, onInput) {
	const input = document.getElementById(id);
	if (!input) return null;
	const out = document.querySelector(`[data-range-for="${id}"]`);
	const paint = () => {
		const v = Number(input.value);
		if (out) out.textContent = format ? format(v) : String(v);
		if (typeof onInput === 'function') onInput(v, input);
	};
	input.addEventListener('input', paint);
	paint();
	return input;
}

export function bindCheck(id, onChange) {
	const input = document.getElementById(id);
	if (!input) return null;
	input.addEventListener('change', () => onChange(input.checked, input));
	return input;
}

export function bindSelect(id, onChange) {
	const input = document.getElementById(id);
	if (!input) return null;
	input.addEventListener('change', () => onChange(input.value, input));
	return input;
}

export function bindInput(id, event, onInput) {
	const input = document.getElementById(id);
	if (!input) return null;
	input.addEventListener(event, () => onInput(input.value, input));
	return input;
}

export function bindClick(id, onClick) {
	const btn = document.getElementById(id);
	if (!btn) return null;
	btn.addEventListener('click', (e) => onClick(e, btn));
	return btn;
}

export function numberValue(id, fallback) {
	const input = document.getElementById(id);
	const n = Number(input?.value);
	return Number.isFinite(n) ? n : fallback;
}

export function textValue(id) {
	return document.getElementById(id)?.value ?? '';
}

export function prefersReducedMotion() {
	try {
		return (
			typeof window.matchMedia === 'function' &&
			window.matchMedia('(prefers-reduced-motion: reduce)').matches
		);
	} catch {
		return false;
	}
}

export function logLine(host, text, tone = '') {
	if (!host) return;
	const empty = host.querySelector('.lab-log__empty');
	if (empty) empty.remove();
	const line = document.createElement('div');
	line.className = `lab-log__line${tone ? ` lab-log__line--${tone}` : ''}`;
	line.textContent = text;
	host.appendChild(line);
	while (host.childElementCount > 6) host.firstElementChild?.remove();
	host.scrollTop = host.scrollHeight;
}

export function emptyLog(host, text) {
	if (!host) return;
	const line = document.createElement('div');
	line.className = 'lab-log__empty';
	line.textContent = text;
	host.replaceChildren(line);
}
