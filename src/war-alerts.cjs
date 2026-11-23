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
    { id: "bonus", name: "Bonus hit", description: "Within 5 hits of a bonus", testLabel: "Test bonus" },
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
  const tones = {
    dibs: [[659, 0, .15, .065], [988, .19, .23, .065]],
    chain: [[880, 0, .11, .07, "triangle"], [659, .15, .11, .07, "triangle"], [880, .30, .15, .07, "triangle"]],
    bonus: [[523, 0, .12, .06], [784, .15, .12, .06], [1047, .30, .19, .05]],
  };

  function normalizeSettings(value) {
    const settings = { dibs: true, chain: false, bonus: false, chainSeconds: 60, volume: "medium" };
    for (const { id } of soundOptions) {
      if (typeof value?.[id] === "boolean") settings[id] = value[id];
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

    function pending({ playerId, factionId, now, settings, alliedScore, dibs, enemyMembers = [], rosterSampledAt }) {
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
        if (bonus !== undefined && bonus - hits <= 5) alerts.push({
          kind: "bonus", key: `bonus:${scope}:${run}:${bonus}`, at: now, expiresAt,
        });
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

    play(kind, volume, delay = 0) {
      const context = this.context;
      if (context?.state !== "running" || !soundOptions.some(({ id }) => id === kind)) return false;
      const scale = (volumeGain[volume] || volumeGain.medium) * cueGain[kind];
      const baseTime = context.currentTime + delay;
      for (const [frequency, offset, duration, gain, shape = "sine"] of tones[kind]) {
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

  return { createAlertTracker, normalizeSettings, soundOptions, minimumChainSeconds, maximumChainSeconds, minimumChainHits, nextChainBonus, SynthAudio };
});
