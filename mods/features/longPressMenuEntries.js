// Which AxoTube entries the long-press menu shows, and in which order.
//
// Every entry AxoTube builds carries its id in the renderer (axoMenuId). Entries
// without an id are YouTube's own: they are never hidden and never moved.
//
// To add an entry: put its id into ENTRY_IDS, put its label into the options of
// longPressMenuHidden in settings/remote.json, and set axoMenuId when building it.
import { configRead } from "../config.js";

// The order without a stored one, which is also the order the menus are built in.
var ENTRY_IDS = [
  "play",
  "watchLater",
  "saveToPlaylist",
  "queue",
  "videoDetails",
  "playFromStart",
  "notInterested",
  "dontRecommendChannel",
  "audioMode",
  "sbHighlight",
  "sbUpvote",
  "sbDownvote",
];

function menuEntryId(item) {
  if (!item || typeof item !== "object") return "";
  var renderer = item.menuServiceItemRenderer || item.menuNavigationItemRenderer;
  return (renderer && renderer.axoMenuId) || "";
}

function hiddenIds() {
  var stored = configRead("longPressMenuHidden");
  return Array.isArray(stored) ? stored : [];
}

// All known ids. An entry newer than the stored order comes last.
function orderedIds() {
  var stored = configRead("longPressMenuOrder");
  var out = [];
  (Array.isArray(stored) ? stored : []).concat(ENTRY_IDS).forEach(function (id) {
    if (ENTRY_IDS.indexOf(id) !== -1 && out.indexOf(id) === -1) out.push(id);
  });
  return out;
}

// The entries the menu can show, in menu order.
export function visibleMenuEntryIds() {
  var hidden = hiddenIds();
  return orderedIds().filter(function (id) {
    return hidden.indexOf(id) === -1;
  });
}

// The full order after moving one entry up a place; the first one goes to the end.
// Hidden entries keep their place.
export function menuOrderAfterMoveUp(id) {
  var visible = visibleMenuEntryIds();
  var order = orderedIds();
  var from = visible.indexOf(id);
  if (from === -1) return order;
  var moved = visible.slice();
  moved.splice(from, 1);
  moved.splice(from === 0 ? moved.length : from - 1, 0, id);
  var next = 0;
  return order.map(function (current) {
    return visible.indexOf(current) === -1 ? current : moved[next++];
  });
}

// Applies both settings to a menu's item list, in place because the list belongs
// to YouTube's response. AxoTube entries only swap places with each other.
export function arrangeMenuEntries(items) {
  if (!Array.isArray(items)) return;
  var hidden = hiddenIds();
  if (hidden.length) {
    for (var i = items.length - 1; i >= 0; i--) {
      var id = menuEntryId(items[i]);
      if (id && hidden.indexOf(id) !== -1) items.splice(i, 1);
    }
  }

  var stored = configRead("longPressMenuOrder");
  if (!Array.isArray(stored) || !stored.length) return;
  var order = orderedIds();
  var slots = [];
  var own = [];
  items.forEach(function (item, index) {
    var rank = order.indexOf(menuEntryId(item));
    if (rank === -1) return;
    slots.push(index);
    own.push({ item: item, rank: rank, index: index });
  });
  // The index decides between equal ranks: old Chromium versions sort unstably.
  own.sort(function (a, b) {
    return a.rank - b.rank || a.index - b.index;
  });
  own.forEach(function (entry, n) {
    items[slots[n]] = entry.item;
  });
}
