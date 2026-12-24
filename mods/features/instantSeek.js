// Instant seek: move the seek bar with Left / Right and the jump happens by itself.
//
// YouTube's own bar only moves a marker on Left / Right and waits for OK. This presses
// OK for the user once the key has been released for `instantSeekDelayMs`. The marker,
// its limits and the jump itself stay YouTube's.
//
//   - The wait starts at release, not at the last press. Many remotes pause about half a
//     second before a held key starts repeating, which would otherwise count as "done".
//   - It only acts on a visible, focused seek bar. An OK without a moved marker would
//     pause the video.
//   - It watches keys and never takes one. A key another feature took (one-press mode,
//     the SponsorBlock undo, a dialog) or any other key drops the pending jump.
import { configRead } from "../config.js";
import { registerKeyHandler, KEY_PRIORITIES } from "../shared/keyDispatcher.js";
import { onWatchLeave, onVideoChange } from "../shared/playerLifecycle.js";
import { scheduleTimeout } from "../shared/scheduler.js";
import { hasOpenOverlayInDom, isPlayerControlsVisible, isWatchPageActive } from "../shared/ytSelectors.js";
import { debugLog } from "../shared/debugLog.js";

var KEY_OK = 13;
var KEY_LEFT = 37;
var KEY_RIGHT = 39;
var MIN_DELAY_MS = 250;
var MAX_DELAY_MS = 1500;
var DEFAULT_DELAY_MS = 500;
// Used while a key is down, in case its release never arrives. Every repeat restarts it.
var LOST_RELEASE_MS = 2500;

var stops = null;
var pendingBar = null;
var pendingKey = 0;
var cancelTimer = null;

function delayMs() {
  var ms = Number(configRead("instantSeekDelayMs"));
  if (!isFinite(ms) || ms <= 0) return DEFAULT_DELAY_MS;
  return Math.min(MAX_DELAY_MS, Math.max(MIN_DELAY_MS, ms));
}

function focusedSeekBar() {
  var el = document.activeElement;
  return el && String(el.tagName).toUpperCase() === "YTLR-PROGRESS-BAR" ? el : null;
}

function canSeek() {
  return (
    isWatchPageActive(window, document) &&
    isPlayerControlsVisible(document, window) &&
    !hasOpenOverlayInDom(document, window, { bypassCache: true })
  );
}

function stopTimer() {
  if (cancelTimer) cancelTimer();
  cancelTimer = null;
}

function cancelPending() {
  stopTimer();
  pendingBar = null;
  pendingKey = 0;
}

function commitAfter(ms) {
  stopTimer();
  cancelTimer = scheduleTimeout(commit, ms);
}

function okEvent(type) {
  var ev = null;
  try {
    ev = new KeyboardEvent(type, { key: "Enter", bubbles: true, cancelable: true });
    Object.defineProperty(ev, "keyCode", { value: KEY_OK });
    Object.defineProperty(ev, "which", { value: KEY_OK });
  } catch (e) {
    ev = null;
  }
  if (ev && ev.keyCode === KEY_OK) return ev;
  // Oldest TVs: keyCode of a KeyboardEvent cannot be set there.
  ev = document.createEvent("Event");
  ev.initEvent(type, true, true);
  ev.key = "Enter";
  ev.keyCode = KEY_OK;
  ev.which = KEY_OK;
  return ev;
}

function commit() {
  var bar = pendingBar;
  cancelPending();
  // Focus or page may have changed meanwhile: OK would then press something else.
  if (!bar || focusedSeekBar() !== bar || !canSeek()) return;
  debugLog("playback", "instant seek: jump");
  bar.dispatchEvent(okEvent("keydown"));
  bar.dispatchEvent(okEvent("keyup"));
}

function onKey(event) {
  var code = event.keyCode;
  if (event.type === "keyup") {
    if (pendingBar && code === pendingKey) commitAfter(delayMs());
    return false;
  }
  var bar = (code === KEY_LEFT || code === KEY_RIGHT) && !event.defaultPrevented ? focusedSeekBar() : null;
  if (!bar || (bar !== pendingBar && !canSeek())) {
    cancelPending();
    return false;
  }
  pendingBar = bar;
  pendingKey = code;
  commitAfter(LOST_RELEASE_MS);
  return false;
}

export function initInstantSeek() {
  if (stops) return;
  stops = [
    registerKeyHandler({
      id: "instantSeek",
      // After every other handler, so defaultPrevented tells whether one took the key.
      priority: KEY_PRIORITIES.PLAYER_WATCH + 10,
      events: ["keydown", "keyup"],
      passive: true,
      handler: onKey,
    }),
    onWatchLeave(cancelPending),
    onVideoChange(cancelPending),
  ];
}

export function destroyInstantSeek() {
  if (!stops) return;
  cancelPending();
  for (var i = 0; i < stops.length; i++) {
    if (typeof stops[i] === "function") stops[i]();
  }
  stops = null;
}
