import { compile as e, define_grammar as t } from "@twinkleplop/core/compile";
import { ALNUM as n, DIGIT as r, HEX as i, LETTER as a, create_language as o, enter as s, fallback as c, goto as l, leave as u, match as d, on as f, range as p, rewrite_types as m, seq as h, tag as g, to_html as _, type as v, within as y } from "@twinkleplop/core";
import * as b from "@twinkleplop/core/tokens";
//#region src/grammar.ts
var x = y("/*", "*/", b.comment), S = d("\"", b.string, s("string_double")), C = d("'", b.string, s("string_single")), w = d("#", b.selector_id, s("id_selector")), T = d(".", b.selector_class, s("class_selector")), E = d("::", b.selector_pseudo, s("pseudo_class")), D = d(":", b.selector_pseudo, s("pseudo")), O = d("&", b.selector, s("nested_selector")), k = d("#", b.number, s("hex_color")), A = d("--", b.css_variable, s("css_custom_property")), j = d([
	"~=",
	"|=",
	"^=",
	"$=",
	"*=",
	"="
], b.operator), M = d([
	">",
	"+",
	"~"
], b.operator), N = t({
	name: "css",
	states: {
		main: { rules: [
			x,
			S,
			C,
			d("@", b.keyword, s("at_rule")),
			d("{", b.punctuation, s("declaration")),
			d("}", b.punctuation),
			d([
				";",
				")",
				"]",
				","
			], b.punctuation),
			d("(", b.punctuation, s("parentheses")),
			d("[", b.punctuation, s("brackets")),
			w,
			T,
			E,
			D,
			j,
			M,
			d("*", b.selector),
			f("-", s("negative_number_or_identifier")),
			d(r, b.number, s("number")),
			d(a, b.selector, s("identifier"))
		] },
		declaration: { rules: [
			x,
			d("}", b.punctuation, u()),
			d("{", b.punctuation, s("declaration")),
			d(";", b.punctuation),
			d("@", b.keyword, s("at_rule")),
			O,
			T,
			w,
			E,
			d("--", b.css_variable, s("css_custom_property_declaration")),
			d(":", b.punctuation, s("value")),
			f("-", s("probe_identifier")),
			f(a, s("probe_identifier"))
		] },
		value: { rules: [
			x,
			S,
			C,
			d(";", b.punctuation, u()),
			d("}", b.punctuation, u()),
			d("!", b.keyword, s("important")),
			k,
			d("(", b.punctuation, s("function_args")),
			A,
			d("-", b.operator, s("after_minus")),
			d(r, b.number, s("number")),
			d(".", b.number, s("decimal")),
			d(a, b.identifier, s("value_identifier")),
			d([
				",",
				"/",
				"+",
				"*"
			], b.operator)
		] },
		probe_identifier: {
			mode: "probe",
			fallback: "property",
			rules: [f("{", s("selector")), f([";", "}"], s("property"))]
		},
		nested_selector: { rules: [
			D,
			E,
			T,
			w,
			d("[", b.punctuation, s("brackets")),
			d("{", b.punctuation, s("declaration")),
			M,
			c(u())
		] },
		at_rule: { rules: [
			S,
			C,
			d(a, b.keyword),
			d("-", b.keyword),
			d("(", b.punctuation, s("media_params")),
			d("{", b.punctuation, u()),
			d(";", b.punctuation, u())
		] },
		media_params: { rules: [
			x,
			S,
			C,
			d(")", b.punctuation, u()),
			d("(", b.punctuation, s("media_params")),
			d(":", b.punctuation),
			d(",", b.punctuation),
			d(";", b.punctuation),
			d("=", b.operator),
			d([">", "<"], b.operator),
			d(r, b.number, s("number")),
			d(".", b.number, s("decimal")),
			d(a, b.keyword, s("media_keyword")),
			d("-", b.keyword, s("media_keyword"))
		] },
		media_keyword: { rules: [
			f([
				":",
				",",
				";",
				")",
				" ",
				"	",
				"\n",
				"\r"
			], u()),
			d(n, b.keyword),
			d(["-", "_"], b.keyword),
			c(u())
		] },
		property: { rules: [
			d(n, b.property),
			d(["-", "_"], b.property),
			d(":", b.punctuation, s("value")),
			c(u())
		] },
		selector: { rules: [
			d(n, b.selector),
			d(["-", "_"], b.selector),
			d(":", b.selector_pseudo, s("pseudo")),
			d("{", b.punctuation, s("declaration")),
			c(u())
		] },
		id_selector: { rules: [
			d(n, b.selector_id),
			d(["-", "_"], b.selector_id),
			c(u())
		] },
		class_selector: { rules: [
			d(n, b.selector_class),
			d(["-", "_"], b.selector_class),
			c(u())
		] },
		pseudo: { rules: [
			d(a, b.selector_pseudo),
			d("-", b.selector_pseudo),
			d("(", b.punctuation, s("parentheses")),
			c(u())
		] },
		pseudo_class: { rules: [
			d(a, b.selector_pseudo),
			d("-", b.selector_pseudo),
			c(u())
		] },
		parentheses: { rules: [
			d(")", b.punctuation, u()),
			d("(", b.punctuation, s("parentheses")),
			d(p([[0, 127]]), b.identifier)
		] },
		brackets: { rules: [
			d("]", b.punctuation, u()),
			S,
			C,
			j,
			d(n, b.attribute),
			d(["-", "_"], b.attribute)
		] },
		number: { rules: [
			d(r, b.number),
			d(".", b.number, s("decimal")),
			d(a, b.unit, s("unit")),
			d("%", b.unit, u()),
			c(u())
		] },
		decimal: { rules: [
			d(r, b.number),
			d(a, b.unit, s("unit")),
			d("%", b.unit, u()),
			c(u())
		] },
		after_minus: { rules: [
			d(r, b.number, s("number")),
			d(".", b.number, s("decimal")),
			d("-", b.css_variable, s("css_custom_property")),
			d(a, b.identifier, s("value_identifier")),
			c(u())
		] },
		unit: { rules: [d(a, b.unit), c(u())] },
		hex_color: { rules: [d(i, b.number), c(u())] },
		css_custom_property: { rules: [
			d(n, b.css_variable),
			d(["-", "_"], b.css_variable),
			c(u())
		] },
		css_custom_property_declaration: { rules: [
			d(n, b.css_variable),
			d(["-", "_"], b.css_variable),
			d(":", b.punctuation, s("value")),
			c(u())
		] },
		value_identifier: { rules: [
			d(n, b.identifier),
			d(["-", "_"], b.identifier),
			d("(", b.punctuation, s("function_args")),
			c(u())
		] },
		function_args: { rules: [
			x,
			S,
			C,
			d(")", b.punctuation, u()),
			d("(", b.punctuation, s("function_args")),
			d("#", b.number, s("hex_color")),
			d("--", b.css_variable, s("css_custom_property")),
			d(r, b.number, s("number")),
			d(".", b.identifier, s("url_filename")),
			d(a, b.identifier, s("identifier_in_function")),
			d([
				",",
				"/",
				"+",
				"*",
				"-"
			], b.operator)
		] },
		url_filename: { rules: [
			d(n, b.identifier),
			d([
				".",
				"-",
				"_",
				"/",
				":"
			], b.identifier),
			c(u())
		] },
		identifier_in_function: { rules: [
			d(n, b.identifier),
			d(["-", "_"], b.identifier),
			c(u())
		] },
		important: { rules: [d("important", b.keyword, u())] },
		identifier: { rules: [
			d(n, b.selector),
			d(["-", "_"], b.selector),
			c(u())
		] },
		negative_number_or_identifier: { rules: [
			d(r, b.number, s("number")),
			d(a, b.selector, s("identifier")),
			d("-", b.selector),
			c(u())
		] },
		string_double: { rules: [
			d("\\", b.string_escape, s("esc_start")),
			d("\"", b.string, u()),
			c({ token: b.string })
		] },
		string_single: { rules: [
			d("\\", b.string_escape, s("esc_start")),
			d("'", b.string, u()),
			c({ token: b.string })
		] },
		esc_start: { rules: [d(i, b.string_escape, l("esc_hex_d2")), c({
			token: b.string_escape,
			exit: !0
		})] },
		esc_hex_d2: { rules: [
			d(i, b.string_escape, l("esc_hex_d3")),
			d([
				" ",
				"	",
				"\n",
				"\r",
				"\f"
			], b.string_escape, u()),
			c(u())
		] },
		esc_hex_d3: { rules: [
			d(i, b.string_escape, l("esc_hex_d4")),
			d([
				" ",
				"	",
				"\n",
				"\r",
				"\f"
			], b.string_escape, u()),
			c(u())
		] },
		esc_hex_d4: { rules: [
			d(i, b.string_escape, l("esc_hex_d5")),
			d([
				" ",
				"	",
				"\n",
				"\r",
				"\f"
			], b.string_escape, u()),
			c(u())
		] },
		esc_hex_d5: { rules: [
			d(i, b.string_escape, l("esc_hex_d6")),
			d([
				" ",
				"	",
				"\n",
				"\r",
				"\f"
			], b.string_escape, u()),
			c(u())
		] },
		esc_hex_d6: { rules: [
			d(i, b.string_escape, l("esc_hex_done")),
			d([
				" ",
				"	",
				"\n",
				"\r",
				"\f"
			], b.string_escape, u()),
			c(u())
		] },
		esc_hex_done: { rules: [d([
			" ",
			"	",
			"\n",
			"\r",
			"\f"
		], b.string_escape, u()), c(u())] }
	}
}), P = [g(m([{
	anchor: "identifier",
	when: h(v("punctuation", "(")),
	rewrite: "function"
}], { trivia: ["comment"] }), ["function"])], F = e(N), I = o(F, P);
function L(e) {
	let t = I(e);
	return (e, n) => _(e, t(e), n);
}
//#endregion
export { F as grammar, L as language, N as raw_grammar, P as reclassifiers, I as tokenize };
