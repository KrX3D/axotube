// Thin lazy facade for optional browse/search/UX enhancements (chunks/browse-extras.js).
// Loads deferred after boot only when one of its features is enabled.
import { loadChunk, getLoadedChunk, handleChunkError } from "../core/chunkLoader.js";
import { scheduleTimeout } from "../shared/scheduler.js";

var CHUNK_ID = "browse-extras";
var enabledFeatures = {};
var initializedFeatures = {};
var loadTimer = null;

function syncLoaded(mod) {
  if (!mod) return;
  var pairs = [
    ["qwertyKeyboard", "initQwertyKeyboard"],
    ["originalTitles", "initOriginalTitles"],
    ["clock", "initClock"],
    ["numberKeyShortcuts", "initNumberKeyShortcuts"],
    ["fidelityMode", "initFidelityMode"],
    ["recentSearches", "initRecentSearches"],
  ];
  for (var i = 0; i < pairs.length; i++) {
    var key = pairs[i][0];
    var fn = pairs[i][1];
    if (enabledFeatures[key] && !initializedFeatures[key] && typeof mod[fn] === "function") {
      initializedFeatures[key] = true;
      mod[fn]();
    }
  }
}

function loadBrowseExtras(notifyUser) {
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded) {
    syncLoaded(loaded);
    return Promise.resolve(loaded);
  }
  return loadChunk(CHUNK_ID).then(
    function (mod) {
      if (mod) syncLoaded(mod);
      return mod;
    },
    function (err) {
      handleChunkError("chunks:browse-extras:load", err, { notifyUser: notifyUser === true });
      return null;
    }
  );
}

function scheduleLoad() {
  var loaded = getLoadedChunk(CHUNK_ID);
  if (loaded) {
    syncLoaded(loaded);
    return;
  }
  if (loadTimer !== null) return;
  loadTimer = scheduleTimeout(function () {
    loadTimer = null;
    loadBrowseExtras();
  }, 150);
}

function makePair(key, destroyFn) {
  return [
    function () {
      enabledFeatures[key] = true;
      scheduleLoad();
      return true;
    },
    function () {
      enabledFeatures[key] = false;
      initializedFeatures[key] = false;
      var loaded = getLoadedChunk(CHUNK_ID);
      if (loaded && typeof loaded[destroyFn] === "function") {
        return loaded[destroyFn]();
      }
      return true;
    },
  ];
}

var qwertyPair = makePair("qwertyKeyboard", "destroyQwertyKeyboard");
var origTitlesPair = makePair("originalTitles", "destroyOriginalTitles");
var clockPair = makePair("clock", "destroyClock");
var numberKeysPair = makePair("numberKeyShortcuts", "destroyNumberKeyShortcuts");
var fidelityPair = makePair("fidelityMode", "destroyFidelityMode");
var recentSearchesPair = makePair("recentSearches", "destroyRecentSearches");

export var initQwertyKeyboardLazy = qwertyPair[0];
export var destroyQwertyKeyboardLazy = qwertyPair[1];
export var initOriginalTitlesLazy = origTitlesPair[0];
export var destroyOriginalTitlesLazy = origTitlesPair[1];
export var initClockLazy = clockPair[0];
export var destroyClockLazy = clockPair[1];
export var initNumberKeyShortcutsLazy = numberKeysPair[0];
export var destroyNumberKeyShortcutsLazy = numberKeysPair[1];
export var initFidelityModeLazy = fidelityPair[0];
export var destroyFidelityModeLazy = fidelityPair[1];
export var initRecentSearchesLazy = recentSearchesPair[0];
export var destroyRecentSearchesLazy = recentSearchesPair[1];

// The settings entry also works while the feature is off, so load the chunk on demand.
function callLoaded(fnName) {
  return loadBrowseExtras(true).then(function (mod) {
    if (mod && typeof mod[fnName] === "function") mod[fnName]();
  });
}

export function showRecentSearches() {
  return callLoaded("showRecentSearches");
}

export function clearRecentSearches() {
  return callLoaded("clearRecentSearches");
}
