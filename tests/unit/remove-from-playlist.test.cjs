// "Remove from this playlist": who gets the entry, and when success is reported.
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST, loadLockupHelper } = require("../support/module-source.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");

function source(file) {
  return fs
    .readFileSync(path.join(ROOT, file), "utf8")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
}

// The real feature, long-press menu and response pipeline in one Chromium 47 realm.
function load(opts = {}) {
  const config = Object.assign({ enableLongPress: true }, opts.config);
  const toasts = [];
  const timers = [];
  const ctx = chrome47.createContext({
    window: { location: { hash: "#/" }, _yttv: opts.yttv },
    console: { warn() {}, error(...args) { throw new Error(args.join(" ")); }, log() {} },
    configRead: (key) => config[key],
    debugLog() {},
    t: (key) => key,
    showToast: (title, text) => toasts.push(text),
    setTimeout: (fn) => timers.push(fn),
    clearTimeout() {},
    queueMenuItem: () => ({ menuServiceItemRenderer: { serviceEndpoint: {} } }),
    longPressData: () => ({ showMenuCommand: { menu: { menuRenderer: { items: [] } } } }),
  });
  loadLockupHelper(ctx);
  // Each file in its own function, so equal private names do not collide.
  vm.runInContext(
    "var pipeline = (function () {" + source("mods/shared/responsePipeline.js") +
      "\n;return { registerNodeVisitor: registerNodeVisitor, run: runSinglePassVisitors, visitors: registeredVisitors }; })();" +
      "var registerNodeVisitor = pipeline.registerNodeVisitor;" +
      "var menu = (function () {" + source("mods/features/longPressMenu.js") +
      "\n;return { addLongPress: addLongPress, getExistingMenuItems: getExistingMenuItems, resolveTileVideoId: resolveTileVideoId }; })();" +
      "var addLongPress = menu.addLongPress, getExistingMenuItems = menu.getExistingMenuItems, resolveTileVideoId = menu.resolveTileVideoId;" +
      source("mods/features/removeFromPlaylist.js"),
    ctx
  );
  ctx.initRemoveFromPlaylist();
  return {
    ctx,
    toasts,
    timers,
    visit(response) {
      const inRealm = vm.runInContext("(" + JSON.stringify(response) + ")", ctx);
      ctx.pipeline.run(inRealm, ctx.pipeline.visitors);
      return inRealm;
    },
  };
}

// Shape of a TVHTML5 playlist answer (2026-12), cut down.
function tile(extra) {
  return {
    tileRenderer: Object.assign(
      {
        style: "TILE_STYLE_YTLR_VERTICAL_LIST",
        contentId: "video000001",
        contentType: "TILE_CONTENT_TYPE_VIDEO",
        header: { tileHeaderRenderer: { thumbnail: { thumbnails: [{ url: "a", width: 480, height: 360 }] } } },
        metadata: {
          tileMetadataRenderer: {
            title: { simpleText: "Title" },
            lines: [{ lineRenderer: { items: [{ lineItemRenderer: { text: { runs: [{ text: "Channel" }] } } }] } }],
          },
        },
        onSelectCommand: { watchEndpoint: { videoId: "video000001", playlistId: "PLown" } },
      },
      extra
    ),
  };
}

function page(fields, item = tile()) {
  const list = Object.assign({ contents: [item], playlistId: "PLown" }, fields);
  return {
    contents: { tvBrowseRenderer: { content: { tvSurfaceContentRenderer: { content: {
      twoColumnRenderer: { rightColumn: { playlistVideoListRenderer: list } },
    } } } } },
  };
}

const listOf = (response) =>
  response.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.twoColumnRenderer.rightColumn
    .playlistVideoListRenderer;

function removeParams(item) {
  const command = item.tileRenderer.onLongPressCommand;
  if (!command) return [];
  return Array.from(command.showMenuCommand.menu.menuRenderer.items)
    .map((i) => i.menuServiceItemRenderer?.serviceEndpoint?.signalAction?.customAction)
    .filter((a) => a && a.action === "AXO_REMOVE_FROM_PLAYLIST")
    .map((a) => ({ playlistId: a.parameters.playlistId, videoId: a.parameters.videoId }));
}

const EXPECTED = [{ playlistId: "PLown", videoId: "video000001" }];

test("an own playlist gets the entry once, also when the answer is processed twice", () => {
  const env = load();
  const response = env.visit(page({ isEditable: true }));
  assert.deepEqual(removeParams(listOf(response).contents[0]), EXPECTED);
  env.ctx.pipeline.run(response, env.ctx.pipeline.visitors);
  assert.deepEqual(removeParams(listOf(response).contents[0]), EXPECTED);
});

test("later pages of an own playlist get the entry", () => {
  const response = load().visit({
    continuationContents: {
      playlistVideoListContinuation: { contents: [tile()], playlistId: "PLown", isEditable: true },
    },
  });
  assert.deepEqual(removeParams(response.continuationContents.playlistVideoListContinuation.contents[0]), EXPECTED);
});

test("no entry in other people's playlists, without an ownership answer, or in Liked videos", () => {
  for (const fields of [
    { isEditable: false },
    {},
    { isEditable: "true" },
    { isEditable: true, playlistId: undefined },
    { isEditable: true, playlistId: "LL" },
  ]) {
    const item = listOf(load().visit(page(fields))).contents[0];
    assert.equal(item.tileRenderer.onLongPressCommand, undefined, JSON.stringify(fields));
  }
});

test("no entry while the long-press menu is off, and none after the feature is turned off", () => {
  const off = load({ config: { enableLongPress: false } });
  assert.deepEqual(removeParams(listOf(off.visit(page({ isEditable: true }))).contents[0]), []);
  const env = load();
  env.ctx.destroyRemoveFromPlaylist();
  assert.equal(env.ctx.pipeline.visitors.length, 0);
});

test("YouTube's own remove entry is not doubled", () => {
  const native = {
    menuServiceItemRenderer: {
      serviceEndpoint: { playlistEditEndpoint: { playlistId: "PLown", actions: [{ action: "ACTION_REMOVE_VIDEO", setVideoId: "x" }] } },
    },
  };
  const item = tile({ onLongPressCommand: { showMenuCommand: { menu: { menuRenderer: { items: [native] } } } } });
  assert.deepEqual(removeParams(listOf(load().visit(page({ isEditable: true }, item))).contents[0]), []);
});

function clientEnv(subscribe) {
  const requests = [];
  const client = {
    fetch(request) {
      requests.push(JSON.parse(JSON.stringify(request)));
      return { subscribe };
    },
  };
  const env = load({
    yttv: { a: null, b: { mappings: new Map([["KabukiInnerTubeClient", client]]) } },
  });
  return { env, requests };
}

const PARAMS = { playlistId: "PLown", videoId: "video000001" };

test("success is reported only after YouTube confirmed it", async () => {
  let answer;
  const { env, requests } = clientEnv((next) => { answer = next; });
  const first = env.ctx.removeFromPlaylist(PARAMS);
  env.ctx.removeFromPlaylist(PARAMS);
  assert.equal(requests.length, 1, "a second press while waiting sends nothing");
  assert.deepEqual(requests[0], {
    path: "/youtubei/v1/browse/edit_playlist",
    payload: {
      playlistId: "PLown",
      actions: [{ action: "ACTION_REMOVE_VIDEO_BY_VIDEO_ID", removedVideoId: "video000001" }],
    },
  });
  assert.deepEqual(env.toasts, []);
  answer({ status: "STATUS_SUCCEEDED" });
  assert.equal(await first, true);
  assert.deepEqual(env.toasts, ["toasts.playlistRemoved"]);
  env.ctx.removeFromPlaylist(PARAMS);
  assert.equal(requests.length, 2, "a later press works again");
});

test("every other outcome reports a failure", async () => {
  const outcomes = {
    refused: (next) => next({ status: "STATUS_FAILED" }),
    "no status": (next) => next({}),
    "HTTP error": (next, error) => error({ status: 401, message: "unauthorized" }),
    "empty answer": (next, error, complete) => complete(),
    exception: () => { throw new Error("boom"); },
  };
  for (const name of Object.keys(outcomes)) {
    const { env } = clientEnv(outcomes[name]);
    assert.equal(await env.ctx.removeFromPlaylist(PARAMS), false, name);
    assert.deepEqual(env.toasts, ["toasts.playlistRemoveFailed"], name);
  }

  const noClient = load();
  assert.equal(await noClient.ctx.removeFromPlaylist(PARAMS), false);
  assert.deepEqual(noClient.toasts, ["toasts.playlistRemoveFailed"]);

  let late;
  const { env } = clientEnv((next) => { late = next; });
  const waiting = env.ctx.removeFromPlaylist(PARAMS);
  env.timers[0]();
  late({ status: "STATUS_SUCCEEDED" });
  assert.equal(await waiting, false);
  assert.deepEqual(env.toasts, ["toasts.playlistRemoveFailed"]);
});
