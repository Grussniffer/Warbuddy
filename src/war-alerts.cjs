(function attachWarbuddyAlerts(root, factory) {
  const core = root.WarbuddyCore || (typeof module === "object" && module.exports ? require("./core.cjs") : undefined);
  const api = factory(root, core);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.WarbuddyAlerts = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createWarbuddyAlerts(root, core) {
  "use strict";

  const soundOptions = [
    { id: "dibs", name: "Dibs", description: "10s before hospital release", testLabel: "Test Dibs" },
    { id: "chain", name: "Chain warning", description: "", testLabel: "Test chain" },
    { id: "bonus", name: "Bonus hit", description: "Within 5 hits, plus an alarm on a non-war target if the next hit is the bonus", testLabel: "Test bonus" },
  ];
  const minimumChainSeconds = 1;
  const maximumChainSeconds = 300;
  const minimumChainHits = 10;
  const hospitalSampleMaxAge = 30_000;
  const hospitalWarningLead = 10_000;
  const bonusMilestones = [10, 25, 50, 100, 250, 500, 1_000, 2_500, 5_000, 10_000, 25_000, 50_000, 100_000];
  const nextChainBonus = (hits) => bonusMilestones.find((bonus) => bonus > hits);
  const earliestTimestamp = Date.UTC(2020, 0, 1);
  const latestTimestamp = Date.UTC(2100, 0, 1);
  const isValidTimestamp = (at) => at >= earliestTimestamp && at <= latestTimestamp;
  const toTimestamp = (value) => {
    const timestamp = core.toTimestampMs(value);
    return isValidTimestamp(timestamp) ? timestamp : 0;
  };

  const gainForDecibels = (db) => 10 ** (db / 20);
  const volumeGain = { low: .5 * gainForDecibels(4), medium: gainForDecibels(4), high: 4 * gainForDecibels(4) };
  const cueGain = { dibs: gainForDecibels(5), chain: gainForDecibels(6), bonus: gainForDecibels(5) };
  const defaultPresets = { dibs: "rising-chime", chain: "warning-pulse", bonus: "fanfare" };
  const soundPresetGroups = {
    "Chimes & bells": {
      "rising-chime": { label: "Rising chime", tones: [[659, 0, .15, .065], [988, .19, .23, .065]] },
      "low-bell": { label: "Low bell", tones: [[392, 0, .38, .065], [784, 0, .18, .012]] },
      "single-ping": { label: "Single ping", tones: [[1175, 0, .17, .065]] },
      doorbell: { label: "Doorbell", tones: [[784, 0, .18, .065], [622, .21, .29, .065]] },
      "glass-bell": { label: "Glass bell", tones: [[1047, 0, .47, .052], [2489, 0, .14, .018]] },
      "wind-chimes": { label: "Wind chimes", tones: [[988, 0, .16, .049], [1568, .09, .16, .026], [1175, .26, .24, .049]] },
    },
    "Signals & alarms": {
      "warning-pulse": { label: "Warning pulse", tones: [[880, 0, .11, .07, "triangle"], [659, .15, .11, .07, "triangle"], [880, .30, .15, .07, "triangle"]] },
      pager: { label: "Pager", tones: [[1568, 0, .07, .045, "square"], [1568, .10, .07, .045, "square"], [1568, .32, .12, .045, "square"]] },
      sonar: { label: "Sonar echo", tones: [[880, 0, .17, .069], [880, .21, .14, .038], [880, .39, .13, .020]] },
      telegraph: { label: "Telegraph", tones: [[698, 0, .17, .05, "square"], [698, .23, .06, .05, "square"], [698, .35, .06, .05, "square"]] },
      "two-tone-alarm": { label: "Two-tone alarm", tones: [[523, 0, .21, .05, "sawtooth"], [784, .24, .26, .05, "sawtooth"]] },
    },
    "Percussion": {
      woodblock: { label: "Woodblock", tones: [[784, 0, .065, .06, "triangle"], [415, .15, .09, .07, "triangle"]] },
      "rim-taps": { label: "Rim taps", tones: [[988, 0, .055, .044, "square"], [988, .23, .055, .044, "square"], [1175, .32, .075, .048, "square"]] },
      "kick-drum": { label: "Kick drum", tones: [[180, 0, .12, .07], [180, .24, .17, .07], [360, .24, .035, .008, "triangle"]] },
      "drum-roll": { label: "Drum roll", tones: [[294, 0, .055, .035, "sawtooth"], [294, .08, .055, .043, "sawtooth"], [294, .16, .055, .052, "sawtooth"], [294, .24, .055, .06, "sawtooth"], [220, .32, .16, .065, "triangle"]] },
    },
    "Melodies": {
      fanfare: { label: "Fanfare", tones: [[523, 0, .12, .06], [784, .15, .12, .06], [1047, .30, .19, .05]] },
      "arcade-coin": { label: "Arcade coin", tones: [[988, 0, .08, .045, "square"], [1319, .09, .27, .045, "square"]] },
      cascade: { label: "Cascade", tones: [[1047, 0, .10, .06, "triangle"], [784, .12, .10, .06, "triangle"], [659, .24, .10, .06, "triangle"], [523, .36, .15, .06, "triangle"]] },
      "power-up": { label: "Power-up", tones: [[330, 0, .07, .045, "sawtooth"], [494, .08, .07, .045, "sawtooth"], [659, .16, .07, .045, "sawtooth"], [988, .24, .19, .045, "sawtooth"]] },
      "minor-chord": { label: "Minor chord", tones: [[440, 0, .38, .034], [523, 0, .38, .025], [659, 0, .38, .018]] },
    },
  };
  const soundPresets = Object.assign({}, ...Object.values(soundPresetGroups));

  function normalizeSettings(value) {
    const settings = { dibs: true, chain: false, bonus: false, confirmOutsideBonus: value?.confirmOutsideBonus !== false,
      chainSeconds: 60, volume: "medium", presets: { ...defaultPresets } };
    for (const { id } of soundOptions) {
      if (typeof value?.[id] === "boolean") settings[id] = value[id];
      const preset = value?.presets?.[id];
      if (typeof preset === "string" && Object.hasOwn(soundPresets, preset)) settings.presets[id] = preset;
    }
    if (value?.volume === "low" || value?.volume === "high") settings.volume = value.volume;
    if (typeof value?.chainSeconds === "number" && Number.isFinite(value.chainSeconds)) {
      settings.chainSeconds = Math.min(maximumChainSeconds, Math.max(minimumChainSeconds, Math.round(value.chainSeconds)));
    }
    return settings;
  }

  function dibsAlerts({ playerId, factionId, now, dibs, enemyMembers, rosterSampledAt }) {
    if (String(dibs?.factionId || "") !== factionId || dibs.available === false || !Array.isArray(dibs.claims)) return [];
    const alerts = [];
    for (const claim of dibs.claims) {
      if (String(claim?.claimedByPlayerId || "") !== playerId || claim.releasedAt) continue;
      const claimExpiresAt = toTimestamp(claim.expiresAt);
      if (claimExpiresAt <= now) continue;
      const targetFactionId = String(claim.targetFactionId || "");
      const target = enemyMembers.find((member) => Number(member?.member_id) === Number(claim.targetMemberId)
        && targetFactionId && String(member?.faction_id || "") === targetFactionId);
      if (!target) continue;
      const { state, until: hospitalUntil } = core.memberAvailability(target, now);
      if (state !== "hospital" || !isValidTimestamp(hospitalUntil) || hospitalUntil <= now || claimExpiresAt < hospitalUntil) continue;
      const factionSample = rosterSampledAt instanceof Map ? rosterSampledAt.get(targetFactionId) : rosterSampledAt?.[targetFactionId];
      const sampledAt = Math.max(toTimestamp(target.roster_updated_at), toTimestamp(factionSample));
      if (!sampledAt) continue;
      const at = hospitalUntil - hospitalWarningLead;
      const expiresAt = Math.min(hospitalUntil, claimExpiresAt, sampledAt + hospitalSampleMaxAge);
      if (at < expiresAt) alerts.push({
        kind: "dibs",
        key: `dibs:${dibs.warId || factionId}:${claim.targetMemberId}:${claim.claimedAt}:${hospitalUntil}`,
        at,
        expiresAt,
      });
    }
    return alerts;
  }

  function createAlertTracker() {
    const heard = new Set();
    let chain;

    function activeChain(factionId, alliedScore, now) {
      if (!factionId || String(alliedScore?.factionId || alliedScore?.faction_id || "") !== factionId) return;
      const hits = Number(alliedScore.chain);
      if (!Number.isSafeInteger(hits) || hits < 0) return;
      const scope = `${factionId}:${alliedScore.start || ""}`;
      if (chain?.scope !== scope) chain = { scope, hits, run: 0, cooling: false };
      else if (hits !== chain.hits) {
        const newRun = hits === 0 || (hits > chain.hits && chain.cooling);
        chain = { scope, hits, run: chain.run + Number(newRun), cooling: hits > 0 && hits < chain.hits };
      }
      const expiresAt = core.chainDeadline(alliedScore);
      if (chain.cooling || !hits || !isValidTimestamp(expiresAt) || expiresAt <= now) return;
      return { ...chain, expiresAt };
    }

    function pending({ playerId, factionId, now, settings, alliedScore, dibs, enemyMembers = [], rosterSampledAt, outsideBonus }) {
      playerId = String(playerId || "");
      factionId = String(factionId || "");
      if (!playerId || !factionId || !Number.isFinite(now)) return [];
      const alerts = settings.dibs ? dibsAlerts({ playerId, factionId, now, dibs, enemyMembers, rosterSampledAt }) : [];
      const current = activeChain(factionId, alliedScore, now);
      if (current) {
        const { scope, hits, run, expiresAt } = current;
        if (settings.chain && hits >= minimumChainHits) alerts.push({
          kind: "chain", key: `chain:${scope}:${hits}:${expiresAt}`, at: expiresAt - settings.chainSeconds * 1_000, expiresAt,
        });
        const bonus = settings.bonus ? nextChainBonus(hits) : undefined;
        if (bonus !== undefined && bonus - hits <= 5) {
          const key = `bonus:${scope}:${run}:${bonus}`;
          const cue = { kind: "bonus", key, at: now, expiresAt };
          if (outsideBonus === bonus && bonus === hits + 1) {
            // Warn once even if the five-hit cue has already played. If the
            // player arrives at the last hit, skip the ordinary fanfare.
            cue.key = `outside:${key}`;
            cue.replaces = key;
            cue.preset = settings.presets.bonus === "two-tone-alarm" ? "warning-pulse" : "two-tone-alarm";
          }
          alerts.push(cue);
        }
      }
      return alerts.filter(({ key, expiresAt }) => expiresAt > now && !heard.has(key));
    }

    return {
      pending,
      markPlayed(key) {
        heard.add(key);
        if (heard.size > 256) heard.delete(heard.values().next().value);
      },
      chainSummary({ factionId, alliedScore, now }) {
        const current = activeChain(String(factionId || ""), alliedScore, now);
        if (!current) return;
        const { hits, expiresAt } = current;
        const bonus = nextChainBonus(hits);
        return {
          hits,
          secondsLeft: hits >= minimumChainHits ? Math.ceil((expiresAt - now) / 1_000) : undefined,
          hitsToBonus: bonus === undefined ? undefined : bonus - hits,
        };
      },
    };
  }

  class SynthAudio {
    context = null;
    voices = new Set();

    constructor(onReadyChange) {
      this.onReadyChange = onReadyChange;
    }

    async unlock() {
      try {
        if (!this.context) {
          const AudioContext = root.AudioContext || root.webkitAudioContext;
          const context = new AudioContext();
          this.context = context;
          context.onstatechange = () => {
            if (this.context === context) this.onReadyChange?.(context.state === "running");
          };
        }
        const context = this.context;
        if (context.state === "suspended" || context.state === "interrupted") await context.resume();
        return this.context === context && context.state === "running";
      } catch {
        return false;
      }
    }

    play(kind, volume, delay = 0, preset = defaultPresets[kind]) {
      const context = this.context;
      if (context?.state !== "running" || !soundOptions.some(({ id }) => id === kind)) return false;
      const scale = (volumeGain[volume] || volumeGain.medium) * cueGain[kind];
      const baseTime = context.currentTime + delay;
      const selected = Object.hasOwn(soundPresets, preset) ? soundPresets[preset] : soundPresets[defaultPresets[kind]];
      for (const [frequency, offset, duration, gain, shape = "sine"] of selected.tones) {
        const oscillator = context.createOscillator();
        const envelope = context.createGain();
        const start = baseTime + offset;
        oscillator.type = shape;
        oscillator.frequency.setValueAtTime(frequency, start);
        envelope.gain.setValueAtTime(0, start);
        envelope.gain.linearRampToValueAtTime(gain * scale, start + .008);
        envelope.gain.exponentialRampToValueAtTime(.0001, start + duration);
        oscillator.connect(envelope);
        envelope.connect(context.destination);
        this.voices.add(oscillator);
        oscillator.onended = () => {
          oscillator.disconnect();
          envelope.disconnect();
          this.voices.delete(oscillator);
        };
        oscillator.start(start);
        oscillator.stop(start + duration + .01);
      }
      return true;
    }

    silence() {
      for (const voice of this.voices) {
        try { voice.stop(); } catch { /* It already ended. */ }
      }
      this.voices.clear();
    }

    dispose() {
      this.silence();
      const context = this.context;
      this.context = null;
      if (context) {
        context.onstatechange = null;
        void context.close().catch(() => {});
      }
    }
  }

  return { createAlertTracker, normalizeSettings, soundOptions, soundPresetGroups, defaultPresets, minimumChainSeconds, maximumChainSeconds, minimumChainHits, nextChainBonus, SynthAudio };
});
