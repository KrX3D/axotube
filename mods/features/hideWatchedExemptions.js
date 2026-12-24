// Exceptions to "Watched videos" (hide or dim): playlists, channel pages and channels
// whose watched videos stay as they are. hideWatchedVideos.js asks this file, the
// long-press menu switches them, and Settings lists them.
//
// Three lists, because the two kinds are recognised differently:
//   hideWatchedExemptPlaylists     playlist id, only on the playlist's own page
//   hideWatchedExemptChannelPages  channel id (UC...), only on the channel's own page
//   hideWatchedExemptChannelNames  channel name, on every page: a tile carries no channel id
// Entries of the first two are "<id> | <title>". Only the id counts, the title is for reading.
import { configRead, configWrite } from "../config.js";
import { getCardChannelName } from "../shared/lockupHelper.js";
import { MenuServiceItemRenderer, showToast } from "../ui/ytUI.js";
import { t } from "../translations/t.js";
import { debugLog } from "../shared/debugLog.js";

var KEYS = {
  playlist: "hideWatchedExemptPlaylists",
  channelPage: "hideWatchedExemptChannelPages",
  channel: "hideWatchedExemptChannelNames",
};
var KINDS = ["playlist", "channelPage", "channel"];
var ACTION = "AXO_WATCHED_EXCEPTION";
var MENU_TEXT = "menu.watchedExceptions.";
var MAX_TITLES = 200;
var DOM_TEXTS =
  "ytlr-tile-metadata-renderer yt-formatted-string, ytlr-tile-metadata-renderer yt-core-attributed-string, " +
  "yt-lockup-metadata-view-model yt-formatted-string, yt-lockup-metadata-view-model yt-core-attributed-string";

// Titles of playlist and channel tiles seen so far: their own pages do not name them on a video.
var titles = {};
var titleCount = 0;

function readList(kind) {
  var list = configRead(KEYS[kind]);
  return Array.isArray(list) ? list : [];
}

function normaliseName(name) {
  return String(name || "").trim().toLowerCase();
}

function parseEntry(kind, value) {
  var text = String(value || "").trim();
  if (kind === "channel") return { id: text, title: text };
  var bar = text.indexOf("|");
  var id = (bar === -1 ? text : text.slice(0, bar)).trim();
  if (kind === "playlist") id = id.replace(/^VL/, "");
  return { id: id, title: (bar === -1 ? "" : text.slice(bar + 1).trim()) || id };
}

function findEntry(kind, id) {
  var list = readList(kind);
  if (!list.length || !id) return -1;
  var wanted = kind === "channel" ? normaliseName(id) : id;
  for (var i = 0; i < list.length; i++) {
    var own = parseEntry(kind, list[i]).id;
    if ((kind === "channel" ? normaliseName(own) : own) === wanted) return i;
  }
  return -1;
}

function pageFromBrowseId(browseId) {
  if (/^VL./.test(browseId)) return { kind: "playlist", id: browseId.slice(2) };
  if (browseId === "WL" || browseId === "LL") return { kind: "playlist", id: browseId };
  if (/^UC[\w-]{10,}$/.test(browseId)) return { kind: "channelPage", id: browseId };
  return null;
}

// The playlist or channel whose own page is open, or null.
export function currentExceptionPage() {
  var hash = typeof location !== "undefined" && location && location.hash ? location.hash : "";
  var match = /[?&](?:c|browseId|browse_id)=([^&]+)/.exec(hash) || /^#\/browse\/([^?&]+)/.exec(hash);
  if (!match) return null;
  var browseId = match[1];
  try {
    browseId = decodeURIComponent(browseId);
  } catch (e) {}
  var page = pageFromBrowseId(browseId);
  if (page) page.title = titles[page.id] || "";
  return page;
}

export function isWatchedExceptionPage() {
  if (!readList("playlist").length && !readList("channelPage").length) return false;
  var page = currentExceptionPage();
  return !!page && findEntry(page.kind, page.id) !== -1;
}

// node: a tileRenderer or lockupViewModel.
export function isWatchedExceptionCard(node) {
  if (!node || !readList("channel").length) return false;
  var isLockup = !!(node.metadata && node.metadata.lockupMetadataViewModel);
  var name = getCardChannelName(isLockup ? { lockupViewModel: node } : { tileRenderer: node });
  if (findEntry("channel", name) === -1) return false;
  debugLog("watched", "kept", name);
  return true;
}

// The same question for a tile on the page (dim mode). A line can hold "Channel • 3 views".
export function isWatchedExceptionTile(tileEl) {
  if (!readList("channel").length || !tileEl || typeof tileEl.querySelectorAll !== "function") return false;
  var texts = tileEl.querySelectorAll(DOM_TEXTS);
  // The first text is the title, unless the tile shows only one.
  for (var i = texts.length > 1 ? 1 : 0; i < texts.length; i++) {
    var text = String(texts[i].textContent || "").trim();
    if (findEntry("channel", text) !== -1 || findEntry("channel", text.split(/\s*[•·]\s*/)[0]) !== -1) return true;
  }
  return false;
}

function watchedModeOn() {
  var mode = configRead("watchedVideosMode");
  return mode === "hide" || mode === "dim" || configRead("enableHideWatchedVideos") === true;
}

function rememberTitle(node) {
  var command = node && node.onSelectCommand;
  if (!command && node && node.rendererContext) {
    var context = node.rendererContext.commandContext;
    command = context && context.onTap && context.onTap.innertubeCommand;
  }
  var page = command && command.browseEndpoint && pageFromBrowseId(String(command.browseEndpoint.browseId || ""));
  if (!page || titles[page.id]) return;
  var meta = node.metadata || {};
  var title =
    (meta.tileMetadataRenderer && meta.tileMetadataRenderer.title) ||
    (meta.lockupMetadataViewModel && meta.lockupMetadataViewModel.title);
  if (!title) return;
  var text = title.simpleText || title.content;
  if (!text && Array.isArray(title.runs)) {
    text = title.runs
      .map(function (run) {
        return (run && run.text) || "";
      })
      .join("");
  }
  if (!text) return;
  if (titleCount >= MAX_TITLES) {
    titles = {};
    titleCount = 0;
  }
  titles[page.id] = String(text);
  titleCount++;
}

// Called for every card the long-press menu looks at, so a page's title is known once it opens.
export function noteWatchedExceptionTitle(node) {
  if (watchedModeOn()) rememberTitle(node);
}

function exceptionMenuItem(kind, id, title) {
  var keep = findEntry(kind, id) === -1;
  return MenuServiceItemRenderer(t(MENU_TEXT + kind + (keep ? "Keep" : "Stop")), {
    clickTrackingParams: null,
    signalAction: {
      customAction: { action: ACTION, parameters: { kind: kind, id: id, title: title, keep: keep } },
    },
  });
}

// Adds the switches that make sense for this video: the open playlist or channel page, or
// else the channel. On a channel's own page tiles show no channel name but the view count.
export function appendWatchedExceptionItems(menuItems, item) {
  if (!Array.isArray(menuItems) || !watchedModeOn()) return;
  for (var i = 0; i < menuItems.length; i++) {
    var renderer = menuItems[i] && menuItems[i].menuServiceItemRenderer;
    var signal = renderer && renderer.serviceEndpoint && renderer.serviceEndpoint.signalAction;
    if (signal && signal.customAction && signal.customAction.action === ACTION) return;
  }
  var page = currentExceptionPage();
  if (page) menuItems.push(exceptionMenuItem(page.kind, page.id, page.title));
  if (page && page.kind === "channelPage") return;
  var name = getCardChannelName(item);
  if (name) menuItems.push(exceptionMenuItem("channel", name, name));
}

function storedValue(kind, id, title) {
  return kind === "channel" || !title || title === id ? id : id + " | " + title;
}

// parameters.keep says what the menu entry promised, so an outdated menu never does the opposite.
export function setWatchedException(parameters) {
  var p = parameters || {};
  if (!KEYS[p.kind] || !p.id) return false;
  var list = readList(p.kind).slice();
  var index = findEntry(p.kind, p.id);
  if (p.keep && index === -1) list.push(storedValue(p.kind, p.id, p.title));
  if (!p.keep && index !== -1) list.splice(index, 1);
  if (configWrite(KEYS[p.kind], list) === false) {
    showToast(t("app.name"), t("toasts.watchedExceptionFailed"));
    return false;
  }
  var name = p.title || t(MENU_TEXT + p.kind);
  showToast(t("app.name"), t(p.keep ? "toasts.watchedExceptionAdded" : "toasts.watchedExceptionRemoved", { name: name }));
  return true;
}

// For Settings: every exception, plus the open page when it is not one yet (stored: false).
// value is the exact array entry, so an arrayValue write switches it.
export function listWatchedExceptions() {
  var out = [];
  var page = currentExceptionPage();
  if (page && findEntry(page.kind, page.id) === -1) {
    out.push({
      kind: page.kind,
      key: KEYS[page.kind],
      value: storedValue(page.kind, page.id, page.title),
      title: page.title || page.id,
      stored: false,
    });
  }
  for (var k = 0; k < KINDS.length; k++) {
    var list = readList(KINDS[k]);
    for (var i = 0; i < list.length; i++) {
      out.push({
        kind: KINDS[k],
        key: KEYS[KINDS[k]],
        value: list[i],
        title: parseEntry(KINDS[k], list[i]).title,
        stored: true,
      });
    }
  }
  return out;
}
