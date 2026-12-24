// Settings rows for the playlists in the long-press menu: which ones, and in
// which order. Strictly ES5 / Chromium 38-47 safe.
import { t } from "../../translations/t.js";
import { getOwnPlaylists, getPickedPlaylists, loadOwnPlaylists } from "../../chunks/browseFeedsLazy.js";
import { submenu, heading } from "./metadata.js";

function idsOf(list) {
  return list.map(function (playlist) {
    return playlist.playlistId;
  });
}

function pickRows() {
  return getOwnPlaylists().map(function (playlist) {
    return { name: playlist.title, icon: "PLAYLISTS", value: playlist.playlistId };
  });
}

// Pressing a playlist moves it one place up. The stored order also covers the
// playlists that are not picked, so they keep their place.
function orderRows() {
  var order = idsOf(getOwnPlaylists());
  var picked = getPickedPlaylists();
  return picked.map(function (playlist, index) {
    var next = order.slice();
    if (index > 0) {
      var above = picked[index - 1].playlistId;
      next[order.indexOf(above)] = playlist.playlistId;
      next[order.indexOf(playlist.playlistId)] = above;
    }
    return {
      name: playlist.title,
      icon: "PLAYLISTS",
      action: "SETTINGS_SET",
      actionParams: {
        key: "longPressPlaylistOrder",
        valName: "rawValue",
        value: next,
        index: Math.max(0, index - 1),
      },
    };
  });
}

function playlistPanel(textKey, buildRows) {
  var title = t(textKey + ".title");
  var rows = buildRows();
  var node = submenu(
    title,
    "PLAYLISTS",
    rows.length ? rows : [{ text: t("settings.longPressPlaylists.loading") }],
    heading(title, t(textKey + ".subtitle")),
    function (redraw) {
      var before = JSON.stringify(getOwnPlaylists());
      loadOwnPlaylists().then(function (list) {
        // Redrawing moves the focus, so only do it when something changed.
        if (list.length && JSON.stringify(list) === before) return;
        node.options = list.length ? buildRows() : [{ text: t("settings.longPressPlaylists.empty") }];
        redraw();
      });
    }
  );
  return node;
}

export function longPressPlaylistNodes() {
  var pick = playlistPanel("settings.longPressPlaylists.pick", pickRows);
  pick.arrayToEdit = "longPressPlaylistIds";
  return [pick, playlistPanel("settings.longPressPlaylists.order", orderRows)];
}
