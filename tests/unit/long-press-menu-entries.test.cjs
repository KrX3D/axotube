// Hiding and sorting AxoTube's long-press entries, with the real menu builders of ytUI.js.
const { blankSyntax, loadLockupHelper } = require("../support/module-source.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const MANIFEST = JSON.parse(read("settings-manifest.json"));

const DEFAULT_BUILT = ["play", "watchLater", "saveToPlaylist", "queue", "videoDetails"];
const ALL = Object.keys(MANIFEST.settings.longPressMenuHidden.options);

function load(config = {}, watch = false) {
  const settings = {
    enableLongPress: true,
    enableLongPressPlayFromStart: true,
    enableLongPressFeedbackFallback: true,
    longPressMenuHidden: [],
    longPressMenuOrder: [],
    ...config,
  };
  const ctx = chrome47.createContext({
    configRead: (key) => settings[key],
    t: (key) => key,
    isWatchPageActive: () => watch,
    reportNonFatal: (where, err) => {
      throw err;
    },
  });
  loadLockupHelper(ctx);
  for (const file of ["mods/ui/ytUI.js", "mods/features/longPressMenuEntries.js", "mods/features/longPressMenu.js"]) {
    vm.runInContext(blankSyntax(read(file)), ctx, { filename: file });
  }
  return ctx;
}

function tile(nativeItems) {
  const out = {
    tileRenderer: {
      style: "TILE_STYLE_YTLR_DEFAULT",
      contentId: "vid1",
      contentType: "VIDEO",
      onSelectCommand: { watchEndpoint: { videoId: "vid1" } },
      header: { tileHeaderRenderer: { thumbnail: { thumbnails: [{ url: "a", width: 100 }] } } },
      metadata: {
        tileMetadataRenderer: {
          title: { simpleText: "Title" },
          lines: [{ lineRenderer: { items: [{ lineItemRenderer: { text: { runs: [{ text: "Channel" }] } } }] } }],
        },
      },
    },
  };
  if (nativeItems) out.tileRenderer.onLongPressCommand = { showMenuCommand: { menu: { menuRenderer: { items: nativeItems } } } };
  return out;
}

const lockup = () => ({
  lockupViewModel: {
    contentId: "vid1",
    contentType: "LOCKUP_CONTENT_TYPE_VIDEO",
    contentImage: { thumbnailViewModel: { image: { sources: [{ url: "a", width: 100 }] } } },
    metadata: { lockupMetadataViewModel: { title: { content: "Title" } } },
    rendererContext: { commandContext: { onTap: { innertubeCommand: { watchEndpoint: { videoId: "vid1" } } } } },
  },
});

const native = (text) => ({ menuServiceItemRenderer: { text: { runs: [{ text }] } } });
const renderer = (item) => item.menuServiceItemRenderer || item.menuNavigationItemRenderer;
const names = (items) => Array.from(items, (i) => renderer(i).axoMenuId || renderer(i).text.runs[0].text);
const itemsOf = (command) => command.showMenuCommand.menu.menuRenderer.items;

function menuFor(ctx, item) {
  ctx.addLongPress([item]);
  return names(itemsOf(item.tileRenderer.onLongPressCommand));
}

test("the settings offer exactly the known ids, in the default order", () => {
  assert.deepEqual(Array.from(load().visibleMenuEntryIds()), ALL);
});

test("without settings both menus are unchanged and every AxoTube entry has an id", () => {
  assert.deepEqual(menuFor(load(), tile()), DEFAULT_BUILT);
  assert.deepEqual(menuFor(load(), tile([native("Go to channel")])), [
    "Go to channel", "queue", "videoDetails", "playFromStart", "notInterested", "dontRecommendChannel",
  ]);
  assert.deepEqual(menuFor(load({}, true), tile([native("Go to channel")])), [
    "Go to channel", "queue", "videoDetails", "notInterested", "dontRecommendChannel",
    "audioMode", "sbHighlight", "sbUpvote", "sbDownvote",
  ]);
});

test("hidden entries are left out, YouTube's own entries never are", () => {
  const ctx = load({ longPressMenuHidden: ["queue", "play", "notInterested"] });
  assert.deepEqual(menuFor(ctx, tile()), ["watchLater", "saveToPlaylist", "videoDetails"]);
  assert.deepEqual(menuFor(ctx, tile([native("Not interested"), native("Play")])), [
    "Not interested", "Play", "videoDetails", "playFromStart",
  ]);
});

test("sorting moves AxoTube entries only, and a second pass changes nothing", () => {
  const ctx = load({ longPressMenuOrder: ["videoDetails", "gone", "queue", "videoDetails"], enableLongPressFeedbackFallback: false });
  const item = tile([native("A"), native("B")]);
  const expected = ["A", "B", "videoDetails", "queue", "playFromStart"];
  assert.deepEqual(menuFor(ctx, item), expected);
  assert.deepEqual(menuFor(ctx, item), expected);

  const mixed = [ctx.queueMenuItem({}), native("A"), ctx.videoDetailsMenuItem({})];
  ctx.arrangeMenuEntries(mixed);
  assert.deepEqual(names(mixed), ["videoDetails", "A", "queue"]);
});

test("lockup cards follow the settings too", () => {
  const ctx = load({ longPressMenuHidden: ["play"], longPressMenuOrder: ["queue"] });
  const card = lockup();
  ctx.addLongPress([card]);
  const command = card.lockupViewModel.rendererContext.commandContext.onLongPress.innertubeCommand;
  assert.deepEqual(names(itemsOf(command)), ["queue", "watchLater", "saveToPlaylist", "videoDetails"]);
});

test("with every entry hidden a tile gets no empty menu", () => {
  const ctx = load({ longPressMenuHidden: ALL });
  const item = tile();
  const card = lockup();
  ctx.addLongPress([item, card]);
  assert.equal(item.tileRenderer.onLongPressCommand, undefined);
  assert.equal(card.lockupViewModel.rendererContext.commandContext.onLongPress, undefined);
});

test("moving up swaps with the visible entry above, and the first one goes to the end", () => {
  const ctx = load({ longPressMenuHidden: ["watchLater"] });
  assert.deepEqual(Array.from(ctx.menuOrderAfterMoveUp("saveToPlaylist")).slice(0, 4), ["saveToPlaylist", "watchLater", "play", "queue"]);
  const wrapped = Array.from(ctx.menuOrderAfterMoveUp("play"));
  assert.equal(wrapped[wrapped.length - 1], "play");
  assert.deepEqual(wrapped.slice().sort(), ALL.slice().sort());
  assert.deepEqual(Array.from(ctx.menuOrderAfterMoveUp("unknown")), ALL);
});

test("damaged stored values fall back to the default menu", () => {
  assert.deepEqual(menuFor(load({ longPressMenuHidden: "queue", longPressMenuOrder: null }), tile()), DEFAULT_BUILT);
});
