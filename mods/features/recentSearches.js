// Recent searches: remembers what was searched on this TV and runs it again from a
// list (Settings > Home & Browsing > Recent searches), without typing. Off by default; nothing is hooked until
// the setting is first turned on.
//
// Queries come from the search requests YouTube sends, so typed, voice and suggestion
// searches are all caught. Loading more results sends no query and is ignored.
//
// Privacy: the list lives only in its own localStorage key, never in the synced
// settings, and its text must never be logged. Console lines reach the syslog output.
import { configRead, nativeJSONParse, nativeJSONStringify } from "../config.js";
import { buttonItem, overlayMessageRenderer, overlayPanelItemListRenderer, showModal, showToast } from "../ui/ytUI.js";
import { t } from "../translations/t.js";

var STORE_KEY = "axotube:recentSearches:v1";
var MAX_ITEMS = 20;
var MAX_QUERY_CHARS = 200;
var SEARCH_URL = /\/youtubei\/v1\/search(?:[?#]|$)/;

var active = false;
var hooked = false;

export function getRecentSearches() {
  try {
    var list = nativeJSONParse(window.localStorage.getItem(STORE_KEY) || "[]");
    if (!Array.isArray(list)) return [];
    return list.filter(function (query) {
      return typeof query === "string" && !!query;
    });
  } catch (e) {
    return [];
  }
}

// Newest first. The same words in other upper or lower case move up instead of repeating.
function rememberSearch(raw) {
  var query = raw.replace(/\s+/g, " ").trim().slice(0, MAX_QUERY_CHARS);
  if (!query) return;
  var key = query.toLowerCase();
  var list = getRecentSearches().filter(function (other) {
    return other.toLowerCase() !== key;
  });
  list.unshift(query);
  window.localStorage.setItem(STORE_KEY, nativeJSONStringify(list.slice(0, MAX_ITEMS)));
}

function captureSearch(body) {
  if (typeof body !== "string") return;
  try {
    var data = nativeJSONParse(body);
    if (data && typeof data.query === "string") rememberSearch(data.query);
  } catch (e) {
    // Not logged: a parse error can quote the request, and with it the search.
  }
}

function isSearchUrl(input) {
  try {
    return SEARCH_URL.test(String((input && input.url) || input));
  } catch (e) {
    return false;
  }
}

// Installed once, on the first start with the setting on. Both wrappers pass every
// request through unchanged; after turning the setting off they only check a flag.
function hookRequests() {
  if (hooked) return;
  hooked = true;

  var XHR = window.XMLHttpRequest;
  if (XHR && XHR.prototype && typeof XHR.prototype.send === "function") {
    var origOpen = XHR.prototype.open;
    var origSend = XHR.prototype.send;
    XHR.prototype.open = function (method, url) {
      this.__axoIsSearch = active && isSearchUrl(url);
      return origOpen.apply(this, arguments);
    };
    XHR.prototype.send = function (body) {
      if (active && this.__axoIsSearch) captureSearch(body);
      return origSend.apply(this, arguments);
    };
  }

  if (typeof window.fetch === "function") {
    var origFetch = window.fetch;
    window.fetch = function (input, init) {
      if (active && init && isSearchUrl(input)) captureSearch(init.body);
      return origFetch.apply(this, arguments);
    };
  }
}

export function initRecentSearches() {
  active = true;
  hookRequests();
}

// Keeps the list: only "Clear" deletes it, and that also works while the setting is off.
export function destroyRecentSearches() {
  active = false;
}

export function showRecentSearches() {
  var items = getRecentSearches().map(function (query) {
    return buttonItem({ title: query }, { icon: "SEARCH" }, [
      { signalAction: { signal: "POPUP_BACK" } },
      { searchEndpoint: { query: query } },
    ]);
  });
  if (items.length) {
    items.push(
      buttonItem({ title: t("recentSearches.clear") }, { icon: "DELETE" }, [
        { customAction: { action: "AXO_RECENT_SEARCHES_CLEAR" } },
        { signalAction: { signal: "POPUP_BACK" } },
      ])
    );
  } else {
    var emptyKey = configRead("enableRecentSearches") ? "recentSearches.empty" : "recentSearches.off";
    items.push(overlayMessageRenderer(t(emptyKey)));
  }
  showModal(
    { title: t("recentSearches.title"), subtitle: t("recentSearches.subtitle") },
    overlayPanelItemListRenderer(items, 0),
    // An own id each time: YouTube keeps a window with a known id, with its old content.
    "axo-recent-searches-" + Date.now()
  );
}

export function clearRecentSearches() {
  var cleared = false;
  try {
    window.localStorage.removeItem(STORE_KEY);
    cleared = window.localStorage.getItem(STORE_KEY) === null;
  } catch (e) {
    // Reported below.
  }
  showToast(t("recentSearches.title"), t(cleared ? "recentSearches.cleared" : "recentSearches.clearFailed"));
}
