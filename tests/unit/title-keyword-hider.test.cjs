// Runs titleKeywordHider.js through the real response pipeline.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const FILES = [
  "mods/shared/responsePipeline.js",
  "mods/shared/lockupHelper.js",
  "mods/features/titleKeywordHider.js",
];
const SETTINGS = JSON.parse(fs.readFileSync(path.join(ROOT, "settings/ads.json"), "utf8"));
const BUILT_IN = SETTINGS.hiddenTitleKeywords.default;

function load(settings = {}) {
  const config = { enableKeywordHider: true, hiddenTitleKeywords: BUILT_IN, ...settings };
  const errors = [];
  const ctx = chrome47.createContext({
    console: { error: (...args) => errors.push(args), warn() {}, log() {} },
    window: {},
    setTimeout() {},
    scheduleTimeout() {},
    setPipelineMetricsState() {},
    debugLog() {},
    configRead: (key) => config[key],
  });
  for (const file of FILES) {
    let src = fs.readFileSync(path.join(ROOT, file), "utf8");
    for (const re of [BLANK_IMPORT, BLANK_EXPORT_LIST, BLANK_EXPORT]) src = src.replace(re, blank);
    vm.runInContext(src, ctx, { filename: file });
  }
  vm.runInContext("installResponsePipeline([]); initTitleKeywordHider();", ctx);
  const run = (expr, value) => {
    ctx.input = JSON.stringify(value);
    const out = JSON.parse(vm.runInContext(`JSON.stringify(${expr})`, ctx));
    assert.deepEqual(errors, []);
    return out;
  };
  return {
    config,
    parse: (value) => run("JSON.parse(input)", value),
    match: (title, list) =>
      run("(function (v) { return matchingKeyword(v[0], prepareKeywords(v[1])); })(JSON.parse(input))", [title, list]),
    stop: () => vm.runInContext("destroyTitleKeywordHider();", ctx),
  };
}

const tile = (title, contentType) => ({
  tileRenderer: { contentType, metadata: { tileMetadataRenderer: { title: { simpleText: title } } } },
});
const lockup = (title, contentType) => ({
  lockupViewModel: { contentType, metadata: { lockupMetadataViewModel: { title: { content: title } } } },
});
const grid = (items) => ({ continuationContents: { gridContinuation: { items } } });
const row = (items) => ({ shelfRenderer: { title: "Row", content: { horizontalListRenderer: { items } } } });
const page = (contents) => ({ contents: { sectionListRenderer: { contents } } });
// Drops the undefined contentType, as JSON does.
const plain = (value) => JSON.parse(JSON.stringify(value));

test("keywords match as described in the setting", () => {
  const { match } = load();
  const cases = [
    ["My AI Voice Narration", BUILT_IN, "ai voice"],
    ["Top 5 AI  Videos", BUILT_IN, "ai video"],
    ["(AI-Generated) trailer", BUILT_IN, "ai-generated"],
    ["Thai voice lessons", BUILT_IN, ""],
    ["Dubai story, then an AI story", BUILT_IN, "ai story"],
    ["Travel Thailand", ["ai"], ""],
    ["What he said", ["ai"], ""],
    ["Is AI, really?", ["ai"], "ai"],
    ["\u00c4ai", ["ai"], ""],
    ["My Reactions", ["reaction"], "reaction"],
    ["Overreaction", ["reaction"], "reaction"],
    ["C++ (basics)", ["c++"], "c++"],
    ["\u732b\u306e\u5e83\u544a\u3067\u3059", ["\u5e83\u544a"], "\u5e83\u544a"],
    ["Anything", ["", "   "], ""],
    ["", BUILT_IN, ""],
  ];
  for (const [title, list, expected] of cases) assert.equal(match(title, list), expected, `${title} / ${list}`);
});

test("matching videos go from every card type, others stay", () => {
  const h = load();
  const keep = tile("Cooking pasta");
  const hidden = [
    tile("AI voice story"),
    tile("AI voice story", "TILE_CONTENT_TYPE_VIDEO"),
    lockup("AI voice story", "LOCKUP_CONTENT_TYPE_SHORT"),
    { tileRenderer: { metadata: { tileMetadataRenderer: { title: { runs: [{ text: "AI " }, { text: "voice" }] } } } } },
    { videoRenderer: { title: { runs: [{ text: "AI voice" }] } } },
    { gridVideoRenderer: { title: { simpleText: "AI voice" } } },
    { compactVideoRenderer: { title: { simpleText: "AI voice" } } },
  ];
  for (const item of hidden) {
    assert.deepEqual(h.parse(grid([keep, item, item, keep])), plain(grid([keep, keep])), JSON.stringify(item));
  }
});

test("channel, playlist and untitled cards stay", () => {
  const h = load();
  const input = grid([
    tile("AI voice", "TILE_CONTENT_TYPE_CHANNEL"),
    lockup("AI voice", "LOCKUP_CONTENT_TYPE_PLAYLIST"),
    { tileRenderer: { contentId: "a" } },
  ]);
  assert.deepEqual(h.parse(input), plain(input));
});

test("a row left without videos goes, mixed and already empty rows stay", () => {
  const h = load();
  const ai = tile("AI video");
  const keep = tile("Cooking");
  assert.deepEqual(
    h.parse(page([row([ai, ai]), row([ai, keep]), row([])])),
    plain(page([row([keep]), row([])])),
  );
});

test("off by default; switch and list apply without a restart, an empty list hides nothing", () => {
  assert.equal(SETTINGS.enableKeywordHider.default, false);
  const h = load({ enableKeywordHider: false });
  const input = plain(grid([tile("AI video"), tile("My reaction")]));
  assert.deepEqual(h.parse(input), input);
  h.config.enableKeywordHider = true;
  assert.deepEqual(h.parse(input), plain(grid([tile("My reaction")])));
  h.config.hiddenTitleKeywords = ["reaction"];
  assert.deepEqual(h.parse(input), plain(grid([tile("AI video")])));
  h.config.hiddenTitleKeywords = [];
  assert.deepEqual(h.parse(input), input);
  h.config.hiddenTitleKeywords = BUILT_IN;
  h.stop();
  assert.deepEqual(h.parse(input), input);
});
