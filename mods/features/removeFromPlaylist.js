// Long-press "Remove from this playlist", only inside the user's own playlists.
//
// The playlist page and each of its later pages say whether the signed-in user
// may edit the list (isEditable, next to playlistId). Anything but a literal
// true gets no entry: a playlist saved from someone else cannot be edited.
import { configRead } from "../config.js";
import { registerNodeVisitor } from "../shared/responsePipeline.js";
import { unwrapCard, getLockupVideoId, getLockupLongPressCommand } from "../shared/lockupHelper.js";
import { debugLog } from "../shared/debugLog.js";
import { showToast } from "../ui/ytUI.js";
import { t } from "../translations/t.js";
import { addLongPress, getExistingMenuItems, resolveTileVideoId } from "./longPressMenu.js";

var ACTION = "AXO_REMOVE_FROM_PLAYLIST";
var PLAYLIST_RENDERERS = ["playlistVideoListRenderer", "playlistVideoListContinuation"];
// Liked videos: a video leaves this list by taking the like back, not by an edit.
var LIKED_PLAYLIST_ID = "LL";
var ANSWER_TIMEOUT_MS = 15000;

var unregisterVisitor = null;
var pending = {};

function removeMenuItem(playlistId, videoId) {
  return {
    menuServiceItemRenderer: {
      text: { runs: [{ text: t("menu.removeFromPlaylist") }] },
      serviceEndpoint: {
        clickTrackingParams: null,
        signalAction: {
          customAction: {
            action: ACTION,
            parameters: { playlistId: playlistId, videoId: videoId },
          },
        },
      },
      trackingParams: null,
    },
  };
}

// True for our own entry (a response can be processed twice) and for YouTube's.
function isRemoveItem(menuItem) {
  var r = menuItem && (menuItem.menuServiceItemRenderer || menuItem.compactLinkRenderer);
  var endpoint = r && r.serviceEndpoint;
  if (!endpoint) return false;
  var custom = endpoint.signalAction && endpoint.signalAction.customAction;
  if (custom && custom.action === ACTION) return true;
  var edits = endpoint.playlistEditEndpoint && endpoint.playlistEditEndpoint.actions;
  return (
    Array.isArray(edits) &&
    edits.some(function (edit) {
      return !!edit && String(edit.action).indexOf("ACTION_REMOVE_VIDEO") === 0;
    })
  );
}

function addRemoveItem(item, playlistId) {
  var card = unwrapCard(item);
  if (!card) return;
  var isLockup = card.type === "lockupViewModel";
  var videoId = isLockup ? getLockupVideoId(card.node) : resolveTileVideoId(card.node);
  var menuItems = getExistingMenuItems(
    isLockup ? getLockupLongPressCommand(card.node) : card.node.onLongPressCommand
  );
  if (!videoId || !menuItems || menuItems.some(isRemoveItem)) return;
  menuItems.push(removeMenuItem(playlistId, videoId));
}

function playlistVisitor(renderer) {
  if (!renderer || renderer.isEditable !== true || !Array.isArray(renderer.contents)) return;
  var playlistId = renderer.playlistId;
  if (typeof playlistId !== "string" || !playlistId || playlistId === LIKED_PLAYLIST_ID) return;
  if (!configRead("enableLongPress")) return;
  // Playlist pages get no AxoTube menu otherwise, so build it first.
  addLongPress(renderer.contents);
  for (var i = 0; i < renderer.contents.length; i++) {
    addRemoveItem(renderer.contents[i], playlistId);
  }
}

// YouTube's own API client: it sends the request as the account in use on the TV.
function findInnertubeClient() {
  var registry = typeof window !== "undefined" && window._yttv;
  if (!registry) return null;
  var keys = Object.keys(registry);
  for (var i = 0; i < keys.length; i++) {
    var mappings = registry[keys[i]] && registry[keys[i]].mappings;
    if (!mappings || typeof mappings.get !== "function") continue;
    var client = mappings.get("KabukiInnerTubeClient");
    if (client && typeof client.fetch === "function") return client;
  }
  return null;
}

// Resolves true only when YouTube confirmed the removal.
export function removeFromPlaylist(params) {
  var playlistId = params && params.playlistId;
  var videoId = params && params.videoId;
  if (!playlistId || !videoId) return Promise.resolve(false);
  var key = playlistId + ":" + videoId;
  if (pending[key]) return pending[key];

  var result = new Promise(function (resolve) {
    var timer = null;
    var settled = false;
    function finish(ok, reason) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ok) {
        debugLog("other", "removed", videoId, "from playlist", playlistId);
      } else {
        console.warn("[AxoTube:removeFromPlaylist] Not confirmed by YouTube:", reason);
      }
      showToast(t("app.name"), t(ok ? "toasts.playlistRemoved" : "toasts.playlistRemoveFailed"));
      resolve(ok);
    }
    timer = setTimeout(function () {
      finish(false, "no answer");
    }, ANSWER_TIMEOUT_MS);
    try {
      var client = findInnertubeClient();
      if (!client) {
        finish(false, "YouTube's API client was not found");
        return;
      }
      client
        .fetch({
          path: "/youtubei/v1/browse/edit_playlist",
          payload: {
            playlistId: playlistId,
            actions: [{ action: "ACTION_REMOVE_VIDEO_BY_VIDEO_ID", removedVideoId: videoId }],
          },
        })
        .subscribe(
          function (response) {
            var status = response && response.status;
            finish(status === "STATUS_SUCCEEDED", "status " + status);
          },
          function (err) {
            finish(false, (err && err.message) || err);
          },
          function () {
            finish(false, "empty answer");
          }
        );
    } catch (err) {
      finish(false, (err && err.message) || err);
    }
  });
  pending[key] = result;
  result.then(function () {
    delete pending[key];
  });
  return result;
}

export function initRemoveFromPlaylist() {
  if (unregisterVisitor) return;
  unregisterVisitor = registerNodeVisitor(PLAYLIST_RENDERERS, playlistVisitor, {
    name: "removeFromPlaylist",
  });
}

export function destroyRemoveFromPlaylist() {
  if (!unregisterVisitor) return;
  unregisterVisitor();
  unregisterVisitor = null;
}
