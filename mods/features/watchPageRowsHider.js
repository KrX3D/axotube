// Removes every row on the watch page, the panel under the video (suggestions and all
// others), so an accidental D-pad press does not cover the video.
//
// adblock.js calls hideWatchPageRows() on the watch-next response before it adds
// the AxoTube queue row, so queued videos stay reachable.
import { configRead, configChangeEmitter } from "../config.js";
import { setStyle, removeStyle } from "../shared/styleManager.js";

var SETTING = "hideWatchPageRows";
var STYLE_ID = "axo-hide-watch-page-rows-style";
// YouTube draws a row of blank tiles (its loading placeholder) while the panel
// has no rows. With a queue the panel is not empty and no placeholder is drawn.
var CSS = "ytlr-pivot ytlr-ghost-surface { display: none !important; }";

var configListener = null;

// The continuations go too: with only the rows removed, the panel would load
// new ones from the token that is left.
export function hideWatchPageRows(sectionList) {
  if (!sectionList || configRead(SETTING) !== true) return;
  sectionList.contents = [];
  sectionList.continuations = [];
}

function syncStyle() {
  if (configRead(SETTING) === true) setStyle(STYLE_ID, CSS, { preferNonceStyle: true });
  else removeStyle(STYLE_ID);
}

export function initWatchPageRowsHider() {
  if (configListener) return;
  configListener = function (event) {
    if (event && event.detail && event.detail.key === SETTING) syncStyle();
  };
  configChangeEmitter.addEventListener("configChange", configListener);
  if (configRead(SETTING) === true) syncStyle();
}

export function destroyWatchPageRowsHider() {
  if (!configListener) return;
  configChangeEmitter.removeEventListener("configChange", configListener);
  configListener = null;
  removeStyle(STYLE_ID);
}
