// How many entries of each kind the Smart Hub preview row shows, and the delayed
// update after one of these settings changes.
// Strictly ES5 / Chromium 38-47 safe.
import { MAX_PREVIEW_TILES } from "./smartHubExtractor.js";
import { scheduleTimeout } from "../../shared/scheduler.js";

// Wait until the user is done picking numbers: an early update would lock the row for 10 minutes.
export var COUNT_CHANGE_DELAY_MS = 3000;

var COUNT_SETTINGS = {
  continueWatching: { key: "smartHubContinueCount", fallback: 4 },
  subscriptions: { key: "smartHubSubscriptionCount", fallback: MAX_PREVIEW_TILES },
  playlists: { key: "smartHubPlaylistCount", fallback: MAX_PREVIEW_TILES },
  recommended: { key: "smartHubRecommendedCount", fallback: MAX_PREVIEW_TILES },
};

function toCount(raw, fallback) {
  if (typeof raw !== "number" && (typeof raw !== "string" || !raw.trim())) return fallback;
  var n = Math.floor(Number(raw));
  if (!isFinite(n)) return fallback;
  return Math.min(MAX_PREVIEW_TILES, Math.max(0, n));
}

export function readSmartHubCounts(configRead) {
  var out = {};
  for (var kind in COUNT_SETTINGS) {
    if (!Object.prototype.hasOwnProperty.call(COUNT_SETTINGS, kind)) continue;
    out[kind] = toCount(configRead(COUNT_SETTINGS[kind].key), COUNT_SETTINGS[kind].fallback);
  }
  return out;
}

export function isSmartHubCountKey(key) {
  for (var kind in COUNT_SETTINGS) {
    if (Object.prototype.hasOwnProperty.call(COUNT_SETTINGS, kind) && COUNT_SETTINGS[kind].key === key) return true;
  }
  return false;
}

export function hidesEverySmartHubKind(counts) {
  return !counts.continueWatching && !counts.subscriptions && !counts.playlists && !counts.recommended;
}

// A video tile can carry the id of the playlist it plays in. It still is a video.
export function isVideoTile(node) {
  var type = node && node.contentType;
  return type === "TILE_CONTENT_TYPE_VIDEO" || type === "LOCKUP_CONTENT_TYPE_VIDEO";
}

function kindOf(item) {
  if (item.kind) return item.kind;
  return item.playlistId ? "playlists" : "subscriptions";
}

export function hasRoomForKind(list, kind) {
  var n = 0;
  for (var i = 0; i < list.length; i++) {
    if (kindOf(list[i]) === kind) n++;
  }
  return n < MAX_PREVIEW_TILES;
}

// Subscriptions and playlists share one section. With both at the maximum (the default) the
// section holds the first 12 of either kind. Once one is lowered, each kind has its own count.
export function limitSharedSection(items, counts) {
  var left = { subscriptions: counts.subscriptions, playlists: counts.playlists };
  var untouched = left.subscriptions >= MAX_PREVIEW_TILES && left.playlists >= MAX_PREVIEW_TILES;
  var total = untouched ? MAX_PREVIEW_TILES : left.subscriptions + left.playlists;
  var out = [];
  for (var i = 0; i < items.length && out.length < total; i++) {
    var kind = kindOf(items[i]);
    if (left[kind] <= 0) continue;
    left[kind]--;
    out.push(items[i]);
  }
  return out;
}

// Publishes once the choices settle. Inside the 10-minute window it waits for the window to end.
export function createCountChangePublisher(publish, schedule) {
  var scheduleFn = schedule || scheduleTimeout;
  var cancelTimer = null;

  function cancel() {
    if (cancelTimer) cancelTimer();
    cancelTimer = null;
  }

  function arm(delayMs) {
    cancel();
    cancelTimer = scheduleFn(function () {
      cancelTimer = null;
      var result = publish();
      if (result && result.reason === "throttled") arm(result.retryInMs);
    }, delayMs);
  }

  return {
    changed: function () { arm(COUNT_CHANGE_DELAY_MS); },
    cancel: cancel,
  };
}
