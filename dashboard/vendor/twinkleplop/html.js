import { compile as e, define_grammar as t } from "@twinkleplop/core/compile";
import { always as n, create_language as r, embed_grammars as i, enter as a, fallback as o, goto as s, keyword as c, leave as l, match as u, on as d, range as f, to_html as p, within as m } from "@twinkleplop/core";
import * as h from "@twinkleplop/core/tokens";
import { tokenize as g } from "@twinkleplop/javascript";
import { tokenize as _ } from "@twinkleplop/css";
//#region src/grammar.ts
var v = f([
	["a", "z"],
	["A", "Z"],
	["0", "9"],
	["-", "-"],
	["_", "_"],
	[":", ":"]
]), y = (e) => {
	let t = [];
	for (let n = 0; n < 1 << e.length; n++) {
		let r = "";
		for (let t = 0; t < e.length; t++) r += n & 1 << t ? e[t].toUpperCase() : e[t];
		t.push(r);
	}
	return t;
}, b = y("script"), x = y("style"), S = b.map((e) => e + ">"), C = x.map((e) => e + ">"), w = f([["a", "z"], ["A", "Z"]]), T = [
	d([
		" ",
		"	",
		"\n",
		"\r"
	]),
	u("=", h.operator),
	m("\"", "\"", h.string),
	m("'", "'", h.string),
	u(v, h.attr_name)
], E = t({
	name: "html",
	states: {
		content: { rules: [
			m("<!--", "-->", h.comment),
			u(["<!DOCTYPE", "<!doctype"], h.doctype, a("doctype")),
			u("</", h.punctuation, a("close_tag")),
			d("<", a("lt_probe")),
			o({})
		] },
		lt_probe: {
			mode: "probe",
			fallback: "lt_text",
			rules: [
				d(w, a("lt_tag")),
				d("<", a("lt_text_before_lt")),
				o(a("lt_text"))
			]
		},
		lt_tag: { rules: [u("<", h.punctuation, s("tag_start"))] },
		lt_text: { rules: [d("<"), o(l())] },
		lt_text_before_lt: { rules: [u("<", h.punctuation, l())] },
		tag_start: { rules: [
			c(b, s("script_attrs"), h.tag_name),
			c(x, s("style_attrs"), h.tag_name),
			u(v, h.tag_name, s("tag_open"))
		] },
		tag_open: { rules: [
			u("/>", h.punctuation, l()),
			u(">", h.punctuation, l()),
			d([
				" ",
				"	",
				"\n",
				"\r"
			], s("tag_attrs")),
			u(v, h.tag_name)
		] },
		tag_attrs: { rules: [
			u("/>", h.punctuation, l()),
			u(">", h.punctuation, l()),
			...T
		] },
		close_tag: { rules: [
			u(">", h.punctuation, l()),
			d([
				" ",
				"	",
				"\n",
				"\r"
			]),
			u(v, h.tag_name)
		] },
		doctype: { rules: [u(">", h.punctuation, l()), o({ token: h.doctype })] },
		script_attrs: { rules: [
			u("/>", h.punctuation, l()),
			u(">", h.punctuation, s("script_content")),
			...T
		] },
		script_content: { rules: [d("</", a("script_close_probe")), o({ token: h.raw_script })] },
		script_close_probe: {
			mode: "probe",
			fallback: "script_close_fail",
			rules: [d(S, s("script_close_emit"))]
		},
		script_close_fail: { rules: [u("<", h.raw_script, l())] },
		script_close_emit: { rules: [u("</", h.punctuation, s("script_close_name"))] },
		script_close_name: { rules: [u(b, h.tag_name, s("script_close_gt"))] },
		script_close_gt: { rules: [u(">", h.punctuation, l())] },
		style_attrs: { rules: [
			u("/>", h.punctuation, l()),
			u(">", h.punctuation, s("style_content")),
			...T
		] },
		style_content: { rules: [d("</", a("style_close_probe")), o({ token: h.raw_style })] },
		style_close_probe: {
			mode: "probe",
			fallback: "style_close_fail",
			rules: [d(C, s("style_close_emit"))]
		},
		style_close_fail: { rules: [u("<", h.raw_style, l())] },
		style_close_emit: { rules: [u("</", h.punctuation, s("style_close_name"))] },
		style_close_name: { rules: [u(x, h.tag_name, s("style_close_gt"))] },
		style_close_gt: { rules: [u(">", h.punctuation, l())] }
	}
}), D, O, k = [n(i({
	raw_script: (e) => (D ??= g())(e),
	raw_style: (e) => (O ??= _())(e)
}), "embed")], A = e(E), j = r(A, k);
function M(e) {
	let t = j(e);
	return (e, n) => p(e, t(e), n);
}
//#endregion
export { A as grammar, M as language, E as raw_grammar, k as reclassifiers, j as tokenize };
