// Runs the real feature behind the real response pipeline, in a Chromium 47 like context.
const { blankSyntax, loadLockupHelper } = require("../support/module-source.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (rel) => blankSyntax(fs.readFileSync(path.join(ROOT, rel), "utf8"));
const vid = (id) => id.padEnd(11, "_");

function setup({ on = true, hash = "#/browse?c=FEsubscriptions" } = {}) {
  const config = { mergeSubscriptionRows: on };
  const ctx = chrome47.createContext({
    configRead: (key) => config[key],
    nativeJSONStringify: JSON.stringify,
    location: { hash },
    debugLog() {},
    window: {},
  });
  loadLockupHelper(ctx);
  const load = (rel, tail) => vm.runInContext(`(function () {\n${read(rel)}\n${tail}\n})();`, ctx, { filename: rel });
  load("mods/features/ads/rules.js", "Object.assign(globalThis, { isShortsItem, optionalShelfKind, shelfTitle });");
  load("mods/shared/responsePipeline.js", `Object.assign(globalThis, { registerNodeVisitor, registerResponseHook, REMOVE_NODE,
    parse: function (value) { return installResponsePipeline([])(JSON.stringify(value)); } });`);
  load("mods/features/mergeSubscriptionRows.js", `Object.assign(globalThis, { init: initMergeSubscriptionRows,
    destroy: destroyMergeSubscriptionRows, tileAgeSeconds });`);
  ctx.init();
  return { ctx, config, parse: ctx.parse };
}

const tile = (id, age) => ({
  tileRenderer: {
    contentId: vid(id),
    onSelectCommand: { watchEndpoint: { videoId: vid(id) } },
    metadata: { tileMetadataRenderer: { lines: [
      { lineRenderer: { items: [{ lineItemRenderer: { text: { simpleText: "Channel" } } }] } },
      { lineRenderer: { items: [{ lineItemRenderer: { text: { runs: [{ text: age || "12 watching" }] } } }] } },
    ] } },
  },
});
const channel = (id) => ({ tileRenderer: { contentId: "UC" + id.padEnd(22, "x"), onSelectCommand: { browseEndpoint: {} } } });
const short = (id) => ({ tileRenderer: { contentId: vid(id), onSelectCommand: { reelWatchEndpoint: { videoId: vid(id) } } } });
const row = (items, title) => ({
  shelfRenderer: Object.assign({ content: { horizontalListRenderer: { items, selectedIndex: 1, continuations: [{}] } } }, title ? { title: { simpleText: title } } : {}),
});
const page = (rows, { more = true, id = "FEsubscriptions", at = "contents" } = {}) => {
  const list = { contents: rows };
  if (more) list.continuations = [{ nextContinuationData: { continuation: "t" } }];
  const out = { responseContext: { serviceTrackingParams: id ? [{ params: [{ key: "browse_id", value: id }] }] : [] } };
  const surface = { content: { sectionListRenderer: list } };
  if (at === "contents") out.contents = { tvBrowseRenderer: { content: { tvSurfaceContentRenderer: surface } } };
  else if (at === "nav") {
    out.contents = { tvBrowseRenderer: { content: { tvSecondaryNavRenderer: { sections: [{ tvSecondaryNavSectionRenderer: {
      tabs: [{ tabRenderer: { title: "A" } }, { tabRenderer: { title: "All", selected: true, content: { tvSurfaceContentRenderer: surface } } }],
    } }] } } } };
  } else if (at === "tab") out.continuationContents = { tvSurfaceContentContinuation: surface };
  else out.continuationContents = { sectionListContinuation: list };
  return out;
};
const listIn = (r) => {
  if (r.continuationContents) {
    const c = r.continuationContents;
    return c.sectionListContinuation || c.tvSurfaceContentContinuation.content.sectionListRenderer;
  }
  const content = r.contents.tvBrowseRenderer.content;
  const surface = content.tvSurfaceContentRenderer ||
    content.tvSecondaryNavRenderer.sections[0].tvSecondaryNavSectionRenderer.tabs[1].tabRenderer.content.tvSurfaceContentRenderer;
  return surface.content.sectionListRenderer;
};
const ids = (r) => Array.from(listIn(r).contents || [], (s) =>
  s.shelfRenderer ? Array.from(s.shelfRenderer.content.horizontalListRenderer.items, (i) => i.tileRenderer.contentId.replace(/_+$/, "")).join(" ") : "?");
const cont = (rows, opts) => page(rows, Object.assign({ at: "cont" }, opts));

test("pools all rows, removes repeats, sorts newest first and fills rows of three", () => {
  const { parse } = setup();
  const input = page([
    row([tile("d3", "3 days ago"), tile("h2", "2 hours ago"), tile("w1", "1 week ago"), tile("d1", "1 day ago")], "Most relevant"),
    row([tile("m5", "5 minutes ago"), tile("h2", "2 hours ago")]),
    row([tile("d1", "1 day ago")]),
    row([tile("w2", "Streamed 2 weeks ago")]),
  ], { more: false });
  const out = parse(input);
  assert.deepEqual(ids(out), ["m5 h2 d1", "d3 w1 w2"]);
  for (const s of listIn(out).contents) {
    assert.equal(s.shelfRenderer.title, undefined, "the relevance heading is not repeated");
    const list = s.shelfRenderer.content.horizontalListRenderer;
    assert.equal(list.selectedIndex, 0);
    assert.equal(list.totalItemCount, 3);
    assert.equal(list.continuations, undefined);
  }
});

test("videos older than the loaded rows wait for the next response, and none is lost", () => {
  const { parse } = setup();
  const first = parse(page([
    row([tile("d5", "5 days ago"), tile("h1", "1 hour ago"), tile("d3", "3 days ago"), tile("w3", "3 weeks ago")], "Most relevant"),
    row([tile("h2", "2 hours ago"), tile("h3", "3 hours ago")]),
    row([tile("d1", "1 day ago")]),
  ]));
  assert.deepEqual(ids(first), ["h1 h2 h3"]);
  const second = parse(cont([row([tile("d2", "2 days ago"), tile("d3", "3 days ago")]), row([tile("d4", "4 days ago")])]));
  assert.deepEqual(ids(second), ["d1 d2 d3"]);
  const last = parse(cont([row([tile("d6", "6 days ago")])], { more: false }));
  assert.deepEqual(ids(last), ["d4 d5 d6", "w3"]);
});

test("a last response without rows still shows the held videos", () => {
  for (const last of [cont([], { more: false }), cont(undefined, { more: false })]) {
    const { parse } = setup();
    parse(page([row([tile("a", "1 hour ago"), tile("b", "9 days ago"), tile("c", "8 days ago"), tile("e", "7 days ago")]), row([tile("d", "2 hours ago")])]));
    assert.deepEqual(ids(parse(last)), ["c b"]);
  }
});

test("a response that can load more is never left without rows", () => {
  const { parse } = setup();
  assert.deepEqual(ids(parse(page([row([tile("a", "1 hour ago")])]))), ["a"]);
  assert.deepEqual(ids(parse(cont([row([tile("a", "1 hour ago")])]))), ["a"], "only repeats: left as it came");
  assert.deepEqual(ids(parse(cont([row([tile("a", "1 hour ago")])], { more: false }))), [], "the last one may be empty");
});

test("opening the page again starts over", () => {
  const { parse } = setup();
  const open = () => ids(parse(page([row([tile("a", "1 hour ago"), tile("b", "2 hours ago"), tile("c", "3 hours ago")])])));
  assert.deepEqual(open(), ["a b c"]);
  assert.deepEqual(open(), ["a b c"]);
});

test("Shorts and channel rows keep their place and tiles", () => {
  const { parse } = setup();
  const out = parse(page([
    row([tile("b", "2 days ago")], "Most relevant"),
    row([short("s1"), short("s2")], "Shorts"),
    row([tile("a", "1 day ago")]),
    row([channel("one")], "Channels"),
    row([tile("c", "3 days ago"), tile("d", "4 days ago")]),
  ], { more: false }));
  assert.deepEqual(ids(out).map((r) => r.slice(0, 5)), ["a b c", "s1 s2", "d", "UCone"]);
});

test("a heading shared by all feed rows is kept, different headings are dropped", () => {
  const titles = (a, b) => {
    const out = setup().parse(page([row([tile("a", "1 day ago")], "Most relevant"), row([tile("b", "2 days ago")], a), row([tile("c", "3 days ago")], b)], { more: false }));
    return Array.from(listIn(out).contents, (s) => s.shelfRenderer.title && s.shelfRenderer.title.simpleText);
  };
  assert.deepEqual(titles("Latest", "Latest"), ["Latest"]);
  assert.deepEqual(titles("Today", "Yesterday"), [undefined]);
});

test("unreadable ages keep YouTube's order and hold nothing back", () => {
  const { parse } = setup();
  const out = parse(page([row(["a", "b", "c", "d"].map((id) => tile(id, "il y a 3 jours"))), row([tile("b"), tile("e")])], { more: true }));
  assert.deepEqual(ids(out), ["a b c"]);
  assert.deepEqual(ids(parse(cont([row([tile("f")])], { more: false }))), ["d e f"]);
});

test("a tile without an age stays next to the one before it", () => {
  const { parse } = setup();
  const out = parse(page([row([tile("x", "3 days ago")], "Most relevant"), row([tile("live"), tile("a", "1 day ago")]), row([tile("live2"), tile("b", "4 days ago")])], { more: false }));
  assert.deepEqual(ids(out), ["live a live2", "x b"]);
});

test("reads English and German ages on both card types", () => {
  const { ctx } = setup();
  const age = (text) => ctx.tileAgeSeconds(tile("a", text));
  assert.equal(age("1 minute ago"), 60);
  assert.equal(age("2 months ago"), 5184000);
  assert.equal(age("3 mo ago"), 7776000);
  assert.equal(age("1.2K views • 4 hours ago"), 14400);
  assert.equal(age("vor 22 Stunden"), 79200);
  assert.equal(age("Vor 3 Monaten gestreamt"), 7776000);
  assert.equal(age("vor 1\u00a0Jahr"), 31536000);
  assert.equal(age("12 watching"), null);
  assert.equal(ctx.tileAgeSeconds({ lockupViewModel: { metadata: { lockupMetadataViewModel: { metadata: { contentMetadataViewModel: {
    metadataRows: [{ metadataParts: [{ text: { content: "5K views" } }, { text: { content: "2 days ago" } }] }] } } } } } }), 172800);
});

test("only Subscriptions is touched, and nothing while the setting is off", () => {
  const rows = () => [row([tile("b", "2 days ago")]), row([tile("a", "1 day ago")])];
  const untouched = ["b", "a"];
  assert.deepEqual(ids(setup({ on: false }).parse(page(rows()))), untouched);
  assert.deepEqual(ids(setup().parse(page(rows(), { id: "FEwhat_to_watch" }))), untouched);
  assert.deepEqual(ids(setup({ hash: "#/" }).parse(page(rows(), { id: "" }))), untouched);
  assert.deepEqual(ids(setup().parse(page(rows(), { id: "", more: false }))), ["a b"], "unnamed: the open page counts");
  assert.deepEqual(ids(setup().parse(cont(rows()))), untouched, "continuation of a feed not seen from the start");
});

test("a channel tab without a page name is left alone, also when it loads more", () => {
  const { parse } = setup();
  const rows = () => [row([tile("b", "2 days ago")]), row([tile("a", "1 day ago")])];
  parse(page(rows(), { at: "nav" }));
  assert.deepEqual(ids(parse(page(rows(), { at: "tab", id: "" }))), ["b", "a"]);
  assert.deepEqual(ids(parse(cont(rows(), { id: "" }))), ["b", "a"]);
});

test("works with sidebar tabs in any order (sortSubscriptionsByAlphabet)", () => {
  const { parse } = setup();
  assert.deepEqual(ids(parse(page([row([tile("b", "2 days ago")]), row([tile("a", "1 day ago")])], { at: "nav", more: false }))), ["a b"]);
});

test("tiles removed by visitors leave no gap", () => {
  const { ctx, parse } = setup();
  ctx.registerNodeVisitor("tileRenderer", (node) => (node.contentId === vid("b") ? ctx.REMOVE_NODE : undefined), { name: "t" });
  const out = parse(page([row(["a", "b", "c", "d"].map((id, i) => tile(id, i + 1 + " days ago")))], { more: false }));
  assert.deepEqual(ids(out), ["a c d"]);
});

test("destroy removes the hook", () => {
  const { ctx, parse } = setup();
  ctx.destroy();
  assert.deepEqual(ids(parse(page([row([tile("b", "2 days ago")]), row([tile("a", "1 day ago")])]))), ["b", "a"]);
});
