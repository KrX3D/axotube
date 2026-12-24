// Runs the real hideWatchedExemptions.js, hideWatchedVideos.js and longPressMenu.js together.
const { blankSyntax, loadLockupHelper } = require("../support/module-source.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const LISTS = ["hideWatchedExemptPlaylists", "hideWatchedExemptChannelPages", "hideWatchedExemptChannelNames"];
const CHANNEL = "UCabcdefghijklmnopqrstuv";
const plain = (value) => JSON.parse(JSON.stringify(value));

function load(config = {}, hash = "#/") {
  const settings = Object.assign(
    { watchedVideosMode: "hide", hideWatchedVideosPages: [], hideWatchedVideosThreshold: 80, enableLongPress: true },
    config,
  );
  const toasts = [];
  let visitor = null;
  const ctx = chrome47.createContext({
    location: { hash },
    configRead: (key) => settings[key],
    configWrite: (key, value) => {
      settings[key] = value;
      return true;
    },
    t: (key, vars) => (vars ? `${key}:${vars.name}` : key),
    showToast: (title, text) => toasts.push(text),
    debugLog() {},
    MenuServiceItemRenderer: (text, serviceEndpoint) => ({
      menuServiceItemRenderer: { text: { runs: [{ text }] }, serviceEndpoint },
    }),
    queueMenuItem: () => ({}),
    longPressData: () => ({ showMenuCommand: { menu: { menuRenderer: { items: [] } } } }),
    isWatchPageActive: () => false,
    isAdItem: () => false,
    isUltraPerformance: () => false,
    ShelfRenderer: (title, items) => ({ shelfRenderer: { title, items } }),
    REMOVE_NODE: "REMOVE",
    registerNodeVisitor: (types, fn) => {
      visitor = fn;
    },
  });
  loadLockupHelper(ctx);
  for (const name of ["hideWatchedExemptions", "hideWatchedVideos", "longPressMenu"]) {
    const file = path.join(ROOT, "mods/features", `${name}.js`);
    vm.runInContext(blankSyntax(fs.readFileSync(file, "utf8")), ctx, { filename: file });
  }
  ctx.initHideWatchedVideosVisitor();
  return { ctx, settings, toasts, hides: (item) => visitor(item.tileRenderer || item.lockupViewModel) === "REMOVE" };
}

function tile(channel = "Some Channel", id = "vid1") {
  return {
    tileRenderer: {
      contentId: id,
      onSelectCommand: { watchEndpoint: { videoId: id } },
      header: {
        tileHeaderRenderer: {
          thumbnail: { thumbnails: [{ url: "a" }] },
          thumbnailOverlays: [{ thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched: 100 } }],
        },
      },
      metadata: {
        tileMetadataRenderer: {
          title: { simpleText: "Title" },
          lines: [{ lineRenderer: { items: [{ lineItemRenderer: { text: { simpleText: channel } } }] } }],
        },
      },
    },
  };
}

function lockup(channel) {
  return {
    lockupViewModel: {
      contentId: "vid2",
      contentImage: {
        thumbnailViewModel: { overlays: [{ thumbnailOverlayProgressBarViewModel: { startPercent: 100 } }] },
      },
      metadata: {
        lockupMetadataViewModel: {
          metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: channel } }] }] } },
        },
      },
    },
  };
}

function domTile(texts) {
  const classes = new Set();
  return {
    classList: { contains: (c) => classes.has(c), add: (c) => classes.add(c), remove: (c) => classes.delete(c) },
    querySelector: (sel) =>
      sel.includes("resume-playback") ? { getAttribute: (n) => (n === "data-percent-watched" ? "100" : null) } : null,
    querySelectorAll: () => texts.map((textContent) => ({ textContent })),
  };
}

const menuOf = (item) => item.tileRenderer.onLongPressCommand.showMenuCommand.menu.menuRenderer.items;
const switches = (item) =>
  menuOf(item)
    .map((entry) => entry.menuServiceItemRenderer && entry.menuServiceItemRenderer.serviceEndpoint.signalAction)
    .filter((signal) => signal && signal.customAction.action === "AXO_WATCHED_EXCEPTION")
    .map((signal) => plain(signal.customAction.parameters));

test("the exceptions are empty by default and watched videos are hidden", () => {
  const schema = JSON.parse(fs.readFileSync(path.join(ROOT, "config-schema.json"), "utf8"));
  for (const key of LISTS) assert.deepEqual(schema.defaults[key], []);
  assert.equal(load().hides(tile()), true);
});

test("a playlist keeps its watched videos on its own page only", () => {
  const config = { hideWatchedExemptPlaylists: ["PL123 | Workout"] };
  assert.equal(load(config, "#/browse?c=VLPL123").hides(tile()), false);
  assert.equal(load(config, "#/browse?c=VLPL999").hides(tile()), true);
  assert.equal(load(config, "#/").hides(tile()), true);
  assert.equal(load({ hideWatchedExemptPlaylists: ["VLPL123"] }, "#/browse?c=VLPL123").hides(tile()), false);
});

test("a channel page keeps its watched videos on its own page only", () => {
  const config = { hideWatchedExemptChannelPages: [CHANNEL] };
  assert.equal(load(config, `#/browse?c=${CHANNEL}`).hides(tile()), false);
  assert.equal(load(config, "#/browse?c=FEsubscriptions").hides(tile()), true);
});

test("a channel keeps its watched videos on every page, as tile and as lockup", () => {
  const h = load({ hideWatchedExemptChannelNames: ["some channel"] }, "#/browse?c=FEsubscriptions");
  assert.equal(h.hides(tile("Some Channel")), false);
  assert.equal(h.hides(lockup("Some Channel")), false);
  assert.equal(h.hides(tile("Other")), true);
  assert.equal(h.hides(lockup("Other")), true);
  assert.equal(h.ctx.hideVideo([tile("Some Channel"), tile("Other")]).length, 1);
});

test("the Rewatch row leaves videos of an exempt channel where they are", () => {
  const h = load({ hideWatchedExemptChannelNames: ["Some Channel"], separateWatchedShelf: true });
  const shelves = [{ shelfRenderer: { items: [tile("Some Channel", "a"), tile("Other", "b")] } }];
  h.ctx.applySeparateWatchedShelf(shelves, null, { isHome: true });
  assert.deepEqual(plain(shelves[0].shelfRenderer.items.map((i) => i.tileRenderer.contentId)), ["a"]);
  assert.deepEqual(plain(shelves[1].shelfRenderer.items.map((i) => i.tileRenderer.contentId)), ["b"]);
});

test("dim mode follows the same exceptions", () => {
  const dimmed = (config, hash, texts) => {
    const el = domTile(texts);
    load({ watchedVideosMode: "dim", ...config }, hash).ctx.scanWatchedTiles({ querySelectorAll: () => [el] });
    return el.classList.contains("axo-watched-tile");
  };
  const texts = ["Title", "Some Channel", "3 views"];
  assert.equal(dimmed({}, "#/", texts), true);
  assert.equal(dimmed({ hideWatchedExemptChannelNames: ["Some Channel"] }, "#/", texts), false);
  assert.equal(dimmed({ hideWatchedExemptChannelNames: ["Some Channel"] }, "#/", ["Title", "Some Channel • 3 views"]), false);
  assert.equal(dimmed({ hideWatchedExemptChannelNames: ["Title"] }, "#/", texts), true, "the title is not a channel");
  assert.equal(dimmed({ hideWatchedExemptPlaylists: ["PL123"] }, "#/browse?c=VLPL123", texts), false);
});

test("the long-press menu offers the open page and the channel", () => {
  const params = (hash) => {
    const item = tile();
    load({}, hash).ctx.addLongPress([item]);
    return switches(item).map((p) => [p.kind, p.id, p.keep]);
  };
  assert.deepEqual(params("#/"), [["channel", "Some Channel", true]]);
  assert.deepEqual(params("#/browse?c=VLPL123"), [["playlist", "PL123", true], ["channel", "Some Channel", true]]);
  assert.deepEqual(params(`#/browse?c=${CHANNEL}`), [["channelPage", CHANNEL, true]]);
});

test("an existing menu gets the switch once, and none while watched videos are off", () => {
  const item = tile();
  item.tileRenderer.onLongPressCommand = { showMenuCommand: { menu: { menuRenderer: { items: [] } } } };
  const h = load();
  h.ctx.addLongPress([item]);
  h.ctx.addLongPress([item]);
  assert.equal(switches(item).length, 1);
  const off = tile();
  load({ watchedVideosMode: "off" }).ctx.addLongPress([off]);
  assert.deepEqual(switches(off), []);
});

test("switching stores the exception with its title and takes it back", () => {
  const h = load({}, "#/browse?c=VLPL123");
  const playlistTile = {
    tileRenderer: {
      onSelectCommand: { browseEndpoint: { browseId: "VLPL123" } },
      metadata: { tileMetadataRenderer: { title: { runs: [{ text: "Workout" }] } } },
    },
  };
  const item = tile();
  h.ctx.addLongPress([playlistTile, item]);
  const [keep] = switches(item);
  assert.equal(h.ctx.setWatchedException(keep), true);
  assert.equal(h.ctx.setWatchedException(keep), true);
  assert.deepEqual(plain(h.settings.hideWatchedExemptPlaylists), ["PL123 | Workout"], "an outdated menu changes nothing");
  assert.equal(h.hides(tile()), false);

  const again = tile();
  h.ctx.addLongPress([again]);
  const [stop] = switches(again);
  assert.equal(stop.keep, false);
  h.ctx.setWatchedException(stop);
  assert.deepEqual(plain(h.settings.hideWatchedExemptPlaylists), []);
  assert.deepEqual(h.toasts.map((text) => text.split(":")[0]), [
    "toasts.watchedExceptionAdded",
    "toasts.watchedExceptionAdded",
    "toasts.watchedExceptionRemoved",
  ]);
  assert.equal(h.ctx.setWatchedException(null), false);
});

test("the settings list has every exception, and the open page until it is one", () => {
  const h = load({ hideWatchedExemptChannelNames: ["A"], hideWatchedExemptPlaylists: ["PL1 | One"] }, "#/browse?c=VLPL2");
  const rows = () => plain(h.ctx.listWatchedExceptions()).map((e) => [e.kind, e.value, e.title, e.stored]);
  assert.deepEqual(rows(), [
    ["playlist", "PL2", "PL2", false],
    ["playlist", "PL1 | One", "One", true],
    ["channel", "A", "A", true],
  ]);
  h.settings.hideWatchedExemptPlaylists.push("PL2");
  assert.equal(rows().filter((row) => !row[3]).length, 0);
});
