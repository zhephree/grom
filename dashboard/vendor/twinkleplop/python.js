import { compile as e, define_grammar as t } from "@twinkleplop/core/compile";
import { ALNUM as n, DIGIT as r, HEX as i, LOWER as a, UPPER as o, always as s, any_of as c, balanced_parens as l, create_language as u, enter as d, fallback as f, goto as p, keyword as m, leave as h, make_token_view as g, match as _, on as v, optional as ee, promote_by_text_set as y, promote_by_upper_snake_case as b, promote_function_calls as te, promote_pascal_case as ne, range as x, rewrite_types as re, seq as ie, tag as S, to_html as ae, type as C, within as oe } from "@twinkleplop/core";
import * as w from "@twinkleplop/core/tokens";
//#region src/grammar.ts
function T(e) {
	if (e === "") return [""];
	let t = T(e.slice(1)), n = e[0].toLowerCase(), r = e[0].toUpperCase();
	return n === r ? t.map((e) => n + e) : [...t.map((e) => n + e), ...t.map((e) => r + e)];
}
function E(e) {
	let t = [];
	for (let n of e) t.push(...T(n));
	return t;
}
var D = E(["b", "u"]), O = E([
	"r",
	"rb",
	"br"
]), k = [...D, ...O], A = E(["f", "t"]), j = E([
	"rf",
	"fr",
	"rt",
	"tr"
]), M = [...A, ...j], N = [...M, ...k], se = N.filter((e) => e[0] >= "a" && e[0] <= "z"), ce = N.filter((e) => e[0] >= "A" && e[0] <= "Z"), le = ["\"\"\""], ue = ["'''"], de = ["\""], fe = ["'"], pe = /* @__PURE__ */ "and.as.assert.async.await.break.class.continue.def.del.elif.else.except.finally.for.from.global.if.import.in.is.lambda.nonlocal.not.or.pass.raise.return.try.while.with.yield".split("."), P = ["True", "False"], F = ["None"], I = [
	"int",
	"float",
	"complex",
	"bool",
	"str",
	"bytes",
	"bytearray",
	"memoryview",
	"list",
	"tuple",
	"dict",
	"set",
	"frozenset",
	"object",
	"range",
	"slice",
	"type"
], L = [
	"**=",
	"//=",
	"<<=",
	">>=",
	"..."
], R = [
	"**",
	"//",
	"<<",
	">>",
	"<=",
	">=",
	"==",
	"!=",
	"+=",
	"-=",
	"*=",
	"/=",
	"%=",
	"&=",
	"|=",
	"^=",
	"@=",
	":=",
	"->"
], z = [
	"+",
	"-",
	"*",
	"/",
	"%",
	"&",
	"|",
	"^",
	"~",
	"<",
	">",
	"=",
	"@"
], B = [
	...L,
	...R,
	...z
], me = [
	"(",
	"[",
	"{"
], he = [
	")",
	"]",
	"}"
], V = x([[128, 65535]]), H = v([
	" ",
	"	",
	"\n",
	"\r",
	"\f"
]), U = {
	...oe("#", "\n", w.comment),
	seal: !0
}, W = _("\\", w.operator), G = [
	v(M, d("fstring_prefix_probe")),
	v(k, d("plain_prefix_probe")),
	_(le, w.string, d("string_triple_dq")),
	_(ue, w.string, d("string_triple_sq")),
	_(de, w.string, d("string_single_dq")),
	_(fe, w.string, d("string_single_sq"))
], K = [
	_(["0x", "0X"], w.number, d("hex_number")),
	_(["0b", "0B"], w.number, d("bin_number")),
	_(["0o", "0O"], w.number, d("oct_number")),
	_(r, w.number, d("number"))
], q = [m(F), m(pe)], J = _(o, w.identifier, d("type_identifier_body")), Y = _([
	"_",
	a,
	V
], w.identifier, d("identifier_body")), X = t({
	name: "python",
	states: {
		main: { rules: [
			H,
			U,
			...G,
			...K,
			...q,
			_(B, w.operator),
			W,
			_([
				"(",
				")",
				"[",
				"]",
				"{",
				"}",
				",",
				";",
				":",
				"."
			], w.punctuation),
			J,
			Y
		] },
		identifier_body: { rules: [_([
			"_",
			n,
			V
		], w.identifier), f(h())] },
		type_identifier_body: { rules: [_([
			"_",
			n,
			V
		], w.identifier), f(h())] },
		number: { rules: [
			_(["_", r], w.number),
			_(".", w.number, d("float_decimal")),
			_(["e", "E"], w.number, d("float_exponent_sign")),
			_(["j", "J"], w.number, h()),
			f(h())
		] },
		float_decimal: { rules: [
			_(["_", r], w.number),
			_(["e", "E"], w.number, d("float_exponent_sign")),
			_(["j", "J"], w.number, h()),
			f(h())
		] },
		float_exponent_sign: { rules: [
			_(["+", "-"], w.number, d("float_exponent_digits")),
			_(r, w.number, d("float_exponent_digits")),
			f(h())
		] },
		float_exponent_digits: { rules: [
			_(["_", r], w.number),
			_(["j", "J"], w.number, h()),
			f(h())
		] },
		hex_number: { rules: [_(["_", i], w.number), f(h())] },
		bin_number: { rules: [_([
			"_",
			"0",
			"1"
		], w.number), f(h())] },
		oct_number: { rules: [_(["_", x([["0", "7"]])], w.number), f(h())] },
		string_single_dq: { rules: [
			_("\\", w.string_escape, d("string_escape_start")),
			_("\"", w.string, h()),
			f({ token: w.string })
		] },
		string_single_sq: { rules: [
			_("\\", w.string_escape, d("string_escape_start")),
			_("'", w.string, h()),
			f({ token: w.string })
		] },
		string_triple_dq: { rules: [
			_("\\", w.string_escape, d("string_escape_start")),
			_("\"\"\"", w.string, h()),
			f({ token: w.string })
		] },
		string_triple_sq: { rules: [
			_("\\", w.string_escape, d("string_escape_start")),
			_("'''", w.string, h()),
			f({ token: w.string })
		] },
		rstring_single_dq: { rules: [
			_("\\", w.string, d("raw_esc_consume")),
			_("\"", w.string, h()),
			f({ token: w.string })
		] },
		rstring_single_sq: { rules: [
			_("\\", w.string, d("raw_esc_consume")),
			_("'", w.string, h()),
			f({ token: w.string })
		] },
		rstring_triple_dq: { rules: [
			_("\\", w.string, d("raw_esc_consume")),
			_("\"\"\"", w.string, h()),
			f({ token: w.string })
		] },
		rstring_triple_sq: { rules: [
			_("\\", w.string, d("raw_esc_consume")),
			_("'''", w.string, h()),
			f({ token: w.string })
		] },
		raw_esc_consume: { rules: [f({
			token: w.string,
			exit: !0
		})] },
		string_escape_start: { rules: [
			_("x", w.string_escape, p("esc_hex_d1")),
			_("u", w.string_escape, p("esc_u4_d1")),
			_("U", w.string_escape, p("esc_u8_d1")),
			_("N", w.string_escape, p("esc_named_open")),
			_(x([["0", "7"]]), w.string_escape, p("esc_oct_d2")),
			f({
				token: w.string_escape,
				exit: !0
			})
		] },
		esc_hex_d1: { rules: [_(i, w.string_escape, p("esc_hex_d2")), f(h())] },
		esc_hex_d2: { rules: [_(i, w.string_escape, h()), f(h())] },
		esc_u4_d1: { rules: [_(i, w.string_escape, p("esc_u4_d2")), f(h())] },
		esc_u4_d2: { rules: [_(i, w.string_escape, p("esc_u4_d3")), f(h())] },
		esc_u4_d3: { rules: [_(i, w.string_escape, p("esc_u4_d4")), f(h())] },
		esc_u4_d4: { rules: [_(i, w.string_escape, h()), f(h())] },
		esc_u8_d1: { rules: [_(i, w.string_escape, p("esc_u8_d2")), f(h())] },
		esc_u8_d2: { rules: [_(i, w.string_escape, p("esc_u8_d3")), f(h())] },
		esc_u8_d3: { rules: [_(i, w.string_escape, p("esc_u8_d4")), f(h())] },
		esc_u8_d4: { rules: [_(i, w.string_escape, p("esc_u8_d5")), f(h())] },
		esc_u8_d5: { rules: [_(i, w.string_escape, p("esc_u8_d6")), f(h())] },
		esc_u8_d6: { rules: [_(i, w.string_escape, p("esc_u8_d7")), f(h())] },
		esc_u8_d7: { rules: [_(i, w.string_escape, p("esc_u8_d8")), f(h())] },
		esc_u8_d8: { rules: [_(i, w.string_escape, h()), f(h())] },
		esc_named_open: { rules: [_("{", w.string_escape, p("esc_named_body")), f(h())] },
		esc_named_body: { rules: [
			_("}", w.string_escape, h()),
			_([
				n,
				"_",
				" ",
				"-"
			], w.string_escape),
			f(h())
		] },
		esc_oct_d2: { rules: [_(x([["0", "7"]]), w.string_escape, p("esc_oct_d3")), f(h())] },
		esc_oct_d3: { rules: [_(x([["0", "7"]]), w.string_escape, h()), f(h())] },
		fstring_prefix_probe: {
			mode: "probe",
			fallback: "string_prefix_fallback",
			rules: [v([
				"\"\"\"",
				"'''",
				"\"",
				"'"
			], d("fstring_prefix_commit")), f(d("string_prefix_fallback"))]
		},
		fstring_prefix_commit: { rules: [_(A, w.keyword, p("fstring_prefix_quote")), _(j, w.keyword, p("raw_fstring_prefix_quote"))] },
		fstring_prefix_quote: { rules: [
			_("\"\"\"", w.string, p("fstring_body_triple_dq")),
			_("'''", w.string, p("fstring_body_triple_sq")),
			_("\"", w.string, p("fstring_body_single_dq")),
			_("'", w.string, p("fstring_body_single_sq"))
		] },
		raw_fstring_prefix_quote: { rules: [
			_("\"\"\"", w.string, p("raw_fstring_body_triple_dq")),
			_("'''", w.string, p("raw_fstring_body_triple_sq")),
			_("\"", w.string, p("raw_fstring_body_single_dq")),
			_("'", w.string, p("raw_fstring_body_single_sq"))
		] },
		plain_prefix_probe: {
			mode: "probe",
			fallback: "string_prefix_fallback",
			rules: [v([
				"\"\"\"",
				"'''",
				"\"",
				"'"
			], d("plain_prefix_commit")), f(d("string_prefix_fallback"))]
		},
		plain_prefix_commit: { rules: [_(D, w.keyword, p("plain_prefix_quote")), _(O, w.keyword, p("raw_prefix_quote"))] },
		plain_prefix_quote: { rules: [
			_("\"\"\"", w.string, p("string_triple_dq")),
			_("'''", w.string, p("string_triple_sq")),
			_("\"", w.string, p("string_single_dq")),
			_("'", w.string, p("string_single_sq"))
		] },
		raw_prefix_quote: { rules: [
			_("\"\"\"", w.string, p("rstring_triple_dq")),
			_("'''", w.string, p("rstring_triple_sq")),
			_("\"", w.string, p("rstring_single_dq")),
			_("'", w.string, p("rstring_single_sq"))
		] },
		string_prefix_fallback: { rules: [_(se, w.identifier, p("identifier_body")), _(ce, w.identifier, p("type_identifier_body"))] },
		fstring_body_single_dq: { rules: [
			_("\\", w.string_escape, d("string_escape_start")),
			_("{{", w.string),
			_("}}", w.string),
			_("{", w.expression, d("fstring_expr_top")),
			_("\"", w.string, h()),
			f({ token: w.string })
		] },
		fstring_body_single_sq: { rules: [
			_("\\", w.string_escape, d("string_escape_start")),
			_("{{", w.string),
			_("}}", w.string),
			_("{", w.expression, d("fstring_expr_top")),
			_("'", w.string, h()),
			f({ token: w.string })
		] },
		fstring_body_triple_dq: { rules: [
			_("\\", w.string_escape, d("string_escape_start")),
			_("{{", w.string),
			_("}}", w.string),
			_("{", w.expression, d("fstring_expr_top")),
			_("\"\"\"", w.string, h()),
			f({ token: w.string })
		] },
		fstring_body_triple_sq: { rules: [
			_("\\", w.string_escape, d("string_escape_start")),
			_("{{", w.string),
			_("}}", w.string),
			_("{", w.expression, d("fstring_expr_top")),
			_("'''", w.string, h()),
			f({ token: w.string })
		] },
		raw_fstring_body_single_dq: { rules: [
			_("\\", w.string, d("raw_esc_consume")),
			_("{{", w.string),
			_("}}", w.string),
			_("{", w.expression, d("fstring_expr_top")),
			_("\"", w.string, h()),
			f({ token: w.string })
		] },
		raw_fstring_body_single_sq: { rules: [
			_("\\", w.string, d("raw_esc_consume")),
			_("{{", w.string),
			_("}}", w.string),
			_("{", w.expression, d("fstring_expr_top")),
			_("'", w.string, h()),
			f({ token: w.string })
		] },
		raw_fstring_body_triple_dq: { rules: [
			_("\\", w.string, d("raw_esc_consume")),
			_("{{", w.string),
			_("}}", w.string),
			_("{", w.expression, d("fstring_expr_top")),
			_("\"\"\"", w.string, h()),
			f({ token: w.string })
		] },
		raw_fstring_body_triple_sq: { rules: [
			_("\\", w.string, d("raw_esc_consume")),
			_("{{", w.string),
			_("}}", w.string),
			_("{", w.expression, d("fstring_expr_top")),
			_("'''", w.string, h()),
			f({ token: w.string })
		] },
		fstring_expr_top: { rules: [
			H,
			U,
			...G,
			...K,
			_([
				"!s",
				"!r",
				"!a"
			], w.expression),
			_(B, w.operator),
			W,
			_("}", w.expression, h()),
			_(":", w.punctuation, p("fstring_format_spec")),
			_("{", w.punctuation, d("fstring_expr_nested")),
			_(["(", "["], w.punctuation, d("fstring_expr_nested")),
			_([")", "]"], w.punctuation, h()),
			_([
				",",
				";",
				"."
			], w.punctuation),
			...q,
			J,
			Y
		] },
		fstring_expr_nested: { rules: [
			H,
			U,
			...G,
			...K,
			_(B, w.operator),
			W,
			_(he, w.punctuation, h()),
			_(me, w.punctuation, d("fstring_expr_nested")),
			_([
				",",
				";",
				".",
				":"
			], w.punctuation),
			...q,
			J,
			Y
		] },
		fstring_format_spec: { rules: [
			_("{{", w.format),
			_("}}", w.format),
			_("{", w.expression, d("fstring_expr_top")),
			_("}", w.expression, h()),
			f({ token: w.format })
		] }
	}
}), ge = y("identifier", "boolean", P), _e = y("identifier", "builtin", I), ve = ne("identifier", "class_name"), ye = b("identifier", "constant"), be = [{
	anchor: C("identifier", "type"),
	when: ie(c(C("class_name"), C("identifier")), ee(l("[", "]")), C("operator", "=")),
	rewrite: "keyword"
}], xe = te("identifier", "function", { plain: !0 }, { trivia: ["comment"] }), Z = [
	S(ge, ["boolean"]),
	S(_e, ["builtin"]),
	S(ye, ["constant"]),
	S(ve, ["class_name"]),
	s(re(be, { trivia: ["comment"] }), "type_claim"),
	S((e, t) => {
		let { tokens: n, token_types: r } = t, i = r.indexOf("identifier"), a = r.indexOf("keyword"), o = r.indexOf("punctuation");
		if (i < 0 || a < 0 || o < 0) return t;
		let s = r.indexOf("namespace");
		s < 0 && (s = r.length, r.push("namespace"));
		let c = g(e, n, r), l = c.count, u = (e) => {
			let t = e;
			for (; t >= 0 && t < l;) {
				if (c.is_trivia(t)) {
					t++;
					continue;
				}
				let e = c.kind_of(t);
				if (e === i) {
					n[t * 3] = s, t++;
					continue;
				}
				if (e === o && c.text_of(t) === ".") {
					t++;
					continue;
				}
				break;
			}
			return t;
		};
		for (let e = 0; e < l; e++) {
			if (c.is_trivia(e) || c.kind_of(e) !== a) continue;
			let t = c.text_of(e);
			if (t === "import") {
				let t = c.next_non_trivia(e + 1);
				for (; t >= 0 && t < l && (t = u(t), t = c.next_non_trivia(t), !(t < 0));) {
					if (c.kind_of(t) === a && c.text_of(t) === "as" && (t = c.next_non_trivia(t + 1), t >= 0 && c.kind_of(t) === i && (n[t * 3] = s, t = c.next_non_trivia(t + 1))), t >= 0 && c.kind_of(t) === o && c.text_of(t) === ",") {
						t = c.next_non_trivia(t + 1);
						continue;
					}
					break;
				}
				continue;
			}
			if (t === "from") {
				let t = c.next_non_trivia(e + 1);
				t = u(t), t >= 0 && c.kind_of(t) === a && c.text_of(t) === "import" && (e = t);
				continue;
			}
		}
		return {
			tokens: n,
			token_types: r
		};
	}, ["namespace"]),
	S((e, t) => {
		let { tokens: n, token_types: r } = t, i = r.indexOf("identifier"), a = r.indexOf("keyword"), o = r.indexOf("punctuation"), s = r.indexOf("operator");
		if (i < 0 || a < 0 || o < 0) return t;
		let c = r.indexOf("parameter");
		c < 0 && (c = r.length, r.push("parameter"));
		let l = g(e, n, r), u = l.count, d = (e) => {
			let t = 1, r = !0, a = e + 1;
			for (; a < u && t > 0;) {
				if (l.is_trivia(a)) {
					a++;
					continue;
				}
				let e = l.kind_of(a), u = l.text_of(a);
				if (e === o) {
					for (let e of u) if (e === "(" || e === "[") t++;
					else if (e === ")" || e === "]") {
						if (t--, t === 0) return a + 1;
					} else e === "," && t === 1 && (r = !0);
					a++;
					continue;
				}
				t === 1 && r && e === i ? (n[a * 3] = c, r = !1) : e === s && (u === "*" || u === "**") || (r = !1), a++;
			}
			return a;
		};
		for (let e = 0; e < u; e++) {
			if (l.is_trivia(e) || l.kind_of(e) !== a) continue;
			let t = l.text_of(e);
			if (t === "def") {
				let t = l.next_non_trivia(e + 1);
				if (t < 0 || l.kind_of(t) !== i || (t = l.next_non_trivia(t + 1), t < 0 || l.kind_of(t) !== o || !l.text_of(t).startsWith("("))) continue;
				e = d(t) - 1;
				continue;
			}
			if (t === "lambda") {
				let t = !0, r = l.next_non_trivia(e + 1);
				for (; r < u;) {
					if (l.is_trivia(r)) {
						r++;
						continue;
					}
					let e = l.kind_of(r), a = l.text_of(r);
					if (e === s && a === ":") break;
					if (e === o && (a === "," || a === "(" || a === ")")) {
						a === "," && (t = !0), r++;
						continue;
					}
					e === i && t && (n[r * 3] = c, t = !1), r++;
				}
				e = r;
			}
		}
		return {
			tokens: n,
			token_types: r
		};
	}, ["parameter"]),
	S(xe, ["function"])
], Q = e(X), $ = u(Q, Z);
function Se(e) {
	let t = $(e);
	return (e, n) => ae(e, t(e), n);
}
//#endregion
export { Q as grammar, Se as language, X as raw_grammar, Z as reclassifiers, $ as tokenize };
