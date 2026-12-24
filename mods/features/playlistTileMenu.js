// Long-press menu on playlist tiles.
//
// A response visitor finds the tiles, so shelves, grids and tabs are all covered.
// YouTube accepts a menu command from a playlist tile but never draws it (seen on
// two Tizen TVs with TizenTube-fork). resolveCommand.js therefore hands the command
// back to showPlaylistTileMenu(), which draws the entries in YouTube's own panel.
//
// To add an entry: extend playlistMenuItems(), plus ENTRY_ICONS if it needs an icon.
import { t } from "../translations/t.js";
import { registerNodeVisitor } from "../shared/responsePipeline.js";
import { debugLog } from "../shared/debugLog.js";
import { showModal, buttonItem, overlayPanelItemListRenderer } from "../ui/ytUI.js";

var MODAL_ID = "axotube-playlist-menu";
// YouTube shows nothing for an icon name it does not know.
var ENTRY_ICONS = {
  playPlaylist: "PLAY_ARROW",
  openPlaylist: "PLAYLISTS",
};

var unregisterVisitor = null;

// The playlist a tile opens, without the VL prefix of its browse id. "" for
// videos, channels, topics and everything else.
function playlistIdOfTile(tile) {
  var select = tile.onSelectCommand;
  if (!select || typeof select !== "object") return "";
  var nested = select.commandExecutorCommand && select.commandExecutorCommand.commands;
  var commands = [select].concat(Array.isArray(nested) ? nested : []);
  var browseId = "";
  for (var i = 0; i < commands.length; i++) {
    var command = commands[i];
    if (!command) continue;
    // A video id can start with VL too, so a tile that plays something is never a playlist.
    if (command.watchEndpoint || command.reelWatchEndpoint) return "";
    if (!browseId && command.browseEndpoint) browseId = command.browseEndpoint.browseId || "";
  }
  // Watch Later and Liked videos can carry their id only here, as plain WL and LL.
  var id = String(browseId || tile.contentId || "");
  if (id === "WL" || id === "LL") return id;
  return /^VL./.test(id) ? id.slice(2) : "";
}

function tileThumbnails(tile) {
  var header = tile.header && tile.header.tileHeaderRenderer;
  var thumbnails = header && header.thumbnail && header.thumbnail.thumbnails;
  return Array.isArray(thumbnails) ? thumbnails : [];
}

// The cover is usually a picture of one of the playlist's videos, with its id in the URL.
function videoIdOfCover(thumbnails) {
  for (var i = 0; i < thumbnails.length; i++) {
    var match = /\/vi(?:_webp)?\/([\w-]{11})\//.exec((thumbnails[i] && thumbnails[i].url) || "");
    if (match) return match[1];
  }
  return "";
}

function textOf(node) {
  if (!node) return "";
  if (Array.isArray(node.runs)) {
    return node.runs.map(function (run) { return (run && run.text) || ""; }).join("");
  }
  return node.simpleText || "";
}

function menuItem(id, label, command) {
  return {
    menuNavigationItemRenderer: {
      axoMenuId: id,
      text: { runs: [{ text: label }] },
      navigationEndpoint: command,
      trackingParams: null,
    },
  };
}

function playlistMenuItems(tile, playlistId, videoId) {
  var items = [];
  // YouTube needs a video to start from. Without one there is no Play entry.
  if (videoId) {
    items.push(menuItem("playPlaylist", t("menu.playPlaylist"), {
      clickTrackingParams: null,
      watchEndpoint: { videoId: videoId, playlistId: playlistId },
    }));
  }
  items.push(menuItem("openPlaylist", t("menu.openPlaylist"), tile.onSelectCommand));
  return items;
}

export function addPlaylistTileMenu(tile) {
  // YouTube's own menu stays as it is.
  if (!tile || typeof tile !== "object" || tile.onLongPressCommand) return;
  var playlistId = playlistIdOfTile(tile);
  if (!playlistId) return;
  var thumbnails = tileThumbnails(tile);
  var videoId = videoIdOfCover(thumbnails);
  var metadata = tile.metadata && tile.metadata.tileMetadataRenderer;
  tile.onLongPressCommand = {
    clickTrackingParams: null,
    showMenuCommand: {
      axoPlaylistMenu: true,
      contentId: videoId || playlistId,
      thumbnail: { thumbnails: thumbnails },
      title: { simpleText: textOf(metadata && metadata.title) || t("menu.playlist") },
      subtitle: { simpleText: t("menu.playlist") },
      menu: {
        menuRenderer: {
          items: playlistMenuItems(tile, playlistId, videoId),
          trackingParams: null,
          accessibility: { accessibilityData: { label: t("menu.playlist") } },
        },
      },
    },
  };
}

// Draws the menu of a showMenuCommand built above. False for every other menu.
export function showPlaylistTileMenu(menuCommand) {
  if (!menuCommand || !menuCommand.axoPlaylistMenu) return false;
  var rows = menuCommand.menu.menuRenderer.items.map(function (item) {
    var entry = item.menuNavigationItemRenderer;
    // The panel closes first: it would stay on top of the page the entry opens.
    return buttonItem({ title: textOf(entry.text) }, { icon: ENTRY_ICONS[entry.axoMenuId] }, [
      { signalAction: { signal: "POPUP_BACK" } },
      entry.navigationEndpoint,
    ]);
  });
  debugLog("other", "playlist menu opened with", rows.length, "entries");
  showModal(
    { title: menuCommand.title.simpleText, subtitle: menuCommand.subtitle.simpleText },
    overlayPanelItemListRenderer(rows),
    MODAL_ID,
  );
  return true;
}

export function initPlaylistTileMenu() {
  if (unregisterVisitor) return;
  unregisterVisitor = registerNodeVisitor("tileRenderer", addPlaylistTileMenu, {
    name: "playlistTileMenu",
    shouldRun: function (root, meta) {
      return !meta || typeof meta.text !== "string" || meta.text.indexOf('"tileRenderer"') !== -1;
    },
  });
}

export function destroyPlaylistTileMenu() {
  if (!unregisterVisitor) return;
  unregisterVisitor();
  unregisterVisitor = null;
}
