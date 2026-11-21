import { compile as e, define_grammar as t } from "@twinkleplop/core/compile";
import { DIGIT as n, HEX as r, create_language as i, enter as a, fallback as o, goto as s, keyword as c, leave as l, match as u, on as d, to_html as f } from "@twinkleplop/core";
import * as p from "@twinkleplop/core/tokens";
var m = t({
	name: "json",
	states: {
		main: { rules: [
			d([
				" ",
				"	",
				"\n",
				"\r"
			]),
			u("\"", p.string, a("string_body")),
			c(["true", "false"], {}, p.boolean),
			c(["null"]),
			u([
				"{",
				"}",
				"[",
				"]",
				",",
				":"
			], p.punctuation),
			u("-", p.number, a("negative_number")),
			u(n, p.number, a("number"))
		] },
		negative_number: { rules: [u(n, p.number, s("number")), o(l())] },
		number: { rules: [
			u(n, p.number),
			u(".", p.number, s("decimal")),
			u(["e", "E"], p.number, s("exponent_sign")),
			o(l())
		] },
		decimal: { rules: [
			u(n, p.number),
			u(["e", "E"], p.number, s("exponent_sign")),
			o(l())
		] },
		exponent_sign: { rules: [
			u(["+", "-"], p.number, s("exponent_digits")),
			u(n, p.number, s("exponent_digits")),
			o(l())
		] },
		exponent_digits: { rules: [u(n, p.number), o(l())] },
		string_body: { rules: [
			u("\\", p.string_escape, a("string_escape_start")),
			u("\"", p.string, l()),
			o({ token: p.string })
		] },
		string_escape_start: { rules: [u("u", p.string_escape, s("esc_u4_d1")), o({
			token: p.string_escape,
			exit: !0
		})] },
		esc_u4_d1: { rules: [u(r, p.string_escape, s("esc_u4_d2")), o(l())] },
		esc_u4_d2: { rules: [u(r, p.string_escape, s("esc_u4_d3")), o(l())] },
		esc_u4_d3: { rules: [u(r, p.string_escape, s("esc_u4_d4")), o(l())] },
		esc_u4_d4: { rules: [u(r, p.string_escape, l()), o(l())] }
	}
}), h = e(m), g = [], _ = i(h, g);
function v(e) {
	let t = _(e);
	return (e, n) => f(e, t(e), n);
}
//#endregion
export { h as grammar, v as language, m as raw_grammar, g as reclassifiers, _ as tokenize };
