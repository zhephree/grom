// highlight.js — post-render syntax highlighting for markdown code blocks
// (GROM-107). mdToHtml emits <pre><code class="language-x"> but leaves the
// code plaintext; this runs the vendored twinkleplop grammars over those
// blocks in place. One module per concern (utils.js stays sync/pure):
// dynamic import per language, cached; unknown fences stay plaintext.
// Call after the HTML is in place (or on the frag about to be mounted —
// the nodes are identical either way); never rejects, never breaks render.
const SPEC_BY_FENCE = {
	js: 'javascript',
	jsx: 'javascript',
	mjs: 'javascript',
	cjs: 'javascript',
	ts: 'typescript',
	tsx: 'typescript',
	mts: 'typescript',
	cts: 'typescript',
	py: 'python',
	pyw: 'python',
	python: 'python',
	json: 'json',
	jsonc: 'json',
	json5: 'json',
	html: 'html',
	htm: 'html',
	xml: 'html',
	css: 'css',
	scss: 'css',
	less: 'css',
	md: 'markdown',
	mkd: 'markdown',
	markdown: 'markdown',
};
// everything else (sh, bash, yaml, go, rust, sql, diff, plaintext, …)
// has no vendored grammar — those blocks stay unhighlighted by design.

// @twinkleplop/php does not exist on npm, so php-family fences are routed
// by content: pure PHP (the ```php fence norm) highlights well under the
// javascript grammar (C-like keywords, $vars, strings, comments, numbers),
// while mixed HTML+PHP templates stay on the html grammar — it leaves the
// <?php ?> spans plain but tags highlight, and `<` comparisons don't
// mis-tokenize the way they do under the javascript grammar (grom-122).
const PHP_FENCES = new Set(['php', 'phtml', 'inc']);
export function specForPhp(text) {
	const stripped = String(text || '').replace(/<\?(php|=)?[\s\S]*?\?>/g, ' ');
	return /<[a-zA-Z][^<>\n]*>/.test(stripped) ? 'html' : 'javascript';
}

function specForFence(fence, text) {
	if (PHP_FENCES.has(fence)) return specForPhp(text);
	return SPEC_BY_FENCE[fence] || null;
}

const modCache = new Map();
const warnedSpecs = new Set();

// pasted megabyte logs in a fence would churn the tokenizer; file-view
// takes whole sources, but a chatty comment is not a source file.
const MAX_BLOCK_CHARS = 100_000;

async function languageFn(spec) {
	let m = modCache.get(spec);
	if (!m) {
		m = await import(/* @vite-ignore */ `@twinkleplop/${spec}`);
		modCache.set(spec, m);
	}
	if (!m || typeof m.language !== 'function')
		throw new Error(`no language in @twinkleplop/${spec}`);
	return m.language();
}

export async function highlightCodeBlocks(root) {
	try {
		const blocks = [
			...(root?.querySelectorAll?.('pre code[class*="language-"]') ?? []),
		];
		if (!blocks.length) return;
		const bySpec = new Map();
		for (const code of blocks) {
			// element children means already tokenized — never double-run.
			if (code.children.length) continue;
			const fence = (
				code.className.match(/language-([\w-]+)/)?.[1] || ''
			).toLowerCase();
			// empty fence (bare ```) is plaintext, not an error.
			const spec = fence
				? specForFence(fence, code.textContent || '')
				: null;
			if (!spec) continue;
			if (!bySpec.has(spec)) bySpec.set(spec, []);
			bySpec.get(spec).push(code);
		}
		if (!bySpec.size) return;
		for (const [spec, codes] of bySpec) {
			let hl;
			try {
				hl = await languageFn(spec);
			} catch (e) {
				// surface once (file-view precedent): a 404 here cost us
				// highlighting silently before, and the per-block fallback
				// below would hide a broken grammar the same way.
				if (!warnedSpecs.has(spec)) {
					warnedSpecs.add(spec);
					try {
						console.warn(`[highlight] grammar failed: ${spec}`, e);
					} catch {}
				}
				continue;
			}
			for (const code of codes) {
				const text = code.textContent || '';
				if (!text || text.length > MAX_BLOCK_CHARS) continue;
				try {
					const html = hl(text, { structure: 'inline' });
					if (typeof html !== 'string' || !html) continue;
					code.innerHTML = html;
					// markdown pres are always dark, so pin the vendored dark
					// palette via its own .dark hook instead of the light one
					// the file view inherits from the app theme.
					code.closest('pre')?.classList.add('twinkleplop', 'dark');
				} catch {
					// leave this block plaintext, try the rest.
				}
			}
		}
	} catch {
		// highlighting must never break the render.
	}
}
