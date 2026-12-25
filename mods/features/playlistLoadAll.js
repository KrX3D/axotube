// Loads the later parts of a playlist in the background while watched videos are hidden.
//
// YouTube loads a playlist in parts of about 15 videos, and the next one only near the
// end of the list. With watched videos hidden, a part can lose most of its videos, or
// all of them, and YouTube stops asking for more when a part brings nothing. So:
//   1. A part that lost every video keeps one, and YouTube carries on.
//   2. Once YouTube stops loading by itself, the remaining parts are fetched here. Only
//      their unwatched videos are kept in memory.
//   3. The result goes into the page's first answer after one soft reload of the page.
//      If a key was pressed meanwhile there is no reload, as it would move the focus to
//      the top: the videos come with the next part YouTube asks for.
import { registerResponseHook } from "../shared/responsePipeline.js";
import { subscribeKey, subscribeRoute } from "../shared/eventBus.js";
import { scheduleTimeout } from "../shared/scheduler.js";
import { dispatchNativeCommand } from "../shared/nativeCommand.js";
import { debugLog } from "../shared/debugLog.js";
import { unwrapCard } from "../shared/lockupHelper.js";
import { extractTileVideoId, isHidingWatchedVideos } from "./hideWatchedVideos.js";
import {
  usePlaylistRequests,
  releasePlaylistRequests,
  isOwnAnswer,
  firstPart,
  laterPart,
  nextToken,
  walkPlaylist,
} from "./playlist/requests.js";

// YouTube loads a few parts by itself right after opening the page.
var SETTLE_MS = 700;
// Enough for hours of browsing; each video costs several KB.
var MAX_KEPT_VIDEOS = 400;

var cleanups = null;
// The playlist on screen: see startVisit().
var visit = null;
// One video of the part being parsed, taken before the filters ran.
var spare = null;

function pageKey() {
  return String((typeof location !== "undefined" && location && location.hash) || "");
}

function videoIdOf(item) {
  var card = unwrapCard(item);
  return card ? extractTileVideoId(card.node) : "";
}

function endVisit() {
  if (visit && visit.cancel) visit.cancel();
  visit = null;
}

function startVisit() {
  endVisit();
  visit = {
    key: pageKey(),
    phase: "waiting", // -> "loading" -> "ready", or "off" when nothing could be loaded
    items: [], // videos after the first part, in order
    known: {}, // ids in items
    shown: {}, // ids YouTube has already received
    token: "", // the first part that is not in items
    tokens: {}, // tokens of the parts fetched here
    delivered: false,
    reloaded: false,
    touched: false,
    cancel: null,
  };
}

function addItems(contents) {
  for (var i = 0; i < contents.length; i++) {
    var id = videoIdOf(contents[i]);
    if (!id || visit.known[id]) continue;
    visit.known[id] = true;
    visit.items.push(contents[i]);
  }
}

function markShown(contents) {
  for (var i = 0; i < contents.length; i++) {
    var id = videoIdOf(contents[i]);
    if (id) visit.shown[id] = true;
  }
}

function unseenItems() {
  return visit.items.filter(function (item) {
    return !visit.shown[videoIdOf(item)];
  });
}

// Adds everything collected to a part, which then points to the first part not loaded.
function deliverInto(part) {
  var unseen = unseenItems();
  for (var i = 0; i < unseen.length; i++) part.contents.push(unseen[i]);
  markShown(unseen);
  visit.delivered = true;
  if (visit.token) {
    part.continuations = [{ nextContinuationData: { continuation: visit.token } }];
  } else {
    delete part.continuations;
  }
  debugLog("watched", "playlist: added", unseen.length, "videos", visit.token ? "(more to load)" : "(complete)");
}

function reloadOnce() {
  if (visit.reloaded || visit.touched || visit.delivered || pageKey() !== visit.key) return;
  if (!unseenItems().length) return;
  visit.reloaded = true;
  debugLog("watched", "playlist: showing the loaded videos with a page reload");
  dispatchNativeCommand({ signalAction: { signal: "SOFT_RELOAD_PAGE" } });
}

function startLoading() {
  visit.cancel = null;
  if (pageKey() !== visit.key) return;
  visit.phase = "loading";
  var parts = 0;
  visit.cancel = walkPlaylist(
    visit.token,
    function (part, next) {
      parts++;
      addItems(part.contents || []);
      visit.token = next;
      if (next) visit.tokens[next] = true;
      return visit.items.length < MAX_KEPT_VIDEOS;
    },
    function (reason) {
      visit.cancel = null;
      visit.phase = parts ? "ready" : "off";
      debugLog("watched", "playlist: loaded", parts, "more parts,", visit.items.length, "videos kept,", reason);
      if (parts) reloadOnce();
    }
  );
}

function loadWhenSettled(token) {
  if (visit.cancel) visit.cancel();
  visit.cancel = null;
  visit.token = token;
  if (token) visit.cancel = scheduleTimeout(startLoading, SETTLE_MS);
  else visit.phase = "off"; // YouTube already has the whole playlist
}

function handleFirstPart(part) {
  if (!visit || visit.key !== pageKey()) startVisit();
  visit.shown = {};
  markShown(part.contents);
  if (visit.phase === "ready") {
    deliverInto(part);
  } else if (visit.phase === "waiting") {
    // YouTube can send the first part again and then starts over from there.
    visit.items = [];
    visit.known = {};
    loadWhenSettled(nextToken(part));
  }
}

function handleLaterPart(part) {
  if (!visit || visit.key !== pageKey()) return;
  markShown(part.contents);
  if (visit.phase === "waiting") {
    addItems(part.contents);
    loadWhenSettled(nextToken(part));
  } else if (visit.phase === "ready" && !visit.delivered) {
    // An incomplete result must not send YouTube back to a part it already has.
    if (!visit.token || visit.tokens[nextToken(part)]) deliverInto(part);
  }
}

function partOf(root) {
  if (isOwnAnswer()) return null;
  var part = firstPart(root) || laterPart(root);
  return part && Array.isArray(part.contents) && isHidingWatchedVideos() ? part : null;
}

function beforeFilters(root) {
  spare = null;
  var part = partOf(root);
  if (!part) return;
  for (var i = part.contents.length - 1; i >= 0 && !spare; i--) {
    var card = videoIdOf(part.contents[i]) && unwrapCard(part.contents[i]);
    if (!card) continue;
    // The filters empty the entry itself, so keep the video in a new one.
    spare = {};
    spare[card.type] = card.node;
  }
}

function afterFilters(root) {
  var kept = spare;
  spare = null;
  var part = partOf(root);
  if (!part) return;
  if (firstPart(root)) handleFirstPart(part);
  else handleLaterPart(part);
  if (!part.contents.length && kept) {
    part.contents.push(kept);
    debugLog("watched", "playlist: kept", videoIdOf(kept), "so YouTube loads the next part");
  }
}

function onRoute() {
  if (visit && visit.key !== pageKey()) endVisit();
}

function onKey() {
  if (visit) visit.touched = true;
}

export function initPlaylistLoadAll() {
  if (cleanups) return;
  usePlaylistRequests();
  cleanups = [
    registerResponseHook(beforeFilters, { name: "playlistLoadAll:before", priority: -100 }),
    registerResponseHook(afterFilters, { name: "playlistLoadAll", afterVisitors: true }),
    subscribeRoute(onRoute),
    subscribeKey(onKey, { id: "playlistLoadAll", priority: 1 }),
    releasePlaylistRequests,
  ];
}

export function destroyPlaylistLoadAll() {
  if (!cleanups) return;
  endVisit();
  spare = null;
  for (var i = 0; i < cleanups.length; i++) cleanups[i]();
  cleanups = null;
}
