import { C as e, D as t, E as n, O as r, S as i, T as a, _ as o, b as s, n as c, t as l, v as u, w as d, x as f, y as p } from "./verify-CF2G1Bza.js";
var m = 1 << 20, h = new Uint32Array(4096);
function g(e, t, n) {
	let r = t + n.start.length, i = r;
	for (; i <= r + n.max_length && i < e.length;) {
		if (e.startsWith(n.open, i)) {
			let a = n.close + e.slice(r, i) + n.end, o = e.indexOf(a, i + n.open.length);
			return (o < 0 ? e.length : o + a.length) - t;
		}
		let a = e.charCodeAt(i);
		if (a < 33 || a > 126 || n.exclude.includes(e[i])) return 0;
		i++;
	}
	return 0;
}
var _ = [];
function v(e) {
	if (e <= h.length) return h;
	if (e > m) return new Uint32Array(e);
	let t = Math.max(e, 2 * h.length);
	return h = new Uint32Array(Math.min(t, m));
}
function y(e, t, n = null) {
	let { transitions: r, char_maps: i, token_types: a, patterns_by_state: o, fallback_transitions: s, non_ascii_by_state: c, probe_states: l, probe_mask: u, probe_fallbacks: d, boundary_flags: f, run_kinds: p, has_seals: m, seal_flags: h, fallback_seal_flags: y } = t, b = e.length, x = n === null ? v(3 * b) : new Uint32Array(3 * b), S = 0, C = _.pop() ?? new Uint16Array(256), w = 0, T = 0, E = o[0], D = 0, O = 0, k = c[0], A = 0, j = -1, M = 65535, N = -1, P = null, F = null, I = !1;
	for (;;) {
		if (A >= b) {
			if (P === null || !l || !l.has(T)) break;
			let e = d?.get(T);
			if (e !== void 0) A = P.pos, C[P.stack_ptr] = P.state, w = P.stack_ptr + 1, T = e;
			else {
				let e = P.pos << 16 | P.state << 8 | P.rule_idx;
				F === null && (F = /* @__PURE__ */ new Set()), F.add(e), I = !0, A = P.pos, T = P.state, w = P.stack_ptr;
			}
			P = null, E = o[T], D = 128 * T, O = 256 * T * 3, k = c[T];
			continue;
		}
		A > j && (I &&= (F.clear(), !1), j = A);
		let t = e.charCodeAt(A), n = A, a = u ? !!u[T] : !(!l || !l.has(T));
		if (t < 128) {
			let n = 0, s = 65535;
			if (s === 65535 && E) {
				let r = E[t];
				if (r) {
					let t = r.length;
					for (let i = 0; i < t; i++) {
						let t = r[i], a = t.length;
						if (A + a > b) continue;
						let o = t.codes, c = !0;
						for (let t = 1; t < a; t++) if (e.charCodeAt(A + t) !== o[t]) {
							c = !1;
							break;
						}
						if (c) {
							if (t.boundary && A + a < b) {
								let t = e.charCodeAt(A + a);
								if (t >= 97 && t <= 122 || t >= 65 && t <= 90 || t >= 48 && t <= 57 || t === 95 || t === 36) continue;
							}
							if (I && F.has(A << 16 | T << 8 | t.rule_idx)) continue;
							let r = t.delimited ? g(e, A, t.delimited) : a;
							if (r === 0) continue;
							n = r, s = t.rule_idx;
							break;
						}
					}
				}
			}
			let d = s;
			if (d === 65535 && (d = i[D + t]), d !== 65535) {
				if (s === 65535 && f !== void 0 && f[(T << 8) + d] === 1 && A + 1 < b) {
					let t = e.charCodeAt(A + 1);
					(t >= 97 && t <= 122 || t >= 65 && t <= 90 || t >= 48 && t <= 57 || t === 95 || t === 36) && (d = 65535);
				}
				s === 65535 && I && d !== 65535 && F.has(A << 16 | T << 8 | d) && (d = 65535);
			}
			if (d !== 65535) {
				let t = p[(T << 8) + d];
				if (t !== 0 && n === 0 && !I) {
					if (t === 2) {
						for (A++; A < b;) {
							let t = e.charCodeAt(A);
							if (t > 127 || i[D + t] !== d || E !== void 0 && E[t] !== null) break;
							A++;
						}
						continue;
					}
					let n = r[O + 3 * d + 1];
					if (n === M && A === N) A++;
					else {
						let e = 3 * S;
						x[e] = n, x[e + 1] = A, S++, A++;
					}
					for (; A < b;) {
						let t = e.charCodeAt(A);
						if (t > 127 || i[D + t] !== d || E !== void 0 && E[t] !== null) break;
						A++;
					}
					x[3 * (S - 1) + 2] = A, M = n, N = A;
					continue;
				}
				let s = O + 3 * d, f = r[s], g = r[s + 1], _ = r[s + 2], v = T;
				_ === 1 && f !== 65535 || _ === 2 && f !== 65535 ? v = f : _ === 2 && w > 0 ? v = C[w - 1] : f !== 65535 && (v = f);
				let y = u ? !!u[v] : !(!l || !l.has(v));
				if (a && P && !y && (P.resolved_state = v, P.resolved_pos = A), !a && y && (P = {
					pos: A,
					entry_pos: A + (n || 1),
					state: T,
					stack_ptr: w,
					rule_idx: d,
					probe_state: v,
					resolved_state: -1,
					resolved_pos: -1
				}), a || g === 65535) _ === 2 ? _ === 2 && f !== 65535 && n > 0 && (A += n) : A += n || 1;
				else {
					let e = A + (n || 1);
					if (n !== 0 || g !== M || A !== N || m && h[256 * T + d]) {
						let t = 3 * S;
						x[t] = g, x[t + 1] = A, x[t + 2] = e, S++;
					} else x[3 * (S - 1) + 2] = e;
					M = g, N = e, A = e;
				}
				_ === 1 ? (C[w++] = T, T = f, a && P && (P.resolved_state = T, P.resolved_pos = A), E = o[T], D = T << 7, O = 3 * (T << 8), k = c[T]) : _ === 2 ? (f === 65535 ? w > 0 && (T = C[--w]) : T = f, E = o[T], D = T << 7, O = 3 * (T << 8), k = c[T]) : f !== 65535 && (T = f, E = o[T], D = T << 7, O = 3 * (T << 8), k = c[T]), a && !y && P && (A = P.pos, w = P.stack_ptr, _ === 1 && (C[w++] = P.state), P = null, E = o[T], D = T << 7, O = 3 * (T << 8), k = c[T]);
			} else A++;
		} else {
			let e = 65535;
			if (k !== void 0) {
				for (let n = 0; n < k.length; n += 3) if (t >= k[n] && t <= k[n + 1]) {
					e = k[n + 2];
					break;
				}
			}
			if (e !== 65535) {
				let t = O + 3 * e, i = r[t], s = r[t + 1], d = r[t + 2], f = T;
				d === 1 && i !== 65535 || d === 2 && i !== 65535 ? f = i : d === 2 && w > 0 ? f = C[w - 1] : i !== 65535 && (f = i);
				let p = u ? !!u[f] : !(!l || !l.has(f));
				if (!a && p) {
					if (I && F.has(A << 16 | T << 8 | e)) {
						A++;
						continue;
					}
					P = {
						pos: A,
						entry_pos: A + 1,
						state: T,
						stack_ptr: w,
						rule_idx: e,
						probe_state: f,
						resolved_state: -1,
						resolved_pos: -1
					};
				}
				if (a || s === 65535) d !== 2 && A++;
				else {
					let t = A + 1;
					if (m && h[256 * T + e] || s !== M || n !== N) {
						let e = 3 * S;
						x[e] = s, x[e + 1] = A, x[e + 2] = t, S++;
					} else x[3 * (S - 1) + 2] = t;
					M = s, N = t, A = t;
				}
				d === 1 ? (C[w++] = T, T = i, a && P && (P.resolved_state = T, P.resolved_pos = A), E = o[T], D = 128 * T, O = 256 * T * 3, k = c[T]) : d === 2 ? (i === 65535 ? w > 0 && (T = C[--w]) : T = i, E = o[T], D = 128 * T, O = 256 * T * 3, k = c[T]) : i !== 65535 && (T = i, E = o[T], D = 128 * T, O = 256 * T * 3, k = c[T]), a && !p && P && (A = P.pos, w = P.stack_ptr, d === 1 && (C[w++] = P.state), P = null);
			} else if (s) {
				let e = 3 * T, t = s[e], r = s[e + 1], i = s[e + 2], d = T;
				i === 1 && t !== 65535 || i === 2 && t !== 65535 ? d = t : i === 2 && w > 0 ? d = C[w - 1] : t !== 65535 && (d = t);
				let f = u ? !!u[d] : !(!l || !l.has(d));
				if (!a && f) {
					if (I && F.has(A << 16 | T << 8 | 255)) {
						A++;
						continue;
					}
					P = {
						pos: A,
						entry_pos: A + 1,
						state: T,
						stack_ptr: w,
						rule_idx: 255,
						probe_state: d,
						resolved_state: -1,
						resolved_pos: -1
					};
				}
				if (a || r === 65535) i !== 2 && A++;
				else {
					let e = A + 1;
					if (m && y[T] || r !== M || n !== N) {
						let t = 3 * S;
						x[t] = r, x[t + 1] = A, x[t + 2] = e, S++;
					} else x[3 * (S - 1) + 2] = e;
					M = r, N = e, A = e;
				}
				i === 1 ? (C[w++] = T, T = t, a && P && (P.resolved_state = T, P.resolved_pos = A), E = o[T], D = 128 * T, O = 256 * T * 3, k = c[T]) : i === 2 ? (t === 65535 ? w > 0 && (T = C[--w]) : T = t, E = o[T], D = 128 * T, O = 256 * T * 3, k = c[T]) : t !== 65535 && (T = t, E = o[T], D = 128 * T, O = 256 * T * 3, k = c[T]), a && !f && P && (A = P.pos, w = P.stack_ptr, i === 1 && (C[w++] = P.state), P = null);
			} else A++;
		}
	}
	return _.push(C), {
		tokens: x.slice(0, 3 * S),
		token_types: a
	};
}
function b(e, t) {
	let n = x(e.plugins), r = t.indexOf("comment");
	return (t, i) => {
		if (!(r < 0 || t.indexOf("[!") < 0)) return C(t, i, n, r, e.on_error);
	};
}
function x(e) {
	let t = /* @__PURE__ */ new Map();
	for (let n of e) for (let e of n.verbs) {
		if (t.has(e)) throw Error(`annotation: verb "${e}" claimed by multiple plugins`);
		t.set(e, n);
	}
	return t;
}
var S = class extends Error {
	constructor(e, t) {
		super(t), this.kind = e;
	}
};
function C(e, t, n, r, i) {
	let a = t.tokens, o = a.length / 3, s = [], c = [], l = [], u = /* @__PURE__ */ new Map(), d = [], f = null, p = null, m = () => (p === null && (p = ce(a, r)), p), h = (e) => {
		let t = u.get(e);
		return t === void 0 && (t = d.length, d.push(e), u.set(e, t)), t;
	}, g = () => (f === null && (f = G(e)), f), _ = (e, t, n) => {
		i ? i({
			kind: e,
			message: t,
			position: n
		}) : typeof console < "u" && typeof console.warn == "function" && console.warn(`twinkleplop annotation [${e}] at line ${n.line}: ${t}`);
	}, v = (t, n) => {
		let { start: r, end: i, type: a } = t;
		if (!0 !== t.verbatim) return void _("malformed", "overlay verbatim must be true", n);
		if (a !== void 0 && (typeof a != "string" || !ee(a))) return void _("malformed", "verbatim type must be one or more css class tokens", n);
		let o = e.indexOf("\n", r);
		o !== -1 && o < i ? _("malformed", "verbatim range spans a line break", n) : r < i && c.push({
			start: r,
			end: i,
			type: a ?? "",
			marker: n
		});
	}, y = /* @__PURE__ */ new Map(), b = (e, t) => e + "\0" + (t ?? ""), x = (t) => {
		let n = g();
		return {
			start: q(n, t.line),
			end: ae(n, t.line, e.length),
			start_line: t.line,
			end_line: t.line
		};
	}, C = (t, n) => {
		let r = g();
		switch (t.kind) {
			case "wholeLine": return [x(n)];
			case "set": {
				let i = re(t.scope, n, r, e.length);
				if (i === null) throw new S("malformed", "set scope names a line that does not exist");
				let a = se(e, t.anchor, i.start, i.end, m());
				if (a.length === 0) throw new S("anchor_not_found", "set anchor matched zero occurrences");
				let o = [];
				for (let e of a) o.push({
					start: e.start,
					end: e.end,
					start_line: K(r, e.start),
					end_line: K(r, Math.max(e.start, e.end - 1))
				});
				return o;
			}
			case "range": {
				if (t.from === null || t.to === null) throw new S("malformed", "half-open range cannot be resolved outside a pair");
				let i = ie(t.from, t.to, t.inclusive_start, t.inclusive_end, n, n, e, r, m());
				if (i === null) throw new S("anchor_not_found", "anchor not found");
				return [i];
			}
			default: {
				let i = ne(t, n, r, e.length);
				if (i === null) throw new S("malformed", "unable to resolve marker range");
				return [i];
			}
		}
	}, j = (e, t) => {
		let n = M(e, 0, e.length);
		if (n === null) throw new S("malformed", `malformed argument: "${e}"`);
		return C(n, t);
	}, N = (t, n, r, i, a, o, c) => {
		let l;
		try {
			l = t.handle({
				verb: n,
				id: r,
				args: i,
				range: a,
				marker: o,
				standalone: c,
				resolve: (e) => j(e, o)[0],
				resolve_all: (e) => j(e, o)
			});
		} catch (e) {
			return e instanceof S ? _(e.kind, e.message, o) : _("malformed", `plugin "${n}" threw: ${e instanceof Error ? e.message : String(e)}`, o), !0;
		}
		if (!l) return !0;
		if (l.overlays) for (let t of l.overlays) {
			if (t.start < 0 || t.end > e.length) throw RangeError(`annotation: plugin "${n}" emitted an overlay outside the source (${t.start}..${t.end}, source length ${e.length})`);
			"verbatim" in t ? v(t, o) : E(s, h, t);
		}
		if (l.issues) for (let e of l.issues) _(e.kind, e.message, e.position ?? o);
		return !1 !== l.consumed;
	}, P = (t, n, r) => {
		let i = n.marker, a = M(e, n.args_start, n.args_end);
		if (a === null) return _("malformed", `malformed argument: "${e.slice(n.args_start, n.args_end)}"`, i), !1;
		if (a.kind === "range" && (a.from === null || a.to === null)) {
			if (a.from !== null) {
				let e = b(n.verb, n.id), t = y.get(e);
				return t === void 0 && (t = [], y.set(e, t)), t.push({
					marker: i,
					verb: n.verb,
					id: n.id,
					from: a.from,
					inclusive_start: a.inclusive_start,
					standalone: r
				}), !0;
			}
			if (a.to === null) return _("malformed", "range with no anchors", i), !0;
			let o = b(n.verb, n.id), s = y.get(o), c = s && s.length > 0 ? s.pop() : void 0;
			if (c === void 0) return _("unmatched_pair", `unmatched close for "[!${n.verb}${n.id ? "#" + n.id : ""}]"`, i), !0;
			let l = ie(c.from, a.to, c.inclusive_start, a.inclusive_end, c.marker, i, e, g(), m());
			return l === null ? (_("anchor_not_found", "anchor not found", i), !0) : N(t, n.verb, n.id, {
				kind: "range",
				from: c.from,
				to: a.to,
				inclusive_start: c.inclusive_start,
				inclusive_end: a.inclusive_end
			}, l, c.marker, c.standalone);
		}
		let o;
		try {
			o = C(a, i);
		} catch (e) {
			if (e instanceof S) return _(e.kind, e.message, i), !0;
			throw e;
		}
		let s = !0;
		for (let e of o) N(t, n.verb, n.id, a, e, i, r) || (s = !1);
		return s;
	};
	for (let t = 0; t < o; t++) {
		if (a[3 * t] !== r) continue;
		let i = a[3 * t + 1], s = a[3 * t + 2];
		for (; t + 1 < o && a[3 * (t + 1)] === r && a[3 * (t + 1) + 1] === s;) {
			let n = a[3 * (t + 1) + 2];
			if (e.charCodeAt(s - 1) === 10 && !me(e, s, n)) break;
			t++, s = n;
		}
		let c = [], u = i;
		for (; u < s;) {
			let t = k(e, u, s);
			if (t < 0) break;
			if (t > i && e.charCodeAt(t - 1) === 92) {
				u = t + 2;
				continue;
			}
			let r = A(e, t, s, g());
			if (r === null) {
				u = t + 2;
				continue;
			}
			let a = n.get(r.verb);
			a === void 0 ? u = r.marker.end : r.spans_newline ? (_("marker_spans_newline", "marker spans a newline", r.marker), u = r.marker.end) : r.error === null ? (c.push({
				parsed: r,
				plugin: a
			}), u = r.marker.end) : (_(r.error.kind, r.error.message, r.marker), u = r.marker.end);
		}
		if (c.length === 0) continue;
		let d = pe(e, i, s, D(c)), f = [];
		for (let { parsed: t, plugin: n } of c) {
			let r = t.marker, a = d && O(e, g(), r.line, i, s);
			(n.parse === "raw" ? N(n, t.verb, t.id, e.slice(t.raw_start, t.args_end), x(r), r, a) : P(n, t, a)) && f.push({
				start: r.start,
				end: r.end,
				line: r.line
			});
		}
		if (f.length > 0) if (pe(e, i, s, f)) T(l, e, i, s, g());
		else for (let e of f) l.push(e);
	}
	for (let e of y.values()) for (let t of e) _("unmatched_pair", `unmatched open for "[!${t.verb}${t.id ? "#" + t.id : ""}]"`, t.marker);
	if (c.length !== 0) {
		c.sort((e, t) => e.start - t.start || e.end - t.end);
		let e = 0;
		for (let t of c) t.start < e ? _("malformed", "verbatim range overlaps another verbatim range", t.marker) : w(l, t.start, t.end) ? _("malformed", "verbatim range overlaps a hidden marker", t.marker) : (e = t.end, s.push({
			start: t.start,
			end: t.end,
			class_id: h(t.type),
			flags: 2
		}));
	}
	if (s.length !== 0 || l.length !== 0) return ue(s, d, l, e, g);
}
function w(e, t, n) {
	for (let r of e) if (r.start < n && r.end > t) return !0;
	return !1;
}
function T(e, t, n, r, i) {
	let a = K(i, n), o = n;
	for (;;) {
		let n = t.indexOf("\n", o), i = n < 0 || n >= r ? r : n, s = i;
		for (; s > o && t.charCodeAt(s - 1) === 13;) s--;
		if (s > o && e.push({
			start: o,
			end: s,
			line: a
		}), i === r) return;
		o = i + 1, a++;
	}
}
function E(e, t, n) {
	n.start >= n.end || e.push({
		start: n.start,
		end: n.end,
		class_id: t(n.classification),
		flags: +!!n.line_mode
	});
}
function D(e) {
	let t = [];
	for (let n = 0; n < e.length; n++) t.push(e[n].parsed.marker);
	return t;
}
function O(e, t, n, r, i) {
	let a = q(t, n), o = ae(t, n, e.length);
	return !(r > a && fe(e, a, r) || i < o && fe(e, i, o));
}
function k(e, t, n) {
	for (let r = t; r + 1 < n; r++) if (e.charCodeAt(r) === 91 && e.charCodeAt(r + 1) === 33) return r;
	return -1;
}
function A(e, t, n, r) {
	let i = e.length, a = t + 2, o = a;
	if (a >= i || !U(e.charCodeAt(a))) return null;
	for (a++; a < i && W(e.charCodeAt(a));) a++;
	let s = e.slice(o, a), c;
	if (a < i && e.charCodeAt(a) === 35) {
		a++;
		let n = a;
		if (a >= i || !U(e.charCodeAt(a))) return j(0, t, a, r, s, void 0, {
			kind: "malformed",
			message: "expected identifier after `#`"
		});
		for (a++; a < i && W(e.charCodeAt(a));) a++;
		c = e.slice(n, a);
	}
	let l = a, u = a, d = a;
	if (a < i && e.charCodeAt(a) === 32) {
		a++, l = a, d = a;
		let t = !1;
		for (; a < i && a < n;) {
			let r = e.charCodeAt(a);
			if (r === 10) break;
			if (r === 92 && a + 1 < n && e.charCodeAt(a + 1) !== 10) a += 2;
			else if (t) r === 34 && (t = !1), a++;
			else if (r !== 34) {
				if (r === 93) break;
				a++;
			} else t = !0, a++;
		}
		for (u = a; l < u;) {
			let t = e.charCodeAt(l);
			if (t !== 32 && t !== 9 && t !== 13) break;
			l++;
		}
		for (; u > l;) {
			let t = e.charCodeAt(u - 1);
			if (t !== 32 && t !== 9 && t !== 13) break;
			u--;
		}
	}
	return a >= i || a >= n || e.charCodeAt(a) !== 93 ? a < i && e.charCodeAt(a) === 10 ? j(0, t, a, r, s, c, {
		kind: "marker_spans_newline",
		message: "marker not closed before newline"
	}) : null : (a++, {
		verb: s,
		id: c,
		args_start: l,
		args_end: u,
		raw_start: d,
		marker: {
			start: t,
			end: a,
			line: K(r, t)
		},
		spans_newline: !1,
		error: null
	});
}
function j(e, t, n, r, i, a, o) {
	return {
		verb: i,
		id: a,
		args_start: n,
		args_end: n,
		raw_start: n,
		marker: {
			start: t,
			end: n,
			line: K(r, t)
		},
		spans_newline: o.kind === "marker_spans_newline",
		error: o
	};
}
function M(e, t, n) {
	if (t >= n) return { kind: "bare" };
	if (n - t === 3 && e.charCodeAt(t) === 42 && e.charCodeAt(t + 1) === 42 && e.charCodeAt(t + 2) === 42) return { kind: "wholeLine" };
	let r = e.charCodeAt(t);
	if (r === 43) {
		let r = H(e, t + 1, n);
		return r === null || r < 1 ? null : {
			kind: "lineCount",
			count: r
		};
	}
	return r === 58 ? N(e, t + 1, n) : r === 61 ? P(e, t + 1, n) : I(e, t, n);
}
function N(e, t, n) {
	let r = B(e, "...", t, n);
	if (r >= 0) {
		let i = H(e, t, r), a = H(e, r + 3, n);
		return i === null || a === null || i < 1 || a < i ? null : {
			kind: "lineRef",
			from: i,
			to: a,
			inclusive: !0
		};
	}
	let i = B(e, "..", t, n);
	if (i < 0) {
		let r = H(e, t, n);
		return r === null || r < 1 ? null : {
			kind: "lineRef",
			from: r
		};
	}
	let a = H(e, t, i), o = H(e, i + 2, n);
	return a === null || o === null || a < 1 || o < a ? null : {
		kind: "lineRef",
		from: a,
		to: o,
		inclusive: !1
	};
}
function P(e, t, n) {
	let r = z(e, t, n), i = L(e, r, n);
	if (i === null || (r = z(e, i.next, n), i.anchor.kind === "wildcard")) return null;
	if (r === n) return {
		kind: "set",
		anchor: i.anchor
	};
	let a = F(e, r, n);
	return a === null ? null : {
		kind: "set",
		anchor: i.anchor,
		scope: a
	};
}
function F(e, t, n) {
	let r = e.charCodeAt(t);
	if (r === 43) {
		let r = H(e, t + 1, n);
		return r === null || r < 1 ? null : {
			kind: "lineCount",
			count: r
		};
	}
	if (r !== 58) return null;
	if (n - t === 2 && e.charCodeAt(t + 1) === 42) return { kind: "all" };
	let i = N(e, t + 1, n);
	return i === null || i.kind !== "lineRef" ? null : i;
}
function I(e, t, n) {
	let r, i = z(e, t, n), a = null;
	if (i < n && e.charCodeAt(i) !== 46) {
		let t = L(e, i, n);
		if (t === null) return null;
		a = t.anchor, i = t.next;
	}
	if (i = z(e, i, n), i + 3 <= n && e.startsWith("...", i)) r = !0, i += 3;
	else {
		if (!(i + 2 <= n && e.startsWith("..", i))) return null;
		r = !1, i += 2;
	}
	i = z(e, i, n);
	let o = null, s = r;
	if (i < n) {
		let t = L(e, i, n);
		if (t === null) return null;
		o = t.anchor, i = t.next;
	}
	return i = z(e, i, n), i !== n || a === null && o === null ? null : {
		kind: "range",
		from: a,
		to: o,
		inclusive_start: a === null ? s : r,
		inclusive_end: o === null ? r : s
	};
}
function L(e, t, n) {
	if (t >= n) return null;
	let r = e.charCodeAt(t);
	if (r === 42) return {
		anchor: { kind: "wildcard" },
		next: t + 1
	};
	if (r === 34) return R(e, t, n);
	if (V(r)) {
		let r = t;
		for (; r < n && V(e.charCodeAt(r));) r++;
		return {
			anchor: {
				kind: "word",
				value: e.slice(t, r)
			},
			next: r
		};
	}
	return null;
}
function R(e, t, n) {
	let r = t + 1, i = "", a = r;
	for (; r < n;) {
		let t = e.charCodeAt(r);
		if (t === 34) return r > a && (i += e.slice(a, r)), {
			anchor: {
				kind: "literal",
				value: i
			},
			next: r + 1
		};
		if (t === 92) {
			if (r + 1 >= n) return null;
			let t = e.charCodeAt(r + 1);
			if (t !== 34 && t !== 92) return null;
			r > a && (i += e.slice(a, r)), i += String.fromCharCode(t), r += 2, a = r;
			continue;
		}
		r++;
	}
	return null;
}
function z(e, t, n) {
	for (; t < n && e.charCodeAt(t) === 32;) t++;
	return t;
}
function B(e, t, n, r) {
	let i = e.indexOf(t, n);
	return i < 0 || i + t.length > r ? -1 : i;
}
function V(e) {
	return e >= 48 && e <= 57 || e >= 65 && e <= 90 || e >= 97 && e <= 122 || e === 95;
}
function H(e, t, n) {
	if (t >= n) return null;
	let r = 0;
	for (let i = t; i < n; i++) {
		let t = e.charCodeAt(i);
		if (t < 48 || t > 57) return null;
		r = 10 * r + (t - 48);
	}
	return r;
}
function U(e) {
	return e >= 65 && e <= 90 || e >= 97 && e <= 122;
}
function W(e) {
	return U(e) || e >= 48 && e <= 57 || e === 95 || e === 45;
}
function ee(e) {
	let t = e.length;
	if (t === 0) return !1;
	let n = 0;
	for (let r = 0; r <= t; r++) {
		let i = r < t ? e.charCodeAt(r) : 32;
		if (i !== 32) {
			if (!(i >= 128 || i >= 48 && i <= 57 || i >= 65 && i <= 90 || i >= 97 && i <= 122 || i === 45 || i === 95)) return !1;
		} else {
			if (r === n || e.charCodeAt(n) >= 48 && e.charCodeAt(n) <= 57) return !1;
			n = r + 1;
		}
	}
	return !0;
}
function G(e) {
	let t = 1;
	for (let n = 0; n < e.length; n++) e.charCodeAt(n) === 10 && t++;
	let n = new Int32Array(t), r = 1;
	n[0] = 0;
	for (let t = 0; t < e.length; t++) e.charCodeAt(t) === 10 && (n[r++] = t + 1);
	return n;
}
function K(e, t) {
	let n = 0, r = e.length - 1;
	for (; n < r;) {
		let i = n + r + 1 >>> 1;
		e[i] <= t ? n = i : r = i - 1;
	}
	return n + 1;
}
function te(e, t, n) {
	return t >= e.length ? n : e[t];
}
function ne(e, t, n, r) {
	let i = n.length, a, o;
	switch (e.kind) {
		case "bare":
			a = t.line, o = t.line;
			break;
		case "lineCount":
			if (a = t.line + 1, o = Math.min(i, t.line + e.count), a > i) return {
				start: 0,
				end: 0,
				start_line: t.line,
				end_line: t.line
			};
			break;
		case "lineRef":
			if (e.from > i) return null;
			if (e.to === void 0) a = e.from, o = e.from;
			else if (e.inclusive) a = e.from, o = Math.min(i, e.to);
			else if (a = e.from + 1, o = Math.min(i, e.to - 1), o < a) return {
				start: 0,
				end: 0,
				start_line: t.line,
				end_line: t.line
			};
			break;
		default: return null;
	}
	return {
		start: n[a - 1],
		end: te(n, o, r),
		start_line: a,
		end_line: o
	};
}
function re(e, t, n, r) {
	if (e === void 0) return {
		start: q(n, t.line),
		end: ae(n, t.line, r)
	};
	if (e.kind === "all") return {
		start: 0,
		end: r
	};
	let i = ne(e, t, n, r);
	return i === null ? null : {
		start: i.start,
		end: i.end
	};
}
function ie(e, t, n, r, i, a, o, s, c) {
	if (e.kind === "wildcard" && t.kind === "wildcard") return null;
	let l = q(s, i.line), u = ae(s, i.line, o.length), d = q(s, a.line), f = ae(s, a.line, o.length), p = e.kind === "wildcard" ? null : oe(o, e, l, u, c);
	if (e.kind !== "wildcard" && p === null) return null;
	let m = t.kind === "wildcard" ? null : oe(o, t, p !== null && i.line === a.line ? p.end : d, f, c);
	if (t.kind !== "wildcard" && m === null) return null;
	let h, g;
	return h = e.kind === "wildcard" ? l : n ? p.start : p.end, g = t.kind === "wildcard" ? f : r ? m.end : m.start, g < h && (g = h), {
		start: h,
		end: g,
		start_line: K(s, h),
		end_line: K(s, Math.max(h, g - 1))
	};
}
function q(e, t) {
	return e[t - 1];
}
function ae(e, t, n) {
	return t < e.length ? e[t] - 1 : n;
}
function oe(e, t, n, r, i) {
	if (t.kind === "wildcard") return null;
	let a = t.value;
	if (a.length === 0) return null;
	let o = n;
	for (; o + a.length <= r;) {
		let n = e.indexOf(a, o);
		if (n < 0 || n + a.length > r) return null;
		let s = le(i, n);
		if (!(s >= 0)) {
			if (t.kind === "word") {
				let t = n === 0 || !V(e.charCodeAt(n - 1)), r = n + a.length, i = r >= e.length || !V(e.charCodeAt(r));
				if (!t || !i) {
					o = n + 1;
					continue;
				}
			}
			return {
				start: n,
				end: n + a.length
			};
		}
		o = s;
	}
	return null;
}
function se(e, t, n, r, i) {
	let a = [], o = n;
	for (; o < r;) {
		let n = oe(e, t, o, r, i);
		if (n === null) break;
		a.push(n), o = Math.max(n.end, n.start + 1);
	}
	return a;
}
function ce(e, t) {
	let n = 0;
	for (let r = 0; r < e.length; r += 3) e[r] === t && n++;
	let r = new Uint32Array(2 * n), i = 0;
	for (let n = 0; n < e.length; n += 3) e[n] === t && (r[i++] = e[n + 1], r[i++] = e[n + 2]);
	return r;
}
function le(e, t) {
	if (e.length === 0) return -1;
	let n = 0, r = e.length / 2 - 1;
	for (; n <= r;) {
		let i = n + r >>> 1;
		e[2 * i] <= t ? n = i + 1 : r = i - 1;
	}
	if (r < 0) return -1;
	let i = e[2 * r + 1];
	return t < i ? i : -1;
}
function ue(e, t, n, r, i) {
	e.sort((e, t) => e.start - t.start || e.end - t.end);
	let a = new Uint32Array(4 * e.length);
	for (let t = 0; t < e.length; t++) {
		let n = e[t];
		a[4 * t] = n.start, a[4 * t + 1] = n.end, a[4 * t + 2] = n.class_id, a[4 * t + 3] = n.flags;
	}
	n.sort((e, t) => e.start - t.start);
	let o = new Uint32Array(2 * n.length);
	for (let e = 0; e < n.length; e++) o[2 * e] = n[e].start, o[2 * e + 1] = n[e].end;
	return {
		ranges: a,
		classifications: t,
		skip_ranges: o,
		elided_lines: de(r, n, i())
	};
}
function de(e, t, n) {
	let r = n.length, i = new Uint8Array(r), a = /* @__PURE__ */ new Map();
	for (let e of t) {
		let t = a.get(e.line);
		t === void 0 && (t = [], a.set(e.line, t)), t.push(e);
	}
	for (let [t, o] of a) {
		let a = t < r ? n[t] - 1 : e.length, s = !1, c = !1, l = n[t - 1];
		o.sort((e, t) => e.start - t.start);
		for (let t = 0; t < o.length; t++) {
			let n = o[t];
			fe(e, l, n.start) && (s = !0, c = !0), fe(e, n.start, n.end) && (s = !0), l = n.end;
		}
		fe(e, l, a) && (s = !0, c = !0), s && !c && (i[t - 1] = 1);
	}
	return i;
}
function fe(e, t, n) {
	for (let r = t; r < n; r++) {
		let t = e.charCodeAt(r);
		if (t !== 32 && t !== 9 && t !== 13) return !0;
	}
	return !1;
}
function pe(e, t, n, r) {
	let i = t;
	for (let t = 0; t < r.length; t++) {
		let n = r[t];
		if (he(e, i, n.start)) return !1;
		i = n.end;
	}
	return !he(e, i, n);
}
function me(e, t, n) {
	for (let r = t; r < n; r++) if (e.charCodeAt(r) === 10) return !1;
	return !he(e, t, n);
}
function he(e, t, n) {
	for (let r = t; r < n; r++) {
		let t = e.charCodeAt(r);
		if (t >= 48 && t <= 57 || t >= 65 && t <= 90 || t >= 97 && t <= 122 || t === 95 || t >= 128) return !0;
	}
	return !1;
}
function ge(e, t, n) {
	if (!Array.isArray(t)) throw TypeError("overlays must be an array");
	let r = G(e), i = [], a = [];
	if (n !== void 0) {
		let { ranges: t, classifications: o, skip_ranges: s } = n;
		for (let e = 0; e < t.length; e += 4) i.push({
			start: t[e],
			end: t[e + 1],
			cls: o[t[e + 2]],
			flags: t[e + 3],
			index: -1
		});
		for (let t = 0; t < s.length; t += 2) Oe(a, e, r, s[t], s[t + 1], -1);
	}
	for (let n = 0; n < t.length; n++) {
		let o = t[n];
		switch (ye(o, n)) {
			case "range": {
				let { start: t, end: a } = Se(o, n, e, r), s = Ee(o.class, n);
				t < a && i.push({
					start: t,
					end: a,
					cls: s,
					flags: 0,
					index: n
				});
				break;
			}
			case "line": {
				let t = we(o.line, n, "line", r.length);
				i.push({
					start: r[t - 1],
					end: De(r, t, e.length),
					cls: Ee(o.class, n),
					flags: 1,
					index: n
				});
				break;
			}
			case "lines": {
				let t = Ee(o.class, n);
				for (let a of Te(o.lines, n, r.length)) i.push({
					start: r[a - 1],
					end: De(r, a, e.length),
					cls: t,
					flags: 1,
					index: n
				});
				break;
			}
			case "hide": {
				let { start: t, end: i } = Se(o, n, e, r);
				Oe(a, e, r, t, i, n);
				break;
			}
			case "verbatim": {
				let { start: t, end: a } = Se(o, n, e, r), s = o.type === void 0 ? "" : Ee(o.type, n, "type"), c = e.indexOf("\n", t);
				if (c !== -1 && c < a) throw RangeError(`overlays[${n}] is a verbatim range that spans a line break`);
				t < a && i.push({
					start: t,
					end: a,
					cls: s,
					flags: 2,
					index: n
				});
				break;
			}
		}
	}
	return be(i, a), ke(e, r, i, a, n);
}
function _e(e, t, n) {
	if (n !== void 0 && n.length !== 0) {
		let r = ge(e, n, t.overlays);
		if (r.ranges.length !== 0 || r.skip_ranges.length !== 0) return r;
	}
	return t.overlays;
}
var ve = new Set([
	"start",
	"end",
	"class",
	"line",
	"lines",
	"hide",
	"verbatim",
	"type"
]);
function ye(e, t) {
	if (typeof e != "object" || !e || Array.isArray(e)) throw TypeError(`overlays[${t}] must be an object`);
	let n = /* @__PURE__ */ new Set();
	for (let r of Object.keys(e)) if (e[r] !== void 0) {
		if (!ve.has(r)) throw TypeError(`overlays[${t}] has an unknown field "${r}"`);
		n.add(r);
	}
	if (xe(n, "start", "end", "class")) return "range";
	if (xe(n, "line", "class")) return "line";
	if (xe(n, "lines", "class")) return "lines";
	if (xe(n, "start", "end", "hide")) {
		if (!0 !== e.hide) throw TypeError(`overlays[${t}].hide must be true`);
		return "hide";
	}
	if (xe(n, "start", "end", "verbatim") || xe(n, "start", "end", "verbatim", "type")) {
		if (!0 !== e.verbatim) throw TypeError(`overlays[${t}].verbatim must be true`);
		return "verbatim";
	}
	throw TypeError(`overlays[${t}] must be { start, end, class }, { line, class }, { lines, class }, { start, end, hide: true } or { start, end, verbatim: true, type? }`);
}
function be(e, t) {
	let n = [];
	for (let t of e) 2 & t.flags && n.push(t);
	if (n.length === 0) return;
	n.sort((e, t) => e.start - t.start || e.end - t.end);
	let r = n[0];
	for (let e = 1; e < n.length; e++) {
		let t = n[e];
		if (t.start < r.end) {
			let e = t.index >= 0 ? t.index : r.index;
			if (e >= 0) throw RangeError(`overlays[${e}] is a verbatim range that overlaps another verbatim range`);
		}
		t.end > r.end && (r = t);
	}
	for (let e of n) for (let n of t) if (!(n.start >= e.end || n.end <= e.start)) {
		if (e.index >= 0) throw RangeError(`overlays[${e.index}] is a verbatim range that overlaps a hidden range`);
		if (n.index >= 0) throw RangeError(`overlays[${n.index}] is a hidden range that overlaps a verbatim range`);
	}
}
function xe(e, ...t) {
	if (e.size !== t.length) return !1;
	for (let n of t) if (!e.has(n)) return !1;
	return !0;
}
function Se(e, t, n, r) {
	let i = Ce(e.start, t, "start", n, r), a = Ce(e.end, t, "end", n, r);
	if (a < i) throw RangeError(`overlays[${t}].end (${a}) is before its start (${i})`);
	return {
		start: i,
		end: a
	};
}
function Ce(e, t, n, r, i) {
	if (typeof e == "number") {
		if (!Number.isInteger(e)) throw RangeError(`overlays[${t}].${n} must be an integer offset`);
		if (e < 0 || e > r.length) throw RangeError(`overlays[${t}].${n} offset ${e} is outside 0..${r.length}`);
		return e;
	}
	if (typeof e != "object" || !e) throw TypeError(`overlays[${t}].${n} must be an offset or { line, character }`);
	let a = e, o = we(a.line, t, `${n}.line`, i.length), s = a.character, c = De(i, o, r.length) - i[o - 1], l = o < i.length ? c - 1 : c;
	if (typeof s != "number" || !Number.isInteger(s)) throw RangeError(`overlays[${t}].${n}.character must be an integer`);
	if (s < 0 || s > l) throw RangeError(`overlays[${t}].${n}.character ${s} is outside 0..${l} on line ${o}`);
	return i[o - 1] + s;
}
function we(e, t, n, r) {
	if (typeof e != "number" || !Number.isInteger(e)) throw RangeError(`overlays[${t}].${n} must be an integer line number`);
	if (e < 1 || e > r) throw RangeError(`overlays[${t}].${n} ${e} is outside 1..${r}`);
	return e;
}
function Te(e, t, n) {
	if (!Array.isArray(e)) throw TypeError(`overlays[${t}].lines must be an array`);
	let r = /* @__PURE__ */ new Set(), i = [], a = (e) => {
		r.has(e) || (r.add(e), i.push(e));
	};
	for (let r of e) {
		if (Array.isArray(r)) {
			if (r.length !== 2) throw TypeError(`overlays[${t}].lines pairs must be [from, to]`);
			let e = we(r[0], t, "lines[from]", n), i = we(r[1], t, "lines[to]", n);
			if (i < e) throw RangeError(`overlays[${t}].lines pair [${e}, ${i}] runs backwards`);
			for (let t = e; t <= i; t++) a(t);
			continue;
		}
		a(we(r, t, "lines", n));
	}
	return i;
}
function Ee(e, t, n = "class") {
	if (typeof e != "string" || !ee(e)) throw TypeError(`overlays[${t}].${n} must be one or more css class tokens separated by single spaces`);
	return e;
}
function De(e, t, n) {
	return t < e.length ? e[t] : n;
}
function Oe(e, t, n, r, i, a) {
	if (r >= i) return;
	let o = K(n, r), s = K(n, i - 1);
	for (let c = o; c <= s; c++) {
		let o = n[c - 1], s = c < n.length ? n[c] - 1 : t.length, l = r > o ? r : o, u = i < s ? i : s;
		l < u && e.push({
			start: l,
			end: u,
			line: c,
			index: a
		});
	}
}
function ke(e, t, n, r, i) {
	n.sort((e, t) => e.start - t.start || e.end - t.end || e.flags - t.flags || (e.cls < t.cls ? -1 : +(e.cls > t.cls)));
	let a = i === void 0 ? [] : i.classifications.slice(), o = /* @__PURE__ */ new Map();
	for (let e = 0; e < a.length; e++) o.set(a[e], e);
	let s = new Uint32Array(4 * n.length);
	for (let e = 0; e < n.length; e++) {
		let t = n[e], r = o.get(t.cls);
		r === void 0 && (r = a.length, a.push(t.cls), o.set(t.cls, r)), s[4 * e] = t.start, s[4 * e + 1] = t.end, s[4 * e + 2] = r, s[4 * e + 3] = t.flags;
	}
	r.sort((e, t) => e.start - t.start || e.end - t.end);
	let c = [];
	for (let e of r) {
		let t = c.length === 0 ? null : c[c.length - 1];
		t !== null && e.start <= t.end && e.line === t.line ? e.end > t.end && (t.end = e.end) : c.push({
			start: e.start,
			end: e.end,
			line: e.line,
			index: e.index
		});
	}
	let l = new Uint32Array(2 * c.length);
	for (let e = 0; e < c.length; e++) l[2 * e] = c[e].start, l[2 * e + 1] = c[e].end;
	return {
		ranges: s,
		classifications: a,
		skip_ranges: l,
		elided_lines: de(e, c, t)
	};
}
var Ae = Array(128);
for (let e = 0; e < 128; e++) Ae[e] = String.fromCharCode(e);
Ae[38] = "&amp;", Ae[60] = "&lt;", Ae[62] = "&gt;", Ae[34] = "&quot;", Ae[39] = "&#39;";
var je = new Uint8Array(63);
je[10] = 1, je[34] = 2, je[38] = 2, je[39] = 2, je[60] = 2, je[62] = 2;
var Me = "</span></span>\n<span class=\"l\">", Ne = [], Pe = [];
for (let e = 0; e <= 32; e++) Ne.push(Me + " ".repeat(e));
for (let e = 0; e <= 8; e++) Pe.push(Me + "	".repeat(e));
var Fe = [], Ie = [], Le = [];
for (let e = 0; e < 256; e++) Fe.push(""), Ie.push("<span class=\"tok \">"), Le.push("</span><span class=\"tok \">");
var Re = {
	scan: je,
	max: 62,
	table: Ae,
	char_cls: Array(8192).fill(null),
	char_open: Array(8192).fill(""),
	char_swap: Array(8192).fill("")
}, ze = /* @__PURE__ */ new Map();
function Be(e) {
	if (e === void 0) return Re;
	let t = typeof e == "object" && !!e && Object.getPrototypeOf(e);
	if (t !== Object.prototype && t !== null) throw TypeError("escape must be a plain object mapping characters to replacement text");
	let n = Object.keys(e);
	if (n.length === 0) return Re;
	let r = "", i = 62;
	for (let t of n) {
		let n = t.charCodeAt(0);
		if (t.length !== 1 || n >= 55296 && n <= 57343) throw TypeError(`escape keys must be one UTF-16 code unit that is not a surrogate, got ${JSON.stringify(t)}`);
		if (n === 10 || n === 32 || n === 9) throw TypeError("escape cannot replace line breaks, spaces or tabs");
		let a = e[t];
		if (typeof a != "string") throw TypeError(`escape[${JSON.stringify(t)}] must be a string`);
		n > i && (i = n), r += t + a.length + ":" + a;
	}
	let a = ze.get(r);
	if (a !== void 0) return a;
	let o = new Uint8Array(i + 1);
	o.set(je);
	let s = Ae.slice();
	for (let e = s.length; e <= i; e++) s.push("");
	for (let t of n) {
		let n = t.charCodeAt(0);
		o[n] = 2, s[n] = e[t];
	}
	let c = {
		scan: o,
		max: i,
		table: s,
		char_cls: Array(8192).fill(null),
		char_open: Array(8192).fill(""),
		char_swap: Array(8192).fill("")
	};
	return ze.size >= 16 && ze.clear(), ze.set(r, c), c;
}
function Ve(e, t, n = {}) {
	let r = _e(e, t, n.overlays), i = Be(n.escape);
	if (n.structure === "inline") return We(e, t, r, n, i, "", "");
	let { class_name: a = "twinkleplop" } = n;
	return We(e, t, r, n, i, rt(Ue(ft(a, 0, a.length, i), n, r), n.attributes, i) + "<code>", "</code></pre>");
}
function He(e, t, n = {}) {
	if (n.structure === "inline") throw TypeError("to_parts renders a block, structure \"inline\" has no <pre> to split");
	let r = _e(e, t, n.overlays), i = Be(n.escape), { class_name: a = "twinkleplop" } = n;
	return {
		attributes: it(Ue(a, n, r), n.attributes),
		body: We(e, t, r, n, i, "<code>", "</code>")
	};
}
function Ue(e, t, n) {
	return n === void 0 || !1 === t.has_classes ? e : at(e, dt(n.ranges, n.classifications));
}
function We(e, t, n, r, i, a, o) {
	if (n !== void 0) return pt(e, t, n, r, i, a, o);
	let { tokens: s, token_types: c } = t, l = !!r.line_numbers, u = r.structure === "inline", d = u ? void 0 : r.line, f = r.token, p = !u && d === void 0 && !l, m = u ? "<br>" : p ? "</span>\n<span class=\"l\">" : "</span>\n", h = u ? "</span><br>" : p ? Me : "</span></span>\n", g = Xe(r.whitespace), _ = Ze(r.indent_guides), v = g !== 0 || _ !== 0, y = i.scan, b = i.max, x = i.table, S = i.char_cls, C = i.char_open, w = i.char_swap, T = a, E = u ? 1 : Ke(r.line_numbers), D = E, O = null, k = "", A = "";
	function j() {
		if (u || p) return;
		if (d === void 0) return void (T += Ge(D, l));
		let e = D - E + 1, t = lt(d(e, e), "line", i);
		T += t === null ? Ge(D, l) : wt(D, l, "l" + t.cls, t.attrs);
	}
	function M() {
		O !== null && (T += "</span>", O = null);
	}
	function N(e) {
		e !== O && (e === null ? M() : (T += O === null ? k : A, O = e));
	}
	function P(t, n, r) {
		if (t >= n) return;
		let i = t;
		for (; i < n;) {
			let t = e.charCodeAt(i);
			if (t <= b && y[t] !== 0) break;
			i++;
		}
		if (i === n) return N(r), void (T += e.substring(t, n));
		F(t, i, n, r);
	}
	function F(t, n, r, i) {
		let a = t;
		for (let t = n; t < r; t++) {
			let n = e.charCodeAt(t);
			if (n > b) continue;
			let r = y[n];
			r !== 0 && (r === 2 ? (N(i), t > a && (T += e.substring(a, t)), T += x[n], a = t + 1) : (t > a && (N(i), T += e.substring(a, t)), O === null ? T += m : (T += h, O = null), D++, j(), a = t + 1));
		}
		r > a && (N(i), T += e.substring(a, r));
	}
	function I(t, n) {
		M();
		let r = t, i = t;
		for (; i < n;) {
			let t = e.charCodeAt(i);
			if (t === 32 || t === 9) {
				i > r && P(r, i, null);
				let t = i + 1;
				for (; t < n;) {
					let n = e.charCodeAt(t);
					if (n !== 32 && n !== 9) break;
					t++;
				}
				T += tt(e, i, t, g, _), i = t, r = t;
				continue;
			}
			t === 10 ? (i > r && P(r, i, null), T += m, D++, j(), i++, r = i) : i++;
		}
		n > r && P(r, n, null);
	}
	function L(t, n) {
		let r = n - t;
		if (r === 0) return T += Me, !0;
		let i = e.charCodeAt(t);
		if (i === 32) {
			if (r > 32) return !1;
			for (let r = t + 1; r < n; r++) if (e.charCodeAt(r) !== 32) return !1;
			return T += Ne[r], !0;
		}
		if (i === 9) {
			if (r > 8) return !1;
			for (let r = t + 1; r < n; r++) if (e.charCodeAt(r) !== 9) return !1;
			return T += Pe[r], !0;
		}
		return !1;
	}
	p ? T += "<span class=\"l\">" : j();
	let R = 0;
	for (let t = 0; t < s.length; t += 3) {
		let n = s[t], r = c[n], a = s[t + 1], o = s[t + 2];
		if (n < 256 ? (Fe[n] !== r && (Fe[n] = r, Ie[n] = `<span class="tok ${r}">`, Le[n] = "</span>" + Ie[n]), k = Ie[n], A = Le[n]) : (k = `<span class="tok ${r}">`, A = "</span>" + k), a > R && (v ? I(R, a) : O !== null && a === R + 1 && e.charCodeAt(R) === 32 ? (T += "</span> ", O = null) : p && O !== null && e.charCodeAt(R) === 10 && L(R + 1, a) ? (O = null, D++) : P(R, a, null)), f !== void 0) {
			let e = lt(f(r, a, o), "token", i);
			if (e !== null) {
				M(), k = ut(r, e), P(a, o, r), M(), R = o;
				continue;
			}
		}
		if (o - a === 1 && n < 64) {
			let t = e.charCodeAt(a);
			if (t < 128 && t !== 10) {
				if (r === O) T += x[t];
				else {
					let e = n << 7 | t;
					S[e] !== r && (S[e] = r, C[e] = `<span class="tok ${r}">` + x[t], w[e] = "</span>" + C[e]), T += O === null ? C[e] : w[e], O = r;
				}
				R = o;
				continue;
			}
		}
		let l = a;
		for (; l < o;) {
			let t = e.charCodeAt(l);
			if (t <= b && y[t] !== 0) break;
			l++;
		}
		l === o ? a < o && (r !== O && (T += O === null ? k : A, O = r), T += e.substring(a, o)) : F(a, l, o, r), R = o;
	}
	return R < e.length && (v ? I(R, e.length) : P(R, e.length, null)), M(), u || (T += "</span>" + o), T;
}
function Ge(e, t) {
	return t ? `<span class="l"><span class="ln">${e}</span>` : "<span class=\"l\">";
}
function Ke(e) {
	if (typeof e != "object" || !e) return 1;
	let t = e.start;
	if (t === void 0) return 1;
	if (typeof t != "number" || !Number.isInteger(t)) throw RangeError(`line_numbers.start must be a finite integer, got ${String(t)}`);
	return t;
}
var qe = 1, Je = 2, Ye = 4;
function Xe(e) {
	switch (e) {
		case void 0: return 0;
		case "all": return 5 | Je;
		case "boundary": return qe | Je;
		case "leading": return qe;
		case "trailing": return Je;
	}
	throw TypeError(`whitespace must be "all", "boundary", "leading" or "trailing", got ${String(e)}`);
}
function Ze(e) {
	if (e === void 0 || !1 === e) return 0;
	if (!0 === e) return 2;
	let t = e.size;
	if (t === void 0) return 2;
	if (typeof t != "number" || !Number.isInteger(t) || t < 1) throw RangeError(`indent_guides.size must be a positive integer, got ${String(t)}`);
	return t;
}
var Qe = "<span class=\"tok space\"> </span>", $e = "<span class=\"tok tab\">	</span>", et = "<span class=\"indent\">";
function tt(e, t, n, r, i) {
	let a = t === 0 || e.charCodeAt(t - 1) === 10, o = (r & Ye) !== 0;
	if (!o) {
		if (a && (r & qe) !== 0) o = !0;
		else if ((r & Je) !== 0) {
			let t = n === e.length ? 10 : e.charCodeAt(n);
			o = t === 10 || t === 13;
		}
	}
	if (!a || i === 0) return nt(e, t, n, o);
	let s = "", c = t, l = 0;
	for (let r = t; r < n; r++) e.charCodeAt(r) === 9 ? (l !== 0 && (s += nt(e, c, r, o), l = 0), s += et + (o ? $e : "	") + "</span>", c = r + 1) : ++l === i && (s += et + nt(e, c, r + 1, o) + "</span>", l = 0, c = r + 1);
	return l !== 0 && (s += nt(e, c, n, o)), s;
}
function nt(e, t, n, r) {
	if (!r) return e.substring(t, n);
	let i = "";
	for (let r = t; r < n; r++) i += e.charCodeAt(r) === 9 ? $e : Qe;
	return i;
}
function rt(e, t, n) {
	return t === void 0 ? `<pre class="${e}">` : `<pre class="${e}"${ot(t, n)}>`;
}
function it(e, t) {
	let n = Object.create(null);
	if (n.class = e, t === void 0) return n;
	for (let e of Object.keys(t)) {
		let r = t[e];
		st(e, r, "attributes"), !1 !== r && (n[e] = r);
	}
	return n;
}
function at(e, t) {
	return t.length === 0 ? e : e.length === 0 ? t : e + " " + t;
}
function ot(e, t, n = "attributes") {
	let r = "";
	for (let i of Object.keys(e)) {
		let a = e[i];
		st(i, a, n), !1 !== a && (r += !0 === a ? " " + i : typeof a == "string" ? ` ${i}="${ft(a, 0, a.length, t)}"` : ` ${i}="${a}"`);
	}
	return r;
}
function st(e, t, n) {
	if (e === "class" || e === "style") throw TypeError(`${n}.${e} is reserved`);
	if (!ct(e)) throw TypeError(`"${e}" is not a valid attribute name`);
	let r = typeof t;
	if (r !== "string" && r !== "number" && r !== "boolean") throw TypeError(`${n}.${e} must be a string, number or boolean`);
}
function ct(e) {
	let t = e.length;
	if (t === 0) return !1;
	for (let n = 0; n < t; n++) {
		let t = e.charCodeAt(n);
		if (t >= 48 && t <= 57) {
			if (n === 0) return !1;
		} else if (!(t >= 65 && t <= 90 || t >= 97 && t <= 122) && t !== 45 && t !== 95 && t !== 58 && t !== 46) return !1;
	}
	return !0;
}
function lt(e, t, n) {
	if (e == null) return null;
	if (typeof e != "object") throw TypeError(`the ${t} hook must return an object or nothing, got ${typeof e}`);
	let { class: r, attrs: i } = e, a = "";
	if (r != null) {
		if (typeof r != "string") throw TypeError(`${t} hook class must be a string`);
		r.length !== 0 && (a = " " + ft(r, 0, r.length, n));
	}
	return {
		cls: a,
		attrs: i === void 0 ? "" : ot(i, n, `${t} hook attrs`)
	};
}
function ut(e, t) {
	return `<span class="tok ${e}${t.cls}"${t.attrs}>`;
}
function dt(e, t) {
	let n = t.length;
	if (n === 0 || e.length === 0) return "";
	let r = Array(n).fill(-1), i = Array(n).fill(0);
	for (let t = 0; t < e.length; t += 4) {
		let a = e[t + 2];
		if (a >= n || 2 & e[t + 3]) continue;
		let o = e[t];
		(r[a] === -1 || o < r[a]) && (r[a] = o, i[a] = t);
	}
	let a = [];
	for (let e = 0; e < n; e++) r[e] !== -1 && a.push(e);
	a.sort((e, t) => r[e] - r[t] || i[e] - i[t]);
	let o = /* @__PURE__ */ new Set(), s = "";
	for (let e = 0; e < a.length; e++) {
		let n = t[a[e]], r = n.indexOf(" "), i = r === -1 ? n : n.substring(0, r);
		i.length === 0 || o.has(i) || (o.add(i), s += s.length === 0 ? "has-" + i : " has-" + i);
	}
	return s;
}
function ft(e, t, n, r) {
	let i = r.scan, a = r.max, o = t;
	for (; o < n;) {
		let t = e.charCodeAt(o);
		if (t <= a && i[t] === 2) break;
		o++;
	}
	if (o === n) return e.substring(t, n);
	let s = r.table, c = e.substring(t, o) + s[e.charCodeAt(o)], l = o + 1;
	for (let t = l; t < n; t++) {
		let n = e.charCodeAt(t);
		n > a || i[n] !== 2 || (t > l && (c += e.substring(l, t)), c += s[n], l = t + 1);
	}
	return n > l && (c += e.substring(l, n)), c;
}
function pt(e, t, n, r, i, a, o) {
	let { tokens: s, token_types: c } = t, l = !!r.line_numbers, u = r.structure === "inline", d = u ? void 0 : r.line, f = r.token, p = u ? "<br>" : "</span>\n", m = Xe(r.whitespace), h = Ze(r.indent_guides), g = m !== 0 || h !== 0, { ranges: _, classifications: v, skip_ranges: y, elided_lines: b } = n, x = null;
	function S() {
		if (x !== null) return x;
		let t = 1;
		for (let n = 0; n < e.length; n++) e.charCodeAt(n) === 10 && t++;
		x = new Int32Array(t);
		let n = 1;
		for (let t = 0; t < e.length; t++) e.charCodeAt(t) === 10 && (x[n++] = t + 1);
		return x;
	}
	let C = /* @__PURE__ */ new Map(), w = /* @__PURE__ */ new Map(), T = [];
	if (_.length > 0) for (let e = 0; e < _.length; e += 4) {
		let t = _[e], n = _[e + 1], r = _[e + 2], i = _[e + 3];
		if (2 & i) {
			T.push(e);
			continue;
		}
		let a = S(), o = K(a, t), s = n > t ? K(a, n - 1) : o;
		if (1 & i) for (let e = o; e <= s; e++) {
			let t = C.get(e);
			t === void 0 ? C.set(e, [r]) : t.includes(r) || t.push(r);
		}
		else for (let e = o; e <= s; e++) {
			let i = w.get(e);
			i === void 0 && (i = [], w.set(e, i)), i.push({
				start: t,
				end: n,
				class_id: r
			});
		}
	}
	let E = 0, D = y.length / 2;
	function O(e) {
		if (D === 0) return -1;
		let t = 0, n = D - 1;
		for (; t < n;) {
			let r = t + n + 1 >>> 1;
			y[2 * r] <= e ? t = r : n = r - 1;
		}
		return y[2 * t] <= e && e < y[2 * t + 1] ? t : -1;
	}
	let k = [], A = /* @__PURE__ */ new Map();
	if (T.length !== 0) {
		T.sort((e, t) => _[e] - _[t] || _[e + 1] - _[t + 1]);
		let n = 0;
		for (let r of T) {
			let i = _[r], a = _[r + 1];
			if (i < n || i >= a || a > e.length) continue;
			let o = e.indexOf("\n", i);
			if (o !== -1 && o < a || ht(y, i, a)) continue;
			n = a;
			let s = v[_[r + 2]] ?? "";
			s.length === 0 && (s = gt(t, i, a));
			let c = {
				start: i,
				end: a,
				type: s
			};
			k.push(c);
			let l = K(S(), i), u = A.get(l);
			u === void 0 ? A.set(l, [c]) : u.push(c);
		}
	}
	let j = /* @__PURE__ */ new Map();
	function M(t) {
		let n = j.get(t);
		if (n !== void 0) return n;
		let r = S(), i = r[t - 1], a = t < r.length ? r[t] - 1 : e.length, o = a - 1, s = !1;
		for (; o >= i;) {
			let t = O(o);
			if (t >= 0) {
				s = !0, o = y[2 * t] - 1;
				continue;
			}
			let n = e.charCodeAt(o);
			if (n !== 32 && n !== 9 && n !== 13) break;
			o--;
		}
		let c = g && !s ? a : o + 1;
		return j.set(t, c), c;
	}
	let N = /* @__PURE__ */ new Map();
	function P(t) {
		let n = N.get(t);
		if (n !== void 0) return n;
		let r = w.get(t);
		if (r === void 0 || r.length === 0) return N.set(t, mt), mt;
		let i = S(), a = _t(r, v, e, i[t - 1], t < i.length ? i[t] - 1 : e.length, y, A.get(t));
		return N.set(t, a), a;
	}
	let F = [a], I = 1, L = u ? 1 : Ke(r.line_numbers), R = L, z = !1, B = null, V = null, H = mt, U = 0, W = null;
	function ee() {
		if (!(z || I <= b.length && b[I - 1] === 1)) {
			if (!u) {
				let e = "l", t = C.get(I);
				if (t !== void 0) for (let n = 0; n < t.length; n++) e += " " + v[t[n]];
				let n = "";
				if (d !== void 0) {
					let t = lt(d(R - L + 1, I), "line", i);
					t !== null && (e += t.cls, n = t.attrs);
				}
				F.push(wt(R, l, e, n));
			}
			R++, z = !0, H = P(I), U = 0, W = null;
		}
	}
	function G() {
		B !== null && (F.push("</span>"), B = null);
	}
	function te() {
		G(), W !== null && (F.push("</span>"), W = null);
	}
	function ne() {
		te(), z &&= (F.push(p), !1), I++;
	}
	function re(t, n, r) {
		if (!(t >= n)) {
			if (r === null && g) return G(), void ae(t, n);
			if (q(t, n)) return G(), void xt(F, e, t, n, y, se, i);
			var a;
			(a = r) !== B && (G(), a !== null && (F.push(V === null ? `<span class="tok ${a}">` : V), B = a)), xt(F, e, t, n, y, se, i);
		}
	}
	function ie(e, t, n) {
		if (e >= t) return;
		let r = e;
		for (; r < t;) {
			if (W !== null && r >= W.end && te(), W === null && U < H.length) {
				let e = H[U];
				r >= e.start && (G(), F.push(`<span class="tok ${e.cls}">`), W = e, U++);
			}
			let e = t;
			if (W !== null && W.end < e) e = W.end;
			else if (W === null && U < H.length) {
				let t = H[U];
				t.start < e && (e = t.start);
			}
			re(r, e, n), r = e;
		}
	}
	function q(t, n) {
		let r = 0;
		for (; r < D && y[2 * r + 1] <= t;) r++;
		let i = t;
		for (; i < n;) {
			if (r < D) {
				let e = y[2 * r + 1];
				if (y[2 * r] < n && e > i) {
					i = e > n ? n : e, r++;
					continue;
				}
			}
			let t = e.charCodeAt(i);
			if (t !== 32 && t !== 9 && t !== 13) return !1;
			i++;
		}
		return !0;
	}
	function ae(e, t) {
		let n = se(e), r = e;
		for (; n < D;) {
			let e = y[2 * n], i = y[2 * n + 1];
			if (e >= t) break;
			e > r && oe(r, e);
			let a = i < t ? i : t, o = a - (r > e ? r : e);
			if (o > 0 && F.push(Ct(o)), r = a, i > t) break;
			n++;
		}
		r < t && oe(r, t);
	}
	function oe(t, n) {
		let r = t, a = t;
		for (; a < n;) {
			let t = e.charCodeAt(a);
			if (t !== 32 && t !== 9) {
				a++;
				continue;
			}
			a > r && F.push(ft(e, r, a, i));
			let o = a + 1;
			for (; o < n;) {
				let t = e.charCodeAt(o);
				if (t !== 32 && t !== 9) break;
				o++;
			}
			F.push(tt(e, a, o, m, h)), a = o, r = o;
		}
		n > r && F.push(ft(e, r, n, i));
	}
	function se(e, t) {
		for (; E < D && y[2 * E + 1] <= e;) E++;
		return E;
	}
	function ce(t, n, r) {
		if (t >= n) return;
		let i = t;
		for (let a = t; a < n; a++) if (e.charCodeAt(a) === 10) {
			if (!(I <= b.length && b[I - 1] === 1) && a > i) {
				let e = M(I), t = a < e ? a : e;
				t > i && ie(i, t, r);
			}
			ne(), ee(), i = a + 1;
		}
		if (!(I <= b.length && b[I - 1] === 1) && n > i) {
			let e = M(I), t = n < e ? n : e;
			t > i && ie(i, t, r);
		}
	}
	ee();
	let le = 0;
	function ue(t) {
		if (I <= b.length && b[I - 1] === 1) return;
		let n = M(I), r = t.end < n ? t.end : n;
		if (r <= t.start) return;
		G(), W !== null && t.start >= W.end && te();
		let a = t.type.length === 0 ? "tok" : "tok " + t.type;
		if (W === null) {
			for (; U < H.length && H[U].end <= t.start;) U++;
			if (U < H.length) {
				let e = H[U];
				e.start === t.start && e.end === t.end ? (a += " " + e.cls, U++) : e.start <= t.start && (F.push(`<span class="tok ${e.cls}">`), W = e, U++);
			}
		}
		let o = "";
		if (f !== void 0) {
			let e = lt(f(t.type, t.start, r), "token", i);
			e !== null && (a += e.cls, o = e.attrs);
		}
		F.push(`<span class="${a}"${o}>`, e.substring(t.start, r), "</span>");
	}
	let de = k.length === 0 ? ce : function(e, t, n) {
		for (; e < t;) {
			for (; le < k.length && k[le].end <= e;) le++;
			if (le === k.length || k[le].start >= t) return void ce(e, t, n);
			let r = k[le];
			r.start >= e && (ce(e, r.start, n), ue(r)), e = r.end < t ? r.end : t;
		}
	}, fe = 0;
	for (let e = 0; e < s.length; e += 3) {
		let t = c[s[e]], n = s[e + 1], r = s[e + 2];
		if (n > fe && de(fe, n, null), f !== void 0) {
			let e = lt(f(t, n, r), "token", i);
			if (e !== null) {
				G(), V = ut(t, e), de(n, r, t), G(), V = null, fe = r;
				continue;
			}
		}
		de(n, r, t), fe = r;
	}
	return fe < e.length && de(fe, e.length, null), te(), u || (z && F.push("</span>"), F.push(o)), F.join("");
}
var mt = [];
function ht(e, t, n) {
	for (let r = 0; r < e.length; r += 2) if (e[r] < n && e[r + 1] > t) return !0;
	return !1;
}
function gt(e, t, n) {
	let { tokens: r, token_types: i } = e, a = 0, o = r.length / 3 - 1, s = -1;
	for (; a <= o;) {
		let e = a + o >>> 1;
		r[3 * e + 1] <= t ? (s = e, a = e + 1) : o = e - 1;
	}
	if (s === -1) return "";
	let c = r[3 * s], l = r[3 * s + 2];
	if (l <= t) return "";
	for (; l < n;) {
		if (s++, 3 * s >= r.length || r[3 * s] !== c || r[3 * s + 1] !== l) return "";
		l = r[3 * s + 2];
	}
	return i[c] ?? "";
}
function _t(e, t, n, r, i, a, o) {
	let s = [];
	for (let t of e) {
		let e = t.start < r ? r : t.start, n = t.end > i ? i : t.end;
		e >= n || (s.push({
			pos: e,
			delta: 1,
			class_id: t.class_id
		}), s.push({
			pos: n,
			delta: -1,
			class_id: t.class_id
		}));
	}
	if (s.length === 0) return [];
	s.sort((e, t) => e.pos - t.pos || e.delta - t.delta);
	let c = [], l = /* @__PURE__ */ new Map(), u = s[0].pos;
	for (let e = 0; e < s.length; e++) {
		let r = s[e];
		if (r.pos > u && l.size > 0) {
			let e = u, i = r.pos;
			for (; e < i && bt(n, e, a);) e++;
			for (; i > e && bt(n, i - 1, a);) i--;
			if (e < i) {
				let n = [];
				for (let e of l.keys()) n.push(t[e]);
				c.push({
					start: e,
					end: i,
					cls: n.join(" ")
				});
			}
		}
		if (r.delta === 1) l.set(r.class_id, (l.get(r.class_id) ?? 0) + 1);
		else {
			let e = (l.get(r.class_id) ?? 0) - 1;
			e <= 0 ? l.delete(r.class_id) : l.set(r.class_id, e);
		}
		u = r.pos;
	}
	return o === void 0 ? c : vt(c, o, n, a);
}
function vt(e, t, n, r) {
	let i = e;
	for (let e of t) {
		let t = [], a = null, o = -1;
		for (let s of i) if (s.end <= e.start || s.start >= e.end || s.start <= e.start && s.end >= e.end) t.push(s);
		else {
			s.start < e.start && yt(t, s.start, e.start, s.cls, n, r), a === null && (a = [], o = t.length, t.push(s));
			for (let e of s.cls.split(" ")) a.includes(e) || a.push(e);
			s.end > e.end && yt(t, e.end, s.end, s.cls, n, r);
		}
		a !== null && (t[o] = {
			start: e.start,
			end: e.end,
			cls: a.join(" ")
		}), i = t;
	}
	return i;
}
function yt(e, t, n, r, i, a) {
	for (; t < n && bt(i, t, a);) t++;
	for (; n > t && bt(i, n - 1, a);) n--;
	t < n && e.push({
		start: t,
		end: n,
		cls: r
	});
}
function bt(e, t, n) {
	let r = e.charCodeAt(t);
	if (r === 32 || r === 9 || r === 13) return !0;
	for (let e = 0; e < n.length; e += 2) {
		if (n[e] > t) return !1;
		if (t < n[e + 1]) return !0;
	}
	return !1;
}
function xt(e, t, n, r, i, a, o) {
	let s = i.length / 2, c = a(n, r);
	if (c >= s || i[2 * c] >= r) return void e.push(ft(t, n, r, o));
	let l = n;
	for (; c < s;) {
		let n = i[2 * c], a = i[2 * c + 1];
		if (n >= r) break;
		n > l && e.push(ft(t, l, n, o));
		let s = Math.min(a, r), u = s - Math.max(l, n);
		if (u > 0 && e.push(Ct(u)), l = s, a > r) break;
		c++;
	}
	l < r && e.push(ft(t, l, r, o));
}
var St = [];
function Ct(e) {
	if (e < 64) {
		let t = St[e];
		if (t !== void 0) return t;
		let n = " ".repeat(e);
		return St[e] = n, n;
	}
	return " ".repeat(e);
}
function wt(e, t, n, r) {
	return t ? `<span class="${n}"${r}><span class="ln">${e}</span>` : `<span class="${n}"${r}>`;
}
function Tt(e, t) {
	return ft(e, 0, e.length, Be(t));
}
var Et = (e) => {
	console.warn(`[twinkleplop] ${e.source}: ${e.message}`);
}, Dt = null, Ot = /* @__PURE__ */ new Set();
function kt(e) {
	Dt = !0 === e ? Et : !1 === e ? null : e, Ot.clear();
}
function J() {
	return Dt !== null;
}
function Y(e, t, n) {
	if (Dt === null) return;
	let r = `${e}\0${t}`;
	Ot.has(r) || (Ot.add(r), Dt({
		source: e,
		message: n
	}));
}
function At(e) {
	let t = Array(128).fill(null), n = null, r = Infinity, i = 0;
	for (let a of e) {
		if (a.length === 0) continue;
		a.length < r && (r = a.length), a.length > i && (i = a.length);
		let e = a.charCodeAt(0);
		if (e >= 128) {
			n ??= /* @__PURE__ */ new Set(), n.add(a);
			continue;
		}
		let o = new Uint16Array(a.length);
		for (let e = 0; e < a.length; e++) o[e] = a.charCodeAt(e);
		let s = t[e];
		s === null && (s = [], t[e] = s), s.push(o);
	}
	return {
		buckets: t,
		wide: n,
		min_len: r === Infinity ? 1 : r,
		max_len: i
	};
}
function jt(e, t, n, r) {
	let i = r - n;
	if (i < e.min_len || i > e.max_len) return !1;
	let a = t.charCodeAt(n);
	if (a >= 128) return e.wide !== null && e.wide.has(t.slice(n, r));
	let o = e.buckets[a];
	if (o === null) return !1;
	for (let e = 0; e < o.length; e++) {
		let r = o[e];
		if (r.length !== i) continue;
		let a = !0;
		for (let e = 1; e < i; e++) if (t.charCodeAt(n + e) !== r[e]) {
			a = !1;
			break;
		}
		if (a) return !0;
	}
	return !1;
}
function Mt(e, t, n) {
	let r = At(n);
	return Vt((n, i, a, o) => {
		let s = a.indexOf(e);
		if (s < 0) return void (J() && Y("fidelity", `source-type:${e}`, `source type "${e}" is not in the token vocabulary; pass disabled`));
		let c = a.indexOf(t);
		c < 0 && (c = a.length, a.push(t));
		let l = ti(t), u = i.length / 3;
		for (let e = 0; e < u; e++) i[3 * e] === s && jt(r, n, i[3 * e + 1], i[3 * e + 2]) && o.emit(e, c, l);
	}, {
		kind: Rt,
		source_type: e,
		target_type: t,
		set: r
	});
}
function Nt(e, t) {
	return Vt((n, r, i, a) => {
		let o = i.indexOf(e);
		if (o < 0) return void (J() && Y("fidelity", `source-type:${e}`, `source type "${e}" is not in the token vocabulary; pass disabled`));
		let s = i.indexOf(t);
		s < 0 && (s = i.length, i.push(t));
		let c = ti(t), l = r.length / 3;
		for (let e = 0; e < l; e++) r[3 * e] === o && Pt(n, r[3 * e + 1], r[3 * e + 2]) && a.emit(e, s, c);
	}, {
		kind: zt,
		source_type: e,
		target_type: t,
		set: null
	});
}
function Pt(e, t, n) {
	let r = e.charCodeAt(t);
	if (r < 65 || r > 90) return !1;
	if (n - t < 2) return !0;
	for (let r = t; r < n; r++) {
		let t = e.charCodeAt(r);
		if (t >= 97 && t <= 122) return !0;
	}
	return !1;
}
function Ft(e) {
	return e >= 65 && e <= 90 || e >= 48 && e <= 57 || e === 95;
}
function It(e, t) {
	return Vt((n, r, i, a) => {
		let o = i.indexOf(e);
		if (o < 0) return void (J() && Y("fidelity", `source-type:${e}`, `source type "${e}" is not in the token vocabulary; pass disabled`));
		let s = i.indexOf(t);
		s < 0 && (s = i.length, i.push(t));
		let c = ti(t), l = r.length / 3;
		for (let e = 0; e < l; e++) r[3 * e] === o && Lt(n, r[3 * e + 1], r[3 * e + 2]) && a.emit(e, s, c);
	}, {
		kind: Bt,
		source_type: e,
		target_type: t,
		set: null
	});
}
function Lt(e, t, n) {
	if (n - t < 2) return !1;
	let r = e.charCodeAt(t);
	if (r < 65 || r > 90) return !1;
	for (let r = t + 1; r < n; r++) if (!Ft(e.charCodeAt(r))) return !1;
	return !0;
}
var Rt = 0, zt = 1, Bt = 2;
function Vt(e, t) {
	let n = Ni(e);
	return n.__ident = t, n;
}
function Ht(e) {
	return e.__ident ?? null;
}
function Ut(e, t, n, r) {
	return e.kind === Rt ? jt(e.set, t, n, r) : e.kind === zt ? Pt(t, n, r) : Lt(t, n, r);
}
function Wt(e) {
	let t = e[0].source_type, n = e.length, r = new Int32Array(n);
	for (let t = 0; t < n; t++) r[t] = ti(e[t].target_type);
	let i = new Int32Array(n);
	return Ni((a, o, s, c) => {
		let l = s.indexOf(t);
		if (l < 0) return void (J() && Y("fidelity", `source-type:${t}`, `source type "${t}" is not in the token vocabulary; pass disabled`));
		for (let t = 0; t < n; t++) {
			let n = e[t].target_type, r = s.indexOf(n);
			r < 0 && (r = s.length, s.push(n)), i[t] = r;
		}
		let u = o.length / 3;
		for (let t = 0; t < u; t++) {
			if (o[3 * t] !== l) continue;
			let s = o[3 * t + 1], u = o[3 * t + 2];
			for (let o = 0; o < n; o++) Ut(e[o], a, s, u) && c.emit(t, i[o], r[o]);
		}
	});
}
function Gt(e) {
	let t = null, n = 0;
	for (; n < e.length;) {
		let r = Ht(e[n]), i = n + 1;
		if (r !== null) for (; i < e.length && Ht(e[i])?.source_type === r.source_type;) i++;
		if (i - n > 1) {
			t ??= e.slice(0, n);
			let r = [];
			for (let t = n; t < i; t++) r.push(Ht(e[t]));
			t.push(Wt(r));
		} else t !== null && t.push(e[n]);
		n = i;
	}
	return t ?? e;
}
function Kt(e = "identifier", t = "function", n = { plain: !0 }, r) {
	let i = [], a = Qt("(", ")");
	return n.plain && i.push(a), n.macro && i.push(Jt(qt("builtin", ["!"]), a)), n.generic_fn && i.push(Jt(Qt("<", ">"), a)), n.turbofish && i.push(Jt(qt("punctuation", ["::"]), Qt("<", ">"), a)), i.length === 0 ? (e, t) => t : hi([{
		anchor: e,
		when: i.length === 1 ? i[0] : Yt(...i),
		rewrite: t
	}], r);
}
function qt(e, t, n) {
	return {
		__kind: "type",
		type_name: e,
		value: t,
		text_pred: n?.text_pred
	};
}
function Jt(...e) {
	return {
		__kind: "seq",
		children: e
	};
}
function Yt(...e) {
	return {
		__kind: "anyOf",
		branches: e
	};
}
function Xt(e) {
	return {
		__kind: "optional",
		inner: e
	};
}
function Zt(e, t) {
	return {
		__kind: "capture",
		name: e,
		inner: t
	};
}
function Qt(e = "(", t = ")", n = 200, r = "punctuation") {
	return {
		__kind: "balanced",
		open: e,
		close: t,
		max_tokens: n,
		punct_type: r
	};
}
function $t(e, t) {
	return {
		__kind: "repeat",
		inner: e,
		separator: t
	};
}
function en(e) {
	return {
		__kind: "not",
		inner: e
	};
}
function tn(e) {
	return {
		__kind: "params",
		into: e.into,
		find_open: e.find_open ?? "starts_with",
		strategy: e.strategy ?? "first_ident",
		separator: e.separator ?? ",",
		default_introducer: e.default_introducer,
		transparent_texts_for_type: e.transparent_texts_for_type,
		skip_generics: e.skip_generics ?? !1,
		skip_ts_return_type: e.skip_ts_return_type ?? !1,
		skip_in_type_position: e.skip_in_type_position ?? !1,
		scan_max_tokens: e.scan_max_tokens ?? 64
	};
}
function nn(e) {
	return {
		__kind: "type_span",
		into: e.into,
		exit_on_comma: e.exit_on_comma ?? !0,
		exit_on_eq: e.exit_on_eq ?? !0,
		exit_on_qmark: e.exit_on_qmark ?? !1,
		enter_angle: e.enter_angle ?? !1,
		brace_exit_on_closer: e.brace_exit_on_closer ?? !1,
		value_op_terminators: e.value_op_terminators,
		stmt_keyword_terminators: e.stmt_keyword_terminators,
		type_terminal_keywords: e.type_terminal_keywords,
		verify_generic_args: e.verify_generic_args ?? !1
	};
}
var X = -1, Z = -2, rn = new Uint8Array(), an = 0, on = 1, sn = 2, cn = 3, ln = 4, un = 5, dn = 6, fn = 7, pn = 8, mn = 9, hn = 10, gn = 11, _n = 0, vn = 1, yn = 2, bn = 0, xn = 1;
function Sn(e, t) {
	let n = e.transparent_texts_for_type;
	if (n === void 0 || n.length === 0) return null;
	let r = null;
	for (let e of n) {
		if (e.texts.length === 0) continue;
		let n = t.get(e.type);
		if (n === void 0) continue;
		for (r === null && (r = []); r.length <= n;) r.push(null);
		let i = r[n];
		r[n] = i === null ? e.texts.slice() : i.concat(e.texts);
	}
	return r;
}
function Cn(e, t) {
	let n = e.transparent_by_type;
	return n === null || t >= n.length ? null : n[t];
}
function wn(e, t, n, r, i, a) {
	for (let o = n; o < r; o++) {
		let n = 3 * o, r = t[n];
		if (a[r]) continue;
		if (r === e.ident_id) return !0;
		let s = Cn(e, r);
		if (s === null || s.indexOf(i.slice(t[n + 1], t[n + 2])) < 0) return !1;
	}
	return !1;
}
function Tn(e, t) {
	let n = e.program_len + t;
	if (n <= e.program.length) return;
	let r = 2 * e.program.length;
	for (; r < n;) r *= 2;
	let i = new Int32Array(r);
	i.set(e.program), e.program = i;
}
function Q(e, ...t) {
	Tn(e, t.length);
	for (let n = 0; n < t.length; n++) e.program[e.program_len++] = t[n];
}
function En(e, t) {
	if (t === null) return -1;
	if (2 * (e.value_offsets_len + 1) > e.value_offsets.length) {
		let t = new Int32Array(2 * e.value_offsets.length);
		t.set(e.value_offsets), e.value_offsets = t;
	}
	let n = 0;
	for (let e = 0; e < t.length; e++) n += 1 + t[e].length;
	if (e.value_pool_len + n > e.value_pool.length) {
		let t = 2 * e.value_pool.length;
		for (; t < e.value_pool_len + n;) t *= 2;
		let r = new Uint16Array(t);
		r.set(e.value_pool), e.value_pool = r;
	}
	let r = e.value_offsets_len;
	e.value_offsets[2 * r] = e.value_pool_len, e.value_offsets[2 * r + 1] = t.length, e.value_offsets_len++;
	for (let n = 0; n < t.length; n++) {
		let r = t[n];
		e.value_pool[e.value_pool_len++] = r.length;
		for (let t = 0; t < r.length; t++) e.value_pool[e.value_pool_len++] = r.charCodeAt(t);
	}
	return r;
}
function Dn() {
	return {
		name_to_slot: /* @__PURE__ */ new Map(),
		max_slots: 0
	};
}
function On(e, t) {
	let n = e.name_to_slot.get(t);
	return n === void 0 && (n = e.max_slots++, e.name_to_slot.set(t, n)), n;
}
function kn(e, t, n, r) {
	switch (e.__kind) {
		case "type": {
			let r = t.get(e.type_name) ?? X;
			r === X && Y("rewrite_types", `pattern-type:${e.type_name}`, `pattern references type "${e.type_name}" which is not in the token vocabulary; the branch can never match`);
			let i = null;
			e.value !== void 0 && (i = Array.isArray(e.value) ? e.value : [e.value]);
			let a = En(n, i), o = -1;
			if (e.text_pred !== void 0) {
				let t = Zn(e.text_pred);
				t < 0 ? (r = X, Y("rewrite_types", `pattern-pred:${e.text_pred}`, `unknown text predicate "${e.text_pred}"; the branch can never match`)) : o = t;
			}
			Q(n, an, r, a, o);
			return;
		}
		case "seq":
			for (let i = 0; i < e.children.length; i++) kn(e.children[i], t, n, r);
			return;
		case "anyOf": {
			let i = [], a = e.branches;
			for (let e = 0; e < a.length; e++) {
				let o = e === a.length - 1, s = -1;
				o || (Q(n, on, 0), s = n.program_len - 1), kn(a[e], t, n, r), o || (Q(n, cn), Q(n, sn, 0), i.push(n.program_len - 1), n.program[s] = n.program_len);
			}
			let o = n.program_len;
			for (let e = 0; e < i.length; e++) n.program[i[e]] = o;
			return;
		}
		case "optional": {
			Q(n, on, 0);
			let i = n.program_len - 1;
			kn(e.inner, t, n, r), Q(n, cn), n.program[i] = n.program_len;
			return;
		}
		case "capture": {
			let i = On(r, e.name);
			Q(n, ln, i), kn(e.inner, t, n, r), Q(n, un, i);
			return;
		}
		case "balanced": {
			let r = e.punct_type ?? "punctuation", i = t.get(r) ?? X;
			i === X && Y("rewrite_types", `balanced-punct:${r}`, `balanced pattern's bracket type "${r}" is not in the token vocabulary; the branch can never match`), Q(n, dn, i, e.open.charCodeAt(0), e.close.charCodeAt(0), e.max_tokens ?? 200);
			return;
		}
		case "repeat": {
			if (e.separator !== void 0) {
				Q(n, on, 0);
				let i = n.program_len - 1;
				kn(e.inner, t, n, r), Q(n, cn);
				let a = n.program_len;
				Q(n, on, 0);
				let o = n.program_len - 1;
				kn(e.separator, t, n, r), kn(e.inner, t, n, r), Q(n, pn, a);
				let s = n.program_len;
				n.program[i] = s, n.program[o] = s;
				return;
			}
			let i = n.program_len;
			Q(n, on, 0);
			let a = n.program_len - 1;
			kn(e.inner, t, n, r), Q(n, pn, i), n.program[a] = n.program_len;
			return;
		}
		case "not": {
			let r = e.inner, i = t.get(r.type_name) ?? X, a = -1;
			if (r.text_pred !== void 0) {
				let e = Zn(r.text_pred);
				e < 0 ? i = X : a = e;
			}
			if (i === X) return Y("rewrite_types", `not-inner:${r.type_name}:${r.text_pred ?? ""}`, `not() inner spec (type "${r.type_name}") cannot resolve; the branch can never match`), void Q(n, an, X, -1, -1);
			let o = null;
			r.value !== void 0 && (o = Array.isArray(r.value) ? r.value : [r.value]);
			let s = En(n, o);
			Q(n, mn, i, s, a);
			return;
		}
		case "params": {
			let i = t.get("identifier") ?? X, a = t.get("punctuation") ?? X;
			if (i === X || a === X) return Y("rewrite_types", "params-base-types", "params() needs \"identifier\" and \"punctuation\" in the token vocabulary; the branch can never match"), void Q(n, an, X, -1, -1);
			if (e.find_open === "arrow" && n.program_len !== n.rule_start_pc) return Y("rewrite_types", "params-arrow-position", "params({find_open: \"arrow\"}) must be the first element of when; the branch can never match"), void Q(n, an, X, -1, -1);
			let o = On(r, e.into), s = n.params_specs.length;
			n.params_specs.push({
				find_open: e.find_open === "starts_with" ? _n : e.find_open === "scan" ? vn : yn,
				strategy: e.strategy === "carry_pending" ? xn : bn,
				separator_code: e.separator.charCodeAt(0),
				default_introducer: e.default_introducer ?? null,
				transparent_by_type: Sn(e, t),
				skip_generics: e.skip_generics,
				skip_ts_return_type: e.skip_ts_return_type,
				skip_in_type_position: e.skip_in_type_position,
				scan_max_tokens: e.scan_max_tokens,
				ident_id: i,
				function_id: t.get("function") ?? -1,
				punct_id: a,
				operator_id: t.get("operator") ?? -1
			}), Q(n, hn, s, o);
			return;
		}
		case "type_span": {
			let i = t.get("identifier") ?? X, a = t.get("punctuation") ?? X;
			if (i === X || a === X) return Y("rewrite_types", "type-span-base-types", "type_span() needs \"identifier\" and \"punctuation\" in the token vocabulary; the branch can never match"), void Q(n, an, X, -1, -1);
			let o = On(r, e.into), s = n.span_specs.length, c = (e) => e !== void 0 && e.length > 0 ? En(n, e) : -1;
			n.span_specs.push({
				exit_on_comma: e.exit_on_comma,
				exit_on_eq: e.exit_on_eq,
				exit_on_qmark: e.exit_on_qmark,
				enter_angle: e.enter_angle,
				brace_exit_on_closer: e.brace_exit_on_closer,
				verify_generic_args: e.verify_generic_args,
				value_ops_id: c(e.value_op_terminators),
				stmt_keywords_id: c(e.stmt_keyword_terminators),
				terminal_keywords_id: c(e.type_terminal_keywords),
				ident_id: i,
				punct_id: a,
				keyword_id: t.get("keyword") ?? -1,
				operator_id: t.get("operator") ?? -1,
				type_id: t.get("type") ?? -1
			}), Q(n, gn, s, o);
			return;
		}
	}
}
function An(e, t, n) {
	switch (e.__kind) {
		case "type": {
			let r = t.get(e.type_name) ?? X;
			r === X && Y("rewrite_types", `pattern-type:${e.type_name}`, `pattern references type "${e.type_name}" which is not in the token vocabulary; the branch can never match`);
			let i = null;
			e.value !== void 0 && (i = Array.isArray(e.value) ? e.value : [e.value]);
			let a = En(n, i), o = -1;
			if (e.text_pred !== void 0) {
				let t = Zn(e.text_pred);
				t < 0 ? (r = X, Y("rewrite_types", `pattern-pred:${e.text_pred}`, `unknown text predicate "${e.text_pred}"; the branch can never match`)) : o = t;
			}
			Q(n, an, r, a, o);
			return;
		}
		case "seq":
			for (let r = e.children.length - 1; r >= 0; r--) An(e.children[r], t, n);
			return;
		case "anyOf": {
			let r = [], i = e.branches;
			for (let e = 0; e < i.length; e++) {
				let a = e === i.length - 1, o = -1;
				a || (Q(n, on, 0), o = n.program_len - 1), An(i[e], t, n), a || (Q(n, cn), Q(n, sn, 0), r.push(n.program_len - 1), n.program[o] = n.program_len);
			}
			let a = n.program_len;
			for (let e = 0; e < r.length; e++) n.program[r[e]] = a;
			return;
		}
		case "optional": {
			Q(n, on, 0);
			let r = n.program_len - 1;
			An(e.inner, t, n), Q(n, cn), n.program[r] = n.program_len;
			return;
		}
		case "capture":
		case "balanced":
		case "repeat":
		case "not":
		case "params":
		case "type_span":
			Y("rewrite_types", `before-unsupported:${e.__kind}`, `"${e.__kind}" is not supported in before lookbehind; the rule can never match`), Q(n, an, X, -1, -1);
			return;
	}
}
function jn(e, t, n, r) {
	let i = (e) => r !== void 0 && e >= 0 && e < r.length ? `${r[e]}(${e})` : `${e}`, a = [], o = t;
	for (; o < n;) {
		let t = e[o], n;
		switch (t) {
			case an:
				n = `${o}: TYPE type=${i(e[o + 1])} values=${e[o + 2]} pred=${e[o + 3]}`, o += 4;
				break;
			case on:
				n = `${o}: ALT -> ${e[o + 1]}`, o += 2;
				break;
			case sn:
				n = `${o}: JUMP -> ${e[o + 1]}`, o += 2;
				break;
			case cn:
				n = `${o}: COMMIT`, o += 1;
				break;
			case ln:
				n = `${o}: CAP_BEGIN slot=${e[o + 1]}`, o += 2;
				break;
			case un:
				n = `${o}: CAP_END slot=${e[o + 1]}`, o += 2;
				break;
			case dn:
				n = `${o}: BALANCED punct=${i(e[o + 1])} open=${e[o + 2]} close=${e[o + 3]} max=${e[o + 4]}`, o += 5;
				break;
			case fn:
				n = `${o}: MATCH`, o += 1;
				break;
			case pn:
				n = `${o}: LOOP -> ${e[o + 1]}`, o += 2;
				break;
			case mn:
				n = `${o}: NOT_TYPE type=${i(e[o + 1])} values=${e[o + 2]} pred=${e[o + 3]}`, o += 4;
				break;
			case hn:
				n = `${o}: PARAMS spec=${e[o + 1]} slot=${e[o + 2]}`, o += 3;
				break;
			case gn:
				n = `${o}: TYPE_SPAN spec=${e[o + 1]} slot=${e[o + 2]}`, o += 3;
				break;
			default: n = `${o}: <unknown op ${t}>`, o += 1;
		}
		if (a.push(n), t === fn) break;
	}
	return a.join("\n");
}
var Mn = 3, Nn = new Int32Array(128 * Mn), Pn = new Uint32Array(8), Fn = new Int32Array(192), In = 0;
function Ln(e) {
	if (e > Pn.length) {
		let t = 2 * Pn.length;
		for (; t < e;) t *= 2;
		let n = new Uint32Array(t);
		n.set(Pn), Pn = n;
	}
}
function Rn(e, t, n) {
	if (In + 3 > Fn.length) {
		let e = new Int32Array(2 * Fn.length);
		e.set(Fn), Fn = e;
	}
	Fn[In] = e, Fn[In + 1] = t, Fn[In + 2] = n, In += 3;
}
var zn = 0, Bn = 1, Vn = 65, Hn = 90, Un = 97, Wn = 122, Gn = 48, Kn = 57, qn = 95;
function Jn(e, t, n) {
	if (n - t < 2) return !1;
	let r = e.charCodeAt(t);
	if (r < Vn || r > Hn) return !1;
	for (let r = t + 1; r < n; r++) {
		let t = e.charCodeAt(r);
		if (!(t >= Vn && t <= Hn || t >= Gn && t <= Kn || t === qn)) return !1;
	}
	return !0;
}
function Yn(e, t, n) {
	let r = e.charCodeAt(t);
	if (r < Vn || r > Hn) return !1;
	if (n - t <= 1) return !0;
	for (let r = t + 1; r < n; r++) {
		let t = e.charCodeAt(r);
		if (t >= Un && t <= Wn) return !0;
	}
	return !1;
}
function Xn(e, t, n, r) {
	switch (e) {
		case zn: return Jn(t, n, r);
		case Bn: return Yn(t, n, r);
		default: return !1;
	}
}
function Zn(e) {
	switch (e) {
		case "upper_snake_case": return zn;
		case "pascal_case": return Bn;
		default: return -1;
	}
}
function Qn(e, t, n, r, i, a) {
	let o = a - i, s = 2 * n, c = t[s + 1], l = t[s];
	for (let t = 0; t < c; t++) {
		let t = e[l++];
		if (t <= o) {
			let n = !0, i = a - t;
			for (let a = 0; a < t; a++) if (e[l + a] !== r.charCodeAt(i + a)) {
				n = !1;
				break;
			}
			if (n) return !0;
		}
		l += t;
	}
	return !1;
}
function $n(e, t, n, r, i, a) {
	let o = a - i, s = 2 * n, c = t[s + 1], l = t[s];
	for (let t = 0; t < c; t++) {
		let t = e[l++];
		if (t === o) {
			let n = !0;
			for (let a = 0; a < t; a++) if (e[l + a] !== r.charCodeAt(i + a)) {
				n = !1;
				break;
			}
			if (n) return !0;
		}
		l += t;
	}
	return !1;
}
function er(e, t, n, r, i, a, o, s) {
	if (t >= n) return Z;
	let c = 3 * t;
	if (e[c] !== i) return Z;
	let l = 0, u = e[c + 1], d = e[c + 2];
	if (r.charCodeAt(u) !== a) return Z;
	for (let e = u; e < d; e++) {
		let n = r.charCodeAt(e);
		if (n === a) l++;
		else if (n === o && (l--, l === 0)) return t + 1;
	}
	let f = Math.min(n, t + 1 + s);
	for (let n = t + 1; n < f; n++) {
		let t = 3 * n;
		if (e[t] === i) {
			let i = e[t + 2];
			for (let s = e[t + 1]; s < i; s++) {
				let e = r.charCodeAt(s);
				if (e === a) l++;
				else if (e === o && (l--, l === 0)) return n + 1;
			}
		}
	}
	return Z;
}
var $ = 40, tr = 41, nr = 91, rr = 93, ir = 123, ar = 125, or = 58, sr = 44, cr = 59, lr = 46, ur = 60, dr = 62, fr = 61, pr = 0, mr = 0, hr = 0, gr = 0;
function _r(e, t, n, r) {
	for (let i = t; i < n; i++) if (!r[e[3 * i]]) return i;
	return -1;
}
function vr(e, t, n) {
	for (let r = t; r >= 0; r--) if (!n[e[3 * r]]) return r;
	return -1;
}
function yr(e, t, n, r, i, a) {
	for (; n < r && a[t[3 * n]];) n++;
	if (n >= r) return !1;
	let o = 3 * n;
	return t[o] === e.punct_id && i.charCodeAt(t[o + 1]) === $ && (pr = n, mr = 0, !0);
}
function br(e, t, n, r, i, a) {
	for (; n < r && a[t[3 * n]];) n++;
	if (n >= r || t[3 * n] !== e.punct_id) return !1;
	let o = 0, s = 0, c = Math.min(r, n + e.scan_max_tokens);
	for (let r = n; r < c; r++) {
		let n = 3 * r;
		if (a[t[n]] || t[n] !== e.punct_id) continue;
		let c = t[n + 1], l = t[n + 2];
		for (let e = c; e < l; e++) {
			let t = i.charCodeAt(e);
			if (t === nr) o++;
			else if (t === rr) {
				if (o === 0) return !1;
				o--;
			} else if (t === ir) s++;
			else if (t === ar) {
				if (s === 0) return !1;
				s--;
			} else if (t === $) {
				if (o === 0 && s === 0) return pr = r, mr = e - c, !0;
			} else if (t === tr && o === 0 && s === 0) return !1;
		}
	}
	return !1;
}
function xr(e, t, n, r, i, a) {
	let o = 1, s = t[3 * n + 1], c = t[3 * n + 2];
	for (let e = s + r + 1; e < c; e++) {
		let t = a.charCodeAt(e);
		if (t === $ || t === nr || t === ir) o++;
		else if ((t === tr || t === rr || t === ar) && (o--, o === 0)) return hr = n, gr = e - s, !0;
	}
	for (let r = n + 1; r < i; r++) {
		let n = 3 * r;
		if (t[n] !== e.punct_id) continue;
		let i = t[n + 1], s = t[n + 2];
		for (let e = i; e < s; e++) {
			let t = a.charCodeAt(e);
			if (t === $ || t === nr || t === ir) o++;
			else if ((t === tr || t === rr || t === ar) && (o--, o === 0)) return hr = r, gr = e - i, !0;
		}
	}
	return !1;
}
function Sr(e, t, n, r, i, a, o) {
	if (!xr(e, t, n, r, i, a) || gr + 1 < t[3 * hr + 2] - t[3 * hr + 1]) return !1;
	let s = _r(t, hr + 1, i, o);
	if (s < 0) return !1;
	let c = 3 * s;
	if (e.skip_ts_return_type && t[c] === e.punct_id) {
		let n = t[c + 1];
		if (t[c + 2] - n === 1 && a.charCodeAt(n) === or) {
			let n = 0, r = s + 1;
			for (; r < i;) {
				let i = 3 * r, s = t[i];
				if (o[s]) r++;
				else {
					if (s === e.punct_id) {
						let e = t[i + 2];
						for (let r = t[i + 1]; r < e; r++) {
							let e = a.charCodeAt(r);
							if (e === $ || e === nr || e === ir) n++;
							else if (e === tr || e === rr || e === ar) {
								if (n === 0) return !1;
								n--;
							} else if ((e === sr || e === cr) && n === 0) return !1;
						}
					} else if (s === e.operator_id && n === 0) {
						let e = t[i + 1];
						if (t[i + 2] - e === 2 && a.charCodeAt(e) === fr && a.charCodeAt(e + 1) === dr) return !0;
					}
					r++;
				}
			}
			return !1;
		}
	}
	if (t[c] !== e.operator_id) return !1;
	let l = t[c + 1];
	return t[c + 2] - l === 2 && a.charCodeAt(l) === fr && a.charCodeAt(l + 1) === dr;
}
function Cr(e, t, n, r, i) {
	if (e.operator_id < 0) return !1;
	let a = vr(t, n - 1, i);
	if (a < 0) return !1;
	let o = 3 * a;
	if (t[o] !== e.operator_id) return !1;
	let s = t[o + 1];
	return t[o + 2] - s === 1 && r.charCodeAt(s) === Ar;
}
function wr(e, t, n, r, i, a, o) {
	if (n < 0) return !1;
	let s = 3 * n;
	if (t[s] !== e.punct_id) return !1;
	let c = t[s + 1], l = t[s + 2], u = -2;
	for (let s = 0; s < l - c; s++) if (i.charCodeAt(c + s) === $) {
		if (e.skip_in_type_position && s === 0 && o !== void 0) {
			let r = vr(t, n - 1, a);
			if (r >= 0 && t[3 * r] === e.punct_id) {
				let s = t[3 * r + 2];
				if (s > t[3 * r + 1] && i.charCodeAt(s - 1) === or) {
					u === -2 && (u = o.kind_names.indexOf("object"));
					let s = o.frames[n > 0 ? o.active_frame[n - 1] : 0], c = s.bracket === 1 && s.kind === u, l = r < o.signals.length && !!(1 & o.signals[r]);
					if (l && Cr(e, t, r, i, a) && (l = !1), !c && !l) continue;
				}
			}
		}
		if (Sr(e, t, n, s, r, i, a)) return pr = n, mr = s, !0;
	}
	return !1;
}
function Tr(e, t, n, r, i, a) {
	for (; n < r && a[t[3 * n]];) n++;
	if (n >= r) return n;
	let o = 3 * n;
	if (t[o] !== e.operator_id) return n;
	let s = t[o + 1];
	if (t[o + 2] - s !== 1 || i.charCodeAt(s) !== ur) return n;
	let c = 1, l = n + 1;
	for (; l < r && c > 0;) {
		let n = 3 * l;
		if (a[t[n]]) l++;
		else {
			if (t[n] === e.operator_id) {
				let e = t[n + 1], r = t[n + 2] - e;
				if (r === 1 && i.charCodeAt(e) === ur) c++;
				else if (r >= 1 && r <= 3 && i.charCodeAt(e) === dr) {
					let t = 1;
					r >= 2 && i.charCodeAt(e + 1) === dr && (t = 2), r === 3 && i.charCodeAt(e + 2) === dr && (t = 3), t === r && (c = Math.max(0, c - t));
				}
			}
			l++;
		}
	}
	return l;
}
function Er(e, t, n, r, i, a, o, s) {
	let c = 1, l = !0, u = !1, d = e.separator_code, f = n[3 * r + 2];
	for (let e = n[3 * r + 1] + i + 1; e < f; e++) {
		let t = o.charCodeAt(e);
		if (t === $ || t === nr || t === ir) c++;
		else if (t === tr || t === rr || t === ar) {
			if (c--, c === 0) return r + 1;
		} else t === d && c === 1 && (l = !0, u = !1);
	}
	let p = r + 1;
	for (; p < a && c > 0;) {
		let r = 3 * p, i = n[r];
		if (s[i]) p++;
		else {
			if (i === e.punct_id) {
				let e = n[r + 2];
				for (let t = n[r + 1]; t < e; t++) {
					let e = o.charCodeAt(t);
					if (e === $ || e === nr || e === ir) c++;
					else if (e === tr || e === rr || e === ar) {
						if (c--, c === 0) break;
					} else e === d && c === 1 && (l = !0, u = !1);
				}
				p++;
				continue;
			}
			if (c === 1 && l && !u) {
				if (i === e.ident_id) {
					Rn(t, p, p + 1), l = !1, p++;
					continue;
				}
				let c = Cn(e, i), d = i === e.operator_id && e.default_introducer !== null;
				if (c !== null || d) {
					let t = o.slice(n[r + 1], n[r + 2]);
					if (d && t === e.default_introducer) {
						l = !1, u = !0, p++;
						continue;
					}
					if (c !== null && c.indexOf(t) >= 0 && wn(e, n, p + 1, a, o, s)) {
						p++;
						continue;
					}
				}
				l = !1;
			}
			p++;
		}
	}
	return p;
}
function Dr(e, t, n, r) {
	if (n.length < 2) return !1;
	let i = n[1];
	if (t[3 * i] === e.punct_id) {
		let a = r.charCodeAt(t[3 * i + 1]);
		if (a === lr) return !1;
		if (a === nr) return Or(e, t, n, 1, r);
	}
	return !0;
}
function Or(e, t, n, r, i) {
	let a = 0, o = !1;
	for (let s = r; s < n.length; s++) {
		let r = n[s];
		if (t[3 * r] !== e.punct_id) continue;
		let c = i.slice(t[3 * r + 1], t[3 * r + 2]);
		for (let e = 0; e < c.length; e++) {
			let t = c[e];
			if (t === "[") a++, o = !0;
			else if (t === "]" && a > 0 && (a--, o && a === 0)) {
				for (let t = e + 1; t < c.length; t++) {
					let e = c[t];
					if (e !== ")" && e !== ",") return !0;
				}
				return s < n.length - 1;
			}
		}
	}
	return !0;
}
function kr(e, t, n, r, i, a, o, s) {
	let c = 1, l = 0, u = 0, d = [], f = [], p = r, m = i + 1, h = e.separator_code;
	for (; p < a && c > 0;) {
		let t = 3 * p;
		if (s[n[t]]) {
			p++, m = 0;
			continue;
		}
		if (n[t] !== e.punct_id) {
			f.push(p), p++, m = 0;
			continue;
		}
		let r = n[t + 2], i = !1;
		for (let e = n[t + 1] + m; e < r; e++) {
			let t = o.charCodeAt(e);
			if (t !== h || c !== 1 || l !== 0 || u !== 0) if (t === $) c++, i = !0;
			else if (t === tr) {
				if (c--, c === 0) break;
				i = !0;
			} else t === nr ? (l++, i = !0) : t === rr ? (l = Math.max(0, l - 1), i = !0) : t === ir ? (u++, i = !0) : (t === ar && (u = Math.max(0, u - 1)), i = !0);
			else i && f.push(p), d.push(f), f = [], i = !1;
		}
		i && f.push(p), p++, m = 0;
	}
	f.length > 0 && d.push(f);
	let g = [];
	for (let r of d) {
		if (r.length === 0) continue;
		let i = r[0], a = n[3 * i];
		if (a === e.ident_id || e.function_id >= 0 && a === e.function_id) if (Dr(e, n, r, o)) {
			for (let e of g) Rn(t, e, e + 1);
			Rn(t, i, i + 1), g = [];
		} else r.length === 1 ? g.push(i) : g = [];
		else g = [];
	}
	return p;
}
var Ar = 63, jr = 124, Mr = 38, Nr = 33;
function Pr(e, t, n, r) {
	if (n - t !== r.length) return !1;
	for (let n = 0; n < r.length; n++) if (e.charCodeAt(t + n) !== r.charCodeAt(n)) return !1;
	return !0;
}
function Fr(e, t, n) {
	let r = n - t;
	if (r < 1 || r > 3) return 0;
	for (let r = t; r < n; r++) if (e.charCodeAt(r) !== dr) return 0;
	return r;
}
var Ir = 42, Lr = 47, Rr = 37, zr = 94, Br = 126, Vr = 43, Hr = 45;
function Ur(e, t, n) {
	let r = e.charCodeAt(t);
	if (r === Ir || r === Lr || r === Rr || r === zr || r === Br || r === Nr) return !0;
	if (n - t < 2) return !1;
	let i = e.charCodeAt(t + 1);
	if (i === fr) return !0;
	if (r === Ar) return i === Ar || i === lr;
	if (r !== i) return !1;
	if (r === Mr || r === jr || r === Vr || r === Hr) return !0;
	if (r !== ur && r !== dr) return !1;
	let a = t + 2;
	for (; a < n && e.charCodeAt(a) === r;) a++;
	return a < n && e.charCodeAt(a) === fr;
}
function Wr(e, t, n, r, i, a) {
	if (e.operator_id < 0) return !1;
	let o = 1, s = n + 1;
	for (; s < r;) {
		let n = 3 * s, c = t[n];
		if (a[c]) {
			s++;
			continue;
		}
		let l = t[n + 1], u = t[n + 2];
		if (c === e.operator_id) if (u - l === 1 && i.charCodeAt(l) === ur) o++;
		else {
			let n = Fr(i, l, u);
			if (n > 0 && (o -= n, o <= 0)) {
				let n = _r(t, s + 1, r, a);
				return n >= 0 && t[3 * n] === e.punct_id && i.charCodeAt(t[3 * n + 1]) === $;
			}
		}
		else if (c === e.punct_id) for (let e = l; e < u; e++) {
			let t = i.charCodeAt(e);
			if (t === cr || t === ar) return !1;
		}
		s++;
	}
	return !1;
}
function Gr(e, t, n, r, i, a) {
	let o = 1, s = 0, c = n, l = -1;
	for (; c < r;) {
		let n = 3 * c, r = t[n];
		if (a[r]) {
			c++;
			continue;
		}
		let u = t[n + 1], d = t[n + 2];
		if (e.operator_id >= 0 && r === e.operator_id) if (d - u === 1 && i.charCodeAt(u) === ur) o++;
		else {
			let e = s === 0 ? Fr(i, u, d) : 0;
			if (e > 0) {
				if (o -= e, o <= 0) {
					l = c;
					break;
				}
			} else if (Ur(i, u, d)) return !1;
		}
		else if (r === e.punct_id) for (let e = u; e < d; e++) {
			let t = i.charCodeAt(e);
			if (t === ir) s++;
			else if (t === ar) {
				if (s === 0) return !1;
				s--;
			} else if (t === cr && s === 0) return !1;
		}
		c++;
	}
	if (l < 0) return !1;
	let u = _r(t, l + 1, r, a);
	if (u < 0) return !0;
	let d = 3 * u, f = t[d], p = t[d + 1], m = t[d + 2];
	if (f === e.punct_id) {
		let e = i.charCodeAt(p);
		return e === $ || e === tr || e === ir || e === ar || e === nr || e === rr || e === sr || e === cr || e === lr || e === or;
	}
	if (e.operator_id >= 0 && f === e.operator_id) {
		let e = m - p, t = i.charCodeAt(p);
		if (e === 1) return t === fr || t === jr || t === Mr || t === dr || t === Ar || t === Nr;
		if (e === 2) {
			let e = i.charCodeAt(p + 1);
			return t === fr && e === dr || t === Ar && e === or;
		}
		return !1;
	}
	return e.keyword_id >= 0 && f === e.keyword_id && (Pr(i, p, m, "extends") || Pr(i, p, m, "implements"));
}
function Kr(e, t, n, r, i, a, o) {
	let s = vr(t, n - 1, i);
	if (s < 0) return !1;
	let c = 3 * s, l = t[c], u = t[c + 1], d = t[c + 2];
	if (l === e.punct_id) {
		let e = r.charCodeAt(d - 1);
		return e === rr || e === tr || e === ar;
	}
	return l === e.ident_id || e.type_id >= 0 && l === e.type_id || l === e.operator_id && Fr(r, u, d) > 0 || l === e.keyword_id && e.terminal_keywords_id >= 0 && $n(a, o, e.terminal_keywords_id, r, u, d);
}
function qr(e, t, n, r, i) {
	let a = vr(t, n - 1, i);
	if (a < 0) return !1;
	let o = 3 * a, s = t[o], c = t[o + 1], l = t[o + 2];
	if (s === e.punct_id) {
		let e = r.charCodeAt(l - 1);
		return e === nr || e === sr || l - c >= 3 && e === lr && r.charCodeAt(l - 2) === lr && r.charCodeAt(l - 3) === lr;
	}
	return e.operator_id >= 0 && s === e.operator_id && Pr(r, c, l, "...");
}
function Jr(e, t, n, r, i, a, o, s, c) {
	if (e.verify_generic_args && !Gr(e, n, r, i, a, o)) return Z;
	let l = 0, u = 0, d = 0, f = 0, p = r;
	for (; p < i;) {
		let r = 3 * p, m = n[r];
		if (o[m]) {
			p++;
			continue;
		}
		let h = n[r + 1], g = n[r + 2];
		if (m !== e.punct_id) {
			if (e.operator_id >= 0 && m === e.operator_id) {
				let t = g - h;
				if (t === 1 && a.charCodeAt(h) === ur) {
					f++, p++;
					continue;
				}
				let r = Fr(a, h, g);
				if (r > 0) {
					if (f >= r) {
						f -= r, p++;
						continue;
					}
					if (f = 0, e.enter_angle) return p;
				}
				if (l === 0 && u === 0 && d === 0 && f === 0) {
					if (t === 1 && a.charCodeAt(h) === fr) {
						if (e.exit_on_eq) return p;
						p++;
						continue;
					}
					if (t === 2 && a.charCodeAt(h) === fr && a.charCodeAt(h + 1) === dr) {
						let e = vr(n, p - 1, o);
						if (e >= 0 && a.charCodeAt(n[3 * e + 2] - 1) === tr) {
							p++;
							continue;
						}
						return p;
					}
					if (t === 1 && a.charCodeAt(h) === Ar) {
						if (e.exit_on_qmark) return p;
						p++;
						continue;
					}
					if (e.value_ops_id >= 0 && $n(s, c, e.value_ops_id, a, h, g)) return p;
				}
				p++;
				continue;
			}
			if (e.keyword_id >= 0 && m === e.keyword_id) {
				if (l === 0 && u === 0 && d === 0 && f === 0 && e.stmt_keywords_id >= 0 && $n(s, c, e.stmt_keywords_id, a, h, g)) return p;
				p++;
			} else {
				if (m === e.ident_id) {
					let r = !1, s = l > 0 || u > 0;
					if (s || d > 0 && qr(e, n, p, a, o)) {
						let t = _r(n, p + 1, i, o);
						if (t >= 0) {
							let c = 3 * t, l = n[c + 1], u = n[c + 2] - l, d = n[c];
							if (d === e.punct_id) {
								let e = a.charCodeAt(l);
								(u === 1 && e === or || s && e === $) && (r = !0);
							} else if (e.operator_id >= 0 && d === e.operator_id) {
								let c = a.charCodeAt(l);
								if (u === 2 && c === Ar && a.charCodeAt(l + 1) === or) r = !0;
								else if (u === 1 && c === Ar) {
									let s = _r(n, t + 1, i, o);
									s >= 0 && n[3 * s] === e.punct_id && a.charCodeAt(n[3 * s + 1]) === or && (r = !0);
								} else s && u === 1 && c === ur && (r = Wr(e, n, t, i, a, o));
							}
						}
					}
					r || Rn(t, p, p + 1), p++;
					continue;
				}
				p++;
			}
		} else {
			for (let t = h; t < g; t++) {
				let r = a.charCodeAt(t);
				if (r === $) l++;
				else if (r === tr) {
					if (l--, l < 0) return p;
				} else if (r === ir) {
					if (e.brace_exit_on_closer && u === 0 && l === 0 && Kr(e, n, p, a, o, s, c)) return p;
					u++;
				} else if (r === ar) {
					if (u--, u < 0) return p;
				} else if (r === nr) d++;
				else if (r === rr) {
					if (d--, d < 0) return p;
				} else if (r === cr && l === 0 && u === 0 && d === 0 && f === 0) return p;
			}
			if (e.exit_on_comma && l === 0 && u === 0 && d === 0 && f === 0) {
				for (let e = h; e < g; e++) if (a.charCodeAt(e) === sr) return p;
			}
			p++;
		}
	}
	return i;
}
function Yr(e, t, n, r, i, a, o, s) {
	let c;
	if (e.find_open === yn) {
		if (e.skip_in_type_position && s === void 0) return Y("rewrite_types", "params-frames-missing", "params() with skip_in_type_position ran without a frame_track stage upstream; the branch is disabled"), Z;
		c = wr(e, n, r - 1, i, a, o, s);
	} else e.skip_generics && (r = Tr(e, n, r, i, a, o)), c = e.find_open === vn ? br(e, n, r, i, a, o) : yr(e, n, r, i, a, o);
	return c ? e.strategy === xn ? kr(e, t, n, pr, mr, i, a, o) : Er(e, t, n, pr, mr, i, a, o) : Z;
}
function Xr(e, t, n, r, i, a, o, s, c, l, u, d, f) {
	l > 0 && Ln(l), In = 0;
	let p = t, m = 0, h = Nn, g = !1;
	for (;;) {
		switch (e[p]) {
			case an: {
				for (; r < i && o[n[3 * r]];) r++;
				if (r >= i) {
					g = !0;
					break;
				}
				let t = 3 * r;
				if (n[t] !== e[p + 1]) {
					g = !0;
					break;
				}
				let l = e[p + 2];
				if (l >= 0 && !$n(s, c, l, a, n[t + 1], n[t + 2])) {
					g = !0;
					break;
				}
				let u = e[p + 3];
				if (u >= 0 && !Xn(u, a, n[t + 1], n[t + 2])) {
					g = !0;
					break;
				}
				r++, p += 4;
				break;
			}
			case on:
				if (m + Mn > h.length) {
					let e = new Int32Array(2 * h.length);
					e.set(h), h = e, Nn = e;
				}
				h[m++] = e[p + 1], h[m++] = r, h[m++] = In, p += 2;
				break;
			case sn:
				p = e[p + 1];
				break;
			case cn:
				m -= Mn, p += 1;
				break;
			case ln:
				for (; r < i && o[n[3 * r]];) r++;
				Pn[e[p + 1]] = r, p += 2;
				break;
			case un: {
				let t = e[p + 1];
				Rn(t, Pn[t], r), p += 2;
				break;
			}
			case dn: {
				for (; r < i && o[n[3 * r]];) r++;
				let t = er(n, r, i, a, e[p + 1], e[p + 2], e[p + 3], e[p + 4]);
				if (t === Z) {
					g = !0;
					break;
				}
				r = t, p += 5;
				break;
			}
			case pn:
				m -= Mn, p = r === h[m + 1] ? h[m] : e[p + 1];
				break;
			case mn: {
				for (; r < i && o[n[3 * r]];) r++;
				if (r >= i) {
					p += 4;
					break;
				}
				let t = 3 * r, l = n[t] === e[p + 1];
				if (l) {
					let r = e[p + 2];
					r >= 0 && (l = $n(s, c, r, a, n[t + 1], n[t + 2]));
				}
				if (l) {
					let r = e[p + 3];
					r >= 0 && (l = Xn(r, a, n[t + 1], n[t + 2]));
				}
				if (l) {
					g = !0;
					break;
				}
				p += 4;
				break;
			}
			case hn: {
				let t = Yr(u[e[p + 1]], e[p + 2], n, r, i, a, o, f);
				if (t === Z) {
					g = !0;
					break;
				}
				r = t, p += 3;
				break;
			}
			case gn: {
				let t = Jr(d[e[p + 1]], e[p + 2], n, r, i, a, o, s, c);
				if (t === Z) {
					g = !0;
					break;
				}
				r = t, p += 3;
				break;
			}
			case fn: return r;
			default: g = !0;
		}
		if (g) {
			if (m === 0) return Z;
			m -= Mn, p = h[m], r = h[m + 1], In = h[m + 2], g = !1;
		}
	}
}
function Zr(e, t, n, r, i, a, o, s) {
	let c = t, l = 0, u = Nn, d = !1;
	for (;;) {
		switch (e[c]) {
			case an: {
				for (; r >= 0 && a[n[3 * r]];) r--;
				if (r < 0) {
					d = !0;
					break;
				}
				let t = 3 * r;
				if (n[t] !== e[c + 1]) {
					d = !0;
					break;
				}
				let l = e[c + 2];
				if (l >= 0 && !Qn(o, s, l, i, n[t + 1], n[t + 2])) {
					d = !0;
					break;
				}
				let u = e[c + 3];
				if (u >= 0 && !Xn(u, i, n[t + 1], n[t + 2])) {
					d = !0;
					break;
				}
				r--, c += 4;
				break;
			}
			case on:
				if (l + Mn > u.length) {
					let e = new Int32Array(2 * u.length);
					e.set(u), u = e, Nn = e;
				}
				u[l++] = e[c + 1], u[l++] = r, u[l++] = 0, c += 2;
				break;
			case sn:
				c = e[c + 1];
				break;
			case cn:
				l -= Mn, c += 1;
				break;
			case fn: return r;
			default: d = !0;
		}
		if (d) {
			if (l === 0) return Z;
			l -= Mn, c = u[l], r = u[l + 1], d = !1;
		}
	}
}
function Qr(e, t, n = {}) {
	let r = ui(e, n, t), i = t.slice(0, r.compile_base_len).concat(r.appended_names), a = (e) => e >= 0 && e < i.length ? i[e] : `${e}`, o = [];
	for (let e = 0; e < r.compiled.length; e++) {
		let t = r.compiled[e], n = [];
		t.anchor_at_start && n.push("at_start"), t.anchor_value_suffix_id >= 0 && n.push(`ends_with#${t.anchor_value_suffix_id}`), t.anchor_frame_kinds !== null && n.push(`frame_kinds=${t.anchor_frame_kinds.join(",")}`), t.anchor_ternary_colon >= 0 && n.push(`ternary_colon=${t.anchor_ternary_colon === 1}`), t.anchor_flags_all !== null && n.push(`stmt_flags_all=${t.anchor_flags_all.join(",")}`), t.anchor_flags_none !== null && n.push(`stmt_flags_none=${t.anchor_flags_none.join(",")}`);
		let s = t.anchor_target_id >= 0 ? a(t.anchor_target_id) : `captures{${(t.capture_targets ?? []).map((e) => a(e.target_id)).join(",")}}`;
		o.push(`rule ${e}: anchor=${a(t.anchor_id)}${n.length > 0 ? ` ${n.join(" ")}` : ""} -> ${s}`), o.push("  when:");
		for (let e of jn(r.program, t.when_pc, r.program.length, i).split("\n")) o.push(`    ${e}`);
		if (t.before_pc >= 0) {
			o.push("  before (reverse):");
			for (let e of jn(r.program, t.before_pc, r.program.length, i).split("\n")) o.push(`    ${e}`);
		}
	}
	return o.join("\n");
}
var $r = {
	identifier: 0,
	punctuation: 5,
	operator: 5,
	variable: 10,
	parameter: 15,
	property: 20,
	function: 30,
	builtin: 40,
	type: 45,
	class_name: 50,
	constant: 55,
	keyword: 70,
	boolean: 75,
	null: 75,
	number: 75,
	comment: 80,
	string: 80
}, ei = 25;
function ti(e) {
	let t = $r[e];
	return t === void 0 ? ei : t;
}
var ni = class {
	constructor(e = 1024) {
		this.count = 0, this.capacity = e, this.token_idx = new Int32Array(e), this.type_id = new Int32Array(e), this.precedence = new Int32Array(e);
	}
	emit(e, t, n) {
		this.count >= this.capacity && this.grow(), this.token_idx[this.count] = e, this.type_id[this.count] = t, this.precedence[this.count] = n, this.count++;
	}
	reset() {
		this.count = 0;
	}
	grow() {
		let e = 2 * this.capacity, t = new Int32Array(e), n = new Int32Array(e), r = new Int32Array(e);
		t.set(this.token_idx), n.set(this.type_id), r.set(this.precedence), this.token_idx = t, this.type_id = n, this.precedence = r, this.capacity = e;
	}
}, ri = new ni(), ii = new Int32Array(1024), ai = new Int32Array(1024);
function oi(e, t) {
	if (t.count === 0) return;
	let n = e.length / 3;
	if (ii.length < n) {
		let e = 2 * ii.length;
		for (; e < n;) e *= 2;
		ii = new Int32Array(e), ai = new Int32Array(e);
	}
	ii.fill(-1, 0, n);
	let r = t.token_idx, i = t.type_id, a = t.precedence;
	for (let e = 0; e < t.count; e++) {
		let t = r[e], n = a[e];
		(ii[t] === -1 || n > ai[t]) && (ii[t] = i[e], ai[t] = n);
	}
	for (let t = 0; t < n; t++) {
		let n = ii[t];
		n !== -1 && (e[3 * t] = n);
	}
}
var si = [], ci = 0;
function li(e, t, n) {
	ci === si.length && si.push(new ni(256));
	let r = si[ci++];
	r.reset();
	let i = n.token_types.slice();
	try {
		if (e(t, n.tokens, i, r, n.frames), r.count === 0) return {
			tokens: n.tokens,
			token_types: i,
			frames: n.frames
		};
		let a = new Uint32Array(n.tokens);
		return oi(a, r), {
			tokens: a,
			token_types: i,
			frames: n.frames
		};
	} finally {
		ci--;
	}
}
function ui(e, t, n) {
	let r = n.slice(), i = /* @__PURE__ */ new Map();
	for (let e = 0; e < r.length; e++) i.set(r[e], e);
	let a = r.length, o = (e) => {
		let t = i.get(e);
		return t === void 0 && (t = r.length, r.push(e), i.set(e, t)), t;
	}, s = {
		program: new Int32Array(64),
		program_len: 0,
		value_pool: new Uint16Array(32),
		value_pool_len: 0,
		value_offsets: new Int32Array(16),
		value_offsets_len: 0,
		params_specs: [],
		span_specs: [],
		rule_start_pc: 0
	}, c = [];
	for (let t of e) {
		let e = typeof t.anchor == "string" ? {
			type_name: t.anchor,
			value: void 0,
			value_ends_with: void 0,
			text_pred: void 0,
			at_start: void 0,
			frame_kinds: void 0,
			frame_direct: void 0,
			ternary_colon: void 0,
			stmt_flags_all: void 0,
			stmt_flags_none: void 0
		} : {
			type_name: t.anchor.type_name,
			value: t.anchor.value,
			value_ends_with: t.anchor.value_ends_with,
			text_pred: t.anchor.text_pred,
			at_start: t.anchor.at_start,
			frame_kinds: t.anchor.frame_kinds,
			frame_direct: t.anchor.frame_direct,
			ternary_colon: t.anchor.ternary_colon,
			stmt_flags_all: t.anchor.stmt_flags_all,
			stmt_flags_none: t.anchor.stmt_flags_none
		}, n = i.get(e.type_name);
		if (n === void 0) {
			Y("rewrite_types", `anchor-type:${e.type_name}`, `anchor type "${e.type_name}" is not in the token vocabulary; rule disabled`);
			continue;
		}
		let r = Dn(), a = s.program_len;
		s.rule_start_pc = a, t.when !== void 0 && kn(t.when, i, s, r), Q(s, fn);
		let l = -1, u = null;
		if (typeof t.rewrite == "string") l = o(t.rewrite);
		else {
			u = [];
			for (let e of Object.keys(t.rewrite)) {
				let n = r.name_to_slot.get(e);
				n === void 0 ? Y("rewrite_types", `rewrite-capture:${e}`, `rewrite target references capture "${e}" which the when pattern never declares; target ignored`) : u.push({
					slot_id: n,
					target_id: o(t.rewrite[e])
				});
			}
		}
		let d = -1;
		e.value !== void 0 && (d = En(s, Array.isArray(e.value) ? e.value : [e.value]));
		let f = -1;
		e.value_ends_with !== void 0 && (f = En(s, Array.isArray(e.value_ends_with) ? e.value_ends_with : [e.value_ends_with]));
		let p = -1;
		if (e.text_pred !== void 0) {
			let t = Zn(e.text_pred);
			t < 0 && Y("rewrite_types", `anchor-pred:${e.text_pred}`, `unknown text predicate "${e.text_pred}" on anchor; rule disabled`), p = t < 0 ? -2 : t;
		}
		let m = -1;
		t.before !== void 0 && (m = s.program_len, An(t.before, i, s), Q(s, fn));
		let h = null;
		if (u !== null && u.length > 0) {
			h = new Int32Array(r.max_slots).fill(-1);
			for (let e of u) h[e.slot_id] = e.target_id;
		}
		let g = -1;
		s.program[a] === hn && s.params_specs[s.program[a + 1]].find_open === yn && (g = $);
		let _ = -1;
		{
			let t = [];
			if (e.value !== void 0 && t.push(...Array.isArray(e.value) ? e.value : [e.value]), e.value_ends_with !== void 0 && t.push(...Array.isArray(e.value_ends_with) ? e.value_ends_with : [e.value_ends_with]), t.length > 0 && t.every((e) => e.length > 0)) {
				let e = t[0].charCodeAt(t[0].length - 1);
				t.every((t) => t.charCodeAt(t.length - 1) === e) && (_ = e);
			}
		}
		let v = -1, y = -1, b = -1;
		s.program[a] === an && s.program[a + 1] !== X && s.program[a + 4] === fn && (v = s.program[a + 1], y = s.program[a + 2], b = s.program[a + 3]), c.push({
			anchor_id: n,
			anchor_value_id: d,
			anchor_value_suffix_id: f,
			anchor_text_pred_id: p,
			anchor_target_id: l,
			capture_targets: u,
			capture_slot_targets: h,
			before_pc: m,
			when_pc: a,
			max_capture_slots: r.max_slots,
			anchor_at_start: !0 === e.at_start,
			anchor_frame_kinds: e.frame_kinds !== void 0 && e.frame_kinds.length > 0 ? e.frame_kinds : null,
			anchor_frame_direct: !0 === e.frame_direct,
			anchor_ternary_colon: e.ternary_colon === void 0 ? -1 : +!!e.ternary_colon,
			anchor_flags_all: e.stmt_flags_all !== void 0 && e.stmt_flags_all.length > 0 ? e.stmt_flags_all : null,
			anchor_flags_none: e.stmt_flags_none !== void 0 && e.stmt_flags_none.length > 0 ? e.stmt_flags_none : null,
			anchor_must_contain: g,
			anchor_last_char: _,
			inline_when_type: v,
			inline_when_values: y,
			inline_when_pred: b,
			precedence_override: t.precedence ?? -1
		});
	}
	let l = Math.max(256, r.length), u = new Int32Array(l);
	u.fill(-1);
	let d = new Uint8Array(l), f = [], p = /* @__PURE__ */ new Map();
	for (let e of c) {
		let t = p.get(e.anchor_id);
		t || (t = [], p.set(e.anchor_id, t)), t.push(e);
	}
	for (let [e, t] of p) {
		u[e] = f.length, d[e] = t.length;
		for (let e of t) f.push(e);
	}
	let m = new Int32Array(l).fill(-1), h = new Uint8Array(l), g = [], _ = [], v = [], y = (e, t, n) => {
		g.push(v.length);
		let r = 0;
		for (let i = e; i < e + t; i++) n(f[i]) && (v.push(i), r++);
		_.push(r);
	};
	for (let [e] of p) {
		let t = u[e], n = d[e];
		m[e] = g.length;
		let r = !1;
		for (let e = t; e < t + n; e++) f[e].anchor_last_char >= 0 && (r = !0);
		if (r) {
			h[e] = 1;
			for (let e = 0; e < 128; e++) y(t, n, (t) => t.anchor_last_char < 0 || t.anchor_last_char === e);
			y(t, n, (e) => e.anchor_last_char < 0 || e.anchor_last_char >= 128);
		} else y(t, n, () => !0);
	}
	let b = Int32Array.from(g), x = Uint8Array.from(_), S = Int32Array.from(v), C = new Uint8Array(Math.max(256, r.length));
	if (t.trivia) for (let e of t.trivia) {
		let t = i.get(e);
		t !== void 0 && (C[t] = 1);
	}
	let w = s.program.slice(0, s.program_len), T = s.value_pool.slice(0, s.value_pool_len), E = s.value_offsets.slice(0, 2 * s.value_offsets_len);
	return {
		compile_base_len: a,
		appended_names: r.slice(a),
		compiled: c,
		anchor_offset: u,
		anchor_count: d,
		slot_base: m,
		slot_by_char: h,
		slot_start: b,
		slot_len: x,
		slot_rules: S,
		rule_table: f,
		trivia: C,
		program: w,
		value_pool: T,
		value_offsets: E,
		params_specs: s.params_specs,
		span_specs: s.span_specs,
		has_frame_gates: c.some((e) => e.anchor_at_start || e.anchor_frame_kinds !== null),
		has_signal_gates: c.some((e) => e.anchor_ternary_colon >= 0 || e.anchor_flags_all !== null || e.anchor_flags_none !== null),
		kind_gate_cache: /* @__PURE__ */ new WeakMap(),
		signal_gate_cache: /* @__PURE__ */ new WeakMap()
	};
}
function di(e, t) {
	return e.map((e) => {
		if (e.anchor_frame_kinds === null) return null;
		let n = new Int32Array(e.anchor_frame_kinds.length);
		for (let r = 0; r < e.anchor_frame_kinds.length; r++) n[r] = t.indexOf(e.anchor_frame_kinds[r]), n[r] < 0 && J() && Y("rewrite_types", `frame-kind:${e.anchor_frame_kinds[r]}`, `anchor frame kind "${e.anchor_frame_kinds[r]}" is not in the frame table's kind names; the gate can never pass`);
		return n;
	});
}
function fi(e, t) {
	let n = new Int32Array(e.length), r = new Int32Array(e.length);
	for (let i = 0; i < e.length; i++) {
		let a = e[i];
		if (a.anchor_flags_all === null && a.anchor_flags_none === null) continue;
		let o = !1, s = (e) => {
			if (e === null) return 0;
			let n = 0;
			for (let r of e) {
				let e = t.indexOf(r);
				e < 0 ? (o = !0, J() && Y("rewrite_types", `stmt-flag:${r}`, `anchor stmt flag "${r}" is not in the frame table's flag names; the gate can never pass`)) : n |= 1 << e + 1;
			}
			return n;
		}, c = s(a.anchor_flags_all), l = s(a.anchor_flags_none);
		o && (c |= 1 << 30), n[i] = c, r[i] = l;
	}
	return {
		all: n,
		none: r
	};
}
function pi(e, t) {
	let n = e.appended_names.length, r = new Int32Array(n);
	for (let i = 0; i < n; i++) {
		let n = e.appended_names[i], a = -1;
		for (let e = 0; e < t.length; e++) if (t[e] === n) {
			a = e;
			break;
		}
		a < 0 && (a = t.length, t.push(n)), r[i] = a;
	}
	return r;
}
function mi(e, t, n) {
	return e < t.compile_base_len ? e : n[e - t.compile_base_len];
}
function hi(e, t = {}) {
	let n = [];
	function r(r) {
		e: for (let e = 0; e < n.length; e++) {
			let t = n[e].snapshot;
			if (t.length === r.length) {
				for (let e = 0; e < t.length; e++) if (t[e] !== r[e]) continue e;
				return n[e].state;
			}
		}
		let i = ui(e, t, r);
		return n.length >= 8 && (n.length = 0), n.push({
			snapshot: r.slice(),
			state: i
		}), i;
	}
	function i(e, t, n, r, i, a) {
		r.compiled.length !== 0 && gi(e, t, n, r, pi(r, n), i, a);
	}
	let a = (e, t, n, a, o) => {
		i(e, t, n, r(n), a, o);
	}, o = (e, t) => li(a, e, t);
	return o.__claim = a, o;
}
function gi(e, t, n, r, i, a, o) {
	let s = t.length / 3, { slot_base: c, slot_by_char: l, slot_start: u, slot_len: d, slot_rules: f, rule_table: p, trivia: m, program: h, value_pool: g, value_offsets: _, params_specs: v, span_specs: y } = r, b = null;
	r.has_frame_gates && o !== void 0 && (b = r.kind_gate_cache.get(o.kind_names) ?? null, b === null && (b = di(p, o.kind_names), r.kind_gate_cache.set(o.kind_names, b))), r.has_frame_gates && o === void 0 && J() && Y("rewrite_types", "frames-missing", "rules with frame gates ran without a frame_track stage upstream; gated rules are disabled");
	let x = null, S = null, C = o === void 0 ? rn : o.signals;
	if (r.has_signal_gates && o !== void 0 && C.length > 0) {
		let e = r.signal_gate_cache.get(o.flag_names) ?? null;
		e === null && (e = fi(p, o.flag_names), r.signal_gate_cache.set(o.flag_names, e)), x = e.all, S = e.none;
	}
	r.has_signal_gates && C.length === 0 && J() && Y("rewrite_types", "signals-missing", "rules with signal gates ran without ternary / stmt_flags configured in the frame_track stage; gated rules are disabled");
	for (let w = 0; w < s; w++) {
		let T = t[3 * w];
		if (m[T]) continue;
		let E = c[T];
		if (E < 0) continue;
		if (l[T] === 1) {
			let n = e.charCodeAt(t[3 * w + 2] - 1);
			E += n < 128 ? n : 128;
		}
		let D = u[E], O = D + d[E];
		for (let c = D; c < O; c++) {
			let l = f[c], u = p[l];
			if (!(u.anchor_last_char >= 0 && e.charCodeAt(t[3 * w + 2] - 1) !== u.anchor_last_char)) {
				if (u.anchor_value_id !== -1 && !$n(g, _, u.anchor_value_id, e, t[3 * w + 1], t[3 * w + 2]) || u.anchor_value_suffix_id !== -1 && !Qn(g, _, u.anchor_value_suffix_id, e, t[3 * w + 1], t[3 * w + 2])) continue;
				if (u.anchor_at_start || u.anchor_frame_kinds !== null) {
					if (o === void 0 || u.anchor_at_start && o.at_start[w] !== 1) continue;
					if (u.anchor_frame_kinds !== null) {
						let e = b[l], t;
						if (u.anchor_frame_direct) t = o.frames[o.active_frame[w]].kind;
						else {
							let e = o.active_frame[w], n = o.frames[e];
							for (; e > 0 && n.bracket !== 1;) e = n.parent, n = o.frames[e];
							t = n.bracket === 1 ? n.kind : 0;
						}
						let n = !1;
						for (let r = 0; r < e.length; r++) if (e[r] === t) {
							n = !0;
							break;
						}
						if (!n) continue;
					}
				}
				if (u.anchor_ternary_colon >= 0 || u.anchor_flags_all !== null || u.anchor_flags_none !== null) {
					if (w >= C.length) continue;
					let e = C[w];
					if (u.anchor_ternary_colon >= 0 && (1 & e) !== u.anchor_ternary_colon) continue;
					if (x !== null) {
						let t = x[l];
						if ((e & t) !== t || (e & S[l]) !== 0) continue;
					} else if (u.anchor_flags_all !== null || u.anchor_flags_none !== null) continue;
				}
				if (u.anchor_text_pred_id !== -1 && (u.anchor_text_pred_id === -2 || !Xn(u.anchor_text_pred_id, e, t[3 * w + 1], t[3 * w + 2]))) continue;
				if (u.anchor_must_contain >= 0) {
					let n = t[3 * w + 2], r = !1;
					for (let i = t[3 * w + 1]; i < n; i++) if (e.charCodeAt(i) === u.anchor_must_contain) {
						r = !0;
						break;
					}
					if (!r) continue;
				}
				if (!(u.before_pc >= 0 && Zr(h, u.before_pc, t, w - 1, e, m, g, _) === Z)) {
					if (u.inline_when_type >= 0) {
						let n = w + 1;
						for (; n < s && m[t[3 * n]];) n++;
						if (n >= s || t[3 * n] !== u.inline_when_type || u.inline_when_values >= 0 && !$n(g, _, u.inline_when_values, e, t[3 * n + 1], t[3 * n + 2]) || u.inline_when_pred >= 0 && !Xn(u.inline_when_pred, e, t[3 * n + 1], t[3 * n + 2])) continue;
					} else if (Xr(h, u.when_pc, t, w + 1, s, e, m, g, _, u.max_capture_slots, v, y, o) === Z) continue;
					if (u.anchor_target_id !== -1) {
						let e = mi(u.anchor_target_id, r, i), t = u.precedence_override >= 0 ? u.precedence_override : ti(n[e]);
						a.emit(w, e, t);
					}
					if (u.capture_slot_targets !== null) {
						let e = u.capture_slot_targets;
						for (let t = 0; t < In; t += 3) {
							let o = e[Fn[t]];
							if (o < 0) continue;
							let s = mi(o, r, i), c = u.precedence_override >= 0 ? u.precedence_override : ti(n[s]), l = Fn[t + 2];
							for (let e = Fn[t + 1]; e < l; e++) a.emit(e, s, c);
						}
					}
					break;
				}
			}
		}
	}
}
function _i(e) {
	let t = Object.keys(e), n = t.map((t) => {
		return typeof (n = e[t]) == "function" ? {
			language: n,
			trim_start: 0,
			trim_end: 0,
			wrap_token: null
		} : {
			language: n.language,
			trim_start: n.trim_start ?? 0,
			trim_end: n.trim_end ?? 0,
			wrap_token: n.wrap_token ?? null
		};
		var n;
	}), r = /* @__PURE__ */ new WeakMap();
	return (e, i) => {
		let a = i.tokens, o = i.token_types, s = a.length / 3, c = r.get(o);
		if (c === void 0) {
			let e = new Int32Array(o.length).fill(-1), n = !1;
			for (let r = 0; r < t.length; r++) {
				let i = o.indexOf(t[r]);
				i !== -1 && (e[i] = r, n = !0);
			}
			c = { table: n ? e : null }, r.set(o, c);
		}
		let l = c.table;
		if (l === null) return i;
		let u = [], d = s;
		for (let t = 0; t < s; t++) {
			let r = a[3 * t], i = r < l.length ? l[r] : -1;
			if (i < 0) continue;
			let o = n[i], c = t, f = a[3 * t + 1], p = a[3 * t + 2];
			if (o.trim_start === 0 && o.trim_end === 0) for (; t + 1 < s && a[3 * (t + 1)] === r && a[3 * (t + 1) + 1] === p;) t++, p = a[3 * t + 2];
			let m = Math.min(f + o.trim_start, p), h = Math.max(p - o.trim_end, m), g = e.slice(m, h), _ = o.language(g), v = _.tokens.length / 3;
			u.push({
				host_idx: c,
				host_end_idx: t + 1,
				sub: _,
				content_start: m,
				entry: o,
				host_start: f,
				host_end: p
			});
			let y = v;
			o.wrap_token !== null && (o.trim_start > 0 && y++, o.trim_end > 0 && y++), d = d - (t + 1 - c) + y;
		}
		return u.length === 0 ? i : vi(i, u, d);
	};
}
function vi(e, t, n) {
	let r = e.tokens, i = r.length / 3, a = e.token_types.slice(), o = /* @__PURE__ */ new Map();
	for (let e = 0; e < a.length; e++) o.set(a[e], e);
	let s = (e) => {
		let t = o.get(e);
		return t === void 0 && (t = a.length, a.push(e), o.set(e, t)), t;
	}, c = [], l = [], u = (e) => {
		e: for (let t = c.length - 1; t >= 0; t--) {
			let n = c[t];
			if (n.length === e.length) {
				for (let t = 0; t < n.length; t++) if (n[t] !== e[t]) continue e;
				return l[t];
			}
		}
		let t = new Uint32Array(e.length);
		for (let n = 0; n < e.length; n++) t[n] = s(e[n]);
		return c.push(e), l.push(t), t;
	}, d = new Uint32Array(3 * n), f = 0, p = 0;
	for (let e = 0; e < i; e++) if (p < t.length && t[p].host_idx === e) {
		let { sub: n, content_start: r, entry: i, host_start: a, host_end: o, host_end_idx: c } = t[p++];
		e = c - 1;
		let l = u(n.token_types), m = i.wrap_token === null ? -1 : s(i.wrap_token);
		m !== -1 && i.trim_start > 0 && (d[3 * f] = m, d[3 * f + 1] = a, d[3 * f + 2] = r, f++);
		let h = n.tokens.length / 3;
		for (let e = 0; e < h; e++) {
			let t = 3 * e;
			d[3 * f] = l[n.tokens[t]], d[3 * f + 1] = n.tokens[t + 1] + r, d[3 * f + 2] = n.tokens[t + 2] + r, f++;
		}
		m !== -1 && i.trim_end > 0 && (d[3 * f] = m, d[3 * f + 1] = o - i.trim_end, d[3 * f + 2] = o, f++);
	} else {
		let t = 3 * e;
		d[3 * f] = r[t], d[3 * f + 1] = r[t + 1], d[3 * f + 2] = r[t + 2], f++;
	}
	return {
		tokens: d,
		token_types: a
	};
}
function yi(e) {
	return e === 32 || e === 9 || e === 13 || e === 10;
}
function bi(e, t, n) {
	for (; t < n && yi(e.charCodeAt(t));) t++;
	let r = t;
	for (; r < n && !yi(e.charCodeAt(r));) r++;
	return e.slice(t, r);
}
function xi(e, t, n) {
	if (t >= n) return 0;
	let r = e.charCodeAt(t);
	return r === 13 ? t + 1 < n && e.charCodeAt(t + 1) === 10 ? 2 : 1 : +(r === 10);
}
function Si(e, t, n) {
	if (t >= n) return 0;
	let r = e.charCodeAt(n - 1);
	return r === 10 ? n - 1 > t && e.charCodeAt(n - 2) === 13 ? 2 : 1 : +(r === 13);
}
function Ci(e) {
	let t = new Map(Object.entries(e.languages)), n = /* @__PURE__ */ new WeakMap();
	return (r, i) => {
		let a = i.tokens, o = i.token_types, s = a.length / 3, c = n.get(o);
		c === void 0 && (c = {
			label: o.indexOf(e.label),
			body: o.indexOf(e.body)
		}, n.set(o, c));
		let l = c.label, u = c.body;
		if (l === -1 || u === -1) return i;
		let d = [], f = s;
		for (let e = 0; e < s; e++) {
			if (a[3 * e] !== l) continue;
			let n = a[3 * e + 1], i = a[3 * e + 2];
			for (; e + 1 < s && a[3 * (e + 1)] === l;) e++, i = a[3 * e + 2];
			if (e + 1 >= s || a[3 * (e + 1)] !== u) continue;
			let o = t.get(bi(r, n, i));
			if (o === void 0) continue;
			let c = ++e, p = a[3 * e + 1], m = a[3 * e + 2];
			for (; e + 1 < s && a[3 * (e + 1)] === u && a[3 * (e + 1) + 1] === m;) e++, m = a[3 * e + 2];
			let h = p + xi(r, p, m), g = m - Si(r, h, m);
			if (h === g) continue;
			let _ = o(r.slice(h, g));
			d.push({
				host_idx: c,
				host_end_idx: e + 1,
				sub: _,
				content_start: h,
				entry: {
					language: o,
					trim_start: 0,
					trim_end: 0,
					wrap_token: null
				},
				host_start: p,
				host_end: m
			}), f = f - (e + 1 - c) + _.tokens.length / 3;
		}
		return d.length === 0 ? i : vi(i, d, f);
	};
}
function wi(e) {
	let t = e.hole_char ?? " ", n = e.may_match;
	return (r, i) => {
		if (n !== void 0 && !n(r)) return i;
		let a = i;
		for (let n = 0; n < 16; n++) {
			let n = Ti(e, t, r, a);
			if (n === a) return a;
			a = n;
		}
		return a;
	};
}
function Ti(e, t, n, r) {
	let i = r.tokens, a = r.token_types, o = i.length / 3, s = null;
	if (e.trigger_types !== void 0) {
		s = new Uint8Array(a.length);
		let t = !1;
		for (let n of e.trigger_types) {
			let e = a.indexOf(n);
			e < 0 || (s[e] = 1, t = !0);
		}
		if (!t) return r;
	}
	let c = a, l = null, u = () => {
		if (l !== null) return l;
		c = a.slice();
		let e = /* @__PURE__ */ new Map();
		for (let t = 0; t < c.length; t++) e.set(c[t], t);
		return l = e, e;
	}, d = (e) => {
		let t = u(), n = t.get(e);
		return n === void 0 && (n = c.length, c.push(e), t.set(e, n)), n;
	}, f = null, p = (e) => {
		f === null && (f = /* @__PURE__ */ new WeakMap());
		let t = f.get(e);
		if (t) return t;
		t = new Uint32Array(e.length);
		for (let n = 0; n < e.length; n++) t[n] = d(e[n]);
		return f.set(e, t), t;
	}, m = [], h = o, g = 0;
	for (; g < o;) {
		if (s !== null && s[i[3 * g]] === 0) {
			g++;
			continue;
		}
		let r = e.scan(i, n, g, c);
		if (r === null) {
			g++;
			continue;
		}
		let a = r.language ?? e.language;
		if (a === void 0) {
			g++;
			continue;
		}
		u();
		let o = Ei(r, n, i, a, t, p, d);
		m.push({
			out_idx: 0,
			out: o,
			token_start: r.token_start,
			token_end: r.token_end
		}), h += o.length - (r.token_end - r.token_start), g = r.token_end > g ? r.token_end : g + 1;
	}
	if (m.length === 0) return r;
	let _ = new Uint32Array(3 * h), v = 0, y = 0, b = 0;
	for (; b < o;) {
		if (y < m.length && m[y].token_start === b) {
			let e = m[y++];
			for (let t = 0; t < e.out.length; t++) {
				let n = e.out[t];
				_[3 * v] = n.type, _[3 * v + 1] = n.start, _[3 * v + 2] = n.end, v++;
			}
			b = e.token_end;
			continue;
		}
		let e = y < m.length ? m[y].token_start : o, t = e > b ? e : o;
		_.set(i.subarray(3 * b, 3 * t), 3 * v), v += t - b, b = t;
	}
	return {
		tokens: _.subarray(0, 3 * v),
		token_types: c
	};
}
function Ei(e, t, n, r, i, a, o) {
	let s = "", c = [], l = [];
	for (let n = 0; n < e.regions.length; n++) {
		let r = e.regions[n];
		if (r.kind === "content") {
			let e = t.slice(r.source_start, r.source_end), n = s.length;
			s += e, c.push({
				v_start: n,
				v_end: s.length,
				real_start: r.source_start
			});
		} else if (r.kind === "hole") {
			let t = r.source_end - r.source_start, n = s.length;
			s += e.fill_hole === void 0 ? i.length === 1 ? i.repeat(t) : i.repeat(t).slice(0, t) : e.fill_hole(s, t), l.push({
				v_start: n,
				v_end: s.length
			});
		}
	}
	let u = r(s), d = u.tokens, f = d.length / 3, p = a(u.token_types), m = [];
	for (let e = 0; e < f; e++) {
		let t = 3 * e, n = d[t + 1], r = d[t + 2], i = p[d[t]];
		for (let e = 0; e < c.length; e++) {
			let t = c[e];
			if (t.v_end <= n) continue;
			if (t.v_start >= r) break;
			let a = Math.max(n, t.v_start), o = Math.min(r, t.v_end);
			o <= a || m.push({
				type: i,
				v_start: a,
				real_start: t.real_start + (a - t.v_start),
				real_end: t.real_start + (o - t.v_start)
			});
		}
	}
	m.sort((e, t) => e.v_start - t.v_start);
	let h = [], g = 0;
	for (let t = 0; t < e.regions.length; t++) {
		let r = e.regions[t];
		if (r.kind === "content") for (; g < m.length && m[g].real_start < r.source_end;) {
			let e = m[g++];
			h.push({
				type: e.type,
				start: e.real_start,
				end: e.real_end
			});
		}
		else if (r.kind === "hole") for (let e = r.token_start; e < r.token_end; e++) {
			let t = 3 * e;
			h.push({
				type: n[t],
				start: n[t + 1],
				end: n[t + 2]
			});
		}
		else r.kind === "synthetic" && h.push({
			type: o(r.type_name),
			start: r.source_start,
			end: r.source_end
		});
	}
	return h;
}
function Di(e) {
	return "__claim" in e && typeof e.__claim == "function";
}
function Oi(e) {
	let t = [], n = [];
	for (let r = 0; r < e.length; r++) {
		let i = e[r];
		Di(i) ? n.push(i) : (n.length > 0 && (t.push({
			batch: Gt(n),
			fn: null
		}), n = []), t.push({
			batch: null,
			fn: i
		}));
	}
	return n.length > 0 && t.push({
		batch: Gt(n),
		fn: null
	}), t;
}
function ki(e) {
	let t = null;
	return (n, r) => {
		t === null && (t = Oi(e));
		let i = r;
		for (let e = 0; e < t.length; e++) {
			let r = t[e];
			if (r.batch !== null) {
				i = Ai(n, i, r.batch);
				continue;
			}
			let a = i.frames, o = i.tokens.length;
			i = (0, r.fn)(n, i), i.frames === void 0 && a !== void 0 && i.tokens.length === o && (i = {
				tokens: i.tokens,
				token_types: i.token_types,
				overlays: i.overlays,
				frames: a
			});
		}
		return i;
	};
}
function Ai(e, t, n) {
	let r = t.token_types.slice();
	ri.reset();
	for (let i = 0; i < n.length; i++) n[i].__claim(e, t.tokens, r, ri, t.frames);
	if (ri.count === 0) return {
		tokens: t.tokens,
		token_types: r,
		frames: t.frames
	};
	let i = new Uint32Array(t.tokens);
	return oi(i, ri), {
		tokens: i,
		token_types: r,
		frames: t.frames
	};
}
function ji(e, t, n = "type_claim") {
	return {
		reclassifier: e,
		produces: t,
		layer: n
	};
}
function Mi(e, t) {
	return {
		reclassifier: e,
		produces: [],
		layer: t
	};
}
function Ni(e) {
	let t = (t, n) => li(e, t, n);
	return t.__claim = e, t;
}
function Pi(e) {
	return typeof e != "function";
}
function Fi(e) {
	return e.produces.length === 0;
}
function Ii(e, t) {
	if (t === void 0 || t === "high") return e.map((e) => Pi(e) ? e.reclassifier : e);
	if (t === "low") {
		let t = [];
		for (let n of e) Pi(n) ? Fi(n) && t.push(n.reclassifier) : t.push(n);
		return t;
	}
	let n = new Set(t), r = [];
	for (let t of e) Pi(t) ? (Fi(t) || t.produces.some((e) => n.has(e))) && r.push(t.reclassifier) : r.push(t);
	return r;
}
function Li(e, t = []) {
	return (n) => {
		let r = ki(Ii(t, n?.fidelity)), i = Vi(e.token_types, t, n?.fidelity), a = Bi(e.token_types, n?.fidelity), o = n?.annotation ? b(n.annotation, e.token_types) : null;
		return (t) => {
			let n = y(t, e);
			i !== null && (Hi(n.tokens, i.remap), n.token_types = i.token_types);
			let s = r(t, n);
			if (a !== null && Hi(s.tokens, a), o !== null) {
				let e = o(t, s);
				e !== void 0 && (s.overlays = e);
			}
			return s;
		};
	};
}
var Ri = {
	boolean: "identifier",
	function: "identifier",
	decorator: "identifier"
}, zi = Object.keys(Ri);
function Bi(e, t) {
	if (t === void 0 || t === "high") return null;
	let n = t === "low" ? null : new Set(t), r = new Int32Array(e.length);
	r.fill(-1);
	let i = !1;
	for (let [t, a] of Object.entries(Ri)) {
		if (n !== null && n.has(t)) continue;
		let o = e.indexOf(t);
		if (o < 0) continue;
		let s = e.indexOf(a);
		s < 0 || (r[o] = s, i = !0);
	}
	return i ? r : null;
}
function Vi(e, t, n) {
	if (n === void 0 || n === "high") return null;
	let r = n === "low" ? null : new Set(n), i = new Int32Array(e.length);
	i.fill(-1);
	let a = e.length, o = !1;
	for (let n of t) if (Pi(n) && n.clears !== void 0) {
		for (let [t, s] of Object.entries(n.clears)) if (r === null || !r.has(t)) for (let t of s) {
			let n = e.indexOf(t);
			n < 0 || (i[n] = a, o = !0);
		}
	}
	return o ? {
		remap: i,
		token_types: [...e, ""]
	} : null;
}
function Hi(e, t) {
	let n = e.length / 3, r = t.length;
	for (let i = 0; i < n; i++) {
		let n = e[3 * i];
		if (n < r) {
			let r = t[n];
			r >= 0 && (e[3 * i] = r);
		}
	}
}
var Ui = class {
	constructor(e, t, n, r = ["comment"]) {
		this.input = e, this.tokens = t, this.token_types = n, this.count = t.length / 3;
		let i = -1, a = /* @__PURE__ */ new Set();
		for (let e of r) {
			let t = n.indexOf(e);
			t < 0 || (a.add(t), i < 0 && (i = t));
		}
		this.comment_id = i, this.trivia_set = a.size <= 1 ? null : a;
	}
	kind_of(e) {
		return this.tokens[3 * e];
	}
	text_of(e) {
		let t = this.tokens;
		return this.input.slice(t[3 * e + 1], t[3 * e + 2]);
	}
	is_trivia(e) {
		let t = this.tokens[3 * e];
		return this.trivia_set === null ? t === this.comment_id : this.trivia_set.has(t);
	}
	next_non_trivia(e) {
		let t = this.tokens, n = this.count, r = this.trivia_set;
		if (r === null) {
			let r = this.comment_id;
			for (let i = e; i < n; i++) if (t[3 * i] !== r) return i;
			return -1;
		}
		for (let i = e; i < n; i++) if (!r.has(t[3 * i])) return i;
		return -1;
	}
	prev_non_trivia(e) {
		let t = this.tokens, n = this.trivia_set;
		if (n === null) {
			let n = this.comment_id;
			for (let r = e; r >= 0; r--) if (t[3 * r] !== n) return r;
			return -1;
		}
		for (let r = e; r >= 0; r--) if (!n.has(t[3 * r])) return r;
		return -1;
	}
};
function Wi(e, t, n, r = ["comment"]) {
	return new Ui(e, t, n, r);
}
function Gi() {
	let e = [], t = {
		entries: e,
		paren_depth: 0,
		brace_depth: 0,
		bracket_depth: 0,
		length: () => e.length,
		top: () => e[e.length - 1],
		push(n, r) {
			e.push({
				bracket: n,
				data: r
			}), n === "(" ? t.paren_depth++ : n === "[" ? t.bracket_depth++ : t.brace_depth++;
		},
		pop() {
			let n = e.pop();
			if (n !== void 0) return n.bracket === "(" ? t.paren_depth-- : n.bracket === "[" ? t.bracket_depth-- : t.brace_depth--, n;
		}
	};
	return t;
}
var Ki = new Uint8Array(), qi = [], Ji = [
	"top",
	"paren",
	"bracket"
];
function Yi(e) {
	let t = [];
	for (let n = 0; n < e.length; n++) t.push(e.charCodeAt(n));
	return { codes: t };
}
function Xi(e, t, n, r) {
	let i = r.codes;
	if (n - t !== i.length) return !1;
	for (let n = 0; n < i.length; n++) if (e.charCodeAt(t + n) !== i[n]) return !1;
	return !0;
}
function Zi(e) {
	if (e === void 0) return [];
	let t = [];
	for (let n = 0; n < e.length; n++) t.push(e.charCodeAt(n));
	return t;
}
function Qi(e) {
	let t = Ji.slice(), n = (e) => {
		let n = t.indexOf(e);
		return n >= 0 ? n : (t.push(e), t.length - 1);
	}, r = (e.body_markers ?? []).map((e) => ({
		type: e.type,
		text: Yi(e.text),
		kind_id: n(e.kind)
	})), i = (e.prev_rules ?? []).map((e) => {
		let t = e.prev_last_char_in === void 0 ? null : [];
		if (t !== null && e.prev_last_char_in !== void 0) for (let n = 0; n < e.prev_last_char_in.length; n++) t.push(e.prev_last_char_in.charCodeAt(n));
		return {
			type: e.prev_type,
			texts: e.prev_texts === void 0 ? null : e.prev_texts.map(Yi),
			last_chars: t,
			in_kind_names: e.in_kinds ?? null,
			in_kind_ids: null,
			scan: e.scan_back === void 0 ? null : (r = e.scan_back, {
				over: r.over.map((e) => ({
					type: e.type,
					texts: e.texts === void 0 ? null : e.texts.map(Yi),
					chars: e.chars === void 0 ? null : Zi(e.chars)
				})),
				to_type: r.to.type,
				to_texts: r.to.texts === void 0 ? null : r.to.texts.map(Yi),
				to_last_chars: r.to.last_char_in === void 0 ? null : Zi(r.to.last_char_in),
				to_prev_chars: r.to.preceded_by_char_in === void 0 ? null : Zi(r.to.preceded_by_char_in),
				max: r.max === void 0 ? 16 : r.max,
				skip_groups: r.skip_groups ?? null
			}),
			kind_id: n(e.kind)
		};
		var r;
	});
	for (let e of i) {
		if (e.in_kind_names === null) continue;
		let n = /* @__PURE__ */ new Set();
		for (let r of e.in_kind_names) {
			let e = t.indexOf(r);
			e >= 0 ? n.add(e) : Y("frame_track", `in-kind:${r}`, `prev rule in_kinds kind "${r}" is not declared by the brace_kinds spec; the rule can never match`);
		}
		e.in_kind_ids = n;
	}
	return {
		kind_names: t,
		markers: r,
		pending_in_angles_kind: e.pending_in_angles_kind === void 0 ? -1 : n(e.pending_in_angles_kind),
		angle_type: e.angles?.type ?? null,
		angle_open: e.angles === void 0 ? null : Yi(e.angles.open),
		angle_closes: (e.angles?.closes ?? []).map((e) => ({
			text: Yi(e.text),
			pops: e.pops
		})),
		angle_reset_chars: Zi(e.angles?.reset_chars),
		marker_reset_chars: Zi(e.marker_reset_chars),
		prev_rules: i,
		default_kind: n(e.default_kind),
		start_kind: n(e.start_kind === void 0 ? e.default_kind : e.start_kind)
	};
}
function $i(e, t) {
	let n = Array(t.length).fill(null);
	for (let r of e.over) {
		let e = t.indexOf(r.type);
		if (e < 0) {
			Y("frame_track", `scan-over-type:${r.type}`, `scan_back over type "${r.type}" is not in the token vocabulary; the walk stops at it`);
			continue;
		}
		let i = r.texts === null && r.chars === null, a = n[e];
		a === null ? n[e] = {
			any: i,
			texts: r.texts,
			chars: r.chars
		} : (a.any = a.any || i, r.texts !== null && (a.texts = a.texts === null ? r.texts : a.texts.concat(r.texts)), r.chars !== null && (a.chars = a.chars === null ? r.chars : a.chars.concat(r.chars)));
	}
	let r = t.indexOf(e.to_type);
	return r < 0 && Y("frame_track", `scan-to-type:${e.to_type}`, `scan_back landing type "${e.to_type}" is not in the token vocabulary; the rule can never match`), {
		over: n,
		to_type_id: r,
		to_texts: e.to_texts,
		to_last_chars: e.to_last_chars,
		to_prev_chars: e.to_prev_chars,
		max: e.max,
		group_type_id: e.skip_groups === null ? -1 : t.indexOf(e.skip_groups)
	};
}
function ea(e, t) {
	let n = Array(t.length).fill(null);
	for (let r of e.markers) {
		let e = t.indexOf(r.type);
		if (e < 0) {
			Y("frame_track", `marker-type:${r.type}`, `body marker type "${r.type}" is not in the token vocabulary; the marker can never arm`);
			continue;
		}
		let i = n[e];
		i === null && (i = [], n[e] = i), i.push({
			text: r.text,
			kind_id: r.kind_id
		});
	}
	let r = e.angle_type === null ? -1 : t.indexOf(e.angle_type);
	e.angle_type !== null && r < 0 && Y("frame_track", `angle-type:${e.angle_type}`, `angle type "${e.angle_type}" is not in the token vocabulary; angle depth is never tracked`);
	let i = e.prev_rules.map((e) => {
		let n = t.indexOf(e.type);
		return n < 0 && Y("frame_track", `prev-rule-type:${e.type}`, `prev rule type "${e.type}" is not in the token vocabulary; the rule can never match`), {
			type_id: n,
			texts: e.texts,
			last_chars: e.last_chars,
			in_kind_ids: e.in_kind_ids,
			scan: e.scan === null ? null : $i(e.scan, t),
			kind_id: e.kind_id
		};
	}), a = Array(t.length).fill(null);
	for (let e of i) {
		if (e.type_id < 0) continue;
		let t = a[e.type_id];
		t === null && (t = [], a[e.type_id] = t), t.push(e);
	}
	return {
		marker_lists: n,
		angle_type_id: r,
		prev_rules: i,
		prev_rule_lists: a
	};
}
var ta = 127;
function na(e, t) {
	if (t.codes.length === 0) {
		for (let n = 0; n < 128; n++) ra(e, n, t);
		return;
	}
	let n = t.codes[0];
	ra(e, n < ta ? n : ta, t);
}
function ra(e, t, n) {
	let r = e[t];
	r === null ? e[t] = [n] : r.push(n);
}
function ia(e, t, n) {
	let r = t < n ? e.charCodeAt(t) : 0;
	return r < ta ? r : ta;
}
function aa(e, t) {
	let n = -1;
	e.ternary_qmark_type !== null && (n = t.indexOf(e.ternary_qmark_type), n < 0 && Y("frame_track", `qmark-type:${e.ternary_qmark_type}`, `ternary qmark type "${e.ternary_qmark_type}" is not in the token vocabulary; ternary colons are never marked`));
	let r = Array(t.length).fill(null);
	for (let n of e.stmt_rules) {
		let e = t.indexOf(n.type);
		if (e < 0) {
			Y("frame_track", `stmt-type:${n.type}`, `stmt flag trigger type "${n.type}" is not in the token vocabulary; the trigger can never fire`);
			continue;
		}
		let i = n.text.codes.length > 0 ? n.text.codes[0] : 0;
		if (i >= 128) {
			Y("frame_track", `stmt-text:${n.type}`, "stmt flag trigger text starting with a non-ascii char cannot be bucketed; the trigger can never fire");
			continue;
		}
		let a = r[e];
		a === null && (a = Array(128).fill(null), r[e] = a);
		let o = a[i];
		o === null && (o = [], a[i] = o), o.push(n);
	}
	return {
		qmark_type_id: n,
		stmt_lists: r
	};
}
function oa(e, t) {
	for (let n = 0; n < e.length; n++) if (t === e[n]) return !0;
	return !1;
}
function sa(e, t, n) {
	let r = n;
	for (; r >= 0 && 1 & t[e[3 * r]];) r--;
	return r;
}
function ca(e, t, n, r, i, a) {
	let o = t[3 * i + 1];
	if (r.to_texts !== null) {
		let t = !1;
		for (let n = 0; n < r.to_texts.length; n++) if (Xi(e, o, a, r.to_texts[n])) {
			t = !0;
			break;
		}
		if (!t) return !1;
	}
	if (r.to_last_chars !== null && !oa(r.to_last_chars, e.charCodeAt(a - 1))) return !1;
	if (r.to_prev_chars !== null) {
		let s;
		if (a - 2 >= o) s = e.charCodeAt(a - 2);
		else {
			let r = sa(t, n, i - 1);
			if (r < 0) return !1;
			s = e.charCodeAt(t[3 * r + 2] - 1);
		}
		if (!oa(r.to_prev_chars, s)) return !1;
	}
	return !0;
}
function la(e, t, n, r, i, a = -1) {
	let o = r.over, s = i, c = a;
	for (let i = 0; i < r.max; i++) {
		if (c < 0 && (s = sa(t, n, s), s < 0)) return !1;
		let i = 3 * s, a = t[i], l = t[i + 1], u = c >= 0 ? c : t[i + 2];
		if (c = -1, a === r.to_type_id && ca(e, t, n, r, s, u)) return !0;
		if (a === r.group_type_id && ga(e.charCodeAt(u - 1))) {
			let i = ya(e, t, n, r.group_type_id, s, u);
			if (i < 0) return !1;
			s = va, i > t[3 * s + 1] ? c = i : s--;
			continue;
		}
		let d = o[a] ?? null;
		if (d === null) return !1;
		if (!d.any) {
			let t = !1;
			if (d.texts !== null) {
				for (let n = 0; n < d.texts.length; n++) if (Xi(e, l, u, d.texts[n])) {
					t = !0;
					break;
				}
			}
			if (!t && d.chars !== null) {
				t = !0;
				for (let n = l; n < u; n++) if (!oa(d.chars, e.charCodeAt(n))) {
					t = !1;
					break;
				}
			}
			if (!t) return !1;
		}
		s--;
	}
	return !1;
}
var ua = 41, da = 93, fa = 125, pa = 40, ma = 91, ha = 123;
function ga(e) {
	return e === ua || e === da || e === fa;
}
function _a(e) {
	return e === pa || e === ma || e === ha;
}
var va = -1;
function ya(e, t, n, r, i, a) {
	let o = 0, s = i, c = a - 1;
	for (let i = 0; i < 256; i++) {
		if (t[3 * s] === r) {
			let n = t[3 * s + 1];
			for (; c >= n; c--) {
				let t = e.charCodeAt(c);
				if (ga(t)) o++;
				else if (_a(t) && --o === 0) return va = s, c;
			}
		}
		if (s = sa(t, n, s - 1), s < 0) return -1;
		c = t[3 * s + 2] - 1;
	}
	return -1;
}
function ba(e, t, n, r, i, a, o, s, c, l, u, d) {
	if (l >= 0) {
		let f = i.prev_rule_lists[c] ?? null;
		if (f === null) return r.default_kind;
		for (let r = 0; r < f.length; r++) {
			let i = f[r];
			if (i.texts !== null) {
				let e = !1;
				for (let t = 0; t < i.texts.length; t++) {
					let n = i.texts[t].codes;
					if (n.length === 1 && n[0] === l) {
						e = !0;
						break;
					}
				}
				if (!e) continue;
			} else if (i.last_chars !== null && !oa(i.last_chars, l)) continue;
			if ((i.in_kind_ids === null || i.in_kind_ids.has(o[s].kind)) && (i.scan === null || (i.scan.group_type_id === c && ga(l) ? la(e, t, n, i.scan, u, d) : la(e, t, n, i.scan, a)))) return i.kind_id;
		}
		return r.default_kind;
	}
	if (a < 0) return r.start_kind;
	let f = 3 * a, p = t[f], m = i.prev_rule_lists[p] ?? null;
	if (m === null) return r.default_kind;
	let h = t[f + 1], g = t[f + 2];
	for (let r = 0; r < m.length; r++) {
		let i = m[r];
		if (i.texts !== null) {
			let t = i.texts, n = !1;
			for (let r = 0; r < t.length; r++) if (Xi(e, h, g, t[r])) {
				n = !0;
				break;
			}
			if (!n) continue;
		} else if (i.last_chars !== null && !oa(i.last_chars, e.charCodeAt(g - 1))) continue;
		if ((i.in_kind_ids === null || i.in_kind_ids.has(o[s].kind)) && (i.scan === null || la(e, t, n, i.scan, p === i.scan.group_type_id && ga(e.charCodeAt(g - 1)) ? a : a - 1))) return i.kind_id;
	}
	return r.default_kind;
}
function xa(e, t, n) {
	if (e === void 0) return null;
	if (t === null) return Y("frame_track", `${n}-without-kinds`, `${n} is set but brace_kinds is not configured; it never matches`), null;
	let r = /* @__PURE__ */ new Set();
	for (let i of e) {
		let e = t.kind_names.indexOf(i);
		e >= 0 ? r.add(e) : Y("frame_track", `${n}:${i}`, `${n} kind "${i}" is not declared by the brace_kinds spec; it never matches`);
	}
	return r;
}
function Sa(e) {
	let t = (e) => e !== void 0 && e.length > 0 ? e.charCodeAt(0) : -1, n = [];
	if (e.at_start !== void 0) for (let t = 0; t < e.at_start.reset_chars.length; t++) n.push(e.at_start.reset_chars.charCodeAt(t));
	let r = (e.at_start?.transparent_texts_for_type ?? []).map((e) => ({
		type: e.type,
		texts: e.texts.map(Yi)
	})), i = e.brace_kinds === void 0 ? null : Qi(e.brace_kinds), a = xa(e.at_start?.rearm_after_close_kinds, i, "rearm_after_close_kinds"), o = xa(e.ternary?.optional_member_kinds, i, "optional_member_kinds"), s = e.stmt_flags ?? [];
	s.length > 7 && Y("frame_track", "stmt-flags-overflow", `stmt_flags declares ${s.length} flags but only 7 signal bits exist; extras are ignored`);
	let c = [], l = /* @__PURE__ */ new Map(), u = [], d = [], f = 0, p = (e, t) => {
		let n = `${e}\0${t}`, r = l.get(n);
		return r === void 0 && (r = {
			type: e,
			text: Yi(t),
			arm_mask: 0,
			clear_mask: 0
		}, l.set(n, r)), r;
	};
	for (let e = 0; e < s.length && e < 7; e++) {
		let t = s[e], n = 1 << e;
		c.push(t.name);
		for (let e of t.arm.texts) p(t.arm.type, e).arm_mask |= n;
		if (t.clear !== void 0) for (let e of t.clear.texts) p(t.clear.type, e).clear_mask |= n;
		if (t.clear_chars !== void 0) for (let e = 0; e < t.clear_chars.length; e++) {
			let r = t.clear_chars.charCodeAt(e), i = u.indexOf(r);
			i >= 0 ? d[i] |= n : (u.push(r), d.push(n));
		}
		!0 === t.clear_on_brace_close && (f |= n);
	}
	return {
		punct_type: e.punct_type,
		paren_open: t(e.brackets.paren?.open),
		paren_close: t(e.brackets.paren?.close),
		brace_open: t(e.brackets.brace?.open),
		brace_close: t(e.brackets.brace?.close),
		bracket_open: t(e.brackets.bracket?.open),
		bracket_close: t(e.brackets.bracket?.close),
		at_start_reset_chars: n,
		at_start_transparent: e.at_start?.transparent_types ?? [],
		at_start_transparent_texts: r,
		at_start_enabled: e.at_start !== void 0,
		rearm_kind_ids: a,
		brace_kinds: i,
		ternary_qmark_type: e.ternary?.qmark.type ?? null,
		ternary_qmark_text: e.ternary === void 0 ? null : Yi(e.ternary.qmark.text),
		ternary_colon_code: e.ternary !== void 0 && e.ternary.colon_char.length > 0 ? e.ternary.colon_char.charCodeAt(0) : -1,
		optional_kind_ids: o,
		stmt_flag_names: c,
		stmt_rules: Array.from(l.values()),
		stmt_clear_char_codes: u,
		stmt_clear_char_masks: d,
		stmt_brace_close_clear_mask: f,
		signals_enabled: e.ternary !== void 0 || c.length > 0
	};
}
function Ca(e, t) {
	let n = t.indexOf(e.punct_type);
	n < 0 && J() && Y("frame_track", `punct-type:${e.punct_type}`, `punct_type "${e.punct_type}" is not in the token vocabulary; no frames will be tracked`);
	let r = e.brace_kinds, i = r === null ? null : ea(r, t), a = e.signals_enabled ? aa(e, t) : null, o = null, s = null;
	if (e.at_start_enabled || r !== null || e.signals_enabled) {
		o = new Uint8Array(t.length);
		let n = t.indexOf("comment");
		n >= 0 && (o[n] |= 1);
		for (let n = 0; n < e.at_start_transparent.length; n++) {
			let r = t.indexOf(e.at_start_transparent[n]);
			r >= 0 && (o[r] |= 2);
		}
		for (let n of e.at_start_transparent_texts) {
			let e = t.indexOf(n.type);
			e >= 0 && (o[e] |= 4);
		}
		if (i !== null) {
			for (let e = 0; e < i.marker_lists.length; e++) i.marker_lists[e] !== null && (o[e] |= 8);
			i.angle_type_id >= 0 && (o[i.angle_type_id] |= 16);
		}
		if (a !== null) {
			a.qmark_type_id >= 0 && (o[a.qmark_type_id] |= 32);
			for (let e = 0; e < a.stmt_lists.length; e++) a.stmt_lists[e] !== null && (o[e] |= 64);
		}
		if (e.at_start_transparent_texts.length > 0) {
			s = Array(t.length).fill(null);
			for (let n of e.at_start_transparent_texts) {
				let e = t.indexOf(n.type);
				if (e < 0) continue;
				let r = s[e];
				r === null && (r = Array(128).fill(null), s[e] = r);
				for (let e of n.texts) na(r, e);
			}
		}
	}
	return {
		punct_id: n,
		kind_tables: i,
		signal_tables: a,
		type_flags: o,
		transparent_texts: s
	};
}
function wa(e) {
	let t = Sa(e), n = t.brace_kinds === null ? Ji : t.brace_kinds.kind_names, r = /* @__PURE__ */ new WeakMap();
	return t.signals_enabled ? (e, i) => {
		let a = r.get(i.token_types);
		a === void 0 && (a = Ca(t, i.token_types), r.set(i.token_types, a));
		let o = a.punct_id, s = a.kind_tables, c = a.type_flags, l = a.transparent_texts, u = a.signal_tables.stmt_lists, d = t.brace_kinds, f = t.at_start_enabled, p = t.paren_open, m = t.paren_close, h = t.brace_open, g = t.brace_close, _ = t.bracket_open, v = t.bracket_close, y = t.at_start_reset_chars, b = y.length, x = t.rearm_kind_ids, S = s === null ? null : s.marker_lists, C = t.ternary_qmark_text, w = t.ternary_colon_code, T = t.optional_kind_ids, E = t.stmt_clear_char_codes, D = t.stmt_clear_char_masks, O = E.length, k = t.stmt_brace_close_clear_mask, { tokens: A } = i, j = A.length / 3, M = new Uint32Array(j), N = new Uint8Array(3 * j), P = f ? new Uint8Array(j) : Ki, F = new Uint8Array(j), I = [{
			bracket: -1,
			kind: 0,
			enter_idx: -1,
			parent: -1
		}], L = 0, R = 1, z = [], B = [], V = 0, H = 0, U = [], W = [], ee = !1, G = 0, K = 0, te = 0, ne = 0, re = d === null ? qi : d.angle_reset_chars, ie = re.length, q = -1, ae = -1, oe = -1, se = d === null ? qi : d.marker_reset_chars, ce = se.length, le = -1;
		for (let t = 0; t < j; t++) {
			let n = 3 * t, r = A[n], i = c[r], a = !!(1 & i), j = !1;
			if (f && (j = !!(2 & i), P[t] = R, R !== 0 && !j && 4 & i && l !== null)) {
				let t = l[r], i = A[n + 1], a = A[n + 2], o = t === null ? null : t[ia(e, i, a)];
				if (o !== null) {
					for (let t = 0; t < o.length; t++) if (Xi(e, i, a, o[t])) {
						j = !0;
						break;
					}
				}
			}
			if (24 & i && S !== null) {
				if (8 & i) {
					let t = S[r];
					if (t !== null) {
						let r = A[n + 1], i = A[n + 2];
						for (let n = 0; n < t.length; n++) if (Xi(e, r, i, t[n].text)) {
							q = t[n].kind_id, ae = K, oe = G | te << 8 | ne << 16;
							break;
						}
					}
				}
				if (16 & i && d !== null) {
					let t = A[n + 1], r = A[n + 2];
					if (d.angle_open !== null && Xi(e, t, r, d.angle_open)) ne++;
					else {
						let n = d.angle_closes;
						for (let i = 0; i < n.length; i++) if (Xi(e, t, r, n[i].text)) {
							ne = Math.max(0, ne - n[i].pops);
							break;
						}
					}
				}
			}
			let ue = 0, de = !1;
			if (96 & i && (32 & i && C !== null && (!Xi(e, A[n + 1], A[n + 2], C) || T !== null && f && le >= 0 && P[le] === 1 && T.has(I[L].kind) || (V++, de = !0)), 64 & i)) {
				let t = u[r];
				if (t !== null) {
					let r = A[n + 1], i = A[n + 2], a = e.charCodeAt(r), o = a < 128 ? t[a] : null;
					if (o !== null) {
						for (let t = 0; t < o.length; t++) if (Xi(e, r, i, o[t].text)) {
							H = (H | o[t].arm_mask) & ~o[t].clear_mask;
							break;
						}
					}
				}
			}
			if (o >= 0 && r === o) {
				let r = A[n + 1], i = A[n + 2];
				for (let n = r; n < i; n++) {
					let i = e.charCodeAt(n);
					if (i === p) {
						f && (R = 0);
						let e = I.length;
						I.push({
							bracket: 0,
							kind: 1,
							enter_idx: t,
							parent: L
						}), z.push(L), B.push(R), U.push(V), W.push(H), L = e, R = 0, V = 0, H = 0, G++;
					} else if (i === m) z.length > 0 && (L = z.pop(), R = B.pop(), V = U.pop(), H = W.pop()), G > 0 && G--, f && (R = 0);
					else if (i === h) {
						f && (R = 0);
						let i = 0;
						d !== null && s !== null && (q >= 0 && ne === 0 && G === 0 && te === 0 ? (i = q, q = -1) : i = q >= 0 && ne > 0 ? d.pending_in_angles_kind >= 0 ? d.pending_in_angles_kind : d.default_kind : ba(e, A, c, d, s, le, I, L, o, n > r ? e.charCodeAt(n - 1) : -1, t, n));
						let a = I.length;
						I.push({
							bracket: 1,
							kind: i,
							enter_idx: t,
							parent: L
						}), z.push(L), B.push(R), U.push(V), W.push(H), L = a, R = 1, V = 0, H = 0, K++;
					} else if (i === g) {
						ne = 0;
						let e = !1;
						if (z.length > 0 && (L = z.pop(), R = B.pop(), V = U.pop(), H = W.pop() & ~k, e = !0), K > 0 && K--, f) {
							let t = 0;
							e && x !== null && x.has(I[L].kind) && (t = 1), R = t;
						}
					} else if (i === _) {
						f && (R = 0);
						let e = I.length;
						I.push({
							bracket: 2,
							kind: 2,
							enter_idx: t,
							parent: L
						}), z.push(L), B.push(R), U.push(V), W.push(H), L = e, R = 0, V = 0, H = 0, te++;
					} else if (i === v) z.length > 0 && (L = z.pop(), R = B.pop(), V = U.pop(), H = W.pop()), te > 0 && te--, f && (R = 0);
					else {
						if (i === w && V > 0) V--, ee && n === r || (ue |= 1);
						else if (O > 0) {
							for (let e = 0; e < O; e++) if (i === E[e]) {
								H &= ~D[e];
								break;
							}
						}
						for (let e = 0; e < ie; e++) if (i === re[e]) {
							ne = 0;
							break;
						}
						if (q >= 0 && K === ae && (G | te << 8 | ne << 16) === oe) {
							for (let e = 0; e < ce; e++) if (i === se[e]) {
								q = -1, ae = -1;
								break;
							}
						}
						if (f) {
							let e = !1;
							for (let t = 0; t < b; t++) if (i === y[t]) {
								e = !0;
								break;
							}
							R = +!!e;
						}
					}
				}
			} else !f || a || j || (R = 0);
			a || (le = t, ee = de), M[t] = L, F[t] = ue | H << 1, N[n] = G, N[n + 1] = K, N[n + 2] = te;
		}
		return {
			tokens: i.tokens,
			token_types: i.token_types,
			overlays: i.overlays,
			frames: {
				active_frame: M,
				depths: N,
				at_start: P,
				frames: I,
				kind_names: n,
				signals: F,
				flag_names: t.stmt_flag_names
			}
		};
	} : (e, i) => {
		let a = r.get(i.token_types);
		a === void 0 && (a = Ca(t, i.token_types), r.set(i.token_types, a));
		let o = a.punct_id, s = a.kind_tables, c = a.type_flags, l = a.transparent_texts, u = t.brace_kinds, d = t.at_start_enabled, f = t.paren_open, p = t.paren_close, m = t.brace_open, h = t.brace_close, g = t.bracket_open, _ = t.bracket_close, v = t.at_start_reset_chars, y = v.length, b = t.rearm_kind_ids, x = s === null ? null : s.marker_lists, { tokens: S } = i, C = S.length / 3, w = new Uint32Array(C), T = new Uint8Array(3 * C), E = d ? new Uint8Array(C) : Ki, D = [{
			bracket: -1,
			kind: 0,
			enter_idx: -1,
			parent: -1
		}], O = 0, k = 1, A = [], j = [], M = 0, N = 0, P = 0, F = 0, I = u === null ? qi : u.angle_reset_chars, L = I.length, R = -1, z = -1, B = -1, V = u === null ? qi : u.marker_reset_chars, H = V.length, U = -1;
		for (let t = 0; t < C; t++) {
			let n = 3 * t, r = S[n], i = c === null ? 0 : c[r], a = !!(1 & i), C = !1;
			if (d && (C = !!(2 & i), E[t] = k, k !== 0 && !C && 4 & i && l !== null)) {
				let t = l[r], i = S[n + 1], a = S[n + 2], o = t === null ? null : t[ia(e, i, a)];
				if (o !== null) {
					for (let t = 0; t < o.length; t++) if (Xi(e, i, a, o[t])) {
						C = !0;
						break;
					}
				}
			}
			if (24 & i && x !== null) {
				if (8 & i) {
					let t = x[r];
					if (t !== null) {
						let r = S[n + 1], i = S[n + 2];
						for (let n = 0; n < t.length; n++) if (Xi(e, r, i, t[n].text)) {
							R = t[n].kind_id, z = N, B = M | P << 8 | F << 16;
							break;
						}
					}
				}
				if (16 & i && u !== null) {
					let t = S[n + 1], r = S[n + 2];
					if (u.angle_open !== null && Xi(e, t, r, u.angle_open)) F++;
					else {
						let n = u.angle_closes;
						for (let i = 0; i < n.length; i++) if (Xi(e, t, r, n[i].text)) {
							F = Math.max(0, F - n[i].pops);
							break;
						}
					}
				}
			}
			if (o >= 0 && r === o) {
				let r = S[n + 1], i = S[n + 2];
				for (let n = r; n < i; n++) {
					let i = e.charCodeAt(n);
					if (i === f) {
						d && (k = 0);
						let e = D.length;
						D.push({
							bracket: 0,
							kind: 1,
							enter_idx: t,
							parent: O
						}), A.push(O), j.push(k), O = e, k = 0, M++;
					} else if (i === p) A.length > 0 && (O = A.pop(), k = j.pop()), M > 0 && M--, d && (k = 0);
					else if (i === m) {
						d && (k = 0);
						let i = 0;
						u !== null && s !== null && (R >= 0 && F === 0 && M === 0 && P === 0 ? (i = R, R = -1) : R >= 0 && F > 0 ? i = u.pending_in_angles_kind >= 0 ? u.pending_in_angles_kind : u.default_kind : c !== null && (i = ba(e, S, c, u, s, U, D, O, o, n > r ? e.charCodeAt(n - 1) : -1, t, n)));
						let a = D.length;
						D.push({
							bracket: 1,
							kind: i,
							enter_idx: t,
							parent: O
						}), A.push(O), j.push(k), O = a, k = 1, N++;
					} else if (i === h) {
						F = 0;
						let e = !1;
						if (A.length > 0 && (O = A.pop(), k = j.pop(), e = !0), N > 0 && N--, d) {
							let t = 0;
							e && b !== null && b.has(D[O].kind) && (t = 1), k = t;
						}
					} else if (i === g) {
						d && (k = 0);
						let e = D.length;
						D.push({
							bracket: 2,
							kind: 2,
							enter_idx: t,
							parent: O
						}), A.push(O), j.push(k), O = e, k = 0, P++;
					} else if (i === _) A.length > 0 && (O = A.pop(), k = j.pop()), P > 0 && P--, d && (k = 0);
					else {
						for (let e = 0; e < L; e++) if (i === I[e]) {
							F = 0;
							break;
						}
						if (R >= 0 && N === z && (M | P << 8 | F << 16) === B) {
							for (let e = 0; e < H; e++) if (i === V[e]) {
								R = -1, z = -1;
								break;
							}
						}
						if (d) {
							let e = !1;
							for (let t = 0; t < y; t++) if (i === v[t]) {
								e = !0;
								break;
							}
							k = +!!e;
						}
					}
				}
			} else !d || a || C || (k = 0);
			a || (U = t), w[t] = O, T[n] = M, T[n + 1] = N, T[n + 2] = P;
		}
		return {
			tokens: i.tokens,
			token_types: i.token_types,
			overlays: i.overlays,
			frames: {
				active_frame: w,
				depths: T,
				at_start: E,
				frames: D,
				kind_names: n,
				signals: Ki,
				flag_names: t.stmt_flag_names
			}
		};
	};
}
function Ta(e) {
	let t = [];
	if (e.refuse_if !== void 0) for (let n = 0; n < e.refuse_if.first_char_in.length; n++) t.push(e.refuse_if.first_char_in.charCodeAt(n));
	return (n, r) => {
		let { tokens: i, token_types: a } = r, o = a.slice(), s = o.indexOf(e.anchor_type);
		if (s < 0) return J() && Y("merge_adjacent", `anchor-type:${e.anchor_type}`, `anchor type "${e.anchor_type}" is not in the token vocabulary; pass disabled`), {
			tokens: new Uint32Array(i),
			token_types: o
		};
		let c = [];
		for (let t of e.consume_next_types) {
			let e = o.indexOf(t);
			e >= 0 && c.push(e);
		}
		if (c.length === 0) return {
			tokens: new Uint32Array(i),
			token_types: o
		};
		let l = -1, u = 0;
		e.refuse_if !== void 0 && (l = o.indexOf(e.refuse_if.type_must_be), u = e.refuse_if.offset);
		let d = e.result_type ?? e.anchor_type, f = o.indexOf(d);
		f < 0 && (f = o.length, o.push(d));
		let p = i.length / 3, m = new Uint32Array(i.length), h = 0;
		for (let e = 0; e < p; e++) {
			let r = 3 * e, a = i[r], o = i[r + 1], d = i[r + 2];
			if (a === s && e + 1 < p) {
				let r = i[3 * (e + 1)], a = !1;
				for (let e = 0; e < c.length; e++) if (c[e] === r) {
					a = !0;
					break;
				}
				if (a) {
					let r = !1;
					if (l >= 0 && t.length > 0) {
						let a = e + u;
						if (a < p && i[3 * a] === l) {
							let e = n.charCodeAt(i[3 * a + 1]);
							for (let n = 0; n < t.length; n++) if (e === t[n]) {
								r = !0;
								break;
							}
						}
					}
					if (!r) {
						let t = i[3 * (e + 1) + 2];
						m[h++] = f, m[h++] = o, m[h++] = t, e++;
						continue;
					}
				}
			}
			m[h++] = a, m[h++] = o, m[h++] = d;
		}
		return {
			tokens: m.subarray(0, h),
			token_types: o
		};
	};
}
function Ea(e) {
	let t = e.post_open_required === void 0 ? null : new Set(e.post_open_required.text_in);
	return Ni((n, r, i, a) => {
		let o = r.length / 3;
		if (o === 0) return;
		let s = i.indexOf(e.open_type), c = i.indexOf(e.close_type);
		if (s < 0 || c < 0) {
			if (J()) {
				let t = s < 0 ? e.open_type : e.close_type;
				Y("matched_bracket", `endpoint-type:${t}`, `endpoint type "${t}" is not in the token vocabulary; pass disabled`);
			}
			return;
		}
		let l = i.indexOf("comment"), u = e.post_open_required === void 0 ? -1 : i.indexOf(e.post_open_required.type);
		if (e.post_open_required !== void 0 && u < 0) return void (J() && Y("matched_bracket", `post-open-type:${e.post_open_required.type}`, `post_open_required type "${e.post_open_required.type}" is not in the token vocabulary; pass disabled`));
		let d = e.retag_open_to === void 0 ? s : i.indexOf(e.retag_open_to), f = e.retag_close_to === void 0 ? c : i.indexOf(e.retag_close_to);
		if (d < 0 || f < 0) {
			if (J()) {
				let t = d < 0 ? e.retag_open_to : e.retag_close_to;
				Y("matched_bracket", `retag-type:${t}`, `retag target "${t}" is not in the token vocabulary; pass disabled`);
			}
			return;
		}
		let p = ti(e.retag_open_to ?? e.open_type), m = ti(e.retag_close_to ?? e.close_type), h = (e) => n.slice(r[3 * e + 1], r[3 * e + 2]), g = (e) => {
			for (let t = e; t < o; t++) if (r[3 * t] !== l) return t;
			return -1;
		};
		for (let n = 0; n < o; n++) if (r[3 * n] === s && h(n) === e.open_text) {
			if (t !== null) {
				let e = g(n + 1);
				if (e === -1 || r[3 * e] !== u || !t.has(h(e))) continue;
			}
			for (let t = n + 1; t < o; t++) if (r[3 * t] === c && h(t) === e.close_text) {
				d !== s && a.emit(n, d, p), f !== c && a.emit(t, f, m), n = t;
				break;
			}
		}
	});
}
function Da(e, t) {
	let n = /* @__PURE__ */ new Map(), r = /* @__PURE__ */ new Map();
	for (let i of t.styles) {
		let t = e.indexOf(i.open_type), a = e.indexOf(i.close_type);
		t >= 0 && n.set(t, i.style_name), a >= 0 && r.set(a, i.style_name);
	}
	return {
		by_open_id: n,
		by_close_id: r
	};
}
function Oa(e) {
	return (t, n) => {
		let { tokens: r, token_types: i } = n, a = i.slice(), o = Da(a, e);
		if (o.by_open_id.size === 0 && o.by_close_id.size === 0) return J() && Y("compound_compose", "no-styles", "none of the configured open/close marker types are in the token vocabulary; pass disabled"), n;
		let s = /* @__PURE__ */ new Map();
		for (let e = 0; e < a.length; e++) s.set(a[e], e);
		let c = (e) => {
			let t = s.get(e);
			return t === void 0 && (t = a.length, a.push(e), s.set(e, t)), t;
		}, l = (t, n) => t.length === 0 ? n : n === "" || e.dedup_against_base && t.indexOf(n) !== -1 ? t.join(e.join_separator) : t.join(e.join_separator) + e.join_separator + n, u = new Uint32Array(r.length), d = [], f = 0, p = a.length, m = Array(p).fill(void 0), h = Array(p).fill(void 0);
		for (let [e, t] of o.by_open_id) m[e] = t;
		for (let [e, t] of o.by_close_id) h[e] = t;
		let g = s.size === p, _ = -2;
		for (let n = 0; n < r.length; n += 3) {
			let i = r[n], o = r[n + 1], s = r[n + 2];
			e.auto_pop_on_newline && d.length > 0 && (_ !== -1 && _ < f && (_ = t.indexOf("\n", f)), _ !== -1 && _ < o && (d.length = 0));
			let p = m[i], v = p === void 0 ? h[i] : void 0;
			if (p !== void 0) {
				let t, r = d.lastIndexOf(p);
				r === -1 ? (d.push(p), t = d.join(e.join_separator)) : (t = d.join(e.join_separator), d.length = r), u[n] = c(t);
			} else if (v !== void 0) {
				let t = d.join(e.join_separator), r = d.lastIndexOf(v);
				r !== -1 && (d.length = r), u[n] = c(t);
			} else u[n] = d.length === 0 && g ? i : c(l(d, a[i]));
			u[n + 1] = o, u[n + 2] = s, f = s;
		}
		return {
			tokens: u,
			token_types: a,
			overlays: n.overlays,
			frames: n.frames
		};
	};
}
function ka(e) {
	return typeof (typeof e == "function" ? e : e.reclassifier).__claim == "function";
}
function* Aa(e) {
	if (e.length <= 1) yield e.slice();
	else for (let t = 0; t < e.length; t++) {
		let n = [...e.slice(0, t), ...e.slice(t + 1)];
		for (let r of Aa(n)) yield [e[t], ...r];
	}
}
function ja(e) {
	let t = [];
	for (let n of e) {
		let e = ka(n), r = t[t.length - 1];
		r && r.is_claim === e ? r.entries.push(n) : t.push({
			is_claim: e,
			entries: [n]
		});
	}
	let n = t.map((e) => {
		if (!e.is_claim || e.entries.length <= 1) return [e.entries];
		let t = [];
		for (let n of Aa(e.entries)) t.push(n);
		return t;
	}), r = [[]];
	for (let e of n) {
		let t = [];
		for (let n of r) for (let r of e) t.push([...n, ...r]);
		r = t;
	}
	return r;
}
function Ma(e, t) {
	let n = [], r = e.tokens.length / 3;
	for (let i = 0; i < r; i++) {
		let r = e.tokens[3 * i + 1], a = e.tokens[3 * i + 2];
		n.push({
			type: e.token_types[e.tokens[3 * i]],
			value: t.slice(r, a),
			start: r,
			end: a
		});
	}
	return n;
}
function Na(e) {
	let t = /* @__PURE__ */ new Map();
	for (let n = 0; n < e.length; n++) {
		let r = e[n], i = t.get(r.token_idx);
		(i === void 0 || r.precedence > i.precedence) && t.set(r.token_idx, r);
	}
	return Array.from(t.values());
}
function Pa(e, t, n) {
	let r = [], i = new Uint32Array(t.tokens), a = t.token_types.slice(), o = [], s = [], c = () => {
		if (o.length === 0) return;
		let t = [];
		for (let n = 0; n < o.length; n++) {
			let c = [];
			o[n](e, i, a, { emit: (e, t, n) => {
				c.push({
					token_idx: e,
					type_id: t,
					precedence: n
				});
			} }), t.push(c.slice()), r.push({
				pass_index: s[n],
				claims: c.slice()
			});
		}
		let n = [];
		for (let e of t) for (let t of e) n.push(t);
		let c = Na(n);
		for (let e of c) i[3 * e.token_idx] = e.type_id;
		o.length = 0, s.length = 0;
	}, l = 0;
	for (let t of n) {
		let n = typeof t == "function" ? t : t.reclassifier, r = n.__claim;
		if (typeof r == "function") {
			o.push(r), s.push(l), l++;
			continue;
		}
		c();
		let u = n(e, {
			tokens: i,
			token_types: a
		});
		i = new Uint32Array(u.tokens), a = u.token_types, l++;
	}
	return c(), {
		claims_per_pass: r,
		token_types: a
	};
}
function Fa(e, t, n) {
	let { claims_per_pass: r, token_types: i } = n, a = /* @__PURE__ */ new Map();
	for (let { pass_index: e, claims: t } of r) for (let n of t) {
		let t = a.get(n.token_idx);
		t || (t = [], a.set(n.token_idx, t)), t.push({
			pass_index: e,
			type_id: n.type_id
		});
	}
	let o = [];
	for (let [n, r] of a) new Set(r.map((e) => e.type_id)).size <= 1 || o.push({
		token_idx: n,
		value: e.slice(t.tokens[3 * n + 1], t.tokens[3 * n + 2]),
		contenders: r.map((e) => ({
			pass_index: e.pass_index,
			type_name: i[e.type_id] ?? `#${e.type_id}`
		}))
	});
	return o.sort((e, t) => e.token_idx - t.token_idx), o;
}
function Ia(e, t) {
	return e << 5 | (t < 32 ? t : 31);
}
function La(e, t = {}) {
	let n = !0 === t.fold, r = Array(4096).fill(null), i = /* @__PURE__ */ new Map(), a = Infinity, o = 0;
	for (let t = 0; t < e.length; t++) for (let n of e[t]) {
		if (n.length === 0 || i.has(n)) continue;
		let e = t + 1;
		i.set(n, e), n.length < a && (a = n.length), n.length > o && (o = n.length);
		let s = n.charCodeAt(0);
		if (s >= 128) continue;
		let c = new Uint16Array(n.length);
		for (let e = 0; e < n.length; e++) c[e] = n.charCodeAt(e);
		let l = Ia(s, n.length), u = r[l];
		u === null && (u = [], r[l] = u), u.push({
			codes: c,
			value: e
		});
	}
	return {
		buckets: r,
		min_len: a === Infinity ? 1 : a,
		max_len: o,
		fold: n,
		exact: i
	};
}
function Ra(e, t, n, r) {
	let i = r - n;
	if (i < e.min_len || i > e.max_len) return 0;
	let a = t.charCodeAt(n);
	if (a >= 128) return za(e, t, n, r);
	let o = e.fold;
	o && a >= 65 && a <= 90 && (a |= 32);
	let s = e.buckets[Ia(a, i)];
	if (s === null) return 0;
	for (let a = 0; a < s.length; a++) {
		let c = s[a].codes;
		if (c.length !== i) continue;
		let l = 1;
		for (; l < i; l++) {
			let i = t.charCodeAt(n + l);
			if (i !== c[l]) {
				if (!o) break;
				if (i >= 128) return za(e, t, n, r);
				if (i < 65 || i > 90 || (32 | i) !== c[l]) break;
			}
		}
		if (l === i) return s[a].value;
	}
	return 0;
}
function za(e, t, n, r) {
	let i = e.fold ? t.slice(n, r).toLowerCase() : t.slice(n, r);
	return e.exact.get(i) ?? 0;
}
var Ba = (e) => ({
	__range: !0,
	pairs: e
}), Va = (e) => typeof e == "object" && !!e && !0 === e.__range, Ha = Ba([["a", "z"]]), Ua = Ba([["A", "Z"]]), Wa = Ba([["a", "z"], ["A", "Z"]]), Ga = Ba([["0", "9"]]), Ka = Ba([
	["a", "z"],
	["A", "Z"],
	["0", "9"]
]), qa = Ba([
	["0", "9"],
	["a", "f"],
	["A", "F"]
]), Ja = (e) => ({ state: e }), Ya = (e) => ({
	state: e,
	exit: !0
}), Xa = () => ({ exit: !0 }), Za = (e) => e ? Ya(e) : {}, Qa = (e, t, n) => {
	let r = Array.isArray(e) ? e : [e], i = [], a = [];
	for (let e of r) Va(e) ? a.push(...e.pairs) : i.push(e);
	let o = { ...n };
	return t != null && (o.token = t), i.length === 1 ? o.match = i[0] : i.length > 1 && (o.match = i), a.length && (o.range = a), o;
}, $a = (e, t, n = {}) => Qa(e, t, n), eo = (e, t = {}) => Qa(e, null, t), to = (e, t = {}, n = "keyword") => ({
	match: e,
	boundary: !0,
	token: n,
	...t
}), no = (e, t, n, r = {}) => ({
	match_within: {
		start: e,
		end: t,
		...r
	},
	token: n
}), ro = (e = {}) => ({
	any: !0,
	...e
});
function io(e, t, n = {}) {
	return so(e, t, n, !1).text;
}
function ao(e, t, n = {}) {
	return so(e, t, n, !0);
}
var oo = new Uint32Array();
function so(e, t, n, r) {
	let i = Xe(n.whitespace) !== 0 || Ze(n.indent_guides) !== 0, a = _e(e, t, n.overlays);
	if (a === void 0) return {
		text: e,
		segments: r && e.length !== 0 ? Uint32Array.of(0, e.length, 0) : oo
	};
	let { skip_ranges: o, elided_lines: s } = a, c = G(e), l = c.length, u = o.length / 2, d = "", f = [];
	function p(t, n) {
		if (!(t >= n)) {
			if (r) {
				let e = f.length;
				e !== 0 && f[e - 2] === t && f[e - 1] + (f[e - 2] - f[e - 3]) === d.length ? f[e - 2] = n : f.push(t, n, d.length);
			}
			d += e.substring(t, n);
		}
	}
	for (let t = 1; t <= l; t++) {
		if (t <= s.length && s[t - 1] === 1) continue;
		let n = c[t - 1], r = t < l ? c[t] - 1 : e.length, a = co(e, o, n, r, i), f = n, m = uo(o, u, f);
		for (; m < u && f < a;) {
			let e = o[2 * m];
			if (e >= a) break;
			let t = o[2 * m + 1];
			e > f && p(f, e);
			let n = t < a ? t : a, r = e > f ? e : f;
			n > r && (d += " ".repeat(n - r), f = n), m++;
		}
		p(f, a), t < l && p(r, r + 1);
	}
	return {
		text: d,
		segments: r ? Uint32Array.from(f) : oo
	};
}
function co(e, t, n, r, i) {
	let a = t.length / 2, o = r - 1, s = !1;
	for (; o >= n;) {
		let n = lo(t, a, o);
		if (n >= 0) {
			s = !0, o = t[2 * n] - 1;
			continue;
		}
		let r = e.charCodeAt(o);
		if (r !== 32 && r !== 9 && r !== 13) break;
		o--;
	}
	return i && !s ? r : o + 1;
}
function lo(e, t, n) {
	if (t === 0) return -1;
	let r = 0, i = t - 1;
	for (; r < i;) {
		let t = r + i + 1 >>> 1;
		e[2 * t] <= n ? r = t : i = t - 1;
	}
	return e[2 * r] <= n && n < e[2 * r + 1] ? r : -1;
}
function uo(e, t, n) {
	let r = 0, i = t;
	for (; r < i;) {
		let t = r + i >>> 1;
		e[2 * t + 1] <= n ? r = t + 1 : i = t;
	}
	return r;
}
export { Ka as ALNUM, Ga as DIGIT, o as FRAME_BRACKET_BRACE, u as FRAME_BRACKET_BRACKET, p as FRAME_BRACKET_PAREN, s as FRAME_KIND_BRACKET, f as FRAME_KIND_PAREN, i as FRAME_KIND_TOP, zi as GRAMMAR_EXTENSION_CATEGORIES, Ri as GRAMMAR_EXTENSION_DOWNGRADES, qa as HEX, Wa as LETTER, Ha as LOWER, e as OVERLAY_LINE_MODE, d as OVERLAY_VERBATIM, a as RUN_EMITTING, n as RUN_NONE, t as RUN_TOKENLESS, r as SIGNAL_TERNARY_COLON, Ua as UPPER, Mi as always, Yt as any_of, Ni as as_claim_producer, Qt as balanced_parens, b as build_annotation_extractor, Zt as capture, Pa as collect_claims_per_pass, c as compile, La as compile_word_table, Oa as compound_compose, Li as create_language, J as debug_enabled, Qr as disassemble_rules, _i as embed_grammars, wi as embed_interleaved, Ci as embed_labelled, Ja as enter, Tt as escape_html, ro as fallback, Fa as find_claim_conflicts, wa as frame_track, Ya as goto, Ur as is_value_only_operator, to as keyword, Xa as leave, Gi as make_scope_stack, Wi as make_token_view, $a as match, Ea as matched_bracket, Ta as merge_adjacent, en as not, eo as on, Xt as optional, ge as overlays, tn as params, ja as permute_claim_producers, ti as precedence_for, Mt as promote_by_text_set, It as promote_by_upper_snake_case, Kt as promote_function_calls, Nt as promote_pascal_case, Ba as range, ki as reclassify, $t as repeat, hi as rewrite_types, Jt as seq, kt as set_debug_warnings, ji as tag, Za as to, Ve as to_html, He as to_parts, y as tokenize, Ma as tokens_to_named, qt as type, nn as type_span, l as verify, io as visible_text, ao as visible_text_map, Y as warn_once, no as within, Ra as word_table_get };
