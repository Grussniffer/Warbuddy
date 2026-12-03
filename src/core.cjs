(function attachWarbuddyCore(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.WarbuddyCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createWarbuddyCore() {
  "use strict";

  const HOSPITAL_WINDOW_MS = 15 * 60 * 1000;
  const URGENT_HOSPITAL_MS = 3 * 60 * 1000;
  const CHAIN_WINDOW_MS = 5 * 60 * 1000;
  const URGENT_CHAIN_MS = 2 * 60 * 1000;
  const WATCHED_TARGET_WINDOW_MS = 60 * 1000;
  const REVIVE_SIGNAL_WINDOW_MS = 5 * 60 * 1000;
  const DIBS_HOSPITAL_WINDOW_MS = 5 * 60 * 1000;
  const TARGET_GROUPS = ["priority", "chain", "later"];

  const toTimestampMs = (value) => {
    const numeric = Number(value || 0);
    if (Number.isFinite(numeric) && numeric > 0) return numeric < 1e12 ? numeric * 1000 : numeric;
    const parsed = Date.parse(String(value || ""));
    return Number.isFinite(parsed) ? parsed : 0;
  };

  const duration = (milliseconds) => {
    const seconds = Math.max(0, Math.ceil(Number(milliseconds || 0) / 1000));
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  };

  const trustedClockOffset = (value, deviceNowMs = Date.now(), maxSkewMs = 24 * 60 * 60 * 1000) => {
    const serverNowMs = toTimestampMs(value);
    const deviceNow = Number(deviceNowMs);
    const maximumSkew = Math.max(0, Number(maxSkewMs) || 0);
    if (!serverNowMs || !Number.isFinite(deviceNow)) return undefined;
    const offset = serverNowMs - deviceNow;
    return Math.abs(offset) <= maximumSkew ? offset : undefined;
  };

  const formatBsp = (value) => {
    const numeric = Number(value || 0);
    if (numeric >= 1e12) return `${(numeric / 1e12).toFixed(1)}t`;
    if (numeric >= 1e9) return `${(numeric / 1e9).toFixed(1)}b`;
    if (numeric >= 1e6) return `${(numeric / 1e6).toFixed(1)}m`;
    return Math.round(numeric).toLocaleString("en-US");
  };

  const attackUrl = (memberId) =>
    `https://www.torn.com/page.php?sid=attack&user2ID=${encodeURIComponent(String(memberId || ""))}`;

  const normalizeDisplayMode = (value) =>
    String(value || "").trim().toLowerCase() === "floating" ? "floating" : "native";

  const normalizeRosterFilter = (value) => {
    const normalized = String(value || "").trim().toLowerCase();
    return ["watched", "actionable", "retaliations"].includes(normalized) ? normalized : "all";
  };

  const rosterFilterMatches = (filter, flags = {}) => {
    switch (normalizeRosterFilter(filter)) {
      case "watched": return flags.watched === true;
      case "actionable": return flags.actionable === true || flags.retaliation === true;
      case "retaliations": return flags.retaliation === true;
      default: return true;
    }
  };

  const rosterPriority = (flags = {}) => {
    if (flags.retaliation === true) return 0;
    if (flags.dibsMine === true) return 1;
    if (flags.actionable === true) return 2;
    const group = String(flags.targetGroup || "").trim().toLowerCase();
    if (flags.watched === true && group === "priority") return 3;
    if (flags.watched === true && group === "chain") return 4;
    if (flags.watched === true && group === "later") return 5;
    if (flags.watched === true) return 6;
    if (flags.dibsTaken === true) return 8;
    return 7;
  };

  const isFactionPageUrl = (value) => {
    let url;
    try {
      url = new URL(String(value || ""), "https://www.torn.com/");
    } catch {
      return false;
    }
    if (url.hostname.toLowerCase().replace(/^www\./, "") !== "torn.com") return false;
    return /^\/factions(?:\.php)?(?:\/|$)/i.test(url.pathname);
  };

  const attackPageTargetId = (value) => {
    let url;
    try {
      url = new URL(String(value || ""), "https://www.torn.com/");
    } catch {
      return 0;
    }
    if (url.hostname.toLowerCase().replace(/^www\./, "") !== "torn.com") return 0;
    if (!/^\/(?:page|loader)\.php$/i.test(url.pathname) || String(url.searchParams.get("sid") || "").toLowerCase() !== "attack") {
      return 0;
    }
    const memberId = Number(url.searchParams.get("user2ID") || url.searchParams.get("user2id") || 0);
    return Number.isSafeInteger(memberId) && memberId > 0 ? memberId : 0;
  };

  const profilePageTargetId = (value) => {
    let url;
    try {
      url = new URL(String(value || ""), "https://www.torn.com/");
    } catch {
      return 0;
    }
    if (url.hostname.toLowerCase().replace(/^www\./, "") !== "torn.com") return 0;
    if (!/^\/profiles\.php$/i.test(url.pathname)) return 0;
    const memberId = Number(
      url.searchParams.get("XID")
      || url.searchParams.get("xid")
      || url.searchParams.get("ID")
      || url.searchParams.get("id")
      || 0
    );
    return Number.isSafeInteger(memberId) && memberId > 0 ? memberId : 0;
  };

  const isWarbuddyPageUrl = (value) => {
    if (isFactionPageUrl(value)) return true;
    if (profilePageTargetId(value)) return true;
    let url;
    try {
      url = new URL(String(value || ""), "https://www.torn.com/");
    } catch {
      return false;
    }
    return url.hostname.toLowerCase().replace(/^www\./, "") === "torn.com"
      && /^\/page\.php$/i.test(url.pathname)
      && String(url.searchParams.get("sid") || "").toLowerCase() === "attack";
  };

  const isRankedWarPageUrl = (value) => {
    if (!isFactionPageUrl(value)) return false;
    let url;
    try {
      url = new URL(String(value || ""), "https://www.torn.com/");
    } catch {
      return false;
    }
    return /(?:^|\/)war\/rank(?:[/?#]|$)/i.test(decodeURIComponent(String(url.hash || "")).replace(/^#\/?/, ""));
  };

  const isOwnRankedWarPageUrl = (value, ownFactionId = 0) => {
    if (!isRankedWarPageUrl(value)) return false;
    let url;
    try {
      url = new URL(String(value || ""), "https://www.torn.com/");
    } catch {
      return false;
    }
    const step = String(url.searchParams.get("step") || "").trim().toLowerCase();
    if (step === "your") return true;
    if (step !== "profile") return false;
    const pageFactionId = Number(url.searchParams.get("ID") || url.searchParams.get("id") || 0);
    const authenticatedFactionId = Number(ownFactionId || 0);
    return Number.isSafeInteger(pageFactionId)
      && pageFactionId > 0
      && Number.isSafeInteger(authenticatedFactionId)
      && authenticatedFactionId > 0
      && pageFactionId === authenticatedFactionId;
  };

  const rankedWarPageFactionId = (value) => {
    if (!isRankedWarPageUrl(value)) return 0;
    let url;
    try {
      url = new URL(String(value || ""), "https://www.torn.com/");
    } catch {
      return 0;
    }
    if (String(url.searchParams.get("step") || "").trim().toLowerCase() !== "profile") return 0;
    const factionId = Number(url.searchParams.get("ID") || url.searchParams.get("id") || 0);
    return Number.isSafeInteger(factionId) && factionId > 0 ? factionId : 0;
  };

  const profileMemberIdFromUrl = profilePageTargetId;

  const memberStatus = (member) =>
    String(member?.status?.userStatus || member?.status?.state || member?.status?.status || "").toLowerCase();

  const memberLocation = (member) =>
    String(member?.location?.current || member?.location?.name || member?.location || "").toLowerCase();

  const memberActivity = (member) => String(member?.activity || "").toLowerCase();

  const memberDestination = (member) =>
    String(member?.location?.destination || member?.destination || "").toLowerCase();

  const locationCode = (value) => {
    const normalized = String(value || "").trim().toLowerCase();
    const codes = {
      argentina: "AR",
      canada: "CA",
      "cayman islands": "KY",
      china: "CN",
      hawaii: "HI",
      japan: "JP",
      mexico: "MX",
      "south africa": "ZA",
      switzerland: "CH",
      torn: "Torn",
      uae: "AE",
      "united arab emirates": "AE",
      "united kingdom": "UK",
    };
    if (codes[normalized]) return codes[normalized];
    return normalized
      .split(/\s+/)
      .filter(Boolean)
      .map((part) => part[0])
      .join("")
      .slice(0, 3)
      .toUpperCase();
  };

  const countdown = (milliseconds) => {
    const seconds = Math.max(0, Math.ceil(Number(milliseconds || 0) / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainder = seconds % 60;
    if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
    return `${minutes}:${String(remainder).padStart(2, "0")}`;
  };

  const memberAvailability = (member, nowMs = Date.now()) => {
    const status = memberStatus(member);
    const current = String(member?.location?.current || member?.location?.name || member?.location || "").trim();
    const destination = String(member?.location?.destination || member?.destination || "").trim();
    const until = toTimestampMs(member?.status?.untill || member?.status?.until);
    const remainingMs = Math.max(0, until - nowMs);

    if (status.includes("hospital")) {
      return {
        state: "hospital",
        label: until > nowMs ? `H ${countdown(remainingMs)}` : "H",
        title: until > nowMs ? `Hospital - ${duration(remainingMs)} remaining` : "Hospital",
        tone: remainingMs > 0 && remainingMs <= 5 * 60 * 1000 ? "soon" : "",
        until,
      };
    }

    if (status.includes("travel")) {
      const incoming = destination.toLowerCase().includes("torn");
      const outgoing = current.toLowerCase().includes("torn") && destination && !incoming;
      const place = locationCode(incoming ? current : destination || current);
      const timer = until > nowMs ? ` ${countdown(remainingMs)}` : "";
      if (incoming) {
        return {
          state: "incoming",
          label: `IN${place && place !== "Torn" ? ` ${place}` : ""}${timer}`,
          title: `Returning to Torn${current ? ` from ${current}` : ""}${until > nowMs ? ` - ${duration(remainingMs)} remaining` : ""}`,
          tone: remainingMs > 0 && remainingMs <= 60 * 1000 ? "soon" : "",
          until,
        };
      }
      if (outgoing) {
        return {
          state: "outgoing",
          label: `OUT${place ? ` ${place}` : ""}${timer}`,
          title: `Traveling from Torn${destination ? ` to ${destination}` : ""}${until > nowMs ? ` - ${duration(remainingMs)} remaining` : ""}`,
          tone: "",
          until,
        };
      }
      return {
        state: "traveling",
        label: `TRAVEL${place ? ` ${place}` : ""}${timer}`,
        title: `Traveling${destination ? ` to ${destination}` : ""}${until > nowMs ? ` - ${duration(remainingMs)} remaining` : ""}`,
        tone: "",
        until,
      };
    }

    const isOkay = status === "okay" || status.startsWith("okay ") || status.startsWith("okay -");
    const isAbroad = status.includes("abroad");
    if ((isOkay || isAbroad) && current && !current.toLowerCase().includes("torn")) {
      return {
        state: "abroad",
        label: locationCode(current) || "Abroad",
        title: `Abroad in ${current}`,
        tone: "",
        until: 0,
      };
    }

    if (isOkay) {
      return { state: "available", label: "", title: "Available in Torn", tone: "", until: 0 };
    }

    return {
      state: status || "unknown",
      label: status ? status.slice(0, 10).toUpperCase() : "",
      title: status || "Status unavailable",
      tone: "",
      until,
    };
  };

  const availabilityCategory = (availability) => {
    const state = String(availability?.state || "").toLowerCase();
    if (/hospital|jail/.test(state)) return "hospital";
    if (["incoming", "outgoing", "traveling", "abroad"].includes(state)) return "traveling";
    if (["available", "okay"].includes(state)) return "available";
    return "";
  };

  const rosterPriorityAllowedForSort = (column) => {
    const normalized = String(column || "").trim().toLowerCase();
    return !normalized || normalized === "status";
  };

  const availabilityRank = (state) => {
    const ranks = {
      available: 0,
      hospital: 1,
      incoming: 2,
      abroad: 3,
      outgoing: 4,
      traveling: 4,
    };
    return ranks[String(state || "")] ?? 5;
  };

  const rosterOrder = (flags = {}, member, nowMs = Date.now()) => {
    const priority = rosterPriority(flags);
    const availability = memberAvailability(member, nowMs);
    const remainingSeconds = availability.until > nowMs
      ? Math.min(99_999, Math.ceil((availability.until - nowMs) / 1000))
      : 0;
    return priority * 1_000_000 + availabilityRank(availability.state) * 100_000 + remainingSeconds;
  };

  const chainDeadline = (score) => toTimestampMs(
    score?.chainEnd
    || score?.chain_end
    || score?.chainEndsAt
    || score?.chain_ends_at
    || score?.chain_timer
  );

  const chainPresentation = (score, nowMs = Date.now()) => {
    const chain = Math.max(0, Number(score?.chain || 0));
    if (!chain) return { active: false, chain: 0, label: "", compact: "", tone: "", endsAt: 0 };
    const endsAt = chainDeadline(score);
    if (!endsAt) {
      return { active: true, chain, label: `Chain ${chain}`, compact: `C${chain}`, tone: "", endsAt: 0 };
    }
    const remainingMs = endsAt - nowMs;
    if (remainingMs <= 0) {
      return {
        active: true,
        chain,
        label: `Chain ${chain} - timer syncing`,
        compact: `C${chain} sync`,
        tone: "wait",
        endsAt,
      };
    }
    const timer = countdown(remainingMs);
    return {
      active: true,
      chain,
      label: `Chain ${chain} - ${timer}`,
      compact: `C${chain} ${timer}`,
      tone: remainingMs <= 60_000 ? "urgent" : remainingMs <= URGENT_CHAIN_MS ? "wait" : "",
      endsAt,
    };
  };

  const normalizeMemberIds = (value) => new Set(
    (Array.isArray(value) ? value : [])
      .map((memberId) => Number(memberId))
      .filter((memberId) => Number.isSafeInteger(memberId) && memberId > 0)
  );

  const normalizeTargetGroups = (value) => {
    const source = value && typeof value === "object" ? value : {};
    const normalized = {};
    for (const [rawMemberId, rawGroup] of Object.entries(source)) {
      const memberId = Number(rawMemberId);
      const group = String(rawGroup || "").trim().toLowerCase();
      if (!Number.isSafeInteger(memberId) || memberId <= 0 || !TARGET_GROUPS.includes(group)) continue;
      normalized[String(memberId)] = group;
    }
    return normalized;
  };

  const targetGroupRank = (group) => {
    const rank = TARGET_GROUPS.indexOf(String(group || "").toLowerCase());
    return rank < 0 ? TARGET_GROUPS.length : rank;
  };

  const actionTargetsAttack = (item) => String(item?.intent || "attack") !== "profile";

  const applyTargetGroups = (items, groups) => {
    const normalizedGroups = normalizeTargetGroups(groups);
    return (Array.isArray(items) ? items : [])
      .map((item, sourceOrder) => ({
        ...item,
        targetGroup: actionTargetsAttack(item)
          ? normalizedGroups[String(Number(item?.memberId || 0))] || ""
          : "",
        sourceOrder,
      }))
      .sort((left, right) => {
        if (left.key === "chain-risk" || right.key === "chain-risk") {
          if (left.key === right.key) return left.sourceOrder - right.sourceOrder;
          return left.key === "chain-risk" ? -1 : 1;
        }
        return targetGroupRank(left.targetGroup) - targetGroupRank(right.targetGroup)
          || left.sourceOrder - right.sourceOrder;
      })
      .map(({ sourceOrder: _sourceOrder, ...item }) => item);
  };

  const buildFocusQueue = ({ actions = [], retaliations = [], limit = 3 } = {}) => {
    const entries = [
      ...(Array.isArray(retaliations) ? retaliations : []).map((item) => ({
        kind: "retaliation",
        key: `retaliation-${item?.id || item?.attackerId || item?.expiresAt || "unknown"}`,
        severity: "urgent",
        order: Number(item?.expiresAt || 0) * 1000,
        item,
      })),
      ...(Array.isArray(actions) ? actions : []).map((item) => ({
        kind: "action",
        key: String(item?.key || "action"),
        severity: String(item?.severity || "info"),
        order: Number(item?.order || Number.MAX_SAFE_INTEGER),
        item,
      })),
    ];
    const severityRank = { urgent: 0, watch: 1, info: 2 };
    return entries
      .sort((left, right) => (
        (severityRank[left.severity] ?? 3) - (severityRank[right.severity] ?? 3)
        || left.order - right.order
        || left.key.localeCompare(right.key)
      ))
      .slice(0, Math.max(1, Math.min(9, Number(limit) || 3)));
  };

  const notificationCandidates = ({ actions = [], retaliations = [] } = {}) => [
    ...(Array.isArray(retaliations) ? retaliations : []).map((attack) => ({
      key: `retaliation-${attack?.id || attack?.attackerId || attack?.expiresAt || "unknown"}`,
      kind: "retaliation",
      title: `Retaliation on ${attack?.attackerName || `Player ${attack?.attackerId || "?"}`}`,
      text: attack?.defenderName ? `Hit ${attack.defenderName}` : "Faction retaliation available",
      url: attack?.attackUrl || attackUrl(attack?.attackerId),
    })),
    ...(Array.isArray(actions) ? actions : [])
      .filter((item) => String(item?.key || "").startsWith("watched-"))
      .map((item) => ({
        key: String(item.key),
        kind: String(item.key).startsWith("watched-flight-")
          ? "landing"
          : String(item.key).startsWith("watched-hospital-") ? "hospital" : "attackable",
        title: String(item.title || "Watched target update"),
        text: String(item.detail || ""),
        url: item.url,
      })),
  ];

  const attackOutcomeFromText = (value) => {
    const text = String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
    if (!text) return undefined;
    if (/\byou\s+hospitali[sz]ed\b/.test(text) || /\bwas hospitali[sz]ed\b/.test(text)) {
      return { kind: "hospitalized", label: "Target hospitalized", releaseDibs: true };
    }
    if (/\b(?:you\s+)?mugged\b/.test(text)) {
      return { kind: "mugged", label: "Target mugged", releaseDibs: false };
    }
    if (/\bleft\b.{0,80}\b(?:on the street|for dead)\b/.test(text)) {
      return { kind: "left", label: "Target left", releaseDibs: false };
    }
    if (/\b(?:attack failed|you lost|you were defeated|escaped from you)\b/.test(text)) {
      return { kind: "failed", label: "Attack did not finish", releaseDibs: false };
    }
    return undefined;
  };

  const normalizedDibsLocationLabel = (value) =>
    String(value || "").normalize("NFKC").trim().replace(/\s+/g, " ");

  const normalizedDibsCountry = (value) =>
    normalizedDibsLocationLabel(value).toLocaleLowerCase("en-US");

  const dibsSettledLocation = (member) => {
    const statusValue = member?.status && typeof member.status === "object" ? member.status : undefined;
    const status = String(
      statusValue?.userStatus
      || statusValue?.user_status
      || statusValue?.state
      || ""
    ).trim().toLowerCase();
    if (!status) return { state: "unknown", cause: "status" };

    const location = member?.location && typeof member.location === "object" ? member.location : undefined;
    const destination = normalizedDibsCountry(location?.destination);
    if (status.includes("travel") || status.includes("return") || destination) {
      return { state: "traveling" };
    }

    const country = normalizedDibsLocationLabel(location?.current);
    const normalizedCountry = normalizedDibsCountry(country);
    if (!country || !normalizedCountry || ["unknown", "none", "n/a", "-"].includes(normalizedCountry)) {
      return { state: "unknown", cause: "location" };
    }
    if (status.includes("abroad") && normalizedCountry === "torn") {
      return { state: "unknown", cause: "location" };
    }
    return { state: "settled", country, normalizedCountry, status };
  };

  const dibsEligibility = (member, nowMs = Date.now(), hospitalWindowSeconds = 300) => {
    const targetLocation = dibsSettledLocation(member);
    if (targetLocation.state === "traveling") {
      return { eligible: false, state: "target_traveling", reason: "Target is traveling." };
    }
    if (targetLocation.state === "unknown") {
      return targetLocation.cause === "status"
        ? { eligible: false, state: "target_status_unknown", reason: "Target status is unknown." }
        : { eligible: false, state: "target_location_unknown", reason: "Target location is unknown." };
    }
    if (targetLocation.status.includes("hospital")) {
      const hospitalUntil = toTimestampMs(member?.status?.untill ?? member?.status?.until);
      if (!hospitalUntil) {
        return {
          eligible: false,
          state: "target_status_unknown",
          reason: "Target hospital release time is unknown.",
          targetLocation: targetLocation.country,
        };
      }
      const remainingMs = hospitalUntil - nowMs;
      if (hospitalUntil <= nowMs) {
        return {
          eligible: true,
          state: "available",
          reason: `Target is settled in ${targetLocation.country}.`,
          hospitalUntil,
          targetLocation: targetLocation.country,
        };
      }
      if (hospitalUntil > nowMs && remainingMs <= hospitalWindowSeconds * 1000) {
        return {
          eligible: true,
          state: "hospitalized",
          reason: `Target leaves hospital in ${duration(remainingMs)}.`,
          hospitalUntil,
          targetLocation: targetLocation.country,
        };
      }
      return {
        eligible: false,
        state: "hospital_too_early",
        reason: `Dibs entry opens ${duration(hospitalWindowSeconds * 1000)} before hospital release (${duration(remainingMs)} remaining).`,
        hospitalUntil,
        targetLocation: targetLocation.country,
      };
    }
    const isOkay = targetLocation.status === "okay"
      || targetLocation.status.startsWith("okay ")
      || targetLocation.status.startsWith("okay -");
    const isAbroad = targetLocation.status === "abroad" || targetLocation.status.startsWith("abroad ");
    if (isOkay || isAbroad) {
      return {
        eligible: true,
        state: "available",
        reason: `Target is settled in ${targetLocation.country}.`,
        targetLocation: targetLocation.country,
      };
    }
    return {
      eligible: false,
      state: "target_unavailable",
      reason: "Target is not currently attackable.",
      targetLocation: targetLocation.country,
    };
  };

  const dibsClaimEligibility = ({
    claimant,
    target,
    claimantName = "You",
    claimantRosterFresh = false,
    targetRosterFresh = false,
    hospitalWindowSeconds = 300,
  } = {}, nowMs = Date.now()) => {
    if (!claimantRosterFresh || !targetRosterFresh) {
      const state = !claimantRosterFresh && !targetRosterFresh
        ? "rosters_stale"
        : !claimantRosterFresh ? "claimant_roster_stale" : "target_roster_stale";
      const reason = state === "rosters_stale"
        ? "Waiting for fresh faction location data."
        : state === "claimant_roster_stale"
          ? "Waiting for your faction location data."
          : "Waiting for fresh enemy location data.";
      return { eligible: false, state, reason };
    }

    const name = normalizedDibsLocationLabel(claimantName) || "You";
    const isViewer = name.toLocaleLowerCase("en-US") === "you";
    const subject = isViewer ? "You are" : `${name} is`;
    const possessive = isViewer ? "Your" : `${name}'s`;
    const claimantLocation = dibsSettledLocation(claimant);
    if (claimantLocation.state === "traveling") {
      return { eligible: false, state: "claimant_traveling", reason: `${subject} traveling.` };
    }
    if (claimantLocation.state === "unknown") {
      return claimantLocation.cause === "status"
        ? { eligible: false, state: "claimant_status_unknown", reason: `${possessive} status is unknown.` }
        : { eligible: false, state: "claimant_location_unknown", reason: `${possessive} location is unknown.` };
    }

    const targetLocation = dibsSettledLocation(target);
    if (targetLocation.state === "traveling") {
      return {
        eligible: false,
        state: "target_traveling",
        reason: "Target is traveling.",
        claimantLocation: claimantLocation.country,
      };
    }
    if (targetLocation.state === "unknown") {
      return targetLocation.cause === "status"
        ? {
          eligible: false,
          state: "target_status_unknown",
          reason: "Target status is unknown.",
          claimantLocation: claimantLocation.country,
        }
        : {
          eligible: false,
          state: "target_location_unknown",
          reason: "Target location is unknown.",
          claimantLocation: claimantLocation.country,
        };
    }
    if (claimantLocation.normalizedCountry !== targetLocation.normalizedCountry) {
      return {
        eligible: false,
        state: "location_mismatch",
        reason: `Locations differ: ${subject} in ${claimantLocation.country}; target is in ${targetLocation.country}.`,
        claimantLocation: claimantLocation.country,
        targetLocation: targetLocation.country,
      };
    }

    const targetReadiness = dibsEligibility(target, nowMs, hospitalWindowSeconds);
    if (!targetReadiness.eligible) {
      return {
        ...targetReadiness,
        claimantLocation: claimantLocation.country,
        targetLocation: targetLocation.country,
      };
    }
    return {
      ...targetReadiness,
      reason: `Same location: ${targetLocation.country}.`,
      claimantLocation: claimantLocation.country,
      targetLocation: targetLocation.country,
    };
  };

  const medoutDibsRestriction = (dibs, targetMemberId, viewerPlayerId) => {
    const protection = dibs?.medoutProtection?.[String(targetMemberId)];
    const buddies = (Array.isArray(protection?.buddies) ? protection.buddies : [])
      .filter((buddy) => Number(buddy?.remainingHits) > 0);
    const protectedTarget = buddies.some((buddy) => buddy.online);
    const names = buddies.map((buddy) => buddy.playerName || buddy.playerId).join(", ");
    return {
      protected: protectedTarget,
      blocked: protectedTarget && !buddies.some((buddy) => String(buddy.playerId) === String(viewerPlayerId)),
      reason: protectedTarget ? `Reserved for medout buddies ${names} while a buddy is online.` : "",
      buddies: protectedTarget ? buddies : [],
      onlineBuddies: protectedTarget ? buddies.filter((buddy) => buddy.online) : [],
    };
  };

  const medoutPlanMatches = (plan, context = {}) => {
    const { ownerFactionId, enemyFactionId, warStartedAt } = context || {};
    const owner = String(ownerFactionId || ""), enemy = String(enemyFactionId || "");
    const startedAt = Date.parse(String(warStartedAt || ""));
    return !!plan && !!owner && !!enemy && owner !== enemy && Number.isFinite(startedAt)
      && String(plan.ownerFactionId || "") === owner
      && String(plan.enemyFactionId || "") === enemy
      && String(plan.warId || "") === `${[owner, enemy].sort().join(":")}:${startedAt}`;
  };

  const medoutContactLabels = {
    uncontacted: "Not contacted", contacted: "Contacted · awaiting reply", agreed: "Agreed",
    declined: "Declined", unavailable: "Unavailable",
  };
  const medoutHits = (value) => {
    const number = Number(value);
    return Number.isSafeInteger(number) && number >= 0 ? number : 0;
  };
  const medoutAssignments = (plan) => Array.isArray(plan?.assignments) ? plan.assignments : [];
  const medoutUsedHits = (assignments) => assignments.reduce((total, assignment) => (
    total + medoutHits(assignment.status === "active" ? assignment.plannedHits : assignment.completedHits)
  ), 0);
  const medoutAllowance = (plan, viewerPlayerId) => {
    const assignments = medoutAssignments(plan).filter((assignment) => String(assignment.playerId) === String(viewerPlayerId));
    return {
      remaining: Math.max(0, medoutHits(plan?.hitLimit) - medoutUsedHits(assignments)),
      active: assignments.find((assignment) => assignment.status === "active"),
    };
  };
  const medoutMemberName = (plan, playerId) => {
    if (!playerId) return "";
    return (Array.isArray(plan?.alliedMembers) ? plan.alliedMembers : [])
      .find((member) => String(member.id) === String(playerId))?.name
      || medoutAssignments(plan).find((assignment) => String(assignment.playerId) === String(playerId))?.playerName
      || String(playerId);
  };
  const medoutTarget = (plan, targetMemberId, viewerPlayerId) => {
    const targetId = String(targetMemberId || "");
    const member = (Array.isArray(plan?.enemyMembers) ? plan.enemyMembers : [])
      .find((candidate) => String(candidate.id) === targetId);
    const assignments = medoutAssignments(plan).filter((assignment) => String(assignment.targetId) === targetId);
    const target = (Array.isArray(plan?.targets) ? plan.targets : [])
      .find((candidate) => String(candidate.targetId) === targetId) || { contactStatus: "uncontacted" };
    const active = assignments.filter((assignment) => assignment.status === "active");
    const capacity = medoutHits(target.capacity ?? plan?.defaultCapacity);
    const used = medoutUsedHits(assignments), remaining = Math.max(0, capacity - used);
    const allowance = medoutAllowance(plan, viewerPlayerId);
    const isMine = !!allowance.active && String(allowance.active.targetId) === targetId;
    const targetName = String(member?.name || target.name || assignments[0]?.targetName || targetId);
    const contactStatus = String(target.contactStatus || "uncontacted");
    const contactName = medoutMemberName(plan, target.contactPlayerId);
    let availability = "new", stateLabel = contactStatus === "contacted" ? "Needs a new contact" : "Needs contact";
    if (!member) { availability = "unavailable"; stateLabel = "Left faction"; }
    else if (contactStatus === "declined" || contactStatus === "unavailable") {
      availability = "unavailable"; stateLabel = medoutContactLabels[contactStatus];
    } else if (contactStatus !== "agreed" && active.length) {
      availability = "waiting"; stateLabel = contactStatus === "uncontacted" ? "Contact reserved" : "Awaiting reply";
    } else if (!remaining) { availability = "full"; stateLabel = "Fully reserved"; }
    else if (contactStatus === "agreed") { availability = "ready"; stateLabel = "Ready to join"; }
    let reason = "", label = "Reserve buddy";
    if (!plan?.enabled) { reason = "Medout buddies are disabled."; label = "Not enabled"; }
    else if (plan.available === false || plan.readOnly) {
      reason = plan.reason || "Waiting for current war information."; label = "Updates paused";
    } else if (!member) { reason = "No longer in the opponent roster."; label = "Left faction"; }
    else if (allowance.active) {
      reason = isMine ? "This is your current buddy." : "Finish or release your current buddy first.";
      label = isMine ? "Your buddy" : "Buddy already chosen";
    } else if (!allowance.remaining) { reason = "Your war hit allowance is fully allocated."; label = "Allowance used"; }
    else if (!remaining) { reason = "This opponent is fully allocated."; label = "Fully reserved"; }
    else if (contactStatus === "declined" || contactStatus === "unavailable") {
      reason = `${medoutContactLabels[contactStatus]} — choose another opponent.`; label = stateLabel;
    } else if (contactStatus !== "agreed" && active.length) {
      reason = "A faction member is already handling contact. Wait for their reply."; label = stateLabel;
    }
    const plannedHits = Math.min(allowance.remaining, remaining);
    return {
      targetId, targetName, name: targetName, isMine, canReserve: !reason && plannedHits > 0,
      plannedHits, reason, label, availability, stateLabel, contactStatus,
      contactPlayerId: String(target.contactPlayerId || ""), contactName, inCurrentRoster: !!member,
      capacity, used, remaining, remainingHits: remaining, active,
      playerRemainingHits: allowance.remaining,
      reservedRemaining: active.reduce((sum, assignment) => sum + Math.max(0, medoutHits(assignment.plannedHits) - medoutHits(assignment.completedHits)), 0),
    };
  };
  const medoutMessage = (targetName, hits) => `Hi ${targetName}! I'm allowed ${hits} hits in our termed war. Want to be medout buddies? Unequip weapons/armour and med out; I'll do the same. Let's leave each other.\n\nWe could use Small First Aid Kits to save some med cooldown too, if they're enough to get us out :)`;
  const medoutPersonal = (plan, viewerPlayerId) => {
    const assignment = medoutAllowance(plan, viewerPlayerId).active;
    if (!assignment) return null;
    const target = medoutTarget(plan, assignment.targetId, viewerPlayerId);
    const reservedHits = medoutHits(assignment.plannedHits), completedHits = medoutHits(assignment.completedHits);
    const remainingHits = Math.max(0, reservedHits - completedHits);
    const isContact = target.contactPlayerId === String(viewerPlayerId);
    let statusLabel = "Waiting for agreement";
    if (!plan?.enabled) statusLabel = "Not enabled";
    else if (plan.available === false || plan.readOnly) statusLabel = "Updates paused";
    else if (!target.inCurrentRoster || ["declined", "unavailable"].includes(target.contactStatus)) statusLabel = "Choose another buddy";
    else if (target.contactStatus === "agreed") statusLabel = "Agreement ready";
    else if (isContact && target.contactStatus === "uncontacted") statusLabel = "Send the introduction";
    return {
      targetId: target.targetId, targetName: target.targetName, assignmentId: String(assignment.id || ""),
      reservedHits, remainingHits, completedHits, contactStatus: target.contactStatus, isContact,
      contactName: target.contactName, contactPlayerId: target.contactPlayerId,
      introduction: plan?.enabled && plan.available !== false && target.inCurrentRoster && isContact && target.contactStatus === "uncontacted"
        ? medoutMessage(target.targetName, reservedHits) : "",
      statusLabel, reason: plan?.reason || "", inCurrentRoster: target.inCurrentRoster,
      readOnly: !!plan?.readOnly || plan?.available === false,
    };
  };

  const activeDibsClaim = (payload, targetMemberId, nowMs = Date.now()) =>
    (Array.isArray(payload?.claims) ? payload.claims : []).find((claim) => (
      Number(claim?.targetMemberId || 0) === Number(targetMemberId || 0)
      && toTimestampMs(claim?.expiresAt) > nowMs
    ));

  const dibsTicketLabel = (tickets) => `${tickets.total} tickets · Base ${tickets.base} · Losses ${tickets.losses}${(tickets.bonuses || []).map((bonus) => ` · ${bonus.label} ${bonus.tickets}`).join("")}`;
  const dibsUsesLottery = (policy, target, nowMs, hospitalWindowSeconds = 300, hasOpenDraw = false) => {
    if (hasOpenDraw) return true;
    if (policy?.mode !== "lottery" || target?.state !== "hospitalized") return false;
    const hospitalUntil = Number(target?.hospitalUntil);
    const now = Number(nowMs);
    if (!Number.isFinite(hospitalUntil) || !Number.isFinite(now) || hospitalUntil <= now) return false;
    const finiteSeconds = (value, fallback = 0) => {
      const numeric = Number(value);
      return Number.isFinite(numeric) ? Math.max(0, numeric) : fallback;
    };
    const eligibilityAt = hospitalUntil - finiteSeconds(hospitalWindowSeconds, 300) * 1000;
    const opensAt = eligibilityAt - finiteSeconds(policy.entryWindowSeconds) * 1000;
    const closesAt = eligibilityAt + finiteSeconds(policy.availableWindowSeconds) * 1000;
    return now >= opensAt && now < closesAt;
  };
  const dibsLotteryView = (payload, targetMemberId, playerId, nowMs = Date.now()) => {
    const draw = payload?.draws?.find((candidate) => Number(candidate.targetMemberId) === Number(targetMemberId));
    const entry = draw?.entrants?.find((candidate) => String(candidate.playerId) === String(playerId));
    const elsewhere = payload?.draws?.some((candidate) => Number(candidate.targetMemberId) !== Number(targetMemberId)
      && candidate.entrants?.some((entrant) => String(entrant.playerId) === String(playerId)))
      || payload?.claims?.some((claim) => Number(claim.targetMemberId) !== Number(targetMemberId)
        && String(claim.claimedByPlayerId) === String(playerId) && toTimestampMs(claim.expiresAt) > nowMs);
    const total = draw?.entrants?.reduce((sum, entrant) => sum + entrant.tickets.total, 0) || 0;
    const closing = !!draw && toTimestampMs(draw.closesAt) <= nowMs;
    return { draw, entry, elsewhere, closing, chance: entry && total ? Math.round(entry.tickets.total / total * 100) : undefined };
  };

  const stableDibsValue = (value) => {
    if (Array.isArray(value)) return value.map(stableDibsValue);
    if (!value || typeof value !== "object") return value;
    return Object.keys(value).sort().reduce((normalized, key) => {
      normalized[key] = stableDibsValue(value[key]);
      return normalized;
    }, {});
  };

  const sameDibsSnapshot = (left, right) => {
    try {
      return JSON.stringify(stableDibsValue(left)) === JSON.stringify(stableDibsValue(right));
    } catch {
      return left === right;
    }
  };

  const reconcileDibsSnapshot = (current, payload, options = {}) => {
    const existing = current && typeof current === "object" ? current : { claims: [] };
    const next = payload && typeof payload === "object" ? payload : { claims: [] };
    const applicationSequence = Number.isSafeInteger(Number(options.applicationSequence))
      && Number(options.applicationSequence) >= 0
      ? Number(options.applicationSequence)
      : 0;
    if (sameDibsSnapshot(existing, next)) {
      return { snapshot: existing, applicationSequence, applied: false };
    }
    const currentGeneratedAt = Date.parse(String(existing?.generatedAt || ""));
    const nextGeneratedAt = Date.parse(String(next?.generatedAt || ""));
    if (Number.isFinite(currentGeneratedAt)) {
      if (!Number.isFinite(nextGeneratedAt) || nextGeneratedAt < currentGeneratedAt) {
        return { snapshot: existing, applicationSequence, applied: false };
      }
      if (nextGeneratedAt === currentGeneratedAt) {
        const source = String(options.source || "");
        const orderedLiveEvent = source === "websocket" || source === "shared-live-event";
        const mutationStillCurrent = source === "mutation-response"
          && Number(options.baselineSequence) === applicationSequence;
        if (!orderedLiveEvent && !mutationStillCurrent) {
          return { snapshot: existing, applicationSequence, applied: false };
        }
      }
    }
    return {
      snapshot: next,
      applicationSequence: applicationSequence + 1,
      applied: true,
    };
  };

  const dibsAttackPresentation = (claim, viewerPlayerId, actionLabel = "Attack") => {
    const action = String(actionLabel || "Attack").trim() || "Attack";
    if (!claim) return { state: "free", label: action, title: action };
    if (String(claim.claimedByPlayerId || "") === String(viewerPlayerId || "")) {
      return { state: "mine", label: "Your Dibs", title: `Your Dibs - ${action}` };
    }
    const owner = String(claim.claimedByPlayerName || claim.claimedByPlayerId || "another member");
    return {
      state: "taken",
      label: "Dibsed",
      title: `Dibsed by ${owner} - ${action} anyway`,
    };
  };

  const dibsFeatureEnabled = (settings) => (
    settings?.enabled !== false && settings?.dibsEnabled !== false
  );

  const scoreForFaction = (scores, factionId) => {
    if (scores instanceof Map) return scores.get(String(factionId));
    return Object.values(scores || {}).find((score) => String(score?.factionId || score?.faction_id || "") === String(factionId));
  };

  const inferEnemyFactionId = (ownFactionId, scores, rosters) => {
    const ownScore = scoreForFaction(scores, ownFactionId);
    if (ownScore && !ownScore.start) return "";
    const explicitOpponent = String(ownScore?.opponentFactionId || ownScore?.opponent_faction_id || "").trim();
    if (explicitOpponent && explicitOpponent !== String(ownFactionId)) return explicitOpponent;

    const scoreValues = scores instanceof Map ? Array.from(scores.values()) : Object.values(scores || {});
    const opposingScore = scoreValues.find((score) => {
      const factionId = String(score?.factionId || score?.faction_id || "");
      return factionId && factionId !== String(ownFactionId)
        && String(score?.opponentFactionId || score?.opponent_faction_id || "") === String(ownFactionId);
    });
    if (opposingScore) return String(opposingScore.factionId || opposingScore.faction_id);

    const rosterIds = (rosters instanceof Map ? Array.from(rosters.keys()) : Object.keys(rosters || {}))
      .map(String)
      .filter((factionId) => factionId !== String(ownFactionId));
    return rosterIds.length === 1 ? rosterIds[0] : "";
  };

  const applyRosterUpdate = (current, payload) => {
    const existing = current || { version: 0, members: [] };
    const version = Number(payload?.version || 0);
    const sampledAt = toTimestampMs(payload?.sampledAt);
    const newerSample = sampledAt > (existing.sampledAt || 0) ? { sampledAt } : {};
    if (payload?.mode === "freshness") {
      if (!current || existing.needsSnapshot || !version || existing.version !== version) {
        return { ...existing, needsSnapshot: true };
      }
      return { ...existing, ...newerSample, needsSnapshot: false };
    }
    if (Array.isArray(payload?.members)) {
      return { version, members: payload.members.slice(), fullRoster: true, ...(sampledAt ? { sampledAt } : {}), needsSnapshot: false };
    }
    if (existing.needsSnapshot) return { ...existing, needsSnapshot: true };

    const changed = Array.isArray(payload?.changedMembers) ? payload.changedMembers : [];
    const removed = new Set((payload?.removedMemberIds || []).map((id) => Number(id)));
    const baseVersion = Number(payload?.baseVersion || 0);
    if (baseVersion && existing.version !== baseVersion) {
      return { ...existing, needsSnapshot: true };
    }
    const fullRoster = !!(existing.fullRoster && version && baseVersion === existing.version && baseVersion > 0);
    if (!changed.length && !removed.size) return { ...existing, ...newerSample, fullRoster, needsSnapshot: false };

    const byId = new Map(existing.members.map((member) => [Number(member?.member_id || 0), member]));
    for (const memberId of removed) byId.delete(memberId);
    for (const member of changed) byId.set(Number(member?.member_id || 0), member);
    return {
      version: version || existing.version,
      members: Array.from(byId.values()),
      fullRoster,
      ...(existing.sampledAt ? { sampledAt: existing.sampledAt } : {}),
      ...newerSample,
      needsSnapshot: false,
    };
  };

  function attackBonusNotice({ targetId, ownFactionId, enemyFactionId, alliedScore, chain, roster, now, maxAgeMs, includeWarTarget = false }) {
    const hitsLeft = chain?.hitsToBonus;
    if (!Number.isSafeInteger(targetId) || targetId <= 0 || !Number.isSafeInteger(hitsLeft) || hitsLeft < 1 || hitsLeft > 5) return;
    const start = toTimestampMs(alliedScore?.start);
    const scoreAt = toTimestampMs(alliedScore?.updated_at);
    const recentWarSample = at => at >= start && at <= now && now - at <= maxAgeMs;
    if (!start || !recentWarSample(scoreAt)
      || String(alliedScore?.factionId || alliedScore?.faction_id || "") !== ownFactionId
      || !enemyFactionId || enemyFactionId === ownFactionId
      || String(alliedScore.opponentFactionId || alliedScore.opponent_faction_id || "") !== enemyFactionId) return;

    const verifiedRoster = roster?.fullRoster && !roster.needsSnapshot && recentWarSample(roster.sampledAt)
      && Array.isArray(roster.members) && roster.members.length > 0
      && roster.members.every(member => String(member?.faction_id || "") === enemyFactionId && Number(member?.member_id) > 0);
    const bonus = (chain.hits + hitsLeft).toLocaleString("en-US");
    const lead = hitsLeft === 1 ? `Next hit is bonus #${bonus}.` : `Bonus #${bonus} in ${hitsLeft} hits.`;
    if (verifiedRoster && roster.members.some(member => Number(member.member_id) === targetId)) {
      if (includeWarTarget && hitsLeft === 1) return { kind: "war", label: "War target", detail: lead };
      return;
    }
    if (!verifiedRoster) return { kind: "unverified", label: "Check target faction", detail: lead };
    return { kind: hitsLeft === 1 ? "urgent" : "outside", label: "Outside war target",
      detail: hitsLeft === 1 ? `${lead} Choose a war target to score it.` : lead };
  }

  const buildActionQueue = ({
    enemies = [],
    alliedScore,
    ownBsp = 0,
    watchedEnemyMemberIds = [],
    nowMs = Date.now(),
  }) => {
    const result = [];
    const watchedActions = [];
    const watchedIds = normalizeMemberIds(watchedEnemyMemberIds);
    const activeWatchedIds = new Set();
    const chainEndsAt = chainDeadline(alliedScore);
    const chainRemaining = chainEndsAt - nowMs;
    if (Number(alliedScore?.chain || 0) >= 10 && chainRemaining > 0 && chainRemaining <= CHAIN_WINDOW_MS) {
      result.push({
        key: "chain-risk",
        severity: chainRemaining <= URGENT_CHAIN_MS ? "urgent" : "watch",
        title: `Chain ${alliedScore.chain} needs a hit`,
        detail: `${duration(chainRemaining)} remaining`,
        order: chainEndsAt,
      });
    }

    for (const member of enemies) {
      const memberId = Number(member?.member_id || 0);
      const revivableSince = toTimestampMs(member?.revivable_since);
      const elapsed = nowMs - revivableSince;
      if (
        member?.is_revivable !== true
        || !Number.isSafeInteger(memberId)
        || memberId <= 0
        || !revivableSince
        || elapsed < 0
        || elapsed > REVIVE_SIGNAL_WINDOW_MS
      ) continue;
      const reviveSetting = ["Everyone", "Friends & faction", "No one"].includes(String(member?.revive_setting || ""))
        ? String(member.revive_setting)
        : "";
      result.push({
        kind: "revive",
        intent: "profile",
        key: `revive-${memberId}-${revivableSince}`,
        memberId,
        severity: "info",
        title: reviveSetting
          ? `${member.member_name || `Player ${memberId}`} revive setting: ${reviveSetting}`
          : `${member.member_name || `Player ${memberId}`} became revivable for tracker`,
        detail: `${duration(elapsed)} ago - ${reviveSetting ? "faction-visible setting" : "tracker observation"} - opens profile`,
        actionLabel: "Profile",
        url: `https://www.torn.com/profiles.php?XID=${encodeURIComponent(String(memberId))}`,
        order: revivableSince,
      });
    }

    for (const member of enemies) {
      const memberId = Number(member?.member_id || 0);
      if (!watchedIds.has(memberId)) continue;
      const status = memberStatus(member);
      const until = toTimestampMs(member?.status?.untill || member?.status?.until);
      const remaining = until - nowMs;
      const bsp = member.bsp ? `${formatBsp(member.bsp)} BSP` : "BSP unknown";

      if (
        status === "traveling"
        && memberDestination(member) === "torn"
        && remaining > 0
        && remaining <= WATCHED_TARGET_WINDOW_MS
      ) {
        activeWatchedIds.add(memberId);
        watchedActions.push({
          key: `watched-flight-${memberId}`,
          memberId,
          severity: "urgent",
          title: `${member.member_name} lands in Torn`,
          detail: `${duration(remaining)} - watched - ${bsp}`,
          actionLabel: "Open",
          url: attackUrl(memberId),
          order: until,
        });
        continue;
      }

      if (status === "hospital" && remaining > 0 && remaining <= WATCHED_TARGET_WINDOW_MS) {
        activeWatchedIds.add(memberId);
        watchedActions.push({
          key: `watched-hospital-${memberId}`,
          memberId,
          severity: "urgent",
          title: `${member.member_name} leaves hospital`,
          detail: `${duration(remaining)} - watched - ${bsp}`,
          actionLabel: "Open",
          url: attackUrl(memberId),
          order: until,
        });
        continue;
      }

      if (status === "okay" && memberLocation(member) === "torn") {
        activeWatchedIds.add(memberId);
        watchedActions.push({
          key: `watched-ready-${memberId}`,
          memberId,
          severity: "urgent",
          title: `${member.member_name} is attackable now`,
          detail: `Watched target - ${bsp}`,
          actionLabel: "Attack",
          url: attackUrl(memberId),
          order: nowMs,
        });
      }
    }

    for (const member of enemies) {
      if (activeWatchedIds.has(Number(member?.member_id || 0))) continue;
      if (memberStatus(member) !== "hospital") continue;
      const until = toTimestampMs(member?.status?.untill || member?.status?.until);
      const remaining = until - nowMs;
      if (remaining <= 0 || remaining > HOSPITAL_WINDOW_MS) continue;
      result.push({
        key: `hospital-${member.member_id}`,
        memberId: Number(member.member_id || 0),
        severity: remaining <= URGENT_HOSPITAL_MS ? "urgent" : "watch",
        title: `${member.member_name} leaves hospital`,
        detail: `${duration(remaining)} - ${member.bsp ? `${formatBsp(member.bsp)} BSP` : "BSP unknown"}`,
        actionLabel: "Open",
        url: attackUrl(member.member_id),
        order: until,
      });
    }

    const numericOwnBsp = Number(ownBsp || 0);
    const onlineTargets = numericOwnBsp > 0
      ? enemies
        .filter((member) => !activeWatchedIds.has(Number(member?.member_id || 0)))
        .filter((member) => memberActivity(member) === "online" && memberStatus(member) === "okay")
        .filter((member) => memberLocation(member) === "torn")
        .filter((member) => !member.bsp || Number(member.bsp) <= numericOwnBsp * 1.25)
        .sort((a, b) => Number(b.bsp || 0) - Number(a.bsp || 0))
        .slice(0, 3)
      : [];
    for (const member of onlineTargets) {
      result.push({
        key: `online-${member.member_id}`,
        memberId: Number(member.member_id || 0),
        severity: "info",
        title: `${member.member_name} is online in Torn`,
        detail: member.bsp ? `${formatBsp(member.bsp)} BSP` : `Level ${member.level || "?"} - BSP unknown`,
        actionLabel: "Attack",
        url: attackUrl(member.member_id),
        order: Number.MAX_SAFE_INTEGER - Number(member.bsp || 0),
      });
    }

    const severityRank = { urgent: 0, watch: 1, info: 2 };
    const byPriority = (a, b) => severityRank[a.severity] - severityRank[b.severity] || a.order - b.order;
    const chainActions = result.filter((item) => item.key === "chain-risk").sort(byPriority);
    const ordinaryActions = result.filter((item) => item.key !== "chain-risk").sort(byPriority);
    const pinnedActions = [...chainActions, ...watchedActions.sort(byPriority)];
    return [...pinnedActions, ...ordinaryActions.slice(0, Math.max(0, 9 - pinnedActions.length))];
  };

  const activeRetaliations = (payload, nowSeconds = Math.floor(Date.now() / 1000)) =>
    (Array.isArray(payload?.attacks) ? payload.attacks : [])
      .filter((attack) => Number(attack?.expiresAt || 0) > nowSeconds && Number(attack?.attackerId || 0) > 0)
      .sort((a, b) => Number(a.expiresAt || 0) - Number(b.expiresAt || 0));

  const fallbackPollDelayMs = ({
    baseMs = 2_000,
    maxMs = 10_000,
    failureCount = 0,
    unchangedCount = 0,
    urgent = false,
    activeWar = false,
  } = {}) => {
    const base = Math.max(250, Number(baseMs) || 2_000);
    const maximum = Math.max(base, Number(maxMs) || 10_000);
    if (Number(failureCount) > 0) {
      return Math.min(maximum, base * (2 ** Math.min(Number(failureCount), 3)));
    }
    if (urgent || Number(unchangedCount) < 3) return base;
    return activeWar ? Math.min(maximum, 5_000) : maximum;
  };

  return {
    activeDibsClaim,
    activeRetaliations,
    actionTargetsAttack,
    availabilityCategory,
    applyTargetGroups,
    attackOutcomeFromText,
    attackPageTargetId,
    applyRosterUpdate,
    attackUrl,
    buildActionQueue,
    buildFocusQueue,
    chainDeadline,
    chainPresentation,
    countdown,
    dibsAttackPresentation,
    dibsClaimEligibility,
    dibsEligibility,
    dibsFeatureEnabled,
    dibsTicketLabel,
    dibsLotteryView,
    dibsUsesLottery,
    duration,
    fallbackPollDelayMs,
    formatBsp,
    inferEnemyFactionId,
    isFactionPageUrl,
    isOwnRankedWarPageUrl,
    isRankedWarPageUrl,
    rankedWarPageFactionId,
    isWarbuddyPageUrl,
    locationCode,
    memberAvailability,
    medoutDibsRestriction,
    medoutPlanMatches,
    medoutPersonal,
    medoutTarget,
    medoutMessage,
    reconcileDibsSnapshot,
    normalizeDisplayMode,
    normalizeRosterFilter,
    normalizeTargetGroups,
    notificationCandidates,
    attackBonusNotice,
    outsideHitBonusNotice: attackBonusNotice,
    profilePageTargetId,
    profileMemberIdFromUrl,
    rosterFilterMatches,
    rosterOrder,
    rosterPriority,
    rosterPriorityAllowedForSort,
    scoreForFaction,
    toTimestampMs,
    trustedClockOffset,
  };
});
