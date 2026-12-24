// hidePremiumShelves: runs the real adblock.js response filter on synthetic
// Home payloads that use the header shape of the YouTube Premium row.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadBundle } = require("../helpers/adblockBundle.cjs");

const content = (id) => ({
  horizontalListRenderer: { items: [{ tileRenderer: { contentId: id } }] },
});
const plain = (id, title) => ({ shelfRenderer: { title: { runs: [{ text: title }] }, content: content(id) } });
const lockup = (id, title, style) => ({
  shelfRenderer: {
    headerRenderer: {
      shelfHeaderRenderer: {
        avatarLockup: {
          avatarLockupRenderer: {
            title,
            badges: style ? [{ metadataBadgeRenderer: { style } }] : undefined,
          },
        },
      },
    },
    content: content(id),
  },
});
const YPC = "BADGE_STYLE_TYPE_YPC_TRANSPARENT";
const upsell = () => lockup("p", { simpleText: "Even more content with YouTube Premium" }, YPC);

const browse = (contents) => ({
  contents: { tvBrowseRenderer: { content: { tvSurfaceContentRenderer: { content: { sectionListRenderer: { contents } } } } } },
});

// Ids of the shelves left after the filter ran.
// Read from the payload: the ad blocker replaces the contents array.
function keptOf(settings, shelves, continuation) {
  const base = { enableAdBlock: true, enableShorts: true, hidePremiumShelves: true };
  const json = continuation
    ? { continuationContents: { sectionListContinuation: { contents: shelves } } }
    : browse(shelves);
  loadBundle(Object.assign(base, settings)).filters[0](json);
  const list = continuation
    ? json.continuationContents.sectionListContinuation
    : json.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer;
  return Array.from(list.contents, (s) => s.shelfRenderer.content.horizontalListRenderer.items[0].tileRenderer.contentId);
}

test("the setting ships off", () => {
  assert.equal(require("../../settings/browse.json").hidePremiumShelves.default, false);
});

test("off: the Premium row stays, also with the ad blocker on", () => {
  assert.deepEqual(keptOf({ hidePremiumShelves: false }, [upsell(), plain("a", "Music")]), ["p", "a"]);
});

test("on: the Premium row goes, with the ad blocker on or off", () => {
  for (const enableAdBlock of [true, false]) {
    assert.deepEqual(keptOf({ enableAdBlock }, [plain("a", "Music"), upsell(), plain("b", "News")]), ["a", "b"]);
  }
});

test("on: also removed from Home continuations", () => {
  assert.deepEqual(keptOf({}, [upsell(), plain("a", "Music")], true), ["a"]);
});

test("the brand name is found in other languages, split runs and plain titles", () => {
  assert.deepEqual(
    keptOf({}, [
      lockup("de", { simpleText: "Mit YouTube Premium noch mehr LISA-Content ansehen" }),
      lockup("runs", { runs: [{ text: "Even more with YouTube" }, { text: "\u00a0Premium" }] }),
      plain("title", "Get YouTube Premium"),
    ]),
    [],
  );
});

test("a YPC badge or the word premium alone is not enough; both together are", () => {
  assert.deepEqual(
    keptOf({}, [
      lockup("film", { simpleText: "Films to rent" }, YPC),
      plain("word", "Premium cars"),
      lockup("both", { simpleText: "Premium picks" }, YPC),
    ]),
    ["film", "word"],
  );
});

test("unknown and incomplete headers are kept", () => {
  const odd = lockup("odd", null);
  odd.shelfRenderer.headerRenderer.shelfHeaderRenderer.avatarLockup.avatarLockupRenderer.badges = [null, {}];
  const bare = { shelfRenderer: { headerRenderer: {}, content: content("bare") } };
  assert.deepEqual(keptOf({}, [odd, bare]), ["odd", "bare"]);
});

test("the ad blocker's hideLogo rule does not depend on the setting", () => {
  const hideLogo = plain("logo", "Anything");
  hideLogo.shelfRenderer.tvhtml5Metadata = { hideLogo: true };
  assert.deepEqual(keptOf({ hidePremiumShelves: false }, [hideLogo, plain("a", "Music")]), ["a"]);
  assert.deepEqual(keptOf({ enableAdBlock: false }, [hideLogo, plain("a", "Music")]), ["logo", "a"]);
});
