// auth.js — auth banner + login/logout (GH #115: split from dashboard/index.html).

export async function checkAuth() {
	try {
		const r = await fetch('/api/health', { credentials: 'same-origin' });
		if (!r.ok) return;
		const j = await r.json();
		const banner = document.getElementById('authBanner');
		if (!banner) return;
		if (!j.auth) {
			banner.classList.remove('is-visible');
			return;
		}
		const hasCookie = !!j.cookie;
		if (j.authed) {
			if (hasCookie) {
				// cookie-authed: hide the token prompt, offer logout only
				banner.classList.add('is-visible');
				banner.classList.add('is-authed');
				const title = banner.querySelector('.auth-title');
				if (title) title.textContent = 'Logged in';
				const input = document.getElementById('authTokenInput');
				const loginBtn = document.getElementById('authLoginBtn');
				if (input) input.style.display = 'none';
				if (loginBtn) loginBtn.style.display = 'none';
				const logoutBtn = document.getElementById('authLogoutBtn');
				if (logoutBtn) logoutBtn.classList.remove('is-hidden');
			} else {
				// loopback bypass — no login needed, hide entirely
				banner.classList.remove('is-visible');
			}
			return;
		}
		banner.classList.remove('is-authed');
		banner.classList.add('is-visible');
		// needs login: show prompt
		const title = banner.querySelector('.auth-title');
		if (title) title.textContent = 'Authentication required';
		const input = document.getElementById('authTokenInput');
		const loginBtn = document.getElementById('authLoginBtn');
		if (input) input.style.display = '';
		if (loginBtn) loginBtn.style.display = '';
	} catch {}
}
export function showAuthBanner(show) {
	const el = document.getElementById('authBanner');
	if (!el) return;
	if (show) {
		// forced visible (e.g. 401): ensure it's the login prompt, not the authed state
		el.classList.remove('is-authed');
		const input = document.getElementById('authTokenInput');
		const loginBtn = document.getElementById('authLoginBtn');
		if (input) input.style.display = '';
		if (loginBtn) loginBtn.style.display = '';
		const title = el.querySelector('.auth-title');
		if (title) title.textContent = 'Authentication required';
	}
	el.classList.toggle('is-visible', !!show);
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
	// logout visibility is handled in checkAuth() via the server-reported
	// cookie flag (the grom_token cookie is HttpOnly, invisible to
	// document.cookie, so we can't detect it here).
});
