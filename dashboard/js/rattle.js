// rattle.js — <grom-rattle> custom element: attribute-selected terminal spinner.
// Frames/intervals come from ./rattle-presets.js (vyfor/rattles). Usage:
//   <grom-rattle preset="dots"></grom-rattle>
//   <grom-rattle preset="waverows" interval="120" label="Agent working"></grom-rattle>
// Without `label` the host is aria-hidden (pure decoration); with it the host
// becomes role="img" + aria-label. Honors prefers-reduced-motion (frozen
// first frame, no timer) and `paused`. Light DOM + currentColor so it inherits
// pill/button color anywhere it is dropped.
import { getPreset, PRESET_NAMES } from './rattle-presets.js';

export { PRESET_NAMES };

const reducedMotion = () =>
	typeof matchMedia === 'function' &&
	matchMedia('(prefers-reduced-motion: reduce)').matches;

class GromRattle extends HTMLElement {
	static observedAttributes = ['preset', 'interval', 'paused', 'label'];

	constructor() {
		super();
		this._i = 0;
		this._timer = null;
	}

	connectedCallback() {
		this._syncAria();
		this._paint();
		this._start();
	}

	disconnectedCallback() {
		this._stop();
	}

	attributeChangedCallback() {
		this._i = 0;
		this._syncAria();
		this._paint();
		this._start();
	}

	_cfg() {
		const p = getPreset(this.getAttribute('preset'));
		const raw = Number.parseInt(this.getAttribute('interval'), 10);
		const interval = Number.isFinite(raw) && raw > 0 ? raw : p.interval;
		return { p, interval };
	}

	_syncAria() {
		const label = this.getAttribute('label');
		if (label) {
			this.setAttribute('role', 'img');
			this.setAttribute('aria-label', label);
			this.removeAttribute('aria-hidden');
		} else {
			this.removeAttribute('role');
			this.removeAttribute('aria-label');
			this.setAttribute('aria-hidden', 'true');
		}
	}

	_paint() {
		const { p } = this._cfg();
		let s = this.firstElementChild;
		if (!s || s.tagName !== 'SPAN') {
			this.textContent = '';
			s = document.createElement('span');
			s.setAttribute('aria-hidden', 'true');
			this.appendChild(s);
		}
		s.textContent = p.frames[this._i % p.frames.length];
	}

	_start() {
		this._stop();
		if (this.hasAttribute('paused') || reducedMotion()) return;
		const { p, interval } = this._cfg();
		if (p.frames.length < 2) return;
		this._timer = setInterval(() => {
			this._i = (this._i + 1) % p.frames.length;
			const s = this.firstElementChild;
			if (s) s.textContent = p.frames[this._i];
		}, interval);
	}

	_stop() {
		if (this._timer != null) {
			clearInterval(this._timer);
			this._timer = null;
		}
	}
}

if (typeof customElements !== 'undefined' && !customElements.get('grom-rattle'))
	customElements.define('grom-rattle', GromRattle);
