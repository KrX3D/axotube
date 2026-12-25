// Playlist pages on request, for playlistLoadAll.js and playlistContinue.js.
//
// YouTube answers a page request only with the headers and context the TV app sends
// itself, so the app's own last browse request is remembered and reused. The app's
// continuationCommand is no way in: some TV clients log "Unhandled command." and load
// nothing, so a later part is always fetched with its token.
import { scheduleTimeout } from "../../shared/scheduler.js";
import { debugLog } from "../../shared/debugLog.js";

// Only the page request itself, not /browse/edit_playlist.
var BROWSE_URL_RE = /\/youtubei\/v1\/browse(?:\?|$)/;
// A part holds about 15 videos.
export var MAX_PARTS = 60;
var PART_DELAY_MS = 400;
var REQUEST_TIMEOUT_MS = 15000;

var users = 0;
var installed = false;
var lastRequest = null;
var parsingOwnAnswer = false;

function installCapture() {
  var XHR = typeof window !== "undefined" && window.XMLHttpRequest;
  if (installed || !XHR || !XHR.prototype) return;
  installed = true;
  var proto = XHR.prototype;
  var origOpen = proto.open;
  var origSetRequestHeader = proto.setRequestHeader;
  var origSend = proto.send;

  proto.open = function (method, url) {
    this.__axoBrowse =
      users > 0 && !this.__axoInternal && String(method).toUpperCase() === "POST" && BROWSE_URL_RE.test(String(url))
        ? { url: String(url), headers: {}, body: "", withCredentials: false }
        : null;
    return origOpen.apply(this, arguments);
  };
  proto.setRequestHeader = function (name, value) {
    if (this.__axoBrowse) this.__axoBrowse.headers[name] = value;
    return origSetRequestHeader.apply(this, arguments);
  };
  proto.send = function (body) {
    if (this.__axoBrowse && typeof body === "string") {
      this.__axoBrowse.body = body;
      this.__axoBrowse.withCredentials = this.withCredentials === true;
      lastRequest = this.__axoBrowse;
    }
    this.__axoBrowse = null;
    return origSend.apply(this, arguments);
  };
}

// The wrapper stays once installed (others may have wrapped it since) but does
// nothing while no feature uses it.
export function usePlaylistRequests() {
  users++;
  installCapture();
}

export function releasePlaylistRequests() {
  users = Math.max(0, users - 1);
  if (users === 0) lastRequest = null;
}

// True while an answer requested here is parsed: it goes through the response
// pipeline (ads, hidden videos) like any other, but is not a page YouTube is showing.
export function isOwnAnswer() {
  return parsingOwnAnswer;
}

function parseOwnAnswer(text) {
  parsingOwnAnswer = true;
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  } finally {
    parsingOwnAnswer = false;
  }
}

function requestBody(payload) {
  var body = { context: JSON.parse(lastRequest.body).context };
  for (var key in payload) {
    if (Object.prototype.hasOwnProperty.call(payload, key)) body[key] = payload[key];
  }
  return JSON.stringify(body);
}

// Calls done(answer), or done(null) when there is none. Returns a cancel function.
export function requestBrowse(payload, done) {
  var finished = false;
  var xhr = null;
  function finish(answer, why) {
    if (finished) return;
    finished = true;
    if (!answer) debugLog("shelves", "playlist request failed:", why);
    done(answer);
  }
  if (!lastRequest) {
    finish(null, "no browse request seen yet");
    return function () {};
  }
  try {
    xhr = new window.XMLHttpRequest();
    xhr.__axoInternal = true;
    xhr.open("POST", lastRequest.url, true);
    xhr.withCredentials = lastRequest.withCredentials;
    xhr.timeout = REQUEST_TIMEOUT_MS;
    for (var name in lastRequest.headers) xhr.setRequestHeader(name, lastRequest.headers[name]);
    xhr.onload = function () {
      if (finished) return;
      finish(xhr.status === 200 ? parseOwnAnswer(xhr.responseText) : null, "status " + xhr.status);
    };
    xhr.onerror = function () {
      finish(null, "network error");
    };
    xhr.ontimeout = function () {
      finish(null, "timeout");
    };
    xhr.send(requestBody(payload));
  } catch (err) {
    finish(null, err);
  }
  return function cancel() {
    if (finished) return;
    finished = true;
    try {
      xhr.abort();
    } catch (e) {}
  };
}

// The two columns of a playlist page (buttons left, videos right), or null.
export function playlistColumns(root) {
  var node = root && root.contents && root.contents.tvBrowseRenderer;
  node = node && node.content && node.content.tvSurfaceContentRenderer;
  node = node && node.content && node.content.twoColumnRenderer;
  return node && node.rightColumn && node.rightColumn.playlistVideoListRenderer ? node : null;
}

export function firstPart(root) {
  var columns = playlistColumns(root);
  return columns ? columns.rightColumn.playlistVideoListRenderer : null;
}

export function laterPart(root) {
  return (root && root.continuationContents && root.continuationContents.playlistVideoListContinuation) || null;
}

export function nextToken(part) {
  var next = part && Array.isArray(part.continuations) && part.continuations[0];
  var data = next && (next.nextContinuationData || next.reloadContinuationData);
  return (data && data.continuation) || "";
}

// Fetches the parts from `token` on, one after another with a pause in between.
// onPart(part, next) returns false to stop. onEnd gets "complete" (that was the last
// part), "stopped", "limit" or "failed". Returns a cancel function; onEnd is not
// called after it.
export function walkPlaylist(token, onPart, onEnd) {
  var cancelled = false;
  var cancelStep = null;
  var parts = 0;

  function step() {
    cancelStep = requestBrowse({ continuation: token }, function (answer) {
      if (cancelled) return;
      var part = laterPart(answer);
      if (!part) return onEnd("failed");
      parts++;
      var next = nextToken(part);
      var goOn = onPart(part, next) !== false;
      if (cancelled) return;
      if (!next) return onEnd("complete");
      if (!goOn) return onEnd("stopped");
      if (next === token) return onEnd("failed");
      if (parts >= MAX_PARTS) return onEnd("limit");
      token = next;
      cancelStep = scheduleTimeout(step, PART_DELAY_MS);
    });
  }

  step();
  return function cancel() {
    cancelled = true;
    if (cancelStep) cancelStep();
  };
}
