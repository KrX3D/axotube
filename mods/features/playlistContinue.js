// "Continue playlist": a button on the playlist page that starts the first unwatched video.
//
// The playlist is requested again on every press, so a video watched a minute ago counts,
// and the search goes on through the later parts until it finds one. A video counts as
// watched from the same percentage as for hiding watched videos.
import { configRead } from "../config.js";
import { registerResponseHook } from "../shared/responsePipeline.js";
import { dispatchNativeCommand } from "../shared/nativeCommand.js";
import { debugLog } from "../shared/debugLog.js";
import { unwrapCard, getLockupTapCommand } from "../shared/lockupHelper.js";
import { showToast } from "../ui/ytUI.js";
import { t } from "../translations/t.js";
import { shouldHideTileRenderer } from "./hideWatchedVideos.js";
import {
  usePlaylistRequests,
  releasePlaylistRequests,
  isOwnAnswer,
  playlistColumns,
  firstPart,
  nextToken,
  requestBrowse,
  walkPlaylist,
} from "./playlist/requests.js";

var ACTION = "AXO_PLAYLIST_CONTINUE";

var unregisterHook = null;
var searching = false;
var cancelSearch = null;

function playCommand(item) {
  var card = unwrapCard(item);
  if (!card) return null;
  var command = card.type === "lockupViewModel" ? getLockupTapCommand(card.node) : card.node.onSelectCommand;
  return command && command.watchEndpoint && command.watchEndpoint.videoId ? command : null;
}

function firstUnwatched(contents) {
  var threshold = configRead("hideWatchedVideosThreshold");
  for (var i = 0; i < (contents || []).length; i++) {
    var command = playCommand(contents[i]);
    if (command && !shouldHideTileRenderer(unwrapCard(contents[i]).node, threshold)) return command;
  }
  return null;
}

function playlistIdOf(part) {
  if (typeof part.playlistId === "string" && part.playlistId) return part.playlistId;
  for (var i = 0; i < (part.contents || []).length; i++) {
    var command = playCommand(part.contents[i]);
    if (command && command.watchEndpoint.playlistId) return command.watchEndpoint.playlistId;
  }
  return "";
}

// YouTube names the header and its button list differently from page to page.
function headerButtons(columns) {
  var left = columns.leftColumn || {};
  var candidates = [left].concat((left.sectionListRenderer && left.sectionListRenderer.contents) || []);
  for (var i = 0; i < candidates.length; i++) {
    var header = candidates[i] && (candidates[i].playlistHeaderRenderer || candidates[i].entityMetadataRenderer);
    var buttons = header && (header.buttons || header.actionButtons || header.actions);
    if (Array.isArray(buttons)) return buttons;
  }
  return null;
}

function isContinueButton(button) {
  var command = button && button.buttonRenderer && button.buttonRenderer.command;
  return !!(command && command.customAction && command.customAction.action === ACTION);
}

// A copy of one of YouTube's own buttons, so it gets the look of its neighbours.
function continueButton(model, playlistId) {
  var renderer = JSON.parse(JSON.stringify(model.buttonRenderer));
  var label = t("playlist.continue");
  var command = {
    clickTrackingParams: null,
    customAction: { action: ACTION, parameters: { playlistId: playlistId } },
  };
  renderer.text = { runs: [{ text: label }] };
  renderer.icon = { iconType: "PLAY_ARROW" };
  renderer.command = command;
  renderer.serviceEndpoint = command;
  renderer.accessibilityData = { accessibilityData: { label: label } };
  delete renderer.navigationEndpoint;
  delete renderer.onLongPressCommand;
  return { buttonRenderer: renderer };
}

function addButton(root) {
  var columns = !isOwnAnswer() && playlistColumns(root);
  if (!columns) return;
  var buttons = headerButtons(columns);
  var playlistId = playlistIdOf(columns.rightColumn.playlistVideoListRenderer);
  if (!buttons || !playlistId || buttons.some(isContinueButton)) return;
  var withButton = buttons.filter(function (button) {
    return button && button.buttonRenderer;
  });
  if (!withButton.length) return;
  var withText = withButton.filter(function (button) {
    return button.buttonRenderer.text;
  });
  buttons.push(continueButton(withText[0] || withButton[0], playlistId));
}

export function continuePlaylist(params) {
  var playlistId = params && params.playlistId;
  if (!playlistId || searching) return;
  var page = location.hash;

  function finish(command, reason) {
    searching = false;
    cancelSearch = null;
    // Do not start a video on another page.
    if (location.hash !== page) return;
    debugLog("other", "continue playlist:", command ? command.watchEndpoint.videoId : reason);
    if (command) dispatchNativeCommand(command);
    else showToast(t("app.name"), t(reason === "complete" ? "toasts.playlistAllWatched" : "toasts.playlistNoneFound"));
  }

  searching = true;
  cancelSearch = requestBrowse({ browseId: "VL" + playlistId }, function (answer) {
    var part = firstPart(answer);
    if (!part) return finish(null, "failed");
    var command = firstUnwatched(part.contents);
    var token = nextToken(part);
    if (command || !token) return finish(command, "complete");

    showToast(t("app.name"), t("toasts.playlistSearching"));
    cancelSearch = walkPlaylist(
      token,
      function (laterPart) {
        command = firstUnwatched(laterPart.contents);
        return !command && location.hash === page;
      },
      function (reason) {
        finish(command, reason);
      }
    );
  });
}

export function initPlaylistContinue() {
  if (unregisterHook) return;
  usePlaylistRequests();
  // First of all hooks: later the filters may have removed every video, and with them the id.
  unregisterHook = registerResponseHook(addButton, { name: "playlistContinue", priority: -90 });
}

export function destroyPlaylistContinue() {
  if (!unregisterHook) return;
  if (cancelSearch) cancelSearch();
  cancelSearch = null;
  searching = false;
  unregisterHook();
  unregisterHook = null;
  releasePlaylistRequests();
}
