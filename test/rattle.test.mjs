import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	PRESETS,
	PRESET_NAMES,
	getPreset,
} from '../dashboard/js/rattle-presets.js';

describe('rattle presets (vendored from vyfor/rattles)', () => {
	it('every preset has a positive interval and 2+ non-empty frames', () => {
		assert.ok(
			PRESET_NAMES.length >= 56,
			`expected the full vendored set, got ${PRESET_NAMES.length}`,
		);
		for (const name of PRESET_NAMES) {
			const p = PRESETS[name];
			assert.ok(
				Number.isInteger(p.interval) && p.interval > 0,
				`${name} needs a positive interval`,
			);
			assert.ok(
				Array.isArray(p.frames) && p.frames.length > 1,
				`${name} needs 2+ frames`,
			);
			for (const f of p.frames)
				assert.ok(
					typeof f === 'string' && f.length > 0,
					`${name} has an empty frame`,
				);
		}
	});

	it('unknown preset falls back to dots', () => {
		assert.equal(getPreset('nope-not-a-preset'), PRESETS.dots);
		assert.equal(getPreset(undefined), PRESETS.dots);
		assert.equal(getPreset('dots'), PRESETS.dots);
	});
});
