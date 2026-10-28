import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sortBugs, compareBugs } from '../lib/priority.mjs';

describe('priority sorting', () => {
  it('P1 before P2 before P3 before none', () => {
    const bugs = [
      { priority: 'none', createdAt: 1, isSecurityVulnerability: false },
      { priority: 'P3', createdAt: 1, isSecurityVulnerability: false },
      { priority: 'P2', createdAt: 1, isSecurityVulnerability: false },
      { priority: 'P1', createdAt: 1, isSecurityVulnerability: false },
    ];
    const sorted = sortBugs(bugs);
    assert.equal(sorted[0].priority, 'P1');
    assert.equal(sorted[1].priority, 'P2');
    assert.equal(sorted[2].priority, 'P3');
    assert.equal(sorted[3].priority, 'none');
  });
  it('security flagged first within tier, then oldest', () => {
    const bugs = [
      { priority: 'P1', createdAt: 200, isSecurityVulnerability: false },
      { priority: 'P1', createdAt: 100, isSecurityVulnerability: true },
      { priority: 'P1', createdAt: 50, isSecurityVulnerability: false },
      { priority: 'P1', createdAt: 150, isSecurityVulnerability: true },
    ];
    const sorted = sortBugs(bugs);
    // SEC first, oldest within sec
    assert.equal(sorted[0].createdAt, 100);
    assert.equal(sorted[1].createdAt, 150);
    // then non-sec oldest
    assert.equal(sorted[2].createdAt, 50);
    assert.equal(sorted[3].createdAt, 200);
  });
  it('full order P1·SEC > P1 > P2·SEC > P2 > P3·SEC > P3 > none·SEC > none', () => {
    const bugs = [
      { priority: 'none', createdAt: 1, isSecurityVulnerability: true },
      { priority: 'P1', createdAt: 1, isSecurityVulnerability: false },
      { priority: 'P2', createdAt: 1, isSecurityVulnerability: true },
      { priority: 'P1', createdAt: 1, isSecurityVulnerability: true },
      { priority: 'P2', createdAt: 1, isSecurityVulnerability: false },
      { priority: 'P3', createdAt: 1, isSecurityVulnerability: false },
      { priority: 'P3', createdAt: 1, isSecurityVulnerability: true },
      { priority: 'none', createdAt: 1, isSecurityVulnerability: false },
    ];
    const sorted = sortBugs(bugs);
    assert.equal(sorted[0].priority, 'P1'); assert.equal(sorted[0].isSecurityVulnerability, true);
    assert.equal(sorted[1].priority, 'P1'); assert.equal(sorted[1].isSecurityVulnerability, false);
    assert.equal(sorted[2].priority, 'P2'); assert.equal(sorted[2].isSecurityVulnerability, true);
    assert.equal(sorted[3].priority, 'P2'); assert.equal(sorted[3].isSecurityVulnerability, false);
    assert.equal(sorted[4].priority, 'P3'); assert.equal(sorted[4].isSecurityVulnerability, true);
    assert.equal(sorted[5].priority, 'P3'); assert.equal(sorted[5].isSecurityVulnerability, false);
    assert.equal(sorted[6].priority, 'none'); assert.equal(sorted[6].isSecurityVulnerability, true);
    assert.equal(sorted[7].priority, 'none'); assert.equal(sorted[7].isSecurityVulnerability, false);
  });
});
