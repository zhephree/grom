import { DIGIT as e, LETTER as t, always as n, compound_compose as r, create_language as i, embed_grammars as a, embed_labelled as o, enter as s, fallback as c, goto as l, leave as u, match as d, on as f, tag as p, to_html as m, within as h } from "@twinkleplop/core";
import { compile as g, define_grammar as _ } from "@twinkleplop/core/compile";
import * as v from "@twinkleplop/core/tokens";
//#region src/grammar.ts
var y = d(/* @__PURE__ */ "\\! \\\" \\# \\$ \\% \\& \\' \\( \\) \\* \\+ \\, \\- \\. \\/ \\: \\; \\< \\= \\> \\? \\@ \\[ \\\\ \\] \\^ \\_ \\` \\{ \\| \\} \\~".split(" "), v.escape), b = d("\\\n", v.hard_break, l("block_start")), x = f("\\\n", u()), S = [
	d("![", v.link_text_open, s("link_text")),
	d("[", v.link_text_open, s("link_text")),
	d("<", v.autolink_open, s("autolink_body")),
	d("&", v.entity, s("entity_body")),
	d("`", v.code_open, s("code_body"))
], C = [
	d("**", v.bold_open, s("bold_star_body")),
	d("__", v.bold_open, s("bold_under_body")),
	d("~~", v.strike_open, s("strike_body")),
	d("*", v.italic_open, s("italic_star_body")),
	d("_", v.italic_open, s("italic_under_body"))
], w = [b, y], T = [x, y], E = _({
	name: "markdown",
	states: {
		main: { rules: [d("---\n", v.front_matter_marker, l("front_matter_body")), c(l("block_start"))] },
		front_matter_body: { rules: [
			d(["\n---\n", "\n...\n"], v.front_matter_marker, l("block_start")),
			d(["\n---", "\n..."], v.front_matter_marker, l("block_start")),
			c({ token: v.raw_front_matter })
		] },
		block_start: { rules: [
			f(["\n", "\r"]),
			d(["    ", "	"], v.code_block, s("indented_code")),
			d([
				"``````",
				"`````",
				"````",
				"```"
			], v.code_fence, l("fence_info_btick")),
			d([
				"~~~~~~",
				"~~~~~",
				"~~~~",
				"~~~"
			], v.code_fence, l("fence_info_tilde")),
			d([
				"######",
				"#####",
				"####",
				"###",
				"##",
				"#"
			], v.heading_marker, l("heading_space")),
			d([
				"---",
				"***",
				"___"
			], v.hr, l("thematic_break_tail")),
			d(">", v.blockquote_marker),
			d([
				"- ",
				"* ",
				"+ "
			], v.list_marker, l("list_body_probe")),
			f([" ", "	"]),
			c(l("inline_content"))
		] },
		heading_space: { rules: [
			f("\n", l("block_start")),
			f([" ", "	"], l("heading_body")),
			c(l("inline_content"))
		] },
		heading_body: { rules: [
			f("\n", l("block_start")),
			...w,
			...S,
			...C,
			c({ token: v.heading })
		] },
		inline_content: { rules: [
			f("\n", l("block_start")),
			...w,
			...S,
			...C,
			c({})
		] },
		bold_star_body: { rules: [
			d("**", v.bold_close, u()),
			f("\n", u()),
			...T,
			...S,
			d("__", v.bold_open, s("bold_under_body")),
			d("~~", v.strike_open, s("strike_body")),
			d("*", v.italic_open, s("italic_star_body")),
			d("_", v.italic_open, s("italic_under_body")),
			c({ token: v.bold })
		] },
		bold_under_body: { rules: [
			d("__", v.bold_close, u()),
			f("\n", u()),
			...T,
			...S,
			d("**", v.bold_open, s("bold_star_body")),
			d("~~", v.strike_open, s("strike_body")),
			d("*", v.italic_open, s("italic_star_body")),
			d("_", v.italic_open, s("italic_under_body")),
			c({ token: v.bold })
		] },
		italic_star_body: { rules: [
			d("*", v.italic_close, u()),
			f("\n", u()),
			...T,
			...S,
			d("**", v.bold_open, s("bold_star_body")),
			d("__", v.bold_open, s("bold_under_body")),
			d("~~", v.strike_open, s("strike_body")),
			d("_", v.italic_open, s("italic_under_body")),
			c({ token: v.italic })
		] },
		italic_under_body: { rules: [
			d("_", v.italic_close, u()),
			f("\n", u()),
			...T,
			...S,
			d("**", v.bold_open, s("bold_star_body")),
			d("__", v.bold_open, s("bold_under_body")),
			d("~~", v.strike_open, s("strike_body")),
			d("*", v.italic_open, s("italic_star_body")),
			c({ token: v.italic })
		] },
		strike_body: { rules: [
			d("~~", v.strike_close, u()),
			f("\n", u()),
			...T,
			...S,
			d("**", v.bold_open, s("bold_star_body")),
			d("__", v.bold_open, s("bold_under_body")),
			d("*", v.italic_open, s("italic_star_body")),
			d("_", v.italic_open, s("italic_under_body")),
			c({ token: v.strike })
		] },
		code_body: { rules: [
			d("`", v.code_close, u()),
			f("\n", u()),
			c({ token: v.code })
		] },
		link_text: { rules: [
			d("]", v.link_text_close, l("link_after_close")),
			f("\n", u()),
			...T,
			d("<", v.autolink_open, s("autolink_body")),
			d("&", v.entity, s("entity_body")),
			d("`", v.code_open, s("code_body")),
			...C,
			c({ token: v.link_text })
		] },
		link_after_close: { rules: [
			d("(", v.url_link, l("link_destination")),
			d("[", v.url_link, l("link_reference_label")),
			c(u())
		] },
		link_destination: { rules: [
			d(")", v.url_link, u()),
			f("\n", u()),
			h("\"", "\"", v.url_title, {
				escape: "\\",
				multiline: !1
			}),
			h("'", "'", v.url_title, {
				escape: "\\",
				multiline: !1
			}),
			c({ token: v.url })
		] },
		link_reference_label: { rules: [
			d("]", v.url_link, u()),
			f("\n", u()),
			c({ token: v.property })
		] },
		autolink_body: { rules: [
			d(">", v.autolink_close, u()),
			f("\n", u()),
			c({ token: v.autolink })
		] },
		entity_body: { rules: [
			d(";", v.entity, u()),
			d([
				t,
				e,
				"#",
				"x"
			], v.entity),
			c(u())
		] },
		list_body_probe: { rules: [d([
			"[ ] ",
			"[x] ",
			"[X] "
		], v.task_marker, l("inline_content")), c(l("inline_content"))] },
		indented_code: { rules: [d("\n", v.code_block, u()), c({ token: v.code_block })] },
		thematic_break_tail: { rules: [
			d("\n", v.hr, l("block_start")),
			d([
				"-",
				"*",
				"_",
				" ",
				"	"
			], v.hr),
			c(l("inline_content"))
		] },
		fence_info_btick: { rules: [f("\n", l("fence_body_btick")), c({ token: v.code_language })] },
		fence_body_btick: { rules: [d("\n", v.raw_code_block, l("fence_maybe_close_btick")), c({ token: v.raw_code_block })] },
		fence_maybe_close_btick: { rules: [d([
			"``````",
			"`````",
			"````",
			"```"
		], v.code_fence, l("fence_close_tail")), c(l("fence_body_btick"))] },
		fence_info_tilde: { rules: [f("\n", l("fence_body_tilde")), c({ token: v.code_language })] },
		fence_body_tilde: { rules: [d("\n", v.raw_code_block, l("fence_maybe_close_tilde")), c({ token: v.raw_code_block })] },
		fence_maybe_close_tilde: { rules: [d([
			"~~~~~~",
			"~~~~~",
			"~~~~",
			"~~~"
		], v.code_fence, l("fence_close_tail")), c(l("fence_body_tilde"))] },
		fence_close_tail: { rules: [d("\n", v.code_fence, l("block_start")), c({ token: v.code_fence })] }
	}
}), D = [
	{
		open_type: "bold_open",
		close_type: "bold_close",
		style_name: "bold"
	},
	{
		open_type: "italic_open",
		close_type: "italic_close",
		style_name: "italic"
	},
	{
		open_type: "strike_open",
		close_type: "strike_close",
		style_name: "strike"
	},
	{
		open_type: "code_open",
		close_type: "code_close",
		style_name: "code"
	},
	{
		open_type: "link_text_open",
		close_type: "link_text_close",
		style_name: "link_text"
	},
	{
		open_type: "autolink_open",
		close_type: "autolink_close",
		style_name: "autolink"
	}
], O = [{
	...p(r({
		auto_pop_on_newline: !0,
		join_separator: " ",
		dedup_against_base: !0,
		styles: D
	}), D.map((e) => e.style_name)),
	clears: Object.fromEntries(D.map((e) => [e.style_name, [
		e.open_type,
		e.style_name,
		e.close_type
	]]))
}], k = g(E), A = i(k, O);
function j(e) {
	let t = e?.languages, r = e?.front_matter;
	if (t === void 0 && r === void 0) return A(e);
	let s = [...O];
	if (r !== void 0 && s.push(n(a({ raw_front_matter: r }), "embed")), t !== void 0) {
		let e = o({
			label: "code_language",
			body: "raw_code_block",
			languages: t
		});
		s.push(n(e, "embed"));
	}
	return i(k, s)(e);
}
function M(e) {
	let t = j(e);
	return (e, n) => m(e, t(e), n);
}
//#endregion
export { k as grammar, M as language, E as raw_grammar, O as reclassifiers, j as tokenize };
