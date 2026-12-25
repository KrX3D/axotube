// Hide videos that already appeared higher up on the same page.
//
// The first tile of a video stays, later ones are removed, and a row this
// empties is dropped. adblock.js calls hideDuplicateVideos() once per response,
// after the ad, Shorts and watched-video filters, so a tile they remove never
// counts as the first one.
//
// Left alone:
//   - the watch page: its queue and related rail need their entries
//   - playlists: the same video may be in a playlist twice
//   - AxoTube's Continue Watching and Rewatch tiles: they are copies, so they
//     are neither removed nor counted. The original tile stays on the page.
import { debugLog } from "../shared/debugLog.js";
import { unwrapCard, getLockupTapCommand } from "../shared/lockupHelper.js";

var VIDEO_ID_RE = /^[\w-]{11}$/;
var NOT_A_VIDEO_RE = /PLAYLIST|CHANNEL|PODCAST|ALBUM|MIX/i;
var PLAYLIST_PAGE_RE = /^(vl|femy_youtube$)/;

// Ids seen so far on one page. Continuations add to it. A first page response
// always starts a new one, so coming back to a page never finds it all "seen".
var pageSeen = { key: null, ids: Object.create(null) };

function startPage(key) {
  pageSeen = { key: key, ids: Object.create(null) };
}

function normalizePageKey(browseId) {
  var id = String(browseId || "").toLowerCase();
  return !id || id === "fewhat_to_watch" || id === "fetopics" ? "home" : id;
}

function pageKeyFromHash() {
  var hash = typeof location !== "undefined" && location && location.hash ? location.hash.substring(1) : "";
  if (hash.indexOf("/watch") === 0) return "watch";
  if (hash.indexOf("/search") === 0) return "search";
  var match = /[?&]c=([^&]+)/.exec(hash) || /^\/channel\/([^/?&]+)/.exec(hash);
  if (match) return normalizePageKey(match[1]);
  var path = hash.split("?")[0];
  return path && path !== "/" ? path.toLowerCase() : "home";
}

// The response names its own page. The address can still be the previous page's
// while the first response of a new one is parsed.
function pageKeyFromResponse(r) {
  var services = r.responseContext && r.responseContext.serviceTrackingParams;
  if (Array.isArray(services)) {
    for (var i = 0; i < services.length; i++) {
      var params = services[i] && services[i].params;
      if (!Array.isArray(params)) continue;
      for (var j = 0; j < params.length; j++) {
        if (params[j] && params[j].key === "browse_id" && params[j].value) {
          return normalizePageKey(params[j].value);
        }
      }
    }
  }
  return pageKeyFromHash();
}

function isSkippedPage(key) {
  return key === "watch" || PLAYLIST_PAGE_RE.test(key);
}

// "" for anything that is not a single video. A mix or playlist tile also has a
// watchEndpoint with a video id, so its own contentId decides when present.
function duplicateIdOf(item) {
  var card = unwrapCard(item);
  if (!card) return "";
  var node = card.node;
  if (node.__axoRewatchTile || node.__axoContinueWatchingTile) return "";
  if (typeof node.contentType === "string" && NOT_A_VIDEO_RE.test(node.contentType)) return "";
  var id = node.contentId;
  if (!id) {
    var command = node.onSelectCommand || getLockupTapCommand(node) || {};
    var endpoint = command.watchEndpoint || command.reelWatchEndpoint;
    id = endpoint && !endpoint.playlistId ? endpoint.videoId : "";
  }
  return typeof id === "string" && VIDEO_ID_RE.test(id) ? id : "";
}

function withoutSeen(items) {
  return items.filter(function (item) {
    var id = duplicateIdOf(item);
    if (!id) return true;
    if (pageSeen.ids[id]) return false;
    pageSeen.ids[id] = true;
    return true;
  });
}

// YouTube stops loading more when a list comes back empty, so one tile stays.
function dedupeList(holder) {
  if (!holder || !Array.isArray(holder.items) || !holder.items.length) return 0;
  var before = holder.items;
  var kept = withoutSeen(before);
  if (!kept.length) kept.push(before[0]);
  holder.items = kept;
  return before.length - kept.length;
}

function shelfItems(shelf) {
  var sr =
    shelf &&
    (shelf.shelfRenderer || shelf.clusterShelfRenderer || shelf.clusterShelfViewModel || shelf.reelShelfRenderer);
  if (!sr) return null;
  var content = sr.content || {};
  var list =
    content.horizontalListRenderer ||
    content.gridRenderer ||
    content.verticalListRenderer ||
    content.expandedShelfContentsRenderer ||
    content.shelfListViewModel;
  if (list && Array.isArray(list.items)) return { holder: list, prop: "items" };
  if (Array.isArray(sr.items)) return { holder: sr, prop: "items" };
  if (Array.isArray(sr.contents)) return { holder: sr, prop: "contents" };
  return null;
}

function dedupeShelves(shelves) {
  if (!Array.isArray(shelves)) return 0;
  var removed = 0;
  var emptied = [];
  // Top to bottom, because the first tile is the one that stays.
  for (var i = 0; i < shelves.length; i++) {
    var ref = shelfItems(shelves[i]);
    if (!ref) continue;
    var before = ref.holder[ref.prop];
    var kept = withoutSeen(before);
    if (kept.length === before.length) continue;
    if (!kept.length) emptied.push({ index: i, ref: ref, first: before[0] });
    ref.holder[ref.prop] = kept;
    removed += before.length - kept.length;
  }
  if (emptied.length && emptied.length === shelves.length) {
    var spared = emptied.shift();
    spared.ref.holder[spared.ref.prop] = [spared.first];
    removed--;
  }
  for (var e = emptied.length - 1; e >= 0; e--) shelves.splice(emptied[e].index, 1);
  return removed;
}

function dedupeSurface(content) {
  if (!content) return 0;
  return (
    dedupeShelves(content.sectionListRenderer && content.sectionListRenderer.contents) +
    dedupeList(content.gridRenderer)
  );
}

// Each tab is a page of its own. The selected one goes last, so continuations
// carry on from its ids.
function dedupeTabs(sections, key) {
  var removed = 0;
  var selected = null;
  function run(tab) {
    var surface = tab.content && tab.content.tvSurfaceContentRenderer;
    if (!surface || !surface.content) return;
    startPage(key);
    removed += dedupeSurface(surface.content);
  }
  for (var i = 0; i < sections.length; i++) {
    var section = sections[i] && sections[i].tvSecondaryNavSectionRenderer;
    var tabs = (section && section.tabs) || [];
    for (var j = 0; j < tabs.length; j++) {
      var tab = tabs[j] && tabs[j].tabRenderer;
      if (!tab) continue;
      if (tab.selected && !selected) selected = tab;
      else run(tab);
    }
  }
  if (selected) run(selected);
  return removed;
}

function dedupeFirstPage(r) {
  var browse = r.contents.tvBrowseRenderer;
  var searchList = r.contents.sectionListRenderer;
  if (!browse && !searchList) return 0;
  var key = browse ? pageKeyFromResponse(r) : pageKeyFromHash();
  startPage(key);
  if (isSkippedPage(key)) return 0;
  if (searchList) return dedupeShelves(searchList.contents);
  var content = browse.content || {};
  if (content.tvSecondaryNavRenderer) return dedupeTabs(content.tvSecondaryNavRenderer.sections || [], key);
  return dedupeSurface(content.tvSurfaceContentRenderer && content.tvSurfaceContentRenderer.content);
}

function dedupeContinuation(continuation) {
  var key = pageKeyFromHash();
  if (isSkippedPage(key)) return 0;
  // A tab opened later arrives as a continuation, but it is a new page.
  var surface = continuation.tvSurfaceContentContinuation;
  if (surface || key !== pageSeen.key) startPage(key);
  if (surface) return dedupeSurface(surface.content);
  return (
    dedupeShelves(continuation.sectionListContinuation && continuation.sectionListContinuation.contents) +
    dedupeList(continuation.horizontalListContinuation) +
    dedupeList(continuation.gridContinuation)
  );
}

export function hideDuplicateVideos(r) {
  if (!r) return;
  var removed = 0;
  if (r.contents) removed = dedupeFirstPage(r);
  else if (r.continuationContents) removed = dedupeContinuation(r.continuationContents);
  if (removed) debugLog("filters", "removed", removed, "duplicate videos on", pageSeen.key);
}
