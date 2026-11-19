import http from 'node:http';

// Shared HTTP helper for server integration suites. New suites should use
// this instead of copying the http.request boilerplate.
export function makeReq(port) {
	return function req(method, pathname, body, headers = {}) {
		return new Promise((resolve, reject) => {
			const data = body ? JSON.stringify(body) : null;
			const opts = {
				hostname: '127.0.0.1',
				port,
				path: pathname,
				method,
				headers: {
					...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
					...headers,
				},
			};
			const r = http.request(opts, (res) => {
				let buf = '';
				res.on('data', (c) => { buf += c; });
				res.on('end', () => {
					let json = null;
					try { json = JSON.parse(buf); } catch { json = { _raw: buf }; }
					resolve({ status: res.statusCode, json });
				});
			});
			r.on('error', reject);
			if (data) r.write(data);
			r.end();
		});
	};
}
