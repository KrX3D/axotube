// Subscriptions as one feed: the videos of all rows are pooled, duplicates removed, sorted newest
// first and put back into full rows.
//
// The page opens with a "Most relevant" row that is not in date order and repeats videos of the
// rows below. More rows arrive while scrolling, and those can hold videos newer than the older
// ones of that first row. So videos older than the rows loaded so far are held back and sorted
// again together with the next response; the last response shows everything.
//
// Tiles carry no timestamp, only a line such as "3 days ago". It is read in English and German.
// In other languages the rows are still merged and keep YouTube's order.
//
// Runs after the node visitors, so videos hidden by other features leave no gaps.
// Stays in the main bundle: a lazy chunk would miss the first response.
// Strictly ES5 / Chromium 47+ safe.
import { configRead, nativeJSONStringify } from "../config.js";
import { debugLog } from "../shared/debugLog.js";
import { getLockupMetadataLines, getLockupVideoId, unwrapCard } from "../shared/lockupHelper.js";
import { registerResponseHook } from "../shared/responsePipeline.js";
import { isShortsItem } from "./ads/rules.js";

var SETTING = "mergeSubscriptionRows";
var SUBSCRIPTIONS_ID = "FEsubscriptions";
var VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
var PER_ROW = 3;
var HEADER_KEYS = ["title", "headerRenderer", "header"];

var AGE_EN = /(\d+)\s*(sec|min|mo|h|d|w|y)[a-z]*\.?\s+ago\b/i;
var AGE_DE = /\bvor\s+(\d+)\s+(sek|min|std|stunde|tag|woche|monat|jahr)/i;
var UNIT_SECONDS = {
  sec: 1, sek: 1, min: 60,
  h: 3600, std: 3600, stunde: 3600,
  d: 86400, tag: 86400,
  w: 604800, woche: 604800,
  mo: 2592000, monat: 2592000,
  y: 31536000, jahr: 31536000,
};

var unregister = null;
// The feed being scrolled: { seen: ids shown or held, held: entries, lastAge, template }.
var feed = null;

function textOf(text) {
  if (!text) return "";
  if (typeof text.simpleText === "string") return text.simpleText;
  if (!Array.isArray(text.runs)) return "";
  return text.runs.map(function (run) { return (run && run.text) || ""; }).join("");
}

function metadataTexts(card) {
  if (card.type === "lockupViewModel") return getLockupMetadataLines(card.node);
  var meta = card.node.metadata && card.node.metadata.tileMetadataRenderer;
  var out = [];
  ((meta && meta.lines) || []).forEach(function (line) {
    ((line && line.lineRenderer && line.lineRenderer.items) || []).forEach(function (item) {
      out.push(textOf(item && item.lineItemRenderer && item.lineItemRenderer.text));
    });
  });
  return out;
}

// Seconds since the upload as the tile shows them, or null.
export function tileAgeSeconds(item) {
  var card = unwrapCard(item);
  if (!card) return null;
  var texts = metadataTexts(card);
  for (var i = 0; i < texts.length; i++) {
    var match = AGE_EN.exec(texts[i]) || AGE_DE.exec(texts[i]);
    if (match) return Number(match[1]) * UNIT_SECONDS[match[2].toLowerCase()];
  }
  return null;
}

function videoIdOf(item) {
  var card = unwrapCard(item);
  if (!card) return "";
  var id = getLockupVideoId(card.node);
  if (VIDEO_ID_RE.test(id)) return id;
  var select = card.node.onSelectCommand;
  id = select && select.watchEndpoint && select.watchEndpoint.videoId;
  return id && VIDEO_ID_RE.test(id) ? id : "";
}

function rowItems(row) {
  var shelf = row && row.shelfRenderer;
  var list = shelf && shelf.content && shelf.content.horizontalListRenderer;
  return list && Array.isArray(list.items) ? list.items : [];
}

// Rows of Shorts or channels keep their place.
function isVideoRow(row) {
  var items = rowItems(row);
  return items.some(videoIdOf) && !items.every(isShortsItem);
}

function copyOf(source) {
  var out = {};
  Object.keys(source).forEach(function (key) { out[key] = source[key]; });
  return out;
}

function headerOf(row) {
  return nativeJSONStringify(HEADER_KEYS.map(function (key) { return row.shelfRenderer[key] || null; }));
}

// The row the new ones are copied from. A heading that not all rows share belongs to a single one
// of them and is left out.
function templateFrom(rows) {
  var shelf = copyOf(rows[0].shelfRenderer);
  var header = headerOf(rows[0]);
  if (!rows.every(function (row) { return headerOf(row) === header; })) {
    HEADER_KEYS.forEach(function (key) { delete shelf[key]; });
  }
  return shelf;
}

function buildRow(template, items) {
  var shelf = copyOf(template);
  var list = copyOf(template.content.horizontalListRenderer);
  list.items = items;
  list.visibleItemCount = list.collapsedItemCount = list.totalItemCount = items.length;
  ["selectedIndex", "focusIndex", "currentIndex"].forEach(function (key) {
    if (typeof list[key] === "number") list[key] = 0;
  });
  // It would load more videos of the row this one was copied from.
  delete list.continuations;
  shelf.content = copyOf(template.content);
  shelf.content.horizontalListRenderer = list;
  return { shelfRenderer: shelf };
}

// Puts the new rows where the old ones were. Everything else on the page stays in order.
function replaceRows(contents, isOld, rows) {
  var lastOld = -1;
  contents.forEach(function (row, i) { if (isOld(row)) lastOld = i; });
  var out = [];
  var next = 0;
  contents.forEach(function (row, i) {
    if (!isOld(row)) out.push(row);
    else if (next < rows.length) out.push(rows[next++]);
    if (i === lastOld) while (next < rows.length) out.push(rows[next++]);
  });
  while (next < rows.length) out.push(rows[next++]);
  contents.length = 0;
  out.forEach(function (row) { contents.push(row); });
}

function hasMore(list) {
  if (Array.isArray(list.continuations) && list.continuations.length) return true;
  return list.contents.some(function (row) { return !!(row && row.continuationItemRenderer); });
}

function mergeRows(list, isFirst) {
  var startedAt = Date.now();
  if (!Array.isArray(list.contents)) list.contents = [];
  var contents = list.contents;
  var more = hasMore(list);
  var rows = contents.filter(isVideoRow);
  if (!rows.length && (more || !feed.held.length)) return;

  // The first row of the page is the relevance row: neither its heading nor its ages say
  // anything about the feed.
  var skip = isFirst && rows.length > 1 ? 1 : 0;
  if (rows.length) feed.template = templateFrom(rows.slice(skip));

  var pool = feed.held.slice();
  var frontier = null; // age of the oldest video in the date-ordered rows
  var received = 0;
  rows.forEach(function (row, rowIndex) {
    // The feed starts here; the relevance row's last age is no neighbour of its first tile.
    if (skip && rowIndex === skip) feed.lastAge = 0;
    rowItems(row).forEach(function (item) {
      var id = videoIdOf(item);
      if (!id) return;
      received++;
      var age = tileAgeSeconds(item);
      if (age !== null) {
        feed.lastAge = age;
        if (rowIndex >= skip && (frontier === null || age > frontier)) frontier = age;
      }
      if (feed.seen[id]) return;
      feed.seen[id] = true;
      // A tile without a readable age (a live stream, say) stays next to the one before it.
      pool.push({ item: item, age: feed.lastAge, order: feed.order++ });
    });
  });

  // Only repeats: a response without rows could stop the page from loading more.
  if (!pool.length && more) return;

  // Array.sort is not stable before Chromium 70.
  pool.sort(function (a, b) { return a.age - b.age || a.order - b.order; });

  var show = pool.length;
  if (more) {
    var ready = 0;
    while (ready < pool.length && (frontier === null || pool[ready].age <= frontier)) ready++;
    show = Math.floor(ready / PER_ROW) * PER_ROW || Math.min(PER_ROW, pool.length);
  }
  feed.held = pool.slice(show);

  var merged = [];
  for (var i = 0; i < show; i += PER_ROW) {
    merged.push(buildRow(feed.template, pool.slice(i, Math.min(i + PER_ROW, show)).map(function (entry) { return entry.item; })));
  }
  replaceRows(contents, function (row) { return rows.indexOf(row) !== -1; }, merged);
  debugLog("shelves", "merged", rows.length, "subscription rows with", received, "videos into", merged.length, "rows,", feed.held.length, "held back,", Date.now() - startedAt, "ms");
}

function sectionListOf(surface) {
  return (surface && surface.content && surface.content.sectionListRenderer) || null;
}

// The list of a freshly opened page. Only the open tab comes with content.
function firstList(response) {
  var contents = response.contents;
  if (!contents) return null;
  if (contents.sectionListRenderer) return contents.sectionListRenderer;
  var browse = contents.tvBrowseRenderer && contents.tvBrowseRenderer.content;
  if (!browse) return null;
  if (browse.tvSurfaceContentRenderer) return sectionListOf(browse.tvSurfaceContentRenderer);
  var sections = (browse.tvSecondaryNavRenderer && browse.tvSecondaryNavRenderer.sections) || [];
  for (var i = 0; i < sections.length; i++) {
    var nav = sections[i] && sections[i].tvSecondaryNavSectionRenderer;
    var tabs = (nav && nav.tabs) || [];
    for (var j = 0; j < tabs.length; j++) {
      var content = tabs[j] && tabs[j].tabRenderer && tabs[j].tabRenderer.content;
      var list = content && sectionListOf(content.tvSurfaceContentRenderer);
      if (list) return list;
    }
  }
  return null;
}

function browseIdOf(response) {
  var tracking = response.responseContext && response.responseContext.serviceTrackingParams;
  if (!Array.isArray(tracking)) return "";
  for (var i = 0; i < tracking.length; i++) {
    var params = (tracking[i] && tracking[i].params) || [];
    for (var j = 0; j < params.length; j++) {
      if (params[j] && params[j].key === "browse_id" && params[j].value) return String(params[j].value);
    }
  }
  return "";
}

function isSubscriptionsOpen() {
  return typeof location !== "undefined" && String(location.hash || "").indexOf(SUBSCRIPTIONS_ID) !== -1;
}

function onResponse(response) {
  if (configRead(SETTING) !== true) {
    feed = null;
    return;
  }
  var more = response.continuationContents;
  var tab = more && more.tvSurfaceContentContinuation;
  var next = more && more.sectionListContinuation;
  var list = tab ? sectionListOf(tab) : next || firstList(response);
  if (!list) return;

  var browseId = browseIdOf(response);
  if (browseId ? browseId !== SUBSCRIPTIONS_ID : !isSubscriptionsOpen()) return;
  if (tab && !browseId) {
    // Most likely the tab of one channel. What it loads later is not part of the feed either.
    feed = null;
    return;
  }
  // The start of this feed was not seen, so nothing is known about its order.
  if (next && !feed) return;
  if (!next) feed = { seen: Object.create(null), held: [], lastAge: 0, order: 0, template: null };
  mergeRows(list, !next);
}

export function initMergeSubscriptionRows() {
  if (unregister) return;
  unregister = registerResponseHook(onResponse, { name: "mergeSubscriptionRows", afterVisitors: true });
}

export function destroyMergeSubscriptionRows() {
  if (unregister) unregister();
  unregister = null;
  feed = null;
}
