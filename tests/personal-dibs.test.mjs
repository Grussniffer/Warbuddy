import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const core = createRequire(import.meta.url)('../src/core.cjs');
const source = readFileSync(new URL('../src/userscript.js', import.meta.url), 'utf8');
const markup = source.match(/^  function personalDibsMarkup\(view\) \{[\s\S]*?^  \}/m)?.[0];
assert.ok(markup);
const nowMs = Date.parse('2026-11-23T12:00:00Z');
const at = offset => new Date(nowMs + offset).toISOString();
const escapeHtml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function fixture() {
  const state = { session: { playerId: '3' }, settings: {}, nowMs, clockReady: true };
  const claim = { targetMemberId: 17, targetMemberName: '<Opponent>', targetFactionId: '20', claimedByPlayerId: '3', expiresAt: at(60_000) };
  const member = { member_id: 17, faction_id: '20', status: { userStatus: 'Hospital', until: at(7_000) } };
  const view = { ownFactionId: '10', dibs: { factionId: '10', claims: [claim] }, enemyRoster: [member] };
  const render = runInNewContext(`${markup}\npersonalDibsMarkup`, { state, core, isOnline: () => true, escapeHtml });
  return { state, claim, member, view, html: () => render(view) };
}

test('My Dibs shows the active personal target and reuses its attack and release actions', () => {
  const f = fixture();
  assert.match(f.html(), /aria-label="My Dibs"/);
  assert.match(f.html(), /&lt;Opponent&gt;/);
  assert.doesNotMatch(f.html(), /<Opponent>/);
  assert.match(f.html(), /Hospital 7s/);
  assert.match(f.html(), /Dibs expires in 1m 00s/);
  assert.match(f.html(), /sid=attack&amp;user2ID=17/);
  assert.match(f.html(), /data-dibs-action="release" data-dibs-target="17"/);
  assert.match(f.html(), /Release &amp; unwatch/);
  f.member.status.until = at(-1);
  assert.match(f.html(), /Awaiting release confirmation/);
  f.state.clockReady = false;
  assert.match(f.html(), /Syncing timers/);
  assert.doesNotMatch(f.html(), /Hospital|Awaiting release/);
});

test('My Dibs leaves other owners and factions out and permits leaving only an open personal draw', () => {
  const f = fixture();
  f.claim.claimedByPlayerId = '99';
  assert.equal(f.html(), '');
  const draw = { targetMemberId: 17, targetMemberName: 'Opponent', closesAt: at(12_000), entrants: [{ playerId: '3' }] };
  f.view.dibs.draws = [draw];
  assert.match(f.html(), /Draw in 12s/);
  assert.match(f.html(), /profiles.php\?XID=17/);
  assert.match(f.html(), /Leave draw/);
  assert.doesNotMatch(f.html(), /disabled/);
  draw.closesAt = at(-1);
  assert.match(f.html(), /Drawing…/);
  assert.match(f.html(), /disabled>Leave draw/);
  f.view.dibs.factionId = '99';
  assert.equal(f.html(), '');
});
