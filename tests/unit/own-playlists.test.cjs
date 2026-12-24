// The user's playlists in the long-press menu. Runs the real ownPlaylists.js and
// getExistingMenuItems from longPressMenu.js; only YouTube and the config are stubs.
const { blankSyntax, loadLockupHelper } = require("../support/module-source.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (file) => blankSyntax(fs.readFileSync(path.join(ROOT, file), "utf8"));
const VIDEO = "dQw4w9WgXcQ";
const plain = (value) => JSON.parse(JSON.stringify(value));
const flush = () => new Promise((resolve) => setImmediate(resolve));

const playlistTile = (id, title) => ({
  tileRenderer: {
    onSelectCommand: { browseEndpoint: { browseId: "VL" + id } },
    metadata: { tileMetadataRenderer: { title: { simpleText: title } } },
  },
});
const library = (...tiles) => ({ contents: { gridRenderer: { items: tiles } } });
const ABC = library(playlistTile("PLa", "A"), playlistTile("PLb", "B"), playlistTile("PLc", "C"));

function load({ config = {}, response = ABC, hash = "#/", client = true } = {}) {
  const env = {
    config: { enableLongPress: true, longPressShowPlaylists: true, ...config },
    response,
    requests: [],
    toasts: [],
    timers: [],
    errors: [],
  };
  const innerTube = {
    fetch: (request) => {
      env.requests.push(plain(request));
      return {
        subscribe: (next, fail) => (env.response instanceof Error ? fail(env.response) : next(env.response)),
      };
    },
  };
  // The app's container: get() returns the instance, mappings only the provider.
  const container = { mappings: new Map(), get: (name) => (name === "KabukiInnerTubeClient" ? innerTube : null) };
  const ctx = vm.createContext({
    console: { warn() {} },
    window: { _yttv: client ? { other: null, app: container } : {}, location: { hash } },
    configRead: (key) => env.config[key],
    t: (key, vars) => (vars ? key + ":" + vars.name : key),
    debugLog() {},
    reportNonFatal: (_where, err) => env.errors.push(err),
    scheduleTimeout: (fn, ms) => {
      const timer = { fn, ms, cancelled: false };
      env.timers.push(timer);
      return () => { timer.cancelled = true; };
    },
    showToast: (_title, text) => env.toasts.push(text),
    MenuServiceItemRenderer: (text, serviceEndpoint) => ({
      menuServiceItemRenderer: { text: { runs: [{ text }] }, serviceEndpoint },
    }),
  });
  env.window = ctx.window;
  env.container = container;
  loadLockupHelper(ctx);
  vm.runInContext(read("mods/features/longPressMenu.js"), ctx);
  vm.runInContext(read("mods/features/ownPlaylists.js"), ctx);
  return Object.assign(env, { api: ctx });
}

const entry = (text, serviceEndpoint) => ({ menuServiceItemRenderer: { text: { runs: [{ text }] }, serviceEndpoint } });
const queueEntry = (watchEndpoint = {}) =>
  entry("queue", {
    playlistEditEndpoint: {
      customAction: {
        action: "ADD_TO_QUEUE",
        parameters: {
          tileRenderer: { contentId: VIDEO, onSelectCommand: { watchEndpoint: { videoId: VIDEO, ...watchEndpoint } } },
        },
      },
    },
  });
const saveEntry = () => ({
  menuNavigationItemRenderer: {
    text: { runs: [{ text: "save" }] },
    navigationEndpoint: { addToPlaylistEndpoint: { videoId: VIDEO } },
  },
});
const menu = (items, contentId = VIDEO) => ({ showMenuCommand: { contentId, menu: { menuRenderer: { items } } } });
const labels = (cmd) =>
  cmd.showMenuCommand.menu.menuRenderer.items.map(
    (item) => (item.menuServiceItemRenderer || item.menuNavigationItemRenderer).text.runs[0].text,
  );
const open = (env, cmd = menu([saveEntry(), queueEntry()])) => {
  env.api.applyOwnPlaylistEntries(cmd);
  assert.deepEqual(env.errors, []);
  return labels(cmd);
};
const named = (...names) => names.map((name) => "menu.addToNamedPlaylist:" + name);

test("each playlist is one entry, right below Save to playlist", async () => {
  const env = load();
  await env.api.loadOwnPlaylists();
  const cmd = menu([saveEntry(), queueEntry()]);
  assert.deepEqual(open(env, cmd), ["save", ...named("A", "B", "C"), "queue"]);
  assert.deepEqual(
    plain(cmd.showMenuCommand.menu.menuRenderer.items[1].menuServiceItemRenderer.serviceEndpoint.playlistEditEndpoint),
    { customAction: { action: "AXO_ADD_TO_PLAYLIST", parameters: { playlistId: "PLa", videoId: VIDEO, name: "A" } } },
  );
});

test("opening the same menu again rebuilds the entries, and switching off removes them", async () => {
  const env = load();
  await env.api.loadOwnPlaylists();
  const cmd = menu([saveEntry(), queueEntry()]);
  open(env, cmd);
  env.config.longPressPlaylistIds = ["PLb"];
  assert.deepEqual(open(env, cmd), ["save", ...named("B"), "queue"]);
  env.config.longPressShowPlaylists = false;
  assert.deepEqual(open(env, cmd), ["save", "queue"]);
});

test("off means no request and an untouched menu", () => {
  for (const config of [{ longPressShowPlaylists: false }, { enableLongPress: false }]) {
    const env = load({ config });
    assert.deepEqual(open(env), ["save", "queue"]);
    assert.deepEqual(env.requests, []);
  }
});

test("selection and order apply; none picked or none left means all", async () => {
  const env = load({ config: { longPressPlaylistOrder: ["PLc", "PLgone", "PLa"] } });
  await env.api.loadOwnPlaylists();
  assert.deepEqual(open(env), ["save", ...named("C", "A", "B"), "queue"]);
  env.config.longPressPlaylistIds = ["PLa", "PLc"];
  assert.deepEqual(open(env), ["save", ...named("C", "A"), "queue"]);
  env.config.longPressPlaylistIds = ["PLgone"];
  assert.deepEqual(open(env), ["save", ...named("C", "A", "B"), "queue"]);
});

test("the menu shows at most 15 playlists, not counting the current one", async () => {
  const tiles = Array.from({ length: 20 }, (_, i) => playlistTile("PL" + i, "P" + i));
  const env = load({ response: library(...tiles) });
  await env.api.loadOwnPlaylists();
  const shown = open(env, menu([queueEntry({ playlistId: "PL0" })]));
  assert.deepEqual(shown.slice(1), named(...Array.from({ length: 15 }, (_, i) => "P" + (i + 1))));
});

test("the playlist the video is in is left out", async () => {
  const fromTile = load();
  await fromTile.api.loadOwnPlaylists();
  assert.deepEqual(open(fromTile, menu([queueEntry({ playlistId: "PLb" })])), ["queue", ...named("A", "C")]);

  const fromPage = load({ hash: "#/browse?c=VLPLb&x=1" });
  await fromPage.api.loadOwnPlaylists();
  assert.deepEqual(open(fromPage), ["save", ...named("A", "C"), "queue"]);
});

test("a video menu without Add to Queue works; playlist, channel and settings menus stay as they are", async () => {
  const env = load();
  await env.api.loadOwnPlaylists();
  assert.deepEqual(open(env, menu([saveEntry()])), ["save", ...named("A", "B", "C")]);
  assert.deepEqual(open(env, menu([entry("x", {})], "PLa")), ["x"]);
  assert.deepEqual(open(env, menu([entry("x", {})], "UCuAXFkgsw1L7xaCfnd5JJOw")), ["x"]);

  const items = [{ compactLinkRenderer: { title: { simpleText: "Row" }, serviceEndpoint: {} } }];
  env.api.applyOwnPlaylistEntries({
    openPopupAction: { popup: { overlayPanelRenderer: { content: { overlayPanelItemListRenderer: { items } } } } },
  });
  assert.equal(items.length, 1);
  assert.deepEqual(env.errors, []);
});

test("playlists are read from tiles and lockups; mixes, Watch Later and duplicates are not", () => {
  const { api } = load();
  const lockup = {
    lockupViewModel: {
      metadata: { lockupMetadataViewModel: { title: { content: "Lockup" } } },
      rendererContext: {
        commandContext: { onTap: { innertubeCommand: { browseEndpoint: { browseId: "VLPLl" } } } },
      },
    },
  };
  const found = api.extractPlaylists(
    library(playlistTile("PLa", "A"), playlistTile("PLa", "Again"), playlistTile("RDx", "Mix"), playlistTile("WL", "Later"), lockup, {
      parameters: playlistTile("PLcopy", "Copy in a menu entry"),
    }),
  );
  assert.deepEqual(plain(found), [
    { playlistId: "PLa", title: "A" },
    { playlistId: "PLl", title: "Lockup" },
  ]);
});

test("a failed or empty answer keeps the last list", async () => {
  const env = load();
  await env.api.loadOwnPlaylists();
  for (const response of [new Error("offline"), {}]) {
    env.response = response;
    assert.equal((await env.api.loadOwnPlaylists()).length, 3);
  }
});

test("saving sends the edit and names the playlist in the message", async () => {
  const env = load({ response: { status: "STATUS_SUCCEEDED" } });
  const target = { playlistId: "PLa", videoId: VIDEO, name: "A" };
  assert.equal(await env.api.addToOwnPlaylist(target), true);
  assert.deepEqual(env.requests, [
    {
      path: "/youtubei/v1/browse/edit_playlist",
      payload: { playlistId: "PLa", actions: [{ addedVideoId: VIDEO, action: "ACTION_ADD_VIDEO" }] },
    },
  ]);
  for (const response of [{ status: "STATUS_FAILED" }, new Error("offline")]) {
    env.response = response;
    assert.equal(await env.api.addToOwnPlaylist(target), false);
  }
  assert.deepEqual(env.toasts, ["toasts.playlistSaved:A", "toasts.playlistSaveFailed:A", "toasts.playlistSaveFailed:A"]);
});

test("the warm-up waits for YouTube's client, retries an empty answer, and stops on destroy", async () => {
  const env = load({ client: false, response: {} });
  env.api.initOwnPlaylists();
  assert.deepEqual(env.timers.map((timer) => timer.ms), [1000]);
  assert.equal(env.requests.length, 0);

  env.window._yttv = { app: env.container };
  env.timers[0].fn();
  await flush();
  assert.equal(env.requests.length, 1);
  const retry = env.timers[env.timers.length - 1];
  assert.equal(retry.ms, 4000);
  env.api.destroyOwnPlaylists();
  assert.equal(retry.cancelled, true);
});

// ── Settings panels ─────────────────────────────────────────────────────────

function loadNodes(all, picked) {
  const ctx = vm.createContext({
    t: (key) => key,
    getOwnPlaylists: () => all,
    getPickedPlaylists: () => picked,
    loadOwnPlaylists: () => Promise.resolve(all),
    submenu: (name, icon, options, menuHeader, refresh) => ({ name, icon, options, menuHeader, refresh }),
    heading: (title, subtitle) => ({ title, subtitle }),
  });
  vm.runInContext(read("mods/ui/settings/playlistNodes.js"), ctx);
  return ctx.longPressPlaylistNodes();
}

test("moving a playlist up swaps it with the picked one above; the others keep their place", () => {
  const all = ["PLa", "PLb", "PLc"].map((id) => ({ playlistId: id, title: id }));
  const [pick, order] = loadNodes(all, [all[0], all[2]]);
  assert.equal(pick.arrayToEdit, "longPressPlaylistIds");
  assert.deepEqual(plain(pick.options.map((row) => row.value)), ["PLa", "PLb", "PLc"]);
  assert.deepEqual(plain(order.options.map((row) => row.actionParams)), [
    { key: "longPressPlaylistOrder", valName: "rawValue", value: ["PLa", "PLb", "PLc"], index: 0 },
    { key: "longPressPlaylistOrder", valName: "rawValue", value: ["PLc", "PLb", "PLa"], index: 0 },
  ]);
});

test("a panel opened before the playlists are there fills itself, and only redraws on a change", async () => {
  const all = [];
  const [pick] = loadNodes(all, all);
  assert.equal(pick.options[0].text, "settings.longPressPlaylists.loading");
  let redraws = 0;
  pick.refresh(() => { redraws += 1; });
  all.push({ playlistId: "PLa", title: "A" });
  await flush();
  assert.equal(redraws, 1);
  assert.equal(pick.options[0].value, "PLa");
  pick.refresh(() => { redraws += 1; });
  await flush();
  assert.equal(redraws, 1);
});
