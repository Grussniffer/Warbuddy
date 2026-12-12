import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import core from "../src/core.cjs";
import warAlerts from "../src/war-alerts.cjs";

const now = Date.parse("2026-12-03T15:00:00Z");
const iso = time => new Date(time).toISOString();
const member = { member_id: 42, faction_id: "20" };
const score = { factionId: "10", opponentFactionId: "20", start: iso(now - 60_000),
  updated_at: iso(now - 1_000), chain: 95, chain_timer: iso(now + 180_000) };
const roster = core.applyRosterUpdate(undefined, { members: [member], version: 2, sampledAt: iso(now - 500) });
function notice(changes = {}) {
  const input = { targetId: 99, ownFactionId: "10", enemyFactionId: "20", alliedScore: score, roster, now, maxAgeMs: 45_000, ...changes };
  const chain = warAlerts.createAlertTracker().chainSummary({ factionId: input.ownFactionId, alliedScore: input.alliedScore, now });
  return core.outsideHitBonusNotice({ ...input, chain });
}

test("only the last five hits warn on an outsider, with a distinct last-hit instruction", () => {
  const at = chain => notice({ alliedScore: { ...score, chain } });
  assert.equal(at(94), undefined);
  assert.deepEqual(at(95), { kind: "outside", label: "Outside war target", detail: "Bonus #100 in 5 hits." });
  assert.match(at(98).detail, /2 hits/);
  assert.deepEqual(at(99), { kind: "urgent", label: "Outside war target", detail: "Next hit is bonus #100. Choose a war target to score it." });
  assert.equal(at(100), undefined);
  assert.match(at(5).detail, /Bonus #10 in 5 hits/);
  assert.equal(notice({ targetId: 42 }), undefined);
});

test("only a current, complete snapshot of this war opponent confirms absence", () => {
  const delta = { baseVersion: 2, version: 3, changedMembers: [{ member_id: 43, faction_id: "20" }], removedMemberIds: [42], sampledAt: iso(now) };
  const removed = core.applyRosterUpdate(roster, delta);
  assert.equal(notice({ targetId: 42, roster: removed }).kind, "outside");
  assert.equal(notice({ targetId: 43, roster: removed }), undefined);
  const validHeartbeat = core.applyRosterUpdate(removed, { mode: "freshness", version: 3, sampledAt: now });
  assert.equal(notice({ roster: validHeartbeat }).kind, "outside");
  for (const incomplete of [
    undefined, { ...roster, members: [] }, { ...roster, members: [{ ...member, faction_id: "30" }] },
    { ...roster, sampledAt: now - 46_000 }, { ...roster, sampledAt: now + 1_000 },
    { ...roster, needsSnapshot: true }, core.applyRosterUpdate(undefined, { ...delta, baseVersion: 0 }),
    core.applyRosterUpdate(roster, { ...delta, baseVersion: 9 }), core.applyRosterUpdate(roster, { ...delta, baseVersion: 0 }),
  ]) {
    assert.equal(notice({ roster: incomplete }).kind, "unverified");
  }
  assert.equal(notice({ roster: { ...roster, sampledAt: now - 2_000 }, alliedScore: { ...score, start: iso(now - 1_500) } }).kind, "unverified");
});

test("an inactive, inferred, stale or scheduled matchup cannot warn", () => {
  for (const change of [
    { opponentFactionId: "" }, { opponentFactionId: "30" }, { factionId: "20" }, { start: null },
    { start: iso(now + 300_000) }, { updated_at: iso(now - 46_000) }, { updated_at: undefined },
    { chain_timer: iso(now - 1) }, { chain: 0 },
  ]) assert.equal(notice({ alliedScore: { ...score, ...change } }), undefined);
  const tracker = warAlerts.createAlertTracker();
  const input = { ownFactionId: "10", enemyFactionId: "20", targetId: 99, now, roster, maxAgeMs: 45_000 };
  tracker.chainSummary({ factionId: "10", alliedScore: { ...score, chain: 100 }, now });
  const chain = tracker.chainSummary({ factionId: "10", alliedScore: score, now });
  assert.equal(core.outsideHitBonusNotice({ ...input, alliedScore: score, chain }), undefined);
});

test("attack-page notice follows the actual route and current connection, independently of audio", () => {
  const source = readFileSync(new URL("../src/userscript.js", import.meta.url), "utf8");
  const markup = source.slice(source.indexOf("  function currentAttackBonus"), source.indexOf("  function syncFinishBonus"));
  const state = { attackTargetId: 99, clockReady: true, alertScoreDataAt: now, socketOpenedAt: now - 500, rosters: new Map([["20", roster]]) };
  let clock = now;
  const ctx = { core, state, window: { location: { href: "https://www.torn.com/page.php?sid=attack&user2ID=99" } },
    view: { ownFactionId: "10", enemyFactionId: "20", alliedScore: score },
    observeAlliedChain: () => ({ hits: 99, hitsToBonus: 1 }), trustedNowMs: () => clock, DATA_STALE_MS: 45_000,
    transportIsLive: () => true, socketIsOpen: () => true, isForeground: () => true, dataIsStale: () => false,
    rosterIsFresh: () => true, escapeHtml: text => text };
  const render = () => runInNewContext(markup + "\nattackBonusNoticeMarkup(currentAttackBonus(view))", ctx);
  assert.match(render(), /Outside war target.*Next hit is bonus #100/);
  const active = runInNewContext(markup + "\ncurrentAttackBonus(view)", ctx);
  assert.equal(active.refreshAt, now + 44_001);
  assert.equal(active.nextBonus, 100);
  assert.ok(active.guardKey);
  clock = active.refreshAt;
  assert.equal(render(), "");
  clock = now;
  ctx.rosterIsFresh = () => false;
  assert.match(render(), /Check target faction/);
  assert.equal(runInNewContext(markup + "\ncurrentAttackBonus(view).guardKey", ctx), undefined);
  ctx.window.location.href = "https://www.torn.com/page.php?sid=attack&user2ID=42";
  assert.equal(render(), "");
  state.attackTargetId = 42;
  state.alertScoreDataAt = now - 1_000;
  assert.equal(render(), "");
  state.alertScoreDataAt = now;
  state.attackOutcome = { kind: "hospitalized" };
  assert.equal(render(), "");
  state.attackOutcome = null;
  state.attackTargetId = 0;
  assert.equal(render(), "");
});
