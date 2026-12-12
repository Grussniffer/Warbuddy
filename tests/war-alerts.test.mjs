import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createAlertTracker, normalizeSettings, SynthAudio, soundPresetGroups, defaultPresets } = require("../src/war-alerts.cjs");
const now = Date.parse("2026-11-23T15:00:00Z");
const iso = (at) => new Date(at).toISOString();

function inputs() {
  return {
    playerId: "100",
    factionId: "1",
    now,
    settings: normalizeSettings({ chain: true, bonus: true }),
    alliedScore: { factionId: "1", start: iso(now - 1_000), chain: 21, chain_timer: iso(now + 50_000) },
    dibs: {
      factionId: "1", warId: "7",
      claims: [{ targetMemberId: 200, targetFactionId: "2", claimedByPlayerId: "100", claimedAt: iso(now - 3_000), expiresAt: iso(now + 55_000) }],
    },
    enemyMembers: [{ member_id: 200, faction_id: "2", status: { userStatus: "Hospital", untill: (now + 20_000) / 1_000 } }],
    rosterSampledAt: new Map([["2", now - 12_000]]),
  };
}

test("sound preferences default to Dibs only and constrain the saved chain warning time", () => {
  assert.deepEqual(normalizeSettings(null), { dibs: true, chain: false, bonus: false, confirmOutsideBonus: true, chainSeconds: 60, volume: "medium", presets: defaultPresets });
  assert.equal(normalizeSettings({confirmOutsideBonus: false}).confirmOutsideBonus, false);
  assert.deepEqual(normalizeSettings({ dibs: false, chain: true, bonus: true, chainSeconds: 400, volume: "high" }),
    { dibs: false, chain: true, bonus: true, confirmOutsideBonus: true, chainSeconds: 300, volume: "high", presets: defaultPresets });
  assert.deepEqual(normalizeSettings({ presets: { dibs: "pager", chain: "toString", bonus: "not-a-sound" } }).presets,
    { ...defaultPresets, dibs: "pager" });
  assert.equal(normalizeSettings({ chainSeconds: 0 }).chainSeconds, 1);
  assert.equal(normalizeSettings({ chainSeconds: 24.6 }).chainSeconds, 25);
  assert.equal(normalizeSettings({ chainSeconds: Infinity, volume: "quiet" }).volume, "medium");
  assert.equal(normalizeSettings({ chainSeconds: Infinity }).chainSeconds, 60);
});

test("only a verified outsider at the actual next bonus gets a distinct, single alarm", () => {
  const tracker = createAlertTracker();
  const input = inputs();
  input.settings = normalizeSettings({ dibs: false, bonus: true });
  const [ordinary] = tracker.pending(input);
  tracker.markPlayed(ordinary.key);
  assert.deepEqual(tracker.pending({ ...input, outsideBonus: 25 }), []);
  input.alliedScore.chain = 24;
  assert.deepEqual(tracker.pending(input), []);
  assert.deepEqual(tracker.pending({ ...input, outsideBonus: 50 }), []);
  input.outsideBonus = 25;
  const [urgent] = tracker.pending(input);
  assert.equal(urgent.preset, "two-tone-alarm");
  assert.equal(urgent.replaces, ordinary.key);
  input.settings.presets.bonus = "two-tone-alarm";
  assert.equal(tracker.pending(input)[0].preset, "warning-pulse");
  tracker.markPlayed(urgent.key);
  assert.deepEqual(tracker.pending(input), []);
  input.settings.bonus = false;
  assert.deepEqual(createAlertTracker().pending(input), []);
});

test("Dibs uses the 10s hearing window with sample freshness and dedupes played cues", () => {
  const tracker = createAlertTracker();
  const input = inputs();
  const alerts = tracker.pending(input);
  const dibs = alerts.find(({ kind }) => kind === "dibs");
  assert.equal(dibs.at, now + 10_000);
  assert.equal(dibs.expiresAt, now + 18_000);
  assert.equal(tracker.pending({ ...input, now: dibs.expiresAt }).some(({ kind }) => kind === "dibs"), false);
  tracker.markPlayed(dibs.key);
  assert.equal(tracker.pending({ ...input, now: dibs.at }).some(({ kind }) => kind === "dibs"), false);
  input.enemyMembers[0].status.untill = (now + 32_000) / 1_000;
  input.enemyMembers[0].roster_updated_at = iso(now + 12_000);
  const updated = tracker.pending({ ...input, now: now + 12_000 }).find(({ kind }) => kind === "dibs");
  assert.equal(updated.at, now + 22_000);
  assert.notEqual(updated.key, dibs.key);
});

test("Dibs stays silent for the wrong war, owner, roster faction, expired claims and stale status", () => {
  for (const change of [
    (data) => { data.dibs.available = false; },
    (data) => { data.dibs.factionId = "3"; },
    (data) => { data.dibs.claims[0].claimedByPlayerId = "101"; },
    (data) => { data.dibs.claims[0].releasedAt = iso(now); },
    (data) => { data.dibs.claims[0].expiresAt = iso(now + 15_000); },
    (data) => { data.enemyMembers[0].faction_id = "3"; },
    (data) => { data.enemyMembers[0].status.userStatus = "Okay"; },
    (data) => { data.enemyMembers[0].status.untill = 1; },
    (data) => { data.rosterSampledAt.set("2", now - 25_000); },
    (data) => { data.rosterSampledAt.clear(); },
  ]) {
    const input = inputs();
    change(input);
    assert.equal(createAlertTracker().pending(input).some(({ kind }) => kind === "dibs"), false);
  }
});

test("chain warnings use the configured lead, allied faction and current active countdown", () => {
  const tracker = createAlertTracker();
  const input = inputs();
  input.settings = normalizeSettings({ dibs: false, chain: true, chainSeconds: 20 });
  const [first] = tracker.pending(input);
  assert.equal(first.at, now + 30_000);
  assert.equal(first.expiresAt, now + 50_000);
  tracker.markPlayed(first.key);
  assert.deepEqual(tracker.pending(input), []);
  input.alliedScore.chain++;
  const [next] = tracker.pending(input);
  assert.notEqual(first.key, next.key);
  assert.deepEqual(tracker.pending({ ...input, now: next.expiresAt }), []);
  input.alliedScore.factionId = "2";
  assert.deepEqual(tracker.pending(input), []);
});

test("bonus alerts include the first ten hits and play once per milestone and active chain", () => {
  const tracker = createAlertTracker();
  const input = inputs();
  function setChain(hits) {
    input.alliedScore.chain = hits;
    return tracker.pending(input).find(({ kind }) => kind === "bonus");
  }
  assert.equal(setChain(4), undefined);
  const firstBonus = setChain(5);
  assert.match(firstBonus.key, /:10$/);
  assert.deepEqual(tracker.chainSummary(input), { hits: 5, secondsLeft: undefined, hitsToBonus: 5 });
  tracker.markPlayed(firstBonus.key);
  assert.equal(setChain(6), undefined);
  assert.equal(setChain(10), undefined);
  const secondBonus = setChain(20);
  assert.match(secondBonus.key, /:25$/);
  assert.deepEqual(tracker.chainSummary(input), { hits: 20, secondsLeft: 50, hitsToBonus: 5 });
  tracker.markPlayed(secondBonus.key);
  assert.equal(setChain(24), undefined);
  assert.equal(setChain(20), undefined);
  assert.equal(tracker.chainSummary(input), undefined);
  assert.equal(setChain(0), undefined);
  assert.notEqual(setChain(5).key, firstBonus.key);
});

test("alert audio requires an unlock and plays distinct tone patterns at the chosen volume", async (t) => {
  const oscillators = [];
  const envelopes = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "AudioContext", original);
    else delete globalThis.AudioContext;
  });
  globalThis.AudioContext = class FakeAudioContext {
    state = "suspended";
    currentTime = 12;
    async resume() { this.state = "running"; this.onstatechange?.(); }
    async close() { this.state = "closed"; }
    createOscillator() {
      const node = {
        connect() {}, disconnect() {}, stop() {},
        frequency: { setValueAtTime(value) { node.hertz = value; } },
        start(at) { node.at = at; },
      };
      oscillators.push(node);
      return node;
    }
    createGain() {
      const node = {
        connect() {}, disconnect() {},
        gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime(value) { node.peak = value; } },
      };
      envelopes.push(node);
      return node;
    }
  };
  const ready = [];
  const audio = new SynthAudio((state) => ready.push(state));
  assert.equal(audio.play("dibs", "medium"), false);
  assert.equal(await audio.unlock(), true);
  assert.deepEqual(ready, [true]);
  assert.equal(audio.play("dibs", "medium"), true);
  assert.equal(audio.play("dibs", "high"), true);
  assert.equal(audio.play("chain", "medium", .55), true);
  assert.equal(audio.play("bonus", "low"), true);
  assert.deepEqual(oscillators.map(({ hertz }) => hertz), [659, 988, 659, 988, 880, 659, 880, 523, 784, 1047]);
  assert.equal(oscillators[4].at, 12.55);
  assert.equal(oscillators[4].type, "triangle");
  assert.equal(envelopes[2].peak, envelopes[0].peak * 4);
  const presets = Object.assign({}, ...Object.values(soundPresetGroups));
  assert.equal(Object.keys(presets).length, 20);
  for (const kind of ["dibs", "chain", "bonus"]) {
    for (const [id, preset] of Object.entries(presets)) {
      oscillators.length = 0;
      assert.equal(audio.play(kind, "high", .55, id), true);
      assert.deepEqual(oscillators.map(({ hertz, at, type }) => [hertz, at, type]),
        preset.tones.map(([hz, offset, , , type = "sine"]) => [hz, 12.55 + offset, type]));
    }
  }
  audio.dispose();
  assert.equal(audio.play("bonus", "high"), false);
});
