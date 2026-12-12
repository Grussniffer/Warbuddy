import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import core from "../src/core.cjs";
import warAlerts from "../src/war-alerts.cjs";

const source = readFileSync(new URL("../src/userscript.js", import.meta.url), "utf8");
const now = Date.parse("2026-11-23T13:00:00Z");
const iso = (at) => new Date(at).toISOString();
const nextTask = () => new Promise((resolve) => setImmediate(resolve));

function fixture(overrides = {}) {
  const calls = [];
  const scheduled = new Map();
  let nextTimerId = 0;
  const sharedData = new Map();
  const state = {
    active: true,
    clockReady: true,
    session: { playerId: "1", factionId: "10" },
    phase: "connected",
    socket: {},
    socketOpenedAt: now - 1_000,
    alertScoreDataAt: now,
    alertDibsDataAt: now,
    settings: { enabled: true, dibsEnabled: true },
    dibs: {
      factionId: "10", warId: "current", claims: [{
        claimedByPlayerId: "1", targetMemberId: "2", targetFactionId: "20",
        claimedAt: iso(now - 20_000), expiresAt: iso(now + 60_000),
      }],
    },
    scores: new Map(),
    rosters: new Map([["20", { sampledAt: now, members: [{
      member_id: 2, faction_id: "20", status: { userStatus: "Hospital", until: iso(now + 9_000) },
    }] }]]),
  };
  const globals = {
    state, core, warAlerts, calls,
    now,
    alertSettings: warAlerts.normalizeSettings(),
    alertPlayerId: "1",
    alertAudioReady: true, alertAudioUnlocked: true, alertTimer: 0, playingAlerts: false,
    alertAudio: { play: (kind) => { calls.push(kind); return true; } },
    soundTracker: warAlerts.createAlertTracker(),
    socketAlertMode: false, socketAlertModePending: null,
    document: { visibilityState: "hidden" },
    trustedNowMs: () => globals.now,
    isForeground: () => globals.document.visibilityState === "visible",
    isOnline: () => true,
    transportIsLive: () => ["connected", "fallback"].includes(state.phase),
    directSocketIsOpen: () => !!state.socket,
    socketIsOpen: () => !!state.socket,
    isTornPda: false,
    sharedBrokerEnabled: () => !!globals.tabBroker,
    tabBroker: null,
    shouldRunOwnedTransport: () => globals.isForeground() || !!globals.tabBroker?.hasDemand(),
    currentEnemyFactionId: () => "20",
    rosterIsFresh: () => true,
    hasWarbuddySurface: () => true,
    dataIsStale: () => false,
    setTimeout: (callback, delay) => { scheduled.set(++nextTimerId, { callback, delay }); return nextTimerId; },
    clearTimeout: (id) => { scheduled.delete(id); },
    closeOwnedTransport: (reason) => { calls.push(reason); state.socket = null; },
    publishSharedTransport() {}, ensureConnected() { calls.push("connect"); },
    requestDirectSocketAction: async (action, { enabled }) => { calls.push([action, enabled]); return { enabled }; },
    ALERT_STORAGE: "test-alerts",
    storage: { get: (key, fallback) => sharedData.get(key) ?? fallback, set: (key, value) => sharedData.set(key, value) },
    ...overrides,
  };
  const names = [
    "enabledAlertSounds", "canRetainAlertSocket", "pendingAlertSounds", "checkAlertSounds",
    "playDueAlertSounds", "playAlertSound", "syncSocketAlertMode", "testAlertAudio", "loadAlertPreferences",
    "updateAlertSettings", "soundSettingsMarkup", "onAlertStorageChange",
  ];
  const functions = names.map((name) => {
    const start = new RegExp(`^  (?:async )?function ${name}\\(`, "m").exec(source)?.index;
    assert.ok(start >= 0, name);
    const rest = source.slice(start);
    return rest.slice(0, rest.search(/^  }\s*$/m) + 3);
  });
  const api = runInNewContext(`${functions.join("\n")}\n({${names.join(",")}})`, globals);
  return { api, state, globals, calls, scheduled, sharedData };
}

test("an armed hidden tab switches its established socket to alert mode and restores normal demand on return", async () => {
  const f = fixture();
  assert.equal(f.api.canRetainAlertSocket(), true);
  f.api.syncSocketAlertMode();
  f.globals.document.visibilityState = "visible";
  f.api.syncSocketAlertMode();
  await nextTask();
  assert.deepEqual(f.calls.filter(Array.isArray), [
    ["war_companion:set_alert_mode", true], ["war_companion:set_alert_mode", false],
  ]);
  assert.equal(f.state.phase, "connected");
});

test("a hidden socket without gateway support pauses cleanly and cannot start a hidden reconnect", async () => {
  const f = fixture({ requestDirectSocketAction: async () => { throw new Error("Unsupported action"); } });
  f.api.syncSocketAlertMode();
  await nextTask();
  assert.equal(f.state.phase, "paused");
  assert.deepEqual(f.calls, ["Background alert mode is unavailable"]);
  assert.equal(f.api.canRetainAlertSocket(), false);
});

test("a foreground peer keeps regular demand while a hidden peer listens", async () => {
  const f = fixture({ tabBroker: { hasRetainedDemand: () => true, hasDemand: () => true } });
  f.api.syncSocketAlertMode();
  await nextTask();
  assert.deepEqual(f.calls, []);
});

test("sound scheduling uses the saved roster observation and deduplicates a cue across two tabs", async () => {
  const f = fixture();
  f.state.rosters.get("20").members[0].status.until = iso(now + 14_000);
  f.api.checkAlertSounds();
  assert.equal([...f.scheduled.values()][0].delay, 4_000);
  f.globals.now += 4_000;
  f.scheduled.values().next().value.callback();
  await nextTask();
  assert.deepEqual(f.calls, ["dibs"]);

  const other = fixture({ storage: f.globals.storage });
  other.globals.now = f.globals.now;
  other.state.rosters.get("20").members[0].status.until = iso(now + 14_000);
  other.api.checkAlertSounds();
  await nextTask();
  assert.deepEqual(other.calls, []);

  const expired = fixture();
  expired.state.rosters.get("20").sampledAt = now - 31_000;
  assert.equal(expired.api.pendingAlertSounds(now).length, 0);
  expired.state.rosters.get("20").sampledAt = now;
  expired.state.alertDibsDataAt = expired.state.socketOpenedAt - 1;
  assert.equal(expired.api.pendingAlertSounds(now).length, 0);
});

test("a non-war alarm replaces the ordinary bonus cue even across tabs", async () => {
  const presets = [];
  const options = {
    alertSettings: warAlerts.normalizeSettings({ dibs: false, bonus: true }),
    liveAttackBonus: () => ({ kind: "urgent", nextBonus: 100 }),
    alertAudio: { play(kind, volume, delay, preset) { presets.push(preset); return true; } },
  };
  const attack = fixture(options);
  const roster = fixture({ ...options, storage: attack.globals.storage });
  attack.state.attackTargetId = 77;
  const score = { factionId: "10", chain: 99, start: iso(now - 60000), chain_timer: iso(now + 90000) };
  for (const f of [attack, roster, attack]) {
    f.globals.document.visibilityState = "visible";
    f.state.scores.set("10", score);
    f.api.checkAlertSounds();
    await nextTask();
  }
  assert.deepEqual(presets, ["two-tone-alarm"]);
});

test("the confirmation setting is local to a player, independent of sound and invalidates a pending override", () => {
  const f = fixture({ armAlertAudio() {}, scheduleRender() {}, escapeHtml: String, alertStatus: "" });
  f.state.finishPermission = { key: "prior" };
  f.api.updateAlertSettings({ ...f.globals.alertSettings, confirmOutsideBonus: false });
  assert.equal(f.state.finishPermission, null);
  assert.equal(JSON.parse(f.sharedData.get("test-alerts:1")).confirmOutsideBonus, false);
  f.api.loadAlertPreferences("2");
  assert.match(f.api.soundSettingsMarkup(), /data-field="confirm-outside-bonus" checked/);
  f.api.loadAlertPreferences("1");
  assert.doesNotMatch(f.api.soundSettingsMarkup(), /data-field="confirm-outside-bonus" checked/);
  assert.equal(f.globals.alertSettings.bonus, false);
});

test("compatible HTTP data is usable for foreground sounds only", () => {
  const f = fixture({ isTornPda: true });
  f.state.phase = "fallback";
  f.state.socket = null;
  assert.equal(f.api.canRetainAlertSocket(), false);
  assert.equal(f.api.pendingAlertSounds(now).length, 0);
  f.globals.document.visibilityState = "visible";
  assert.equal(f.api.pendingAlertSounds(now).length, 1);
});

test("selectors, saved preferences, previews and live cues use each player's selected preset", async () => {
  const played = [];
  const f = fixture({
    alertStatus: "", armAlertAudio() {}, syncForegroundState() {}, scheduleRender() {}, unlockAlertAudio: async () => true,
    escapeHtml: value => String(value).replaceAll("&", "&amp;"),
    alertAudio: { silence() {}, play(...args) { played.push(args); return true; } },
  });
  const presets = { dibs: "doorbell", chain: "pager", bonus: "arcade-coin" };
  f.api.updateAlertSettings({ ...f.globals.alertSettings, dibs: false, volume: "high", presets });
  assert.deepEqual(JSON.parse(f.sharedData.get("test-alerts:1")).presets, presets);
  f.api.loadAlertPreferences("2");
  assert.deepEqual(f.globals.alertSettings.presets, warAlerts.defaultPresets);
  f.api.loadAlertPreferences("1");
  const html = f.api.soundSettingsMarkup();
  for (const { id, name } of warAlerts.soundOptions) {
    const select = html.match(new RegExp(`<select data-sound-preset="${id}"[^>]*>([\\s\\S]*?)</select>`));
    assert.ok(select);
    assert.match(select[0], new RegExp(`aria-label="Sound for ${name}"`));
    assert.equal((select[1].match(/<option /g) || []).length, 20);
    assert.equal((select[1].match(/<optgroup /g) || []).length, 4);
    assert.ok(select[1].includes(`value="${presets[id]}" selected`));
    assert.ok(html.includes(`data-test-sound="${id}"`));
    await f.api.testAlertAudio(id);
    assert.equal(f.globals.alertSettings[id], false);
  }
  assert.deepEqual(played.splice(0), Object.entries(presets).map(([id, preset]) => [id, "high", 0, preset]));
  f.state.scores.set("10", { factionId: "10", chain: 21, chain_timer: iso(now + 20_000) });
  f.api.updateAlertSettings({ ...f.globals.alertSettings, dibs: true, chain: true, bonus: true });
  await nextTask();
  assert.deepEqual(played, Object.entries(presets).map(([id, preset], i) => [id, "high", .55 * i, preset]));
});

test("other open Torn tabs adopt only their player's saved presets, without re-broadcasting or restarting transport", () => {
  const f = fixture({
    alertStatus: "", armAlertAudio() { assert.fail("No user gesture in a storage event"); },
    syncForegroundState() { assert.fail("Changing a preset does not change transport demand"); }, scheduleRender() {},
  });
  const next = { ...f.globals.alertSettings, presets: { ...f.globals.alertSettings.presets, dibs: "sonar" } };
  f.sharedData.set("test-alerts:1", JSON.stringify(next));
  f.globals.storage.set = (key) => assert.notEqual(key, "test-alerts:1", "No echo to the player's sound preferences");
  f.api.onAlertStorageChange({ key: "test-alerts:2:changed" });
  assert.equal(f.globals.alertSettings.presets.dibs, "rising-chime");
  for (const key of ["test-alerts:1", "test-alerts:1:changed"]) {
    f.api.onAlertStorageChange({ key });
    assert.equal(f.globals.alertSettings.presets.dibs, "sonar");
  }
});
