const { blankSyntax } = require("../support/module-source.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (file) => blankSyntax(fs.readFileSync(path.join(ROOT, file), "utf8"));
const plain = (value) => JSON.parse(JSON.stringify(value));

// The real module on the real response pipeline, with YouTube's panel helpers stubbed.
function load() {
  const modals = [];
  const ctx = chrome47.createContext({
    console,
    configRead: () => false,
    t: (key) => key,
    debugLog() {},
    buttonItem: (title, icon, commands) => ({ title: title.title, icon: icon.icon, commands }),
    overlayPanelItemListRenderer: (rows) => rows,
    showModal: (header, rows, id) => modals.push({ header, rows, id }),
  });
  vm.runInContext(read("mods/shared/responsePipeline.js"), ctx);
  vm.runInContext(read("mods/features/playlistTileMenu.js"), ctx);
  return { ctx, modals };
}

const COVER = "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg";

function tile(select, extra) {
  return {
    tileRenderer: Object.assign(
      {
        onSelectCommand: select,
        header: { tileHeaderRenderer: { thumbnail: { thumbnails: [{ url: COVER }] } } },
        metadata: { tileMetadataRenderer: { title: { simpleText: "Mix" } } },
      },
      extra,
    ),
  };
}
const browse = (browseId) => ({ browseEndpoint: { browseId } });

function menuOf(ctx, item) {
  ctx.addPlaylistTileMenu(item.tileRenderer);
  const command = item.tileRenderer.onLongPressCommand;
  return command && command.showMenuCommand;
}
const commandsOf = (menu) =>
  plain(menu.menu.menuRenderer.items.map((i) => i.menuNavigationItemRenderer.navigationEndpoint));

test("a playlist tile gets Play and Open", () => {
  const { ctx } = load();
  const menu = menuOf(ctx, tile(browse("VLPL123")));
  assert.equal(menu.title.simpleText, "Mix");
  assert.deepEqual(commandsOf(menu), [
    { clickTrackingParams: null, watchEndpoint: { videoId: "dQw4w9WgXcQ", playlistId: "PL123" } },
    browse("VLPL123"),
  ]);
});

test("nested commands, webp covers and plain WL / LL ids are read", () => {
  const { ctx } = load();
  const nested = tile({ commandExecutorCommand: { commands: [{}, browse("VLPL9")] } });
  nested.tileRenderer.header.tileHeaderRenderer.thumbnail.thumbnails[0].url =
    "https://i.ytimg.com/vi_webp/abcdefghijk/mqdefault.webp";
  assert.deepEqual(commandsOf(menuOf(ctx, nested))[0].watchEndpoint, { videoId: "abcdefghijk", playlistId: "PL9" });
  for (const id of ["WL", "LL"]) {
    const menu = menuOf(ctx, tile({ clickTrackingParams: "x" }, { contentId: id }));
    assert.equal(commandsOf(menu)[0].watchEndpoint.playlistId, id);
  }
});

test("without a video in the cover there is only Open", () => {
  const { ctx } = load();
  const item = tile(browse("VLPL123"), { header: {} });
  assert.deepEqual(commandsOf(menuOf(ctx, item)), [browse("VLPL123")]);
});

test("videos, channels, topics and tiles with YouTube's own menu are left alone", () => {
  const { ctx } = load();
  const video = { watchEndpoint: { videoId: "VLabcdefghi" } };
  for (const item of [
    tile(video, { contentId: "VLabcdefghi" }),
    tile({ commandExecutorCommand: { commands: [video] } }, { contentId: "VLabcdefghi" }),
    tile({ reelWatchEndpoint: {} }, { contentId: "VLabcdefghi" }),
    tile(browse("UCabcdefghijklmnop")),
    tile(browse("FEsubscriptions")),
    tile(undefined, { contentId: "VLPL1" }),
  ]) {
    assert.equal(menuOf(ctx, item), undefined);
  }
  const own = { openPopupAction: {} };
  const withMenu = tile(browse("VLPL123"), { onLongPressCommand: own });
  menuOf(ctx, withMenu);
  assert.equal(withMenu.tileRenderer.onLongPressCommand, own);
});

test("tiles in shelves, tabs and reloaded grids are found, and none after destroy", () => {
  const { ctx } = load();
  const response = () => {
    const tiles = [tile(browse("VLPL1")), tile(browse("VLPL2")), tile(browse("VLPL3"))];
    const surface = (content) => ({ tvSurfaceContentRenderer: { content } });
    const root = {
      contents: {
        tvBrowseRenderer: {
          content: {
            tvSecondaryNavRenderer: {
              sections: [{ tvSecondaryNavSectionRenderer: { tabs: [
                { tabRenderer: { content: surface({ gridRenderer: { items: [tiles[0]] } }) } },
                { tabRenderer: { content: surface({ sectionListRenderer: { contents: [
                  { shelfRenderer: { content: { horizontalListRenderer: { items: [tiles[1]] } } } },
                ] } }) } },
              ] } }],
            },
          },
        },
      },
      onResponseReceivedActions: [{ reloadContinuationItemsCommand: { continuationItems: [tiles[2]] } }],
    };
    return { root, tiles };
  };
  const run = () => {
    const { root, tiles } = response();
    ctx.runSinglePassVisitors(root, { text: JSON.stringify(root) });
    return tiles.filter((item) => item.tileRenderer.onLongPressCommand).length;
  };
  assert.equal(run(), 0);
  ctx.initPlaylistTileMenu();
  ctx.initPlaylistTileMenu();
  assert.equal(run(), 3);
  ctx.destroyPlaylistTileMenu();
  assert.equal(run(), 0);
});

test("the menu is drawn as a panel that closes before the entry runs", () => {
  const { ctx, modals } = load();
  assert.equal(ctx.showPlaylistTileMenu({ contentId: "dQw4w9WgXcQ" }), false);
  assert.equal(modals.length, 0);
  // The command survives the JSON copies YouTube makes.
  assert.equal(ctx.showPlaylistTileMenu(plain(menuOf(ctx, tile(browse("VLPL123"))))), true);
  const [modal] = plain(modals);
  assert.deepEqual(modal.header, { title: "Mix", subtitle: "menu.playlist" });
  assert.deepEqual(modal.rows.map((row) => [row.title, row.icon]), [
    ["menu.playPlaylist", "PLAY_ARROW"],
    ["menu.openPlaylist", "PLAYLISTS"],
  ]);
  for (const row of modal.rows) {
    assert.deepEqual(row.commands[0], { signalAction: { signal: "POPUP_BACK" } });
    assert.equal(row.commands.length, 2);
  }
});
