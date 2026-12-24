// The user's own playlists as direct entries in the long-press menu, so a video
// is saved with one press instead of through YouTube's playlist picker.
//
// The entries are added when the menu opens, not when a feed is processed: no
// cost per tile, and the menu always shows the current playlists and settings.
import { configRead } from "../config.js";
import { t } from "../translations/t.js";
import { debugLog } from "../shared/debugLog.js";
import { reportNonFatal } from "../shared/diagTelemetry.js";
import { scheduleTimeout } from "../shared/scheduler.js";
import { getLockupVideoId, getLockupTapCommand } from "../shared/lockupHelper.js";
import { MenuServiceItemRenderer, showToast } from "../ui/ytUI.js";
import { getExistingMenuItems } from "./longPressMenu.js";

export var ADD_TO_PLAYLIST_ACTION = "AXO_ADD_TO_PLAYLIST";

var MAX_MENU_PLAYLISTS = 15;
var MAX_PLAYLISTS = 100;
var MAX_WALK_DEPTH = 14;
var CACHE_MS = 10 * 60 * 1000;
var REQUEST_TIMEOUT_MS = 15000;
// YouTube's client appears some seconds after our script. Wait for it, then ask
// again a few times: an empty answer can also mean "not signed in yet".
var CLIENT_POLL_MS = 1000;
var CLIENT_POLL_TRIES = 120;
var EMPTY_RETRY_MS = [4000, 12000, 30000];

var VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
// Watch Later and Liked videos have their own buttons; mixes (RD) and channel
// uploads (UU) cannot be edited.
var EDITABLE_ID_RE = /^(PL|FL)/;

var playlists = [];
var fetchedAt = 0;
var pendingLoad = null;
var cancelWarmUp = null;
var menusTouched = false;

function innerTubeClient() {
  try {
    var registry = window._yttv;
    var keys = registry ? Object.keys(registry) : [];
    for (var i = 0; i < keys.length; i++) {
      var entry = registry[keys[i]];
      if (entry && entry.mappings && typeof entry.get === "function") {
        return entry.get("KabukiInnerTubeClient") || null;
      }
    }
  } catch (e) {}
  return null;
}

// Uses the app's own client, so the request carries the signed-in account.
function request(path, payload) {
  return new Promise(function (resolve, reject) {
    var client = innerTubeClient();
    if (!client || typeof client.fetch !== "function") {
      reject(new Error("innertube_client_unavailable"));
      return;
    }
    var cancelTimeout = scheduleTimeout(function () {
      reject(new Error("innertube_timeout"));
    }, REQUEST_TIMEOUT_MS);
    client.fetch({ path: path, payload: payload }).subscribe(
      function (response) {
        cancelTimeout();
        resolve(response);
      },
      function (err) {
        cancelTimeout();
        reject(err || new Error("innertube_request_failed"));
      },
    );
  });
}

function normalizePlaylistId(id) {
  var value = typeof id === "string" ? id : "";
  return value.indexOf("VL") === 0 ? value.slice(2) : value;
}

function textOf(node) {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object") return "";
  if (typeof node.simpleText === "string") return node.simpleText;
  if (typeof node.content === "string") return node.content;
  if (!Array.isArray(node.runs)) return "";
  return node.runs
    .map(function (run) {
      return (run && run.text) || "";
    })
    .join("");
}

function browseIdOf(command) {
  return (command && command.browseEndpoint && command.browseEndpoint.browseId) || "";
}

function playlistIdOf(node) {
  var browseId =
    browseIdOf(node) ||
    browseIdOf(node.onSelectCommand) ||
    browseIdOf(node.navigationEndpoint) ||
    browseIdOf(node.endpoint) ||
    browseIdOf(getLockupTapCommand(node));
  var id = browseId.indexOf("VL") === 0 ? browseId.slice(2) : node.playlistId;
  return typeof id === "string" && EDITABLE_ID_RE.test(id) ? id : "";
}

function playlistTitleOf(node) {
  var tileMeta = node.metadata && node.metadata.tileMetadataRenderer;
  var lockupMeta = node.metadata && node.metadata.lockupMetadataViewModel;
  var tileHeader = node.header && node.header.tileHeaderRenderer;
  return (
    textOf(node.title) ||
    textOf(tileMeta && tileMeta.title) ||
    textOf(lockupMeta && lockupMeta.title) ||
    textOf(tileHeader && tileHeader.title)
  );
}

// Walks the whole response because the library page changes its layout. Id and
// title are always read from the same tile.
export function extractPlaylists(root) {
  var found = [];
  var seen = {};
  function walk(node, depth) {
    if (!node || typeof node !== "object" || depth > MAX_WALK_DEPTH || found.length >= MAX_PLAYLISTS) return;
    if (!Array.isArray(node)) {
      var id = playlistIdOf(node);
      var title = id && !seen[id] ? playlistTitleOf(node) : "";
      if (title) {
        seen[id] = true;
        found.push({ playlistId: id, title: title });
      }
    }
    var keys = Object.keys(node);
    for (var i = 0; i < keys.length; i++) {
      // Our own menu entries keep a copy of a tile in "parameters".
      if (keys[i] !== "parameters") walk(node[keys[i]], depth + 1);
    }
  }
  walk(root, 0);
  return found;
}

// Asks YouTube for the playlists. Always resolves, with the last known list when
// the request fails.
export function loadOwnPlaylists() {
  if (pendingLoad) return pendingLoad;
  pendingLoad = request("/youtubei/v1/browse", { browseId: "FEplaylist_aggregation" })
    .then(function (response) {
      var found = extractPlaylists(response);
      debugLog("other", "own playlists loaded:", found.length);
      // An empty answer is not kept: it may have come before the sign-in.
      if (found.length) {
        playlists = found;
        fetchedAt = Date.now();
      }
    })
    .catch(function (err) {
      debugLog("other", "own playlists not loaded:", err && err.message);
    })
    .then(function () {
      pendingLoad = null;
      return getOwnPlaylists();
    });
  return pendingLoad;
}

function storedList(key) {
  var value = configRead(key);
  return Array.isArray(value) ? value : [];
}

// All playlists in the user's order. Ones the order does not know keep
// YouTube's order, at the end.
export function getOwnPlaylists() {
  var order = storedList("longPressPlaylistOrder");
  function rank(playlist) {
    var at = order.indexOf(playlist.playlistId);
    return at === -1 ? order.length : at;
  }
  // The index breaks ties: Array.prototype.sort is not stable before Chromium 70.
  return playlists
    .map(function (playlist, index) {
      return { playlist: playlist, rank: rank(playlist), index: index };
    })
    .sort(function (a, b) {
      return a.rank - b.rank || a.index - b.index;
    })
    .map(function (entry) {
      return entry.playlist;
    });
}

// The playlists the menu shows. No selection means all, and so does a selection
// of which nothing is left (deleted playlists, or another account).
export function getPickedPlaylists() {
  var all = getOwnPlaylists();
  var ids = storedList("longPressPlaylistIds");
  var picked = all.filter(function (playlist) {
    return ids.indexOf(playlist.playlistId) !== -1;
  });
  return picked.length ? picked : all;
}

function menuEndpoint(item) {
  var renderer = item && (item.menuServiceItemRenderer || item.menuNavigationItemRenderer || item.compactLinkRenderer);
  return (renderer && (renderer.serviceEndpoint || renderer.navigationEndpoint)) || {};
}

function customActionOf(item) {
  var edit = menuEndpoint(item).playlistEditEndpoint;
  return (edit && edit.customAction) || {};
}

// The video a menu belongs to and the playlist it was opened from. The tile kept
// in "Add to Queue" knows both; a menu without that entry names its video in
// contentId. Playlist and channel menus carry other ids and get no entries.
function menuTarget(cmd, items) {
  var videoId = (cmd.showMenuCommand && cmd.showMenuCommand.contentId) || "";
  var playlistId = "";
  for (var i = 0; i < items.length; i++) {
    var watch = menuEndpoint(items[i]).watchEndpoint;
    var custom = customActionOf(items[i]);
    if (custom.action === "ADD_TO_QUEUE" && custom.parameters) {
      var tile = custom.parameters.tileRenderer;
      var lockup = custom.parameters.lockupViewModel;
      var command = lockup ? getLockupTapCommand(lockup) : tile && tile.onSelectCommand;
      videoId = (lockup ? getLockupVideoId(lockup) : tile && tile.contentId) || videoId;
      watch = command && command.watchEndpoint;
    }
    playlistId = playlistId || (watch && watch.playlistId) || "";
  }
  if (!VIDEO_ID_RE.test(videoId)) return null;
  return { videoId: videoId, playlistId: normalizePlaylistId(playlistId) || openPlaylistId() };
}

// The playlist whose page is open, or "".
function openPlaylistId() {
  try {
    var match = /[?&](?:c|browseId|browse_id)=VL([^&]+)/.exec(window.location.hash || "");
    return match ? decodeURIComponent(match[1]) : "";
  } catch (e) {
    return "";
  }
}

function playlistMenuItem(playlist, videoId) {
  return MenuServiceItemRenderer(t("menu.addToNamedPlaylist", { name: playlist.title }), {
    clickTrackingParams: null,
    playlistEditEndpoint: {
      customAction: {
        action: ADD_TO_PLAYLIST_ACTION,
        parameters: { playlistId: playlist.playlistId, videoId: videoId, name: playlist.title },
      },
    },
  });
}

// YouTube reuses the menu object, so entries of an earlier opening go first.
function removeOwnEntries(items) {
  for (var i = items.length - 1; i >= 0; i--) {
    if (customActionOf(items[i]).action === ADD_TO_PLAYLIST_ACTION) items.splice(i, 1);
  }
}

// Called for every command YouTube runs; acts only on one that opens a video's
// long-press menu.
export function applyOwnPlaylistEntries(cmd) {
  var enabled = configRead("longPressShowPlaylists") === true && !!configRead("enableLongPress");
  if (!enabled && !menusTouched) return;
  try {
    var items = getExistingMenuItems(cmd);
    if (!items) return;
    removeOwnEntries(items);
    if (!enabled) return;
    var target = menuTarget(cmd, items);
    if (!target) return;

    if (Date.now() - fetchedAt > CACHE_MS) loadOwnPlaylists();
    var entries = getPickedPlaylists()
      .filter(function (playlist) {
        return playlist.playlistId !== target.playlistId;
      })
      .slice(0, MAX_MENU_PLAYLISTS)
      .map(function (playlist) {
        return playlistMenuItem(playlist, target.videoId);
      });
    if (!entries.length) return;

    // Right below YouTube's "Save to playlist" when the menu has it.
    var at = items.length;
    for (var i = 0; i < items.length; i++) {
      if (menuEndpoint(items[i]).addToPlaylistEndpoint) {
        at = i + 1;
        break;
      }
    }
    items.splice.apply(items, [at, 0].concat(entries));
    menusTouched = true;
  } catch (err) {
    reportNonFatal("ownPlaylists:menu", err);
  }
}

// Sent by us and not as YouTube's own playlistEditEndpoint, whose message says
// "Watch Later" whichever playlist was used.
export function addToOwnPlaylist(parameters) {
  var p = parameters || {};
  return request("/youtubei/v1/browse/edit_playlist", {
    playlistId: p.playlistId,
    actions: [{ addedVideoId: p.videoId, action: "ACTION_ADD_VIDEO" }],
  }).then(
    function (response) {
      // YouTube can refuse an edit in a normal answer.
      var ok = !(response && response.status === "STATUS_FAILED");
      showToast(t("app.name"), t(ok ? "toasts.playlistSaved" : "toasts.playlistSaveFailed", { name: p.name }));
      return ok;
    },
    function (err) {
      console.warn("[AxoTube:ownPlaylists] Could not save to the playlist:", err);
      showToast(t("app.name"), t("toasts.playlistSaveFailed", { name: p.name }));
      return false;
    },
  );
}

// Loads the list early, so the first long press already has the entries.
export function initOwnPlaylists() {
  if (cancelWarmUp) return;
  var stopped = false;
  var cancelTimer = null;
  var polls = 0;
  var retries = 0;

  function later(fn, ms) {
    cancelTimer = scheduleTimeout(fn, ms);
  }
  function load() {
    loadOwnPlaylists().then(function (list) {
      if (stopped || list.length || retries >= EMPTY_RETRY_MS.length) return;
      later(load, EMPTY_RETRY_MS[retries++]);
    });
  }
  function waitForClient() {
    if (innerTubeClient()) load();
    else if (++polls < CLIENT_POLL_TRIES) later(waitForClient, CLIENT_POLL_MS);
  }

  cancelWarmUp = function () {
    stopped = true;
    if (cancelTimer) cancelTimer();
  };
  waitForClient();
}

export function destroyOwnPlaylists() {
  if (cancelWarmUp) cancelWarmUp();
  cancelWarmUp = null;
  playlists = [];
  fetchedAt = 0;
}
