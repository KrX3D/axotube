// "Allow HDR" (enableHdr): the isTypeSupported check together with the wrappers of
// experimentalResolution.js and codecPreference.js, and the format filter inside the
// real adblock.js response filter.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const vm = require("node:vm");
const esbuild = require("esbuild");
const { loadBundle } = require("../helpers/adblockBundle.cjs");

const ROOT = path.resolve(__dirname, "..", "..");

const SDR_VP9 = 'video/webm; codecs="vp09.00.51.08"';
const HDR_VP9 = 'video/webm; codecs="vp09.02.51.10.01.09.16.09.00"';
const SDR_AV1 = 'video/mp4; codecs="av01.0.12M.08"';
const HDR_AV1 = 'video/mp4; codecs="av01.0.12M.10.0.110.09.16.09.0"';
const HLG_AV1 = 'video/mp4; codecs="av01.0.12M.10.0.110.09.18.09.0"';
const AVC = 'video/mp4; codecs="avc1.640028"';
const AAC = 'audio/mp4; codecs="mp4a.40.2"';

// Bundles the three real features in the order early.js and userScript.js start them.
const bundled = esbuild.buildSync({
  stdin: {
    contents: `
      export { initExperimentalResolution } from "./mods/features/experimentalResolution.js";
      export { initCodecPreference } from "./mods/features/codecPreference.js";
      export { configWrite } from "./mods/config.js";
      export { initHdr, destroyHdr, isHdrFormat, applyHdrFormatFilter } from "./mods/features/hdr.js";
    `,
    resolveDir: ROOT,
  },
  bundle: true,
  format: "iife",
  globalName: "api",
  write: false,
  define: { __AXOTUBE_DEBUG__: "false" },
}).outputFiles[0].text;

// Starts the features on an HDR screen whose native check says yes to everything.
// bundles = 2 is the TV app: early.js first, then userScript.js.
function boot(settings, bundles = 1) {
  const reloads = [];
  const nativeCalls = [];
  const MediaSource = {
    isTypeSupported(type) {
      nativeCalls.push(type);
      return true;
    },
  };
  const native = MediaSource.isTypeSupported;
  const ctx = vm.createContext({
    console, clearTimeout, setInterval, clearInterval, EventTarget, Event, CustomEvent, MediaSource,
    setTimeout: (fn) => fn(),
    location: { search: "", hash: "", reload: () => reloads.push(1) },
    navigator: { userAgent: "Tizen 6.0" },
    localStorage: {},
    document: { querySelector: () => null, addEventListener() {}, removeEventListener() {} },
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: true }),
  });
  ctx.window = ctx;
  let api;
  for (let i = 0; i < bundles; i++) {
    vm.runInContext(bundled, ctx);
    api = ctx.api;
    for (const key of Object.keys(settings)) api.configWrite(key, settings[key]);
    api.initExperimentalResolution();
    api.initCodecPreference();
    api.initHdr();
  }
  return { api, native, nativeCalls, reloads, supports: (type) => MediaSource.isTypeSupported(type), MediaSource };
}

const video = (mimeType, height, extra) => Object.assign({ mimeType, height, qualityLabel: height + "p" }, extra);
const hdr = (mimeType, height) => video(mimeType, height, { qualityLabel: height + "p60 HDR" });
const audio = { mimeType: AAC };

function filterFormats(settings, adaptiveFormats, nested) {
  const player = { playabilityStatus: { status: "OK" }, streamingData: { adaptiveFormats } };
  const response = nested ? { playabilityStatus: { status: "OK" }, playerResponse: player } : player;
  loadBundle(settings).filters[0](response);
  return player.streamingData.adaptiveFormats;
}

test("on (default): isTypeSupported stays native and HDR formats are kept", () => {
  const h = boot({});
  assert.equal(h.MediaSource.isTypeSupported, h.native);
  const formats = [hdr(HDR_VP9, 2160), video(SDR_VP9, 2160), audio];
  assert.equal(filterFormats({ enableHdr: true }, formats), formats);
  assert.equal(filterFormats({}, formats), formats);
});

test("off: HDR types are refused, SDR and audio types still reach the native check", () => {
  const h = boot({ enableHdr: false });
  const refused = [HDR_VP9, HDR_AV1, HLG_AV1, 'video/webm; codecs="vp9.2"', SDR_VP9 + "; eotf=smpte2084", SDR_VP9 + '; eotf="arib-std-b67"'];
  for (const type of refused) assert.equal(h.supports(type), false, type);
  assert.equal(h.nativeCalls.length, 0);
  const passed = [SDR_VP9, SDR_AV1, AVC, AAC, 'video/webm; codecs="vp9"', SDR_VP9 + "; eotf=bt709"];
  for (const type of passed) assert.equal(h.supports(type), true, type);
  assert.deepEqual(h.nativeCalls, passed);
});

test("off works together with experimental resolution and a strict codec lock", () => {
  for (const bundles of [1, 2]) {
    const all = { enableExperimentalResolution: true, videoPreferredCodec: "vp9", codecPriority: "codec" };
    const on = boot(all, bundles);
    assert.equal(on.supports(SDR_VP9 + "; eotf=smpte2084"), true, "without the setting this HDR screen says yes");

    const off = boot(Object.assign({ enableHdr: false }, all), bundles);
    // experimentalResolution.js drops eotf, so only the outermost check can see it.
    assert.equal(off.supports(SDR_VP9 + "; eotf=smpte2084"), false, "HDR check");
    assert.equal(off.supports(HDR_VP9), false, "HDR check");
    assert.equal(off.supports(AVC), false, "codec lock");
    assert.equal(off.supports(SDR_VP9 + "; width=99999"), false, "size check");
    assert.equal(off.nativeCalls.length, 0);
    assert.equal(off.supports(SDR_VP9 + "; width=3840; height=2160"), true);
    assert.deepEqual(off.nativeCalls, [SDR_VP9], "size stripped, native asked once");
  }
});

test("a change reloads the app, also when early.js installed the check", () => {
  const h = boot({}, 2);
  h.api.configWrite("enableHdr", false);
  assert.equal(h.reloads.length, 1);
  h.api.destroyHdr();
  h.api.configWrite("enableHdr", true);
  assert.equal(h.reloads.length, 1);
});

test("HDR formats are recognised by codec, label or colour info", () => {
  const { isHdrFormat } = boot({}).api;
  assert.equal(isHdrFormat(video(HDR_AV1, 1080)), true);
  assert.equal(isHdrFormat(hdr("video/webm", 1080)), true);
  assert.equal(isHdrFormat(video("video/mp4", 1080, { colorInfo: { transferCharacteristics: "COLOR_TRANSFER_CHARACTERISTICS_SMPTEST2084" } })), true);
  assert.equal(isHdrFormat(video(SDR_AV1, 1080, { colorInfo: { primaries: "COLOR_PRIMARIES_BT709", transferCharacteristics: "COLOR_TRANSFER_CHARACTERISTICS_BT709" } })), false);
  assert.equal(isHdrFormat(null), false);
});

test("off: HDR video formats are removed, audio and SDR stay, also in a nested playerResponse", () => {
  for (const nested of [false, true]) {
    const sdr = video(SDR_VP9, 2160);
    assert.deepEqual([...filterFormats({ enableHdr: false }, [hdr(HDR_VP9, 2160), sdr, hdr(HDR_AV1, 1080), audio], nested)], [sdr, audio]);
  }
});

test("off: a video with only HDR formats keeps all of them", () => {
  const formats = [hdr(HDR_VP9, 2160), hdr(HDR_AV1, 1080), audio];
  assert.equal(filterFormats({ enableHdr: false }, formats), formats);
});

test("off: HDR goes before the codec filter, so an SDR format of the same height survives", () => {
  const avc = video(AVC, 1080);
  const vp9 = video(SDR_VP9, 720);
  const settings = { enableHdr: false, videoPreferredCodec: "vp9", codecPriority: "resolution" };
  assert.deepEqual([...filterFormats(settings, [hdr(HDR_VP9, 1080), avc, vp9, audio])], [avc, vp9, audio]);
});
