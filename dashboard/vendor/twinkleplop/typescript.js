import { ALNUM as e, FRAME_BRACKET_BRACE as t, FRAME_BRACKET_BRACKET as n, LETTER as r, always as i, any_of as a, as_claim_producer as o, balanced_parens as s, create_language as c, embed_interleaved as l, enter as u, fallback as d, frame_track as f, goto as p, is_value_only_operator as m, keyword as h, leave as g, make_token_view as _, match as v, on as y, precedence_for as ee, rewrite_types as b, seq as x, tag as S, to as C, to_html as te, type as w, type_span as T } from "@twinkleplop/core";
import { compile as ne, define_grammar as re } from "@twinkleplop/core/compile";
import * as E from "@twinkleplop/core/tokens";
import { BOOLEAN_LITERALS as ie, EMBEDDED_GROUP_TRIGGERS as ae, KEYWORDS as oe, OP_ALL_OUTSIDE_MEMBER as se, REGEX_PRECEDING_KEYWORDS as ce, SPECIAL_VALUES as le, claim_property_scope as ue, class_name_promoter as de, classify_reserved_names as fe, division_keywords as pe, function_body_state as me, function_variable_rules as D, head_division_state as he, head_regex_allow_state as ge, js_common as O, js_frame_spec as k, js_tmpl_common as A, may_embed_groups as _e, member_access_entry as j, operators_after_value as M, paren_group_state as ve, promote_js_const_bindings as ye, promote_js_constants as be, promote_js_namespaces as xe, promote_js_parameters as Se, raw_grammar as N, scan_embedded_groups as P, scan_jsdoc as Ce, scan_tagged_template as we } from "@twinkleplop/javascript";
//#region src/grammar.ts
var Te = [
	"type",
	"interface",
	"enum",
	"namespace",
	"module",
	"declare",
	"abstract",
	"readonly",
	"public",
	"private",
	"protected",
	"override",
	"accessor",
	"as",
	"satisfies",
	"keyof",
	"infer",
	"is",
	"using",
	"implements"
], Ee = [...oe, ...Te].filter((e) => !ce.includes(e)), F = (e) => v(se, E.operator, C(e)), I = (e) => v("!", E.operator, C(e)), L = (e, t, n) => [
	h(ce, C(e)),
	...pe(Ee, t, n),
	h(le, C(t)),
	h(ie, C(t), "boolean")
], R = re({
	name: "typescript",
	states: {
		...N.states,
		decorator: { rules: [v([
			"_",
			"$",
			".",
			e
		], E.decorator), d(g())] },
		identifier: { rules: [I("division"), ...N.states.identifier.rules] },
		identifier_tmpl: { rules: [I("tmpl_division"), ...N.states.identifier_tmpl.rules] },
		function_body: me(L("regex_allow", "division")),
		paren_group: ve(L(null, null)),
		head_regex_allow: ge(L(null, "head_division"), [F(null)]),
		head_division: he(L("head_regex_allow", null), [I(null)]),
		head_identifier: { rules: [I("head_division"), ...N.states.head_identifier.rules] },
		regex_allow: { rules: [
			...O,
			F(null),
			...L(null, "division", "control_head"),
			v("@", E.decorator, u("decorator")),
			v("/", E.regex, u("regex_pattern")),
			v([
				"(",
				"{",
				"["
			], E.punctuation),
			v([
				")",
				"}",
				"]"
			], E.punctuation, p("division")),
			...j("member_access"),
			v([
				";",
				",",
				":"
			], E.punctuation),
			y([
				"_",
				"$",
				r
			], p("identifier_probe"))
		] },
		division: { rules: [
			...O,
			I(null),
			...M("regex_allow", null),
			...L("regex_allow", null, "control_head"),
			v("@", E.decorator, u("decorator")),
			v([
				"(",
				"{",
				"["
			], E.punctuation, p("regex_allow")),
			v("/", E.operator, p("regex_allow")),
			v([
				")",
				"}",
				"]"
			], E.punctuation),
			v([
				";",
				",",
				":"
			], E.punctuation, p("regex_allow")),
			...j("member_access"),
			y([
				"_",
				"$",
				r
			], p("identifier_probe"))
		] },
		tmpl_regex_allow: { rules: [
			...A,
			F(null),
			...L(null, "tmpl_division"),
			v("@", E.decorator, u("decorator")),
			v("}", E.punctuation, g()),
			v("/", E.regex, u("regex_pattern")),
			v("{", E.punctuation, u("tmpl_regex_allow")),
			v(["(", "["], E.punctuation),
			v([")", "]"], E.punctuation, p("tmpl_division")),
			...j("member_access_tmpl"),
			v([
				";",
				",",
				":"
			], E.punctuation),
			y([
				"_",
				"$",
				r
			], p("identifier_probe_tmpl"))
		] },
		tmpl_division: { rules: [
			...A,
			I(null),
			...M("tmpl_regex_allow", null),
			...L("tmpl_regex_allow", null),
			v("@", E.decorator, u("decorator")),
			v("}", E.punctuation, g()),
			v("{", E.punctuation, u("tmpl_regex_allow")),
			v(["(", "["], E.punctuation, p("tmpl_regex_allow")),
			v("/", E.operator, p("tmpl_regex_allow")),
			v([")", "]"], E.punctuation),
			v([
				";",
				",",
				":"
			], E.punctuation, p("tmpl_regex_allow")),
			...j("member_access_tmpl"),
			y([
				"_",
				"$",
				r
			], p("identifier_probe_tmpl"))
		] }
	}
}), z = [
	"if",
	"else",
	"for",
	"while",
	"do",
	"switch",
	"case",
	"break",
	"continue",
	"throw",
	"try",
	"catch",
	"finally",
	"function",
	"class",
	"interface",
	"enum",
	"namespace",
	"module",
	"import",
	"export",
	"return"
], B = f({
	...k,
	brace_kinds: {
		...k.brace_kinds,
		prev_rules: [{
			prev_type: "identifier",
			prev_texts: ["global"],
			kind: "block"
		}, ...k.brace_kinds.prev_rules],
		body_markers: [
			...k.brace_kinds.body_markers,
			{
				type: "keyword",
				text: "namespace",
				kind: "block"
			},
			{
				type: "keyword",
				text: "module",
				kind: "block"
			}
		]
	},
	ternary: {
		qmark: {
			type: "operator",
			text: "?"
		},
		colon_char: ":",
		optional_member_kinds: [
			"class",
			"interface",
			"type_literal",
			"object"
		]
	},
	stmt_flags: [
		{
			name: "var_decl",
			arm: {
				type: "keyword",
				texts: [
					"let",
					"const",
					"var"
				]
			},
			clear: {
				type: "keyword",
				texts: z
			},
			clear_chars: ";",
			clear_on_brace_close: !0
		},
		{
			name: "iface_head",
			arm: {
				type: "keyword",
				texts: ["interface"]
			},
			clear: {
				type: "keyword",
				texts: z.filter((e) => e !== "interface")
			},
			clear_chars: ";",
			clear_on_brace_close: !0
		},
		{
			name: "alias_head",
			arm: {
				type: "keyword",
				texts: ["type"]
			},
			clear: {
				type: "keyword",
				texts: z
			},
			clear_chars: ";",
			clear_on_brace_close: !0
		}
	]
}), De = (e, t) => {
	let { tokens: n, token_types: r } = t, i = r.indexOf("identifier"), a = r.indexOf("keyword"), o = r.indexOf("punctuation"), s = r.indexOf("operator");
	if (i < 0 || a < 0 || o < 0) return t;
	let c = r.indexOf("type");
	c < 0 && (c = r.length, r.push("type"));
	let l = _(e, n, r), u = l.count, d = (e) => {
		let t = 0, r = l.text_of(e);
		for (let e of r) e === "{" ? t++ : e === "}" && t--;
		if (t <= 0) return;
		let a = e + 1;
		for (; a < u && t > 0;) {
			if (l.is_trivia(a)) {
				a++;
				continue;
			}
			let e = l.kind_of(a), r = l.text_of(a);
			if (e === o) {
				for (let e of r) if (e === "{") t++;
				else if (e === "}" && (t--, t === 0)) break;
			} else e === i && (n[a * 3] = c);
			a++;
		}
	};
	for (let e = 0; e < u; e++) {
		if (l.is_trivia(e) || l.kind_of(e) !== a) continue;
		let t = l.text_of(e);
		if (t === "type") {
			let t = l.prev_non_trivia(e - 1), r = t < 0;
			if (!r && t >= 0) {
				let e = l.kind_of(t), n = l.text_of(t);
				e === o && n.length > 0 && (n[n.length - 1] === ";" || n[n.length - 1] === "}") && (r = !0), e === a && (n === "export" || n === "declare") && (r = !0);
			}
			if (!r) continue;
			let s = l.next_non_trivia(e + 1);
			s >= 0 && l.kind_of(s) === i && (n[s * 3] = c);
			continue;
		}
		if (t === "import" || t === "export") {
			let r = l.next_non_trivia(e + 1);
			if (r < 0 || l.kind_of(r) !== a || l.text_of(r) !== "type") continue;
			let u = l.next_non_trivia(r + 1);
			if (u < 0) continue;
			let f = l.kind_of(u), p = l.text_of(u);
			if (f === s && p === "*") continue;
			if (f === o && p.length > 0 && p[0] === "{") {
				d(u);
				continue;
			}
			f === i && t === "import" && (n[u * 3] = c);
			continue;
		}
	}
	return t;
}, Oe = /* @__PURE__ */ "+,-,*,/,%,**,==,!=,===,!==,<=,>=,&&,||,??,?.,+=,-=,*=,/=,%=,&=,|=,^=,&&=,||=,??=,<<,>>,>>>,<<=,>>=,>>>=,**=,++,--".split(","), ke = /* @__PURE__ */ "return.if.else.for.while.do.switch.case.break.continue.throw.try.catch.finally.function.class.interface.enum.namespace.module.let.const.var.import.export.type".split("."), V = [
	"this",
	"void",
	"undefined",
	"null",
	"never",
	"unknown",
	"any",
	"object"
], H = ["top", "block"], U = {
	into: "types",
	value_op_terminators: Oe,
	stmt_keyword_terminators: ke
}, W = T(U), G = T({
	...U,
	brace_exit_on_closer: !0,
	type_terminal_keywords: V
}), K = T({
	...U,
	exit_on_comma: !1,
	brace_exit_on_closer: !0,
	type_terminal_keywords: V
}), Ae = T({
	...U,
	exit_on_qmark: !0
}), q = T({
	...U,
	enter_angle: !0,
	exit_on_comma: !1,
	exit_on_eq: !1,
	verify_generic_args: !0
}), je = T({
	...U,
	enter_angle: !0,
	exit_on_comma: !1,
	exit_on_eq: !1
}), Me = b([
	{
		anchor: {
			type_name: "punctuation",
			value_ends_with: "):",
			ternary_colon: !1
		},
		when: G,
		rewrite: { types: "type" }
	},
	{
		anchor: {
			type_name: "punctuation",
			value: ":",
			ternary_colon: !1
		},
		before: w("punctuation", ")"),
		when: G,
		rewrite: { types: "type" }
	},
	{
		anchor: {
			type_name: "punctuation",
			value_ends_with: ":",
			ternary_colon: !1,
			frame_kinds: ["paren"],
			frame_direct: !0
		},
		when: W,
		rewrite: { types: "type" }
	},
	{
		anchor: {
			type_name: "punctuation",
			value_ends_with: ":",
			ternary_colon: !1,
			frame_kinds: ["class", "interface"],
			frame_direct: !0
		},
		when: W,
		rewrite: { types: "type" }
	},
	{
		anchor: {
			type_name: "punctuation",
			value_ends_with: ":",
			ternary_colon: !1,
			frame_kinds: ["bracket"],
			frame_direct: !0
		},
		when: W,
		rewrite: { types: "type" }
	},
	{
		anchor: {
			type_name: "punctuation",
			value_ends_with: ":",
			ternary_colon: !1,
			frame_kinds: H,
			frame_direct: !0,
			stmt_flags_all: ["var_decl"]
		},
		when: W,
		rewrite: { types: "type" }
	},
	{
		anchor: {
			type_name: "keyword",
			value: "as",
			frame_kinds: ["object"],
			frame_direct: !0
		},
		before: x(a(x(a(w("keyword", [
			"import",
			"export",
			"type"
		]), w("punctuation", ",")), w("punctuation", "{")), w("punctuation", ",")), a(w("identifier"), w("keyword"), w("type"))),
		rewrite: "keyword"
	},
	{
		anchor: {
			type_name: "keyword",
			value: ["as", "satisfies"]
		},
		when: Ae,
		rewrite: { types: "type" }
	},
	{
		anchor: {
			type_name: "keyword",
			value: "extends",
			stmt_flags_all: ["iface_head"]
		},
		when: K,
		rewrite: { types: "type" }
	},
	{
		anchor: {
			type_name: "keyword",
			value: "extends"
		},
		before: x(w("operator", "<"), w("identifier")),
		when: K,
		rewrite: { types: "type" }
	},
	{
		anchor: {
			type_name: "keyword",
			value: "extends"
		},
		before: x(w("punctuation", ","), w("identifier")),
		when: K,
		rewrite: { types: "type" }
	},
	{
		anchor: {
			type_name: "keyword",
			value: "implements"
		},
		when: K,
		rewrite: { types: "type" }
	},
	{
		anchor: {
			type_name: "operator",
			value: "<"
		},
		before: w("identifier"),
		when: q,
		rewrite: { types: "type" }
	},
	{
		anchor: {
			type_name: "operator",
			value: "<"
		},
		before: a(w("operator"), w("keyword"), w("punctuation", [
			"(",
			",",
			"[",
			"{",
			":",
			";"
		])),
		when: x(q, w("operator", ">"), s("(", ")")),
		rewrite: { types: "type" }
	},
	{
		anchor: {
			type_name: "operator",
			value: "<"
		},
		before: w("tag_name"),
		when: je,
		rewrite: { types: "type" }
	},
	{
		anchor: {
			type_name: "operator",
			value: "=",
			stmt_flags_all: ["alias_head"],
			frame_kinds: H,
			frame_direct: !0
		},
		before: w("identifier"),
		when: W,
		rewrite: { types: "type" }
	},
	{
		anchor: {
			type_name: "operator",
			value: "=",
			stmt_flags_all: ["alias_head"],
			frame_kinds: H,
			frame_direct: !0
		},
		before: w("operator", ">"),
		when: W,
		rewrite: { types: "type" }
	}
], { trivia: ["comment"] }), Ne = ee("property"), J = 58, Pe = 44, Y = 46, X = 63, Z = 91, Fe = 93;
function Ie(e, t, n, r) {
	let { input: i, tokens: a } = e, o = e.next_non_trivia(t + 1);
	if (o < 0) return !1;
	let s = a[o * 3 + 1], c = a[o * 3 + 2] - s, l = i.charCodeAt(s);
	if (a[o * 3] === n) return c === 1 && l === J;
	if (a[o * 3] !== r || l !== X) return !1;
	if (c === 2) return i.charCodeAt(s + 1) === J;
	if (c !== 1) return !1;
	let u = e.next_non_trivia(o + 1);
	return u >= 0 && a[u * 3] === n && i.charCodeAt(a[u * 3 + 1]) === J;
}
function Q(e, t, n) {
	return n - t >= 3 && e.charCodeAt(n - 1) === Y && e.charCodeAt(n - 2) === Y && e.charCodeAt(n - 3) === Y;
}
function Le(e, n, r, i, a, o) {
	let { input: s, tokens: c } = e, l = n.frames[r];
	if (l.parent < 0 || n.frames[l.parent].bracket !== t) return !1;
	let u = l.enter_idx;
	if (s.charCodeAt(c[u * 3 + 1]) === Z) {
		let t = e.prev_non_trivia(u - 1);
		if (t >= 0 && c[t * 3] === o && c[t * 3 + 2] - c[t * 3 + 1] === 1 && s.charCodeAt(c[t * 3 + 1]) === X) return !1;
	}
	let d = 1;
	for (let t = i + 1; t < e.count; t++) {
		if (c[t * 3] !== a) continue;
		let n = c[t * 3 + 2];
		for (let r = c[t * 3 + 1]; r < n; r++) {
			let i = s.charCodeAt(r);
			if (i === Z) d++;
			else if (i === Fe && --d === 0) {
				if (r + 1 < n) return s.charCodeAt(r + 1) === J;
				let i = e.next_non_trivia(t + 1);
				return i >= 0 && c[i * 3] === a && s.charCodeAt(c[i * 3 + 1]) === J;
			}
		}
	}
	return !1;
}
var Re = (e, t, r, i, a) => {
	if (a === void 0) return;
	let o = r.indexOf("identifier"), s = r.indexOf("punctuation"), c = r.indexOf("operator");
	if (o < 0 || s < 0 || c < 0) return;
	let l = _(e, t, r), u = l.count, d = a.active_frame;
	if (d.length < u) return;
	let f = -1;
	for (let p = 0; p < u; p++) {
		if (t[p * 3] !== o) continue;
		let u = d[p];
		if (a.frames[u].bracket !== n || !Ie(l, p, s, c)) continue;
		let m = l.prev_non_trivia(p - 1);
		if (m < 0) continue;
		let h = t[m * 3 + 1], g = t[m * 3 + 2];
		if (t[m * 3] === s) {
			let t = e.charCodeAt(g - 1);
			if (t === Z) {
				if (Le(l, a, u, p, s, c)) continue;
			} else if (t !== Pe && !Q(e, h, g)) continue;
		} else if (t[m * 3] !== c || g - h !== 3 || !Q(e, h, g)) continue;
		f < 0 && (f = r.indexOf("property"), f < 0 && (f = r.length, r.push("property"))), i.emit(p, f, Ne);
	}
}, ze = o((e, t, n, r, i) => {
	ue.__claim(e, t, n, r, i), Re(e, t, n, r, i);
});
function Be(e, t, n, r, i, a, o) {
	let s = e.count, c = 1, l = 0;
	for (let u = r + 1; u < s; u++) {
		if (e.is_trivia(u)) continue;
		let r = n[u * 3], s = n[u * 3 + 1], d = n[u * 3 + 2];
		if (r === i) {
			let e = d - s, n = t.charCodeAt(s);
			if (e === 1 && n === 60) c++, o !== null && o.push(u);
			else if (l === 0 && n === 62 && e >= 1 && e <= 3 && Ve(t, s, d)) {
				if (c -= e, o !== null && o.push(u), c <= 0) return u;
			} else if (m(t, s, d)) return -1;
		} else if (r === a) for (let e = s; e < d; e++) {
			let n = t.charCodeAt(e);
			if (n === 123) l++;
			else if (n === 125) {
				if (l === 0) return -1;
				l--;
			} else if (n === 59 && l === 0) return -1;
		}
	}
	return -1;
}
function Ve(e, t, n) {
	for (let r = t + 1; r < n; r++) if (e.charCodeAt(r) !== 62) return !1;
	return !0;
}
function He(e, t, n, r) {
	let i = t, a = n;
	for (; i < a;) {
		let t = i + a >>> 1;
		e[t * 3 + 2] > r ? a = t : i = t + 1;
	}
	return i;
}
function $(e, t, n, r, i) {
	let a = e.count;
	if (r >= a) return -1;
	let o = t.indexOf("<", n[r * 3 + 1]), s = r;
	for (; o >= 0;) {
		if (s = He(n, s, a, o), s >= a) return -1;
		if (n[s * 3 + 1] === o && n[s * 3] === i && n[s * 3 + 2] - o === 1 && !e.is_trivia(s)) return s;
		let r = n[s * 3 + 1];
		o = t.indexOf("<", r > o ? r : n[s * 3 + 2]);
	}
	return -1;
}
var Ue = [
	i(B, "type_claim"),
	i(fe, "shape"),
	S(be, ["constant"]),
	S(xe, ["namespace"]),
	S(b(D, { trivia: ["comment"] }), ["function"]),
	S(ye, ["constant"]),
	S(ze, ["property"]),
	S(Me, ["type"]),
	S(De, ["type"]),
	S((e, t) => {
		let { tokens: n, token_types: r } = t, i = r.indexOf("identifier"), a = r.indexOf("operator"), o = r.indexOf("punctuation");
		if (i < 0 || a < 0 || o < 0) return t;
		let s = r.indexOf("function");
		s < 0 && (s = r.length, r.push("function"));
		let c = _(e, n, r);
		for (let t = $(c, e, n, 0, a); t >= 0; t = $(c, e, n, t + 1, a)) {
			let r = c.prev_non_trivia(t - 1);
			if (r < 0 || c.kind_of(r) !== i) continue;
			let l = Be(c, e, n, t, a, o, null);
			if (l < 0) continue;
			let u = c.next_non_trivia(l + 1);
			u < 0 || c.kind_of(u) !== o || n[u * 3 + 2] === n[u * 3 + 1] || e.charCodeAt(n[u * 3 + 1]) !== 40 || (n[r * 3] = s);
		}
		return t;
	}, ["function"]),
	S(de, ["class_name"]),
	S(Se, ["parameter"]),
	i((e, t) => {
		let { tokens: n, token_types: r } = t, i = r.indexOf("operator"), a = r.indexOf("punctuation");
		if (i < 0 || a < 0) return t;
		let o = r.indexOf("identifier"), s = r.indexOf("type"), c = r.indexOf("class_name"), l = r.indexOf("function"), u = r.indexOf("keyword"), d = r.indexOf("tag_name"), f = _(e, n, r), p = (e) => e === o || e === s || e === c || e === l || e === d, m = (e) => {
			if (e < 0) return !0;
			let t = f.kind_of(e), n = f.text_of(e);
			if (t === a) {
				let e = n.length > 0 ? n[0] : "";
				return e === "(" || e === ")" || e === "{" || e === "}" || e === "[" || e === "]" || e === "," || e === ";" || e === "." || e === ":";
			}
			return t === i ? n === "=" || n === "=>" || n === "?:" || n === "|" || n === "&" || n === ">" || n === ">>" || n === ">>>" || n === "?" || n === "!" : t === u ? n === "extends" || n === "implements" : !1;
		}, h = $(f, e, n, 0, i);
		for (; h >= 0;) {
			let t = f.prev_non_trivia(h - 1);
			if (t < 0 || !p(f.kind_of(t))) {
				h = $(f, e, n, h + 1, i);
				continue;
			}
			let r = [h], o = Be(f, e, n, h, i, a, r);
			if (o < 0) {
				h = $(f, e, n, h + 1, i);
				continue;
			}
			let s = f.next_non_trivia(o + 1);
			if (f.kind_of(t) !== d && !m(s)) {
				h = $(f, e, n, h + 1, i);
				continue;
			}
			for (let e of r) n[e * 3] = a;
			h = $(f, e, n, o + 1, i);
		}
		return t;
	}, "shape"),
	i(l({
		scan: P,
		trigger_types: ae,
		may_match: _e
	}), "embed")
], We = ne(R), Ge = c(We, Ue);
function Ke(e) {
	let t = Ge(e);
	return (e, n) => te(e, t(e), n);
}
//#endregion
export { ue as claim_property_scope, D as function_variable_rules, We as grammar, Ke as language, R as raw_grammar, Ue as reclassifiers, P as scan_embedded_groups, Ce as scan_jsdoc, we as scan_tagged_template, Ge as tokenize, B as ts_frame_track };
