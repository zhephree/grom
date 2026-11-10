// auth.js — auth banner + login/logout (GH #115: split from dashboard/index.html).

export async function checkAuth() {
	try {
		const r = await fetch('/api/health', { credentials: 'same-origin' });
		if (!r.ok) return;
		const j = await r.json();
		const banner = document.getElementById('authBanner');
		if (!banner) return;
		banner.classList.toggle('is-visible', !!j.auth);
		// update banner text to reflect enabled state vs needs login
		const title = banner.querySelector('span:nth-child(2)');
		if (title)
			title.textContent = j.auth
				? '🔒 Auth enabled — direct loopback bypasses, proxied requests need token'
				: 'Authentication required';
	} catch {}
}
export function showAuthBanner(show) {
	const el = document.getElementById('authBanner');
	if (el) el.classList.toggle('is-visible', !!show);
}

document.addEventListener('DOMContentLoaded', () => {
	checkAuth();
	const loginBtn = document.getElementById('authLoginBtn');
	const input = document.getElementById('authTokenInput');
	const msg = document.getElementById('authMsg');
	const logoutBtn = document.getElementById('authLogoutBtn');
	async function doLogin() {
		const t = (input.value || '').trim();
		if (!t) {
			msg.textContent = 'enter token';
			return;
		}
		msg.textContent = '…';
		try {
			const r = await fetch('/api/auth/login', {
				method: 'POST',
				headers: { Authorization: 'Bearer ' + t },
			});
			const j = await r.json().catch(() => ({}));
			if (r.ok && j.ok) {
				msg.textContent = 'ok — reloading';
				location.reload();
			} else {
				msg.textContent = j.error || 'login failed (' + r.status + ')';
			}
		} catch (e) {
			msg.textContent = e.message;
		}
	}
	loginBtn?.addEventListener('click', doLogin);
	input?.addEventListener('keydown', (e) => {
		if (e.key === 'Enter') doLogin();
	});
	logoutBtn?.addEventListener('click', async () => {
		await fetch('/api/auth/logout', { method: 'POST' });
		location.reload();
	});
	// show logout if cookie present (best-effort)
	if (document.cookie.includes('devflow_token')) {
		if (logoutBtn) logoutBtn.classList.remove('is-hidden');
	}
});
