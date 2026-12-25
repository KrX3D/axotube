// Removes videos whose title contains one of the user's keywords, from every row and grid.
// The list (hiddenTitleKeywords) is edited on the phone page: a TV has no text entry for it.
// hideAiDisclosedVideos (adblock.js) is separate: it reads YouTube's own AI label.
// Stays in the main bundle: a lazy chunk would miss the first Home response.
import { configRead } from "../config.js";
import { registerNodeVisitor, REMOVE_NODE } from "../shared/responsePipeline.js";
import { getLockupTitle, readTextRuns } from "../shared/lockupHelper.js";
import { debugLog } from "../shared/debugLog.js";

var VIDEO_KEYS = [
  "tileRenderer",
  "lockupViewModel",
  "videoRenderer",
  "gridVideoRenderer",
  "compactVideoRenderer",
];
var SHELF_KEYS = ["shelfRenderer", "clusterShelfRenderer", "clusterShelfViewModel"];
// A word this short is inside too many others ("ai" in "said", "Thai voice").
var SHORT_WORD_MAX = 4;
// Latin with accents, Greek and Cyrillic. Scripts written without spaces are left out on purpose.
var WORD_CHAR = /[a-z0-9\u00c0-\u052f]/;

var unregister = null;
// Prepared keywords for the current response, set by shouldRun.
var activeKeywords = [];

function normalize(text) {
  return String(text || "").toLowerCase().replace(/\s+/g, " ").trim();
}

function isWordChar(ch) {
  return !!ch && WORD_CHAR.test(ch);
}

function isShortWord(word) {
  return word.length > 0 && word.length <= SHORT_WORD_MAX;
}

// A keyword matches anywhere in the title, but where it starts or ends with a
// short word, that side has to be the edge of a word in the title too.
export function prepareKeywords(list) {
  var out = [];
  if (!Array.isArray(list)) return out;
  for (var i = 0; i < list.length; i++) {
    var text = normalize(list[i]);
    if (!text) continue;
    var first = 0;
    while (isWordChar(text.charAt(first))) first++;
    var last = text.length;
    while (last > 0 && isWordChar(text.charAt(last - 1))) last--;
    out.push({
      text: text,
      wholeStart: isShortWord(text.slice(0, first)),
      // "ai voice" also finds "ai voices", so only a lone short word is closed at the end.
      wholeEnd: first === text.length && isShortWord(text),
    });
  }
  return out;
}

// The first prepared keyword found in the title, or "".
export function matchingKeyword(title, keywords) {
  var text = normalize(title);
  if (!text) return "";
  for (var i = 0; i < keywords.length; i++) {
    var keyword = keywords[i];
    var at = text.indexOf(keyword.text);
    while (at !== -1) {
      var startOk = !keyword.wholeStart || !isWordChar(text.charAt(at - 1));
      var endOk = !keyword.wholeEnd || !isWordChar(text.charAt(at + keyword.text.length));
      if (startOk && endOk) return keyword.text;
      at = text.indexOf(keyword.text, at + 1);
    }
  }
  return "";
}

function titleOf(video) {
  var tile = video.metadata && video.metadata.tileMetadataRenderer;
  return readTextRuns(tile && tile.title) || getLockupTitle(video) || readTextRuns(video.title);
}

// Channels and playlists use the same cards as videos and say so in contentType.
function isVideoCard(card) {
  var type = card.contentType;
  return typeof type !== "string" || !type || type.indexOf("VIDEO") !== -1 || type.indexOf("SHORT") !== -1;
}

function hidingKeyword(card) {
  return isVideoCard(card) ? matchingKeyword(titleOf(card), activeKeywords) : "";
}

function cardIn(item) {
  if (!item || typeof item !== "object") return null;
  for (var i = 0; i < VIDEO_KEYS.length; i++) {
    if (item[VIDEO_KEYS[i]]) return item[VIDEO_KEYS[i]];
  }
  return null;
}

function shelfItems(shelf) {
  var content = shelf.content;
  if (content && typeof content === "object") {
    var keys = Object.keys(content);
    for (var i = 0; i < keys.length; i++) {
      if (content[keys[i]] && Array.isArray(content[keys[i]].items)) return content[keys[i]].items;
    }
  }
  if (Array.isArray(shelf.items)) return shelf.items;
  return Array.isArray(shelf.contents) ? shelf.contents : [];
}

// A row where every video goes would leave its title behind. Stops at the first
// card that stays, so normal rows cost one extra check.
function losesAllVideos(shelf) {
  var items = shelfItems(shelf);
  for (var i = 0; i < items.length; i++) {
    var card = cardIn(items[i]);
    if (!card || !hidingKeyword(card)) return false;
  }
  return items.length > 0;
}

function titleKeywordVisitor(node, ctx) {
  if (SHELF_KEYS.indexOf(ctx.key) !== -1) {
    if (!losesAllVideos(node)) return;
    debugLog("filters", "removed a row, every title has a hidden keyword");
    return REMOVE_NODE;
  }
  var keyword = hidingKeyword(node);
  if (!keyword) return;
  debugLog("filters", "removed a video, title keyword:", keyword, node.contentId || node.videoId || "");
  return REMOVE_NODE;
}

export function initTitleKeywordHider() {
  if (unregister) return;
  unregister = registerNodeVisitor(VIDEO_KEYS.concat(SHELF_KEYS), titleKeywordVisitor, {
    name: "titleKeywordHider",
    // Before DeArrow (30) puts its own titles in.
    priority: 14,
    shouldRun: function () {
      if (!configRead("enableKeywordHider")) return false;
      activeKeywords = prepareKeywords(configRead("hiddenTitleKeywords"));
      return activeKeywords.length > 0;
    },
  });
}

export function destroyTitleKeywordHider() {
  if (unregister) unregister();
  unregister = null;
}
