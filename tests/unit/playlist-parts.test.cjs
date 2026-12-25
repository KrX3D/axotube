// "Load whole playlists" and "Continue playlist", run against a fake YouTube that serves a
// playlist in parts, with the real response pipeline and hide-watched filter in between.
const { blankSyntax, loadLockupHelper } = require("../support/module-source.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const PART = 5;
const HASH = "#/browse?c=VLPL1";

const FILES = [
  ["mods/shared/responsePipeline.js", ["installResponsePipeline", "registerResponseHook", "registerNodeVisitor", "REMOVE_NODE"]],
  ["mods/features/hideWatchedVideos.js", ["initHideWatchedVideosVisitor", "isHidingWatchedVideos", "extractTileVideoId", "shouldHideTileRenderer"]],
  ["mods/features/playlist/requests.js", ["usePlaylistRequests", "releasePlaylistRequests", "isOwnAnswer", "playlistColumns", "firstPart", "laterPart", "nextToken", "requestBrowse", "walkPlaylist", "MAX_PARTS"]],
  ["mods/features/playlistLoadAll.js", ["initPlaylistLoadAll", "destroyPlaylistLoadAll"]],
  ["mods/features/playlistContinue.js", ["initPlaylistContinue", "destroyPlaylistContinue", "continuePlaylist"]],
];

// watched: a string with one character per video, "x" for watched, "." for not.
function load(watched, opts = {}) {
  const env = { requests: [], commands: [], toasts: [], timers: [], failFrom: Infinity, watched };
  const config = Object.assign({ watchedVideosMode: "hide", hideWatchedVideosPages: [], hideWatchedVideosThreshold: 80 }, opts.config);
  const id = (i) => "video" + String(i).padStart(6, "0");

  function tile(i) {
    const overlays = env.watched[i] === "x" ? [{ thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched: 100 } }] : [];
    return { tileRenderer: {
      contentId: id(i),
      header: { tileHeaderRenderer: { thumbnailOverlays: overlays } },
      onSelectCommand: { watchEndpoint: { videoId: id(i), playlistId: "PL1", index: i } },
    } };
  }
  function part(from) {
    const contents = [];
    for (let i = from; i < Math.min(from + PART, env.watched.length); i++) contents.push(tile(i));
    const list = { contents };
    if (from + PART < env.watched.length) list.continuations = [{ nextContinuationData: { continuation: "t" + (from + PART) } }];
    return list;
  }
  function answer(body) {
    if (body.continuation) {
      const from = Number(body.continuation.slice(1));
      if (from >= env.failFrom) return { status: 400, text: '{"error":{}}' };
      return { status: 200, text: JSON.stringify({ continuationContents: { playlistVideoListContinuation: part(from) } }) };
    }
    return { status: 200, text: JSON.stringify({ contents: { tvBrowseRenderer: { content: { tvSurfaceContentRenderer: { content: {
      twoColumnRenderer: {
        leftColumn: { entityMetadataRenderer: { buttons: [{ buttonRenderer: {
          text: { runs: [{ text: "Play all" }] }, icon: { iconType: "PLAY" }, navigationEndpoint: { watchEndpoint: { videoId: id(0) } },
        } }] } },
        rightColumn: { playlistVideoListRenderer: part(0) },
      },
    } } } } } }) };
  }

  function XHR() { this.headers = {}; }
  XHR.prototype.open = function (method, url) { this.url = url; };
  XHR.prototype.setRequestHeader = function (name, value) { this.headers[name] = value; };
  XHR.prototype.abort = function () { this.aborted = true; };
  XHR.prototype.send = function (body) {
    const own = this.__axoInternal === true;
    env.requests.push({ own, url: this.url, headers: this.headers, body: JSON.parse(body) });
    const res = answer(JSON.parse(body));
    this.status = res.status;
    this.responseText = res.text;
    if (own) env.timers.push({ run: () => { if (!this.aborted) this.onload(); } });
  };

  const listeners = {};
  const location = { hash: HASH };
  const ctx = chrome47.createContext({
    location,
    window: { location, XMLHttpRequest: XHR },
    console: { warn() {}, log() {}, error(...args) { throw new Error(args.join(" ")); } },
    configRead: (key) => config[key],
    configChangeEmitter: null,
    setPipelineMetricsState() {},
    debugLog() {},
    t: (key) => key,
    showToast: (title, text) => env.toasts.push(text),
    dispatchNativeCommand: (command) => env.commands.push(command),
    subscribeRoute: (fn) => { listeners.route = fn; return () => { listeners.route = null; }; },
    subscribeKey: (fn) => { listeners.key = fn; return () => { listeners.key = null; }; },
    scheduleTimeout(fn, delay) {
      const timer = { run: fn, delay };
      env.timers.push(timer);
      return () => { env.timers = env.timers.filter((other) => other !== timer); };
    },
  });
  loadLockupHelper(ctx);
  // Each file in its own function, so equal private names do not collide.
  for (const [file, names] of FILES) {
    vm.runInContext(
      `var __m = (function () {${blankSyntax(fs.readFileSync(path.join(ROOT, file), "utf8"))}\n;return {${names.map((n) => `${n}: ${n}`)}};})();` +
        names.map((n) => `var ${n} = __m.${n};`).join(""),
      ctx,
      { filename: file }
    );
  }
  ctx.installResponsePipeline([]);
  env.timers = []; // the pipeline's own rescan
  ctx.initHideWatchedVideosVisitor();

  Object.assign(env, {
    ctx,
    location,
    // What YouTube's app does: send, then parse the answer.
    app(payload) {
      const xhr = new XHR();
      xhr.open("POST", "https://www.youtube.com/youtubei/v1/browse?key=1");
      xhr.setRequestHeader("X-Goog-Visitor-Id", "abc");
      xhr.send(JSON.stringify(Object.assign({ context: { client: "TV" } }, payload)));
      const root = ctx.JSON ? ctx.JSON.parse(xhr.responseText) : vm.runInContext("JSON", ctx).parse(xhr.responseText);
      env.root = root;
      return ctx.firstPart(root) || ctx.laterPart(root);
    },
    openPage: () => env.app({ browseId: "VLPL1" }),
    runTimers() {
      let guard = 1000;
      while (env.timers.length && guard--) env.timers.shift().run();
      assert.ok(guard > 0, "timers never settle");
    },
    pressKey: () => listeners.key({}),
    leave(hash) { location.hash = hash; listeners.route(); },
    own: () => env.requests.filter((r) => r.own),
    reloads: () => env.commands.filter((c) => c.signalAction && c.signalAction.signal === "SOFT_RELOAD_PAGE").length,
  });
  return env;
}

const ids = (part) => Array.from(part.contents, (item) => Number(item.tileRenderer.contentId.slice(5)));

test("loads every later part, reloads once, and shows only the unwatched videos", () => {
  const env = load("x.xxx" + "xxxxx" + ".xxxx" + "xx.");
  env.ctx.initPlaylistLoadAll();
  assert.deepEqual(ids(env.openPage()), [1]);
  env.runTimers();
  assert.deepEqual(env.own().map((r) => r.body.continuation), ["t5", "t10", "t15"]);
  assert.equal(env.own()[0].headers["X-Goog-Visitor-Id"], "abc");
  assert.deepEqual(env.own()[0].body.context, { client: "TV" });
  assert.equal(env.reloads(), 1);

  const page = env.openPage();
  assert.deepEqual(ids(page), [1, 10, 17]);
  assert.equal(page.continuations, undefined);
  env.runTimers();
  assert.equal(env.own().length, 3);
  assert.equal(env.reloads(), 1);
});

test("a part that lost every video keeps one", () => {
  const env = load("xxxxx" + "xxxxx" + "xxxxx");
  env.ctx.initPlaylistLoadAll();
  assert.deepEqual(ids(env.openPage()), [4]);
  assert.deepEqual(ids(env.app({ continuation: "t5" })), [9]);
  env.runTimers();
  // Nothing unwatched was found, so a reload would change nothing.
  assert.equal(env.reloads(), 0);
});

test("starts where YouTube stopped, and does nothing when YouTube loaded it all", () => {
  const env = load("....." + "....." + ".....");
  env.ctx.initPlaylistLoadAll();
  env.openPage();
  env.app({ continuation: "t5" });
  env.runTimers();
  assert.deepEqual(env.own().map((r) => r.body.continuation), ["t10"]);
  assert.equal(env.reloads(), 1);
  assert.deepEqual(ids(env.openPage()), Array.from({ length: 15 }, (_, i) => i));

  const done = load("....." + ".....");
  done.ctx.initPlaylistLoadAll();
  done.openPage();
  done.app({ continuation: "t5" });
  done.runTimers();
  assert.equal(done.own().length, 0);
  assert.equal(done.reloads(), 0);
});

test("after a key press there is no reload; the next part YouTube asks for brings the rest", () => {
  const env = load("....." + "x...." + "xxxx." + "..");
  env.ctx.initPlaylistLoadAll();
  env.openPage();
  env.pressKey();
  env.runTimers();
  assert.equal(env.reloads(), 0);
  const part = env.app({ continuation: "t5" });
  assert.deepEqual(ids(part), [6, 7, 8, 9, 14, 15, 16]);
  assert.equal(part.continuations, undefined);
});

test("a failed part ends the run, and YouTube can go on from exactly there", () => {
  const env = load("....." + "....." + "....." + ".....");
  env.ctx.initPlaylistLoadAll();
  env.failFrom = 10;
  env.openPage();
  env.runTimers();
  assert.equal(env.own().length, 2);
  env.failFrom = Infinity;
  const page = env.openPage();
  assert.equal(page.contents.length, 10);
  assert.equal(page.continuations[0].nextContinuationData.continuation, "t10");
  // YouTube's own next part is not mixed with anything.
  const next = env.app({ continuation: "t10" });
  assert.deepEqual(ids(next), [10, 11, 12, 13, 14]);
  assert.equal(next.continuations[0].nextContinuationData.continuation, "t15");
});

test("nothing loaded: YouTube's own answers stay as they are", () => {
  const env = load("....." + "....." + ".....");
  env.ctx.initPlaylistLoadAll();
  env.failFrom = 5;
  env.openPage();
  env.runTimers();
  assert.equal(env.own().length, 1);
  assert.equal(env.reloads(), 0);
  assert.equal(env.openPage().continuations[0].nextContinuationData.continuation, "t5");
});

test("the number of requests and of kept videos is limited", () => {
  const manyRequests = load("x".repeat(PART * 100));
  manyRequests.ctx.initPlaylistLoadAll();
  manyRequests.openPage();
  manyRequests.runTimers();
  assert.equal(manyRequests.own().length, manyRequests.ctx.MAX_PARTS);

  const manyVideos = load(".".repeat(PART * 100));
  manyVideos.ctx.initPlaylistLoadAll();
  manyVideos.ctx.MAX_PARTS = 1000;
  manyVideos.openPage();
  manyVideos.runTimers();
  const page = manyVideos.openPage();
  assert.ok(page.contents.length <= 405);
  assert.equal(page.continuations[0].nextContinuationData.continuation, "t" + page.contents.length);
});

test("leaving the playlist or turning the setting off stops the loading", () => {
  const env = load("....." + "....." + ".....");
  env.ctx.initPlaylistLoadAll();
  env.openPage();
  env.leave("#/watch?v=1");
  env.runTimers();
  assert.equal(env.own().length, 0);

  env.location.hash = HASH;
  env.openPage();
  env.timers.shift().run(); // the first request is now under way
  env.ctx.destroyPlaylistLoadAll();
  env.runTimers();
  assert.equal(env.own().length, 1);
  assert.equal(env.reloads(), 0);
});

test("does nothing unless watched videos are hidden on this page", () => {
  for (const config of [{ watchedVideosMode: "off" }, { watchedVideosMode: "dim" }, { hideWatchedVideosPages: ["home"] }]) {
    const env = load("xxxxx" + ".....", { config });
    env.ctx.initPlaylistLoadAll();
    assert.equal(env.openPage().contents.length, 5);
    env.runTimers();
    assert.equal(env.own().length, 0);
  }
});

function button(env) {
  const buttons = env.ctx.playlistColumns(env.root).leftColumn.entityMetadataRenderer.buttons;
  return buttons.length > 1 ? buttons[1].buttonRenderer : null;
}

test("Continue playlist: one button, carrying the playlist, even when every video is hidden", () => {
  const env = load("xxxxx");
  env.openPage();
  assert.equal(button(env), null);
  env.ctx.initPlaylistContinue();
  env.openPage();
  const added = button(env);
  assert.equal(added.text.runs[0].text, "playlist.continue");
  assert.equal(added.navigationEndpoint, undefined);
  assert.equal(added.command.customAction.action, "AXO_PLAYLIST_CONTINUE");
  assert.equal(added.command.customAction.parameters.playlistId, "PL1");
  env.ctx.destroyPlaylistContinue();
  env.openPage();
  assert.equal(button(env), null);
});

test("Continue playlist: plays the first unwatched video, also from a later part", () => {
  for (const mode of ["off", "hide"]) {
    const env = load("xxxxx" + "xxxxx" + "xx..." + ".....", { config: { watchedVideosMode: mode } });
    env.ctx.initPlaylistContinue();
    env.openPage();
    env.ctx.continuePlaylist({ playlistId: "PL1" });
    env.ctx.continuePlaylist({ playlistId: "PL1" }); // a second press while searching
    env.runTimers();
    assert.deepEqual(env.own().map((r) => r.body.browseId || r.body.continuation), ["VLPL1", "t5", "t10"]);
    assert.equal(env.commands.length, 1);
    assert.equal(env.commands[0].watchEndpoint.index, 12);
    assert.deepEqual(env.toasts, ["toasts.playlistSearching"]);

    // Watched since: the next press asks YouTube again.
    env.watched = "xxxxx" + "xxxxx" + "xxx.." + ".....";
    env.ctx.continuePlaylist({ playlistId: "PL1" });
    env.runTimers();
    assert.equal(env.commands[1].watchEndpoint.index, 13);
  }
});

test("Continue playlist: says so when there is nothing to play, and can be pressed again", () => {
  const env = load("xxxxx" + "xxxxx");
  env.ctx.initPlaylistContinue();
  env.ctx.continuePlaylist({ playlistId: "PL1" }); // no browse request seen yet
  env.openPage();
  env.ctx.continuePlaylist({ playlistId: "PL1" });
  env.runTimers();
  env.failFrom = 5;
  env.ctx.continuePlaylist({ playlistId: "PL1" });
  env.runTimers();
  assert.deepEqual(env.toasts, [
    "toasts.playlistNoneFound",
    "toasts.playlistSearching", "toasts.playlistAllWatched",
    "toasts.playlistSearching", "toasts.playlistNoneFound",
  ]);
  assert.equal(env.commands.length, 0);
});

test("Continue playlist: starts nothing once the page was left", () => {
  const env = load("xxxxx" + ".....");
  env.ctx.initPlaylistContinue();
  env.openPage();
  env.ctx.continuePlaylist({ playlistId: "PL1" });
  env.location.hash = "#/";
  env.runTimers();
  assert.equal(env.commands.length, 0);
});

test("both together: the button's search does not disturb the loading", () => {
  const env = load("xxxxx" + "xxxxx" + "...");
  env.ctx.initPlaylistLoadAll();
  env.ctx.initPlaylistContinue();
  env.openPage();
  env.ctx.continuePlaylist({ playlistId: "PL1" });
  env.runTimers();
  assert.equal(env.commands.filter((c) => c.watchEndpoint)[0].watchEndpoint.index, 10);
  assert.deepEqual(ids(env.openPage()), [10, 11, 12]);
});
