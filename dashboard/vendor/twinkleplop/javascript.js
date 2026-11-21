import { ALNUM as e, DIGIT as t, HEX as n, LETTER as r, always as i, any_of as a, as_claim_producer as o, balanced_parens as s, capture as c, create_language as l, embed_interleaved as u, enter as d, fallback as f, frame_track as p, goto as m, keyword as h, leave as g, make_token_view as _, match as v, not as y, on as b, optional as x, params as S, precedence_for as ee, promote_by_text_set as te, promote_by_upper_snake_case as ne, promote_function_calls as re, range as C, rewrite_types as w, seq as T, tag as E, to as D, to_html as ie, type as O } from "@twinkleplop/core";
import { compile as ae, define_grammar as oe } from "@twinkleplop/core/compile";
import * as k from "@twinkleplop/core/tokens";
import { tokenize as se } from "@twinkleplop/css";
import { tokenize as ce } from "@twinkleplop/html";
//#region src/grammar.ts
var le = /* @__PURE__ */ "if.else.switch.case.default.while.do.for.break.continue.return.var.let.const.function.class.extends.static.async.await.new.typeof.instanceof.in.of.delete.void.try.catch.finally.throw.import.export.from.as.this.super.null.undefined.debugger.with.yield.get.set".split("."), ue = ["true", "false"], de = [
	"undefined",
	"null",
	"NaN",
	"Infinity"
], A = [
	"return",
	"throw",
	"typeof",
	"new",
	"void",
	"delete",
	"in",
	"of",
	"instanceof",
	"yield",
	"await",
	"case",
	"else"
], fe = le.filter((e) => !A.includes(e)), j = [
	"if",
	"while",
	"for",
	"with"
], pe = [">>>="], me = [
	"===",
	"!==",
	">>>",
	"<<=",
	">>=",
	"**=",
	"&&=",
	"||=",
	"??="
], he = "...", ge = [
	"++",
	"--",
	"<=",
	">=",
	"==",
	"!=",
	"&&",
	"||",
	"<<",
	">>",
	"**",
	"??",
	"?.",
	"=>",
	"+=",
	"-=",
	"*=",
	"/=",
	"%=",
	"&=",
	"|=",
	"^="
], _e = [
	"-",
	"+",
	"<",
	">",
	"=",
	"!",
	"&",
	"|",
	"?",
	"*",
	"~",
	"^",
	"%"
], ve = [
	...pe,
	...me,
	"...",
	...ge,
	..._e
], M = ve.filter((e) => e !== "?."), N = ["++", "--"], P = M.filter((e) => !N.includes(e)), F = [
	"===",
	"!==",
	"--",
	"++",
	"<=",
	">=",
	"==",
	"!=",
	"&&",
	"||",
	"-",
	"+",
	"<",
	">",
	"=",
	"!",
	"&",
	"|",
	"?",
	"*",
	"/",
	"~",
	"^",
	"%"
], I = [
	".",
	" ",
	"	",
	"\n",
	"\r",
	")",
	"[",
	"]",
	"{",
	"}",
	";",
	",",
	":",
	"`"
], ye = v("//", k.comment, d("line_comment")), be = v("/*", k.comment, d("block_comment")), xe = (e) => ({ rules: [v(e, k.comment, g()), v(C([[0, 65535]]), k.comment)] }), Se = v("\"", k.string, d("string_double")), Ce = v("'", k.string, d("string_single")), L = v("`", k.template, d("template_literal")), R = [ye, be], z = [
	Se,
	Ce,
	L
], B = [b([
	" ",
	"	",
	"\n",
	"\r"
])], we = [
	"0",
	"1",
	"2",
	"3",
	"4",
	"5",
	"6",
	"7",
	"8",
	"9"
].map((e) => `.${e}`), Te = [
	v(["0x", "0X"], k.number, m("hex_number")),
	v(["0b", "0B"], k.number, m("binary_number")),
	v(["0o", "0O"], k.number, m("octal_number")),
	v(t, k.number, m(k.number)),
	v(we, k.number, m("decimal_number"))
], V = [
	v(["0x", "0X"], k.number, d("hex_number_arg")),
	v(["0b", "0B"], k.number, d("binary_number_arg")),
	v(["0o", "0O"], k.number, d("octal_number_arg")),
	v(t, k.number, d("number_arg"))
], H = v(we, k.number, d("decimal_number_arg")), U = [
	...R,
	...z,
	...Te,
	...B
], W = [
	...R,
	...z,
	...V
], G = [
	...R,
	...z,
	...V,
	H,
	...B
], K = (e, t) => ({ rules: [
	...R,
	b([
		" ",
		"	",
		"\n",
		"\r"
	]),
	b([
		"_",
		"$",
		r
	], m(t)),
	f(m(e))
] }), Ee = { rules: [
	...R,
	b([
		" ",
		"	",
		"\n",
		"\r"
	]),
	v([
		"_",
		"$",
		e
	], k.identifier),
	f(m("paren_group"))
] }, q = (e) => [v("?.", k.operator, m(e)), v(".", k.punctuation, m(e))], De = (e) => ({ rules: [
	b(Oe, m("call_operand")),
	...W,
	...e,
	v(")", k.punctuation, m("division")),
	v(",", k.punctuation),
	v(["===", "!=="], k.operator),
	v([
		"--",
		"++",
		"<=",
		">=",
		"==",
		"!=",
		"&&",
		"||"
	], k.operator),
	v([
		"-",
		"+",
		"<",
		">",
		"=",
		"!",
		"&",
		"|",
		"?",
		"*",
		"~",
		"^",
		"%"
	], k.operator),
	v("/", k.regex, d("regex_pattern")),
	v([
		"[",
		"]",
		"{",
		"}"
	], k.punctuation),
	...q("member_access"),
	v([";", ":"], k.punctuation),
	b([
		"_",
		"$",
		r
	], m("identifier_probe"))
] }), Oe = [
	"(",
	".",
	t,
	"\"",
	"'",
	"`"
], ke = (e) => ({ rules: [
	...z,
	...V,
	H,
	v("(", k.punctuation, d("paren_group")),
	f(m(e))
] }), Ae = (t) => ({ rules: [
	...W,
	H,
	...t,
	v(")", k.punctuation, g()),
	v(",", k.punctuation),
	...q("member_access_paren"),
	v([
		"[",
		"]",
		"{",
		"}",
		";",
		":"
	], k.punctuation),
	v(["===", "!=="], k.operator),
	v([
		"--",
		"++",
		"<=",
		">=",
		"==",
		"!=",
		"&&",
		"||"
	], k.operator),
	v([
		"-",
		"+",
		"<",
		">",
		"=",
		"!",
		"&",
		"|",
		"?",
		"*",
		"/",
		"~",
		"^",
		"%"
	], k.operator),
	v([
		"_",
		"$",
		e
	], k.identifier),
	v("(", k.punctuation, d("paren_group"))
] }), je = [
	v(")", k.punctuation, g()),
	v(",", k.punctuation),
	v([
		"[",
		"]",
		"{",
		"}",
		";",
		".",
		":"
	], k.punctuation),
	v(["===", "!=="], k.operator),
	v([
		"--",
		"++",
		"<=",
		">=",
		"==",
		"!=",
		"&&",
		"||"
	], k.operator),
	v([
		"-",
		"+",
		"<",
		">",
		"=",
		"!",
		"&",
		"|",
		"?",
		"*",
		"/",
		"~",
		"^",
		"%"
	], k.operator),
	v([
		"_",
		"$",
		e
	], k.identifier)
], J = (e) => v(M, k.operator, D(e)), Y = (e, t) => [v(N, k.operator, D(t)), v(P, k.operator, D(e))], Me = (e, t, n) => n === void 0 ? [h(e, D(t))] : [h(j, m(n)), h(e.filter((e) => !j.includes(e)), D(t))], X = (e, t, n) => [
	h(A, D(e)),
	...Me(fe, t, n),
	h(de, D(t)),
	h(ue, D(t), "boolean")
], Ne = (e) => ({ rules: [
	...R,
	...B,
	h(["await"]),
	v("(", k.punctuation, d("head_regex_allow")),
	v(")", k.punctuation, m(e)),
	f(m("division"))
] }), Pe = [
	".",
	t,
	"\"",
	"'",
	"`"
], Fe = (e, t) => ({ rules: [
	b(Pe, m("head_division")),
	b("(", m("head_paren")),
	...R,
	...B,
	...t,
	...e,
	v("/", k.regex, d("head_regex_pattern")),
	b(")", g()),
	v(["{", "["], k.punctuation),
	v(["}", "]"], k.punctuation, m("head_division")),
	v("?.", k.operator, m("head_member_access")),
	v([
		";",
		",",
		":"
	], k.punctuation),
	b([
		"_",
		"$",
		r
	], m("head_identifier_probe"))
] }), Ie = (e, t = []) => ({ rules: [
	...R,
	...z,
	...V,
	H,
	...B,
	...t,
	...Y("head_regex_allow", null),
	...e,
	b("(", m("head_paren")),
	b(")", g()),
	v(["{", "["], k.punctuation, m("head_regex_allow")),
	v("/", k.operator, m("head_regex_allow")),
	v(["}", "]"], k.punctuation),
	v([
		";",
		",",
		":"
	], k.punctuation, m("head_regex_allow")),
	...q("head_member_access"),
	b([
		"_",
		"$",
		r
	], m("head_identifier_probe"))
] }), Le = { rules: [
	v("(", k.punctuation, d("head_regex_allow")),
	v(")", k.punctuation, m("head_division")),
	f(m("head_division"))
] }, Re = { rules: [
	v([
		"_",
		"$",
		e
	], k.identifier),
	L,
	b("(", m("head_paren")),
	v(["[", "{"], k.punctuation, m("head_regex_allow")),
	b(")", g()),
	v(["]", "}"], k.punctuation, m("head_division")),
	v([
		",",
		";",
		":"
	], k.punctuation, m("head_regex_allow")),
	...q("head_member_access"),
	v(N, k.operator, m("head_division")),
	v([...P, "/"], k.operator, m("head_regex_allow")),
	b([
		" ",
		"	",
		"\n",
		"\r"
	], m("head_division"))
] }, ze = oe({
	name: "javascript",
	states: {
		regex_allow: { rules: [
			...U,
			J(null),
			...X(null, "division", "control_head"),
			v("/", k.regex, d("regex_pattern")),
			v([
				"(",
				"{",
				"["
			], k.punctuation),
			v([
				")",
				"}",
				"]"
			], k.punctuation, m("division")),
			...q("member_access"),
			v([
				";",
				",",
				":"
			], k.punctuation),
			b([
				"_",
				"$",
				r
			], m("identifier_probe"))
		] },
		line_comment: xe("\n"),
		block_comment: xe("*/"),
		member_access: K("division", "identifier_probe"),
		member_access_tmpl: K("tmpl_division", "identifier_probe_tmpl"),
		identifier_probe: {
			mode: "probe",
			fallback: k.identifier,
			rules: [b("(", m("function_name")), b([...I, ...F], m(k.identifier))]
		},
		function_name: { rules: [
			v([
				"_",
				"$",
				e
			], k.function),
			v("(", k.punctuation, m("function_body")),
			b([" ", "	"])
		] },
		function_body: De(X("regex_allow", "division")),
		paren_group: Ae(X(null, null)),
		call_operand: ke("division"),
		call_operand_tmpl: ke("tmpl_division"),
		member_access_paren: Ee,
		control_head: Ne("regex_allow"),
		head_regex_allow: Fe(X(null, "head_division"), [J(null)]),
		head_division: Ie(X("head_regex_allow", null)),
		head_paren: Le,
		head_member_access: K("head_division", "head_identifier_probe"),
		head_identifier_probe: {
			mode: "probe",
			fallback: "head_identifier",
			rules: [b("(", m("head_function_name")), b([...I, ...F], m("head_identifier"))]
		},
		head_function_name: { rules: [
			v([
				"_",
				"$",
				e
			], k.function),
			v("(", k.punctuation, d("head_regex_allow")),
			v(")", k.punctuation, m("head_division")),
			b([" ", "	"])
		] },
		head_identifier: Re,
		head_regex_pattern: { rules: [
			v("/", k.regex, m("regex_flags")),
			v("\\", k.regex, d("regex_escape")),
			v("[", k.regex, d("regex_class")),
			b(["\n", ";"], g()),
			f({ token: k.regex })
		] },
		number_arg: { rules: [
			v(["_", t], k.number),
			v(".", k.number, m("decimal_number_arg")),
			v(["e", "E"], k.number, m("exponent_sign_arg")),
			v("n", k.number, g()),
			f(g())
		] },
		decimal_number_arg: { rules: [
			v(["_", t], k.number),
			v(["e", "E"], k.number, m("exponent_sign_arg")),
			f(g())
		] },
		exponent_sign_arg: { rules: [
			v(["+", "-"], k.number, m("exponent_digits_arg")),
			v(t, k.number, m("exponent_digits_arg")),
			f(g())
		] },
		exponent_digits_arg: { rules: [v(["_", t], k.number), f(g())] },
		hex_number_arg: { rules: [
			v(["_", n], k.number),
			v("n", k.number, g()),
			f(g())
		] },
		binary_number_arg: { rules: [
			v([
				"_",
				"0",
				"1"
			], k.number),
			v("n", k.number, g()),
			f(g())
		] },
		octal_number_arg: { rules: [
			v(["_", C([["0", "7"]])], k.number),
			v("n", k.number, g()),
			f(g())
		] },
		identifier: { rules: [
			v([
				"_",
				"$",
				e
			], k.identifier),
			L,
			v([
				"(",
				"[",
				"{"
			], k.punctuation, m("regex_allow")),
			v([
				")",
				"]",
				"}"
			], k.punctuation, m("division")),
			v([
				",",
				";",
				":"
			], k.punctuation, m("regex_allow")),
			...q("member_access"),
			v(N, k.operator, m("division")),
			v([...P, "/"], k.operator, m("regex_allow")),
			b([
				" ",
				"	",
				"\n",
				"\r"
			], m("division"))
		] },
		division: { rules: [
			...U,
			...Y("regex_allow", null),
			...X("regex_allow", null, "control_head"),
			v([
				"(",
				"{",
				"["
			], k.punctuation, m("regex_allow")),
			v("/", k.operator, m("regex_allow")),
			v([
				")",
				"}",
				"]"
			], k.punctuation),
			v([
				";",
				",",
				":"
			], k.punctuation, m("regex_allow")),
			...q("member_access"),
			b([
				"_",
				"$",
				r
			], m("identifier_probe"))
		] },
		number: { rules: [
			v(["_", t], k.number),
			v(".", k.number, m("decimal_number")),
			v(["e", "E"], k.number, m("exponent_sign")),
			v("n", k.number, m("division")),
			f(m("division"))
		] },
		decimal_number: { rules: [
			v(["_", t], k.number),
			v(["e", "E"], k.number, m("exponent_sign")),
			f(m("division"))
		] },
		exponent_sign: { rules: [
			v(["+", "-"], k.number, m("exponent_digits")),
			v(t, k.number, m("exponent_digits")),
			f(m("division"))
		] },
		exponent_digits: { rules: [v(["_", t], k.number), f(m("division"))] },
		hex_number: { rules: [
			v(["_", n], k.number),
			v("n", k.number, m("division")),
			f(m("division"))
		] },
		binary_number: { rules: [
			v([
				"_",
				"0",
				"1"
			], k.number),
			v("n", k.number, m("division")),
			f(m("division"))
		] },
		octal_number: { rules: [
			v(["_", C([["0", "7"]])], k.number),
			v("n", k.number, m("division")),
			f(m("division"))
		] },
		string_double: { rules: [
			v("\\u{", k.string_escape, d("esc_u_braces")),
			v("\\u", k.string_escape, d("esc_u4_d1")),
			v("\\x", k.string_escape, d("esc_hex_d1")),
			v("\\", k.string_escape, d("esc_simple")),
			v("\"", k.string, g()),
			f({ token: k.string })
		] },
		string_single: { rules: [
			v("\\u{", k.string_escape, d("esc_u_braces")),
			v("\\u", k.string_escape, d("esc_u4_d1")),
			v("\\x", k.string_escape, d("esc_hex_d1")),
			v("\\", k.string_escape, d("esc_simple")),
			v("'", k.string, g()),
			f({ token: k.string })
		] },
		esc_simple: { rules: [f({
			token: k.string_escape,
			exit: !0
		})] },
		esc_hex_d1: { rules: [v(n, k.string_escape, m("esc_hex_d2")), f(g())] },
		esc_hex_d2: { rules: [v(n, k.string_escape, g()), f(g())] },
		esc_u4_d1: { rules: [v(n, k.string_escape, m("esc_u4_d2")), f(g())] },
		esc_u4_d2: { rules: [v(n, k.string_escape, m("esc_u4_d3")), f(g())] },
		esc_u4_d3: { rules: [v(n, k.string_escape, m("esc_u4_d4")), f(g())] },
		esc_u4_d4: { rules: [v(n, k.string_escape, g()), f(g())] },
		esc_u_braces: { rules: [
			v(n, k.string_escape),
			v("}", k.string_escape, g()),
			f(g())
		] },
		template_literal: { rules: [
			v("${", k.punctuation, d("tmpl_regex_allow")),
			v("\\u{", k.string_escape, d("esc_u_braces")),
			v("\\u", k.string_escape, d("esc_u4_d1")),
			v("\\x", k.string_escape, d("esc_hex_d1")),
			v("\\", k.string_escape, d("esc_simple")),
			v("`", k.template, g()),
			f({ token: k.template })
		] },
		tmpl_regex_allow: { rules: [
			...G,
			J(null),
			...X(null, "tmpl_division"),
			v("}", k.punctuation, g()),
			v("/", k.regex, d("regex_pattern")),
			v("{", k.punctuation, d("tmpl_regex_allow")),
			v(["(", "["], k.punctuation),
			v([")", "]"], k.punctuation, m("tmpl_division")),
			...q("member_access_tmpl"),
			v([
				";",
				",",
				":"
			], k.punctuation),
			b([
				"_",
				"$",
				r
			], m("identifier_probe_tmpl"))
		] },
		tmpl_division: { rules: [
			...G,
			...Y("tmpl_regex_allow", null),
			...X("tmpl_regex_allow", null),
			v("}", k.punctuation, g()),
			v("{", k.punctuation, d("tmpl_regex_allow")),
			v(["(", "["], k.punctuation, m("tmpl_regex_allow")),
			v("/", k.operator, m("tmpl_regex_allow")),
			v([")", "]"], k.punctuation),
			v([
				";",
				",",
				":"
			], k.punctuation, m("tmpl_regex_allow")),
			...q("member_access_tmpl"),
			b([
				"_",
				"$",
				r
			], m("identifier_probe_tmpl"))
		] },
		identifier_probe_tmpl: {
			mode: "probe",
			fallback: "identifier_tmpl",
			rules: [b("(", m("function_name_tmpl")), b([...I, ...F], m("identifier_tmpl"))]
		},
		function_name_tmpl: { rules: [
			v([
				"_",
				"$",
				e
			], k.function),
			v("(", k.punctuation, m("function_body_tmpl")),
			b([" ", "	"])
		] },
		function_body_tmpl: { rules: [
			b(Oe, m("call_operand_tmpl")),
			...W,
			v(")", k.punctuation, m("tmpl_division")),
			v(",", k.punctuation),
			v(["===", "!=="], k.operator),
			v([
				"--",
				"++",
				"<=",
				">=",
				"==",
				"!=",
				"&&",
				"||"
			], k.operator),
			v([
				"-",
				"+",
				"<",
				">",
				"=",
				"!",
				"&",
				"|",
				"?",
				"*",
				"~",
				"^",
				"%"
			], k.operator),
			v("/", k.regex, d("regex_pattern")),
			v("{", k.punctuation, d("tmpl_regex_allow")),
			v("}", k.punctuation, g()),
			v(["[", "]"], k.punctuation),
			v([
				";",
				".",
				":"
			], k.punctuation),
			b([
				"_",
				"$",
				r
			], m("identifier_probe_tmpl"))
		] },
		identifier_tmpl: { rules: [
			v([
				"_",
				"$",
				e
			], k.identifier),
			L,
			v("{", k.punctuation, d("tmpl_regex_allow")),
			v(["(", "["], k.punctuation, m("tmpl_regex_allow")),
			v("}", k.punctuation, g()),
			v([")", "]"], k.punctuation, m("tmpl_division")),
			v([
				",",
				";",
				":"
			], k.punctuation, m("tmpl_regex_allow")),
			...q("member_access_tmpl"),
			v(N, k.operator, m("tmpl_division")),
			v([...P, "/"], k.operator, m("tmpl_regex_allow")),
			b([
				" ",
				"	",
				"\n",
				"\r"
			], m("tmpl_division"))
		] },
		regex_pattern: { rules: [
			v("/", k.regex, m("regex_flags")),
			v("\\", k.regex, d("regex_escape")),
			v("[", k.regex, d("regex_class")),
			b(["\n", ";"], m("division")),
			f({ token: k.regex })
		] },
		regex_escape: { rules: [f({
			token: k.regex,
			exit: !0
		})] },
		regex_class: { rules: [
			v("]", k.regex, g()),
			v("\\", k.regex, d("regex_class_escape")),
			f({ token: k.regex })
		] },
		regex_class_escape: { rules: [f({
			token: k.regex,
			exit: !0
		})] },
		regex_flags: { rules: [v([
			"g",
			"i",
			"m",
			"s",
			"u",
			"y",
			"d"
		], k.regex), f(g())] }
	}
}), Be = [
	"@param",
	"@arg",
	"@argument",
	"@property",
	"@prop"
], Ve = [
	"@typedef",
	"@callback",
	"@template"
], He = [
	"<",
	">",
	"[",
	"]",
	"(",
	")",
	",",
	"|",
	"&",
	"=",
	"?",
	"!",
	"*",
	":",
	";"
], Ue = v([
	" ",
	"	",
	"\r",
	"\n",
	"*"
], k.comment), We = oe({
	name: "jsdoc",
	states: {
		line_start: { rules: [
			Ue,
			h(Be, m("after_name_tag")),
			h(Ve, m("after_type_tag")),
			v("@", k.keyword, m("tag")),
			f(m("prose"))
		] },
		tag: { rules: [v([
			r,
			t,
			"-",
			"_"
		], k.keyword), f(m("after_tag"))] },
		after_tag: { rules: [
			v([" ", "	"], k.comment),
			v("{", k.punctuation, d("type_expr")),
			v("\n", k.comment, m("line_start")),
			f(m("prose"))
		] },
		after_name_tag: { rules: [
			v([" ", "	"], k.comment),
			v("{", k.punctuation, d("type_expr")),
			v("[", k.punctuation),
			v("\n", k.comment, m("line_start")),
			b([
				"_",
				"$",
				r
			], m("name")),
			f(m("prose"))
		] },
		after_type_tag: { rules: [
			v([" ", "	"], k.comment),
			v("{", k.punctuation, d("type_expr")),
			v("\n", k.comment, m("line_start")),
			b([
				"_",
				"$",
				r
			], m("type_name")),
			f(m("prose"))
		] },
		name: { rules: [v([
			"_",
			"$",
			".",
			e
		], k.parameter), f(m("prose"))] },
		type_name: { rules: [v([
			"_",
			"$",
			".",
			e
		], k.type), f(m("prose"))] },
		type_expr: { rules: [
			v("}", k.punctuation, g()),
			v("{", k.punctuation, d("type_expr")),
			v("@", k.keyword, m("inline_tag")),
			v("'", k.string, d("type_string_single")),
			v("\"", k.string, d("type_string_double")),
			v([
				"_",
				"$",
				".",
				e
			], k.type),
			v(He, k.punctuation),
			Ue,
			f({ token: k.comment })
		] },
		type_string_single: { rules: [
			v("\\", k.string, d("type_string_escape")),
			v("'", k.string, g()),
			v("\n", k.comment, g()),
			f({ token: k.string })
		] },
		type_string_double: { rules: [
			v("\\", k.string, d("type_string_escape")),
			v("\"", k.string, g()),
			v("\n", k.comment, g()),
			f({ token: k.string })
		] },
		type_string_escape: { rules: [b("\n", g()), f({
			token: k.string,
			exit: !0
		})] },
		inline_tag: { rules: [v([
			r,
			t,
			"-"
		], k.keyword), f(m("type_expr"))] },
		prose: { rules: [v("\n", k.comment, m("line_start")), f({ token: k.comment })] }
	}
}), Ge, Ke, qe = (e) => (Ge ??= ce())(e), Je = (e) => (Ke ??= se())(e), Ye = a(O("keyword", "function"), T(O("keyword", "async"), O("keyword", "function"))), Xe = a(T(s("(", ")"), O("operator", "=>")), T(O("keyword", "async"), s("(", ")"), O("operator", "=>")), T(O("identifier"), O("operator", "=>")), T(O("keyword", "async"), O("identifier"), O("operator", "=>"))), Ze = [{
	anchor: "identifier",
	when: T(O("operator", ["="]), a(Ye, Xe)),
	rewrite: "function"
}], Z = a(O("punctuation", ":"), O("operator", "?:"), T(O("operator", "?"), O("punctuation", ":"))), Qe = T(x(O("keyword", "async")), a(O("keyword", "function"), T(O("identifier"), O("operator", "=>")), T(s("(", ")"), O("operator", "=>")))), $e = [
	"object",
	"interface",
	"type_literal"
], et = [
	"class",
	"interface",
	"object"
];
a(O("keyword"), O("boolean"));
var tt = [{
	anchor: {
		type_name: "identifier",
		at_start: !0,
		frame_kinds: ["object"],
		frame_direct: !0
	},
	when: T(Z, Qe),
	rewrite: "function"
}, {
	anchor: {
		type_name: "identifier",
		at_start: !0,
		frame_kinds: [
			"object",
			"interface",
			"type_literal"
		],
		frame_direct: !0
	},
	when: T(Z, y(O("keyword", [
		"for",
		"while",
		"do",
		"if",
		"switch",
		"try",
		"with"
	]))),
	rewrite: "property"
}], nt = [
	{
		anchor: {
			type_name: "keyword",
			value: "new",
			at_start: !0,
			frame_kinds: ["interface"],
			frame_direct: !0
		},
		when: s("(", ")"),
		rewrite: "keyword"
	},
	{
		anchor: {
			type_name: "keyword",
			at_start: !0,
			frame_kinds: et,
			frame_direct: !0
		},
		when: s("(", ")"),
		rewrite: "function"
	},
	{
		anchor: {
			type_name: "keyword",
			at_start: !0,
			frame_kinds: $e,
			frame_direct: !0
		},
		when: Z,
		rewrite: "identifier"
	},
	{
		anchor: {
			type_name: "boolean",
			at_start: !0,
			frame_kinds: $e,
			frame_direct: !0
		},
		when: Z,
		rewrite: "identifier"
	}
], rt = [{
	anchor: {
		type_name: "keyword",
		value: [
			"function",
			"yield",
			"static",
			"async"
		]
	},
	when: c("star", O("operator", "*")),
	rewrite: { star: "keyword" }
}, {
	anchor: {
		type_name: "operator",
		value: "*",
		at_start: !0,
		frame_kinds: ["class", "object"],
		frame_direct: !0
	},
	rewrite: "keyword"
}], it = w([...nt, ...rt], { trivia: ["comment"] }), at = (e, t) => it(e, t), ot = w(tt, { trivia: ["comment"] }), st = [
	"void",
	"null",
	"undefined",
	"this",
	"typeof",
	"keyof",
	"readonly",
	"infer",
	"is",
	"asserts"
], ct = [
	"void",
	"null",
	"undefined",
	"this"
], Q = {
	over: [
		{ type: "identifier" },
		{
			type: "keyword",
			texts: st
		},
		{ type: "string" },
		{ type: "number" },
		{ type: "boolean" },
		{
			type: "operator",
			texts: [
				"|",
				"&",
				"<",
				">",
				">>",
				">>>",
				"=>"
			]
		},
		{
			type: "punctuation",
			chars: ".,"
		}
	],
	to: {
		type: "punctuation",
		last_char_in: ":",
		preceded_by_char_in: ")"
	},
	skip_groups: "punctuation"
}, lt = {
	over: [
		{ type: "identifier" },
		{ type: "string" },
		{ type: "number" },
		{ type: "boolean" },
		{
			type: "keyword",
			texts: [
				"this",
				"null",
				"undefined"
			]
		},
		{
			type: "operator",
			texts: ["-"]
		},
		{
			type: "punctuation",
			chars: "."
		}
	],
	to: {
		type: "keyword",
		texts: ["case", "default"]
	}
}, $ = [
	"get",
	"set",
	"async",
	"readonly",
	"public",
	"private",
	"protected",
	"static",
	"abstract",
	"override",
	"accessor",
	"declare"
], ut = {
	punct_type: "punctuation",
	brackets: {
		paren: {
			open: "(",
			close: ")"
		},
		brace: {
			open: "{",
			close: "}"
		},
		bracket: {
			open: "[",
			close: "]"
		}
	},
	brace_kinds: {
		body_markers: [{
			type: "keyword",
			text: "class",
			kind: "class"
		}, {
			type: "keyword",
			text: "interface",
			kind: "interface"
		}],
		marker_reset_chars: ";:",
		pending_in_angles_kind: "type_literal",
		angles: {
			type: "operator",
			open: "<",
			closes: [
				{
					text: ">",
					pops: 1
				},
				{
					text: ">>",
					pops: 2
				},
				{
					text: ">>>",
					pops: 3
				}
			],
			reset_chars: ";"
		},
		prev_rules: [
			{
				prev_type: "operator",
				prev_texts: ["=>"],
				kind: "block"
			},
			{
				prev_type: "punctuation",
				prev_last_char_in: ";",
				kind: "block"
			},
			{
				prev_type: "punctuation",
				prev_last_char_in: "$",
				kind: "block"
			},
			{
				prev_type: "punctuation",
				prev_texts: [":"],
				in_kinds: ["block"],
				scan_back: lt,
				kind: "block"
			},
			{
				prev_type: "punctuation",
				prev_last_char_in: ":",
				kind: "type_literal"
			},
			{
				prev_type: "keyword",
				prev_texts: [
					"do",
					"try",
					"else",
					"finally"
				],
				kind: "block"
			},
			{
				prev_type: "punctuation",
				prev_last_char_in: ")",
				kind: "block"
			},
			{
				prev_type: "identifier",
				scan_back: Q,
				kind: "block"
			},
			{
				prev_type: "keyword",
				prev_texts: ct,
				scan_back: Q,
				kind: "block"
			},
			{
				prev_type: "operator",
				prev_texts: [
					">",
					">>",
					">>>"
				],
				scan_back: Q,
				kind: "block"
			},
			{
				prev_type: "punctuation",
				prev_last_char_in: "])}",
				scan_back: Q,
				kind: "block"
			}
		],
		default_kind: "object",
		start_kind: "block"
	},
	at_start: {
		reset_chars: ",;",
		rearm_after_close_kinds: ["class", "interface"],
		transparent_texts_for_type: [{
			type: "keyword",
			texts: [
				...$,
				"class",
				"interface"
			]
		}, {
			type: "operator",
			texts: ["*"]
		}]
	}
}, dt = p(ut), ft = 4, pt = [], mt = [], ht = null, gt = null;
function _t(e, t) {
	let n = t.length;
	outer: for (let r = e.length - 1; r >= 0; r--) {
		let i = e[r];
		if (i.length === n) {
			for (let e = 0; e < n; e++) if (i[e] !== t[e]) continue outer;
			return r;
		}
	}
	return -1;
}
function vt(e, t, n, r) {
	e.length === ft && (e.shift(), t.shift()), e.push(n.slice()), t.push(r);
}
function yt(e) {
	if (e === ht) return gt;
	let t = _t(pt, e), n;
	return t >= 0 ? n = mt[t] : (n = {
		identifier_id: e.indexOf("identifier"),
		template_id: e.indexOf("template"),
		punctuation_id: e.indexOf("punctuation")
	}, vt(pt, mt, e, n)), ht = e, gt = n, n;
}
function bt(e, t) {
	return e.endsWith("<") ? "x" + " ".repeat(t - 1) : " ".repeat(t);
}
function xt(e, t, n, r) {
	let { identifier_id: i, template_id: a, punctuation_id: o } = yt(r);
	if (i < 0 || a < 0 || o < 0) return null;
	let s = e.length / 3;
	if (n >= s || e[n * 3] !== i) return null;
	let c = e[n * 3 + 1], l = e[n * 3 + 2], u, d = l - c;
	if (d === 4 && t.startsWith("html", c)) u = qe;
	else if (d === 3 && t.startsWith("css", c)) u = Je;
	else return null;
	let f = n + 1;
	if (f >= s || e[f * 3] !== a) return null;
	let p = e[f * 3 + 1];
	if (t[p] !== "`") return null;
	let m = [];
	m.push({
		kind: "synthetic",
		source_start: p,
		source_end: p + 1,
		type_name: "template"
	});
	let h = f, g = !1, _ = 0, v = 0, y = 0;
	for (; h < s;) {
		let n = e[h * 3], r = e[h * 3 + 1], i = e[h * 3 + 2];
		if (g) {
			if (n === o) {
				let e = t.slice(r, i);
				for (let t = 0; t < e.length; t++) {
					let n = e.charCodeAt(t);
					n === 123 ? _++ : n === 125 && _--;
				}
				_ === 0 && (m.push({
					kind: "hole",
					source_start: y,
					source_end: i,
					token_start: v,
					token_end: h + 1
				}), g = !1);
			}
			h++;
		} else if (n === a) {
			let e = +(h === f), n = i - r > e && t[i - 1] === "`", a = r + e, o = n ? i - 1 : i;
			if (o > a && m.push({
				kind: "content",
				source_start: a,
				source_end: o
			}), h++, n) return m.push({
				kind: "synthetic",
				source_start: i - 1,
				source_end: i,
				type_name: "template"
			}), {
				token_start: f,
				token_end: h,
				regions: m,
				language: u,
				fill_hole: u === qe ? bt : void 0
			};
		} else if (n === o && i - r === 2 && t.startsWith("${", r)) g = !0, v = h, y = r, _ = 1, h++;
		else return null;
	}
	return null;
}
var St = [], Ct = [], wt = null, Tt = -1;
function Et(e) {
	if (e === wt) return Tt;
	let t = _t(St, e), n;
	return t >= 0 ? n = Ct[t] : (n = e.indexOf("comment"), vt(St, Ct, e, n)), wt = e, Tt = n, n;
}
var Dt, Ot = (e) => (Dt ??= l(ae(We))())(e);
function kt(e, t, n, r) {
	let i = Et(r);
	if (i < 0 || n >= e.length / 3 || e[n * 3] !== i) return null;
	let a = e[n * 3 + 1], o = e[n * 3 + 2];
	return o - a <= 3 || t.charCodeAt(a) !== 47 || t.charCodeAt(a + 1) !== 42 || t.charCodeAt(a + 2) !== 42 ? null : {
		token_start: n,
		token_end: n + 1,
		regions: [{
			kind: "synthetic",
			source_start: a,
			source_end: a + 3,
			type_name: "comment"
		}, {
			kind: "content",
			source_start: a + 3,
			source_end: o
		}],
		language: Ot
	};
}
var At = o((e, t, n, r) => {
	let i = _(e, t, n), a = i.count;
	if (a === 0) return;
	let o = n.indexOf("identifier"), s = n.indexOf("keyword"), c = n.indexOf("punctuation"), l = n.indexOf("operator"), u = n.indexOf("type"), d = n.indexOf("function");
	if (o < 0 || s < 0) return;
	let f = n.indexOf("class_name");
	f < 0 && (f = n.length, n.push("class_name"));
	let p = ee("class_name"), m = (e) => i.next_non_trivia(e), h = (e) => {
		if (e < 0 || e >= a) return !1;
		let t = i.kind_of(e);
		return t === o || t === u || t === d;
	}, g = (e) => {
		if (e < 0 || e >= a || i.kind_of(e) !== l || i.text_of(e) !== "<") return e;
		let t = 1, n = e + 1;
		for (; n < a && t > 0;) {
			if (!i.is_trivia(n) && i.kind_of(n) === l) {
				let e = i.text_of(n);
				e === "<" ? t++ : e === ">" && t--;
			}
			n++;
		}
		return n;
	}, v = (e) => {
		let t = m(e), n = -1;
		for (; t >= 0 && t < a && h(t);) {
			if (n = t, t = m(t + 1), t >= 0 && i.kind_of(t) === c && i.text_of(t) === ".") {
				t = m(t + 1);
				continue;
			}
			break;
		}
		return n >= 0 && r.emit(n, f, p), t < 0 ? a : t;
	}, y = (e) => {
		let t = m(e);
		for (; t >= 0 && t < a && h(t);) {
			if (t = v(t), t = m(t), t >= 0 && i.kind_of(t) === l && i.text_of(t) === "<" && (t = g(t), t = m(t)), t >= 0 && i.kind_of(t) === c && i.text_of(t) === ",") {
				t = m(t + 1);
				continue;
			}
			break;
		}
		return t < 0 ? a : t;
	};
	for (let e = 0; e < a; e++) {
		if (i.is_trivia(e) || i.kind_of(e) !== s) continue;
		let t = i.text_of(e);
		if (t === "class" || t === "interface") {
			let t = m(e + 1);
			h(t) && (r.emit(t, f, p), t = m(t + 1)), t >= 0 && i.kind_of(t) === l && i.text_of(t) === "<" && (t = g(t), t = m(t));
			for (let e = 0; e < 2; e++) {
				if (t = m(t), t >= 0 && i.kind_of(t) === s && (i.text_of(t) === "extends" || i.text_of(t) === "implements")) {
					t = y(t + 1);
					continue;
				}
				break;
			}
			continue;
		}
		if (t === "new" || t === "instanceof") {
			v(e + 1);
			continue;
		}
	}
}), jt = te("identifier", "boolean", ["true", "false"]), Mt = re("identifier", "function", { plain: !0 }, { trivia: ["comment"] }), Nt = ne("identifier", "constant"), Pt = 25;
function Ft(e, t, n, r) {
	let i = e.next_non_trivia(t + 1);
	if (i < 0) return -1;
	let a = e.next_non_trivia(i + 1);
	return a >= 0 && e.kind_of(a) === r && e.text_of(a) === "," ? i = e.next_non_trivia(a + 1) : e.text_of(i) === "type" && (i = a), i < 0 || e.kind_of(i) !== n || e.text_of(i) !== "*" ? -1 : i;
}
var It = ee("constant"), Lt = o((e, t, n, r) => {
	let i = n.indexOf("identifier"), a = n.indexOf("keyword"), o = n.indexOf("operator"), s = n.indexOf("punctuation");
	if (i < 0 || a < 0 || o < 0 || s < 0) return;
	let c = n.indexOf("constant");
	c < 0 && (c = n.length, n.push("constant"));
	let l = _(e, t, n), u = l.count;
	for (let e = 0; e < u; e++) {
		if (l.is_trivia(e) || l.kind_of(e) !== a) continue;
		let t = l.text_of(e);
		if (t === "import" || t === "export") {
			let t = Ft(l, e, o, s);
			t >= 0 && r.emit(t, c, It);
			continue;
		}
		if (t !== "const") continue;
		let n = 0, d = [], f = 0, p = !0, m = !1, h = 0, g = l.next_non_trivia(e + 1);
		if (!(g < 0)) for (; g < u; g++) {
			if (l.is_trivia(g)) continue;
			let e = l.kind_of(g), t = l.text_of(g);
			if (e === s) {
				for (let e = 0; e < t.length; e++) {
					let r = t[e];
					if (r === "{") n++, d.push(!0), p = !0;
					else if (r === "[") n++, d.push(!1), p = !0;
					else if (r === "(") n++, d.push(!1), p = !1;
					else if (r === "}" || r === "]" || r === ")") {
						if (n === 0) {
							g = u;
							break;
						}
						n--, d.pop(), m && n < h && (m = !1), p = !1;
					} else if (r === ",") m && n === h && f === 0 && (m = !1), m || (p = !0);
					else if (r === ";") {
						if (n === 0) {
							g = u;
							break;
						}
					} else r === ":" ? n > 0 && d[d.length - 1] ? p = !0 : m || (m = !0, h = n) : p = !1;
				}
				continue;
			}
			if (e === o) {
				if (t === "<") {
					f++, p = !1;
					continue;
				}
				if (t === ">") {
					f > 0 && f--, p = !1;
					continue;
				}
				if (t === ">>") {
					f >= 2 ? f -= 2 : f = 0, p = !1;
					continue;
				}
				if (t === ">>>") {
					f >= 3 ? f -= 3 : f = 0, p = !1;
					continue;
				}
				if (t === "=" && !m) {
					m = !0, h = n, p = !1;
					continue;
				}
				if (t === "..." && !m) {
					p = !0;
					continue;
				}
				p = !1;
				continue;
			}
			if (e === a) {
				if ((t === "of" || t === "in") && n === 0) {
					g = u;
					break;
				}
				p = !1;
				continue;
			}
			if (e === i && !m && p) {
				let e = n > 0 && d[d.length - 1], t = !1;
				if (e) {
					let e = l.next_non_trivia(g + 1);
					e >= 0 && l.kind_of(e) === s && l.text_of(e) === ":" && (t = !0);
				}
				t || r.emit(g, c, Pt);
			}
			p = !1;
		}
	}
}), Rt = {
	into: "p",
	default_introducer: "=",
	transparent_texts_for_type: [{
		type: "operator",
		texts: ["..."]
	}, {
		type: "keyword",
		texts: $
	}]
}, zt = [
	"class",
	"object",
	"interface"
], Bt = (e, t) => ({
	anchor: {
		type_name: e,
		value: t,
		at_start: !0,
		frame_kinds: zt,
		frame_direct: !0
	},
	when: S({
		...Rt,
		skip_generics: !0
	}),
	rewrite: { p: "parameter" }
}), Vt = w([
	{
		anchor: O("keyword", "function"),
		when: T(x(O("operator", "*")), x(a(O("identifier"), O("function"))), S({
			...Rt,
			skip_generics: !0
		})),
		rewrite: { p: "parameter" }
	},
	Bt("identifier"),
	Bt("function"),
	Bt("keyword", $),
	{
		anchor: "punctuation",
		when: S({
			...Rt,
			find_open: "arrow",
			skip_ts_return_type: !0,
			skip_in_type_position: !0
		}),
		rewrite: { p: "parameter" }
	},
	{
		anchor: "identifier",
		when: O("operator", "=>"),
		rewrite: "parameter"
	},
	{
		anchor: "function",
		when: O("operator", "=>"),
		rewrite: "parameter"
	}
], { trivia: ["comment"] }), Ht = 46, Ut = o((e, t, n, r) => {
	let i = n.indexOf("identifier"), a = n.indexOf("keyword"), o = n.indexOf("operator"), s = n.indexOf("punctuation");
	if (i < 0 || a < 0) return;
	let c = n.indexOf("namespace");
	c < 0 && (c = n.length, n.push("namespace"));
	let l = Ht, u = _(e, t, n), d = u.count;
	for (let e = 0; e < d; e++) {
		if (u.is_trivia(e) || u.kind_of(e) !== a) continue;
		let t = u.text_of(e);
		if (t === "import" || t === "export") {
			let t = Ft(u, e, o, s);
			if (t < 0) continue;
			let n = u.next_non_trivia(t + 1);
			if (n < 0 || u.kind_of(n) !== a || u.text_of(n) !== "as") continue;
			let d = u.next_non_trivia(n + 1);
			d >= 0 && u.kind_of(d) === i && r.emit(d, c, l);
			continue;
		}
		if (t === "namespace" || t === "module") {
			let t = u.next_non_trivia(e + 1);
			t >= 0 && u.kind_of(t) === i && r.emit(t, c, l);
			continue;
		}
	}
});
function Wt(e, t, n, r) {
	return xt(e, t, n, r) ?? kt(e, t, n, r);
}
var Gt = ["identifier", "comment"];
function Kt(e) {
	return e >= 97 && e <= 122 || e >= 65 && e <= 90 || e >= 48 && e <= 57 || e === 95 || e === 36;
}
function qt(e) {
	if (e.includes("/**")) return !0;
	let t = e.indexOf("`");
	for (; t !== -1;) {
		let n = t;
		for (; n > 0 && !Kt(e.charCodeAt(n - 1));) n--;
		if (e.startsWith("css", n - 3) || e.startsWith("html", n - 4)) return !0;
		t = e.indexOf("`", t + 1);
	}
	return !1;
}
var Jt = [
	i(dt, "type_claim"),
	i(at, "shape"),
	E(Nt, ["constant"]),
	E(w(Ze, { trivia: ["comment"] }), ["function"]),
	E(Lt, ["constant"]),
	E(ot, ["property"]),
	E(At, ["class_name"]),
	E(Vt, ["parameter"]),
	E(Ut, ["namespace"]),
	i(u({
		scan: Wt,
		trigger_types: Gt,
		may_match: qt
	}), "embed")
], Yt = ae(ze), Xt = l(Yt, Jt);
function Zt(e) {
	let t = Xt(e);
	return (e, n) => ie(e, t(e), n);
}
//#endregion
export { ue as BOOLEAN_LITERALS, j as CONTROL_HEAD_KEYWORDS, fe as DIVISION_KEYWORDS, Gt as EMBEDDED_GROUP_TRIGGERS, I as IDENTIFIER_TERMINATORS, le as KEYWORDS, be as MULTI_LINE_COMMENT, _e as OP_1CHAR, ge as OP_2CHAR, me as OP_3CHAR, pe as OP_4CHAR, P as OP_AFTER_VALUE, ve as OP_ALL, M as OP_ALL_OUTSIDE_MEMBER, he as OP_SPREAD, N as POSTFIX_OPERATORS, F as PROBE_OPERATORS, A as REGEX_PRECEDING_KEYWORDS, ye as SINGLE_LINE_COMMENT, de as SPECIAL_VALUES, Se as STRING_DOUBLE, Ce as STRING_SINGLE, L as TEMPLATE_LITERAL, ot as claim_property_scope, At as class_name_promoter, at as classify_reserved_names, Ne as control_head_state, Me as division_keywords, De as function_body_state, Ze as function_variable_rules, Yt as grammar, Ie as head_division_state, Re as head_identifier_state, Le as head_paren_state, Fe as head_regex_allow_state, W as js_body_common, R as js_comments, U as js_common, ut as js_frame_spec, dt as js_frame_track, V as js_numbers_arg, Te as js_numbers_top, je as js_paren_common, z as js_strings, G as js_tmpl_common, B as js_whitespace, X as keywordsLiterals, Zt as language, qt as may_embed_groups, K as member_access, q as member_access_entry, Ee as member_access_paren, J as operators, Y as operators_after_value, Ae as paren_group_state, jt as promote_boolean_literals, Mt as promote_call_site_functions, Lt as promote_js_const_bindings, Nt as promote_js_constants, Ut as promote_js_namespaces, Vt as promote_js_parameters, ze as raw_grammar, Jt as reclassifiers, Wt as scan_embedded_groups, kt as scan_jsdoc, xt as scan_tagged_template, Xt as tokenize };
