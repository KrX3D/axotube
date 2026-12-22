// Builds made with AXOTUBE_DISABLE_UPDATES=1 ship "updates": false in their
// version.json files. The loader, the bundle updater and the service updater
// must then run only what the WGT ships and never touch the CDN.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const { createBundleUpdater, CDN, DEFAULT_PACKAGE } = require("../../service/bundleUpdates.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const pad = (tag) => "AxoTube " + tag + " " + "x".repeat(2000);

function bundleDirs(versionMeta) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "axo-noupd-"));
  const bundledDir = path.join(root, "shipped");
  const cacheDir = path.join(root, "cache");
  fs.mkdirSync(bundledDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(path.join(bundledDir, "version.json"), JSON.stringify(versionMeta));
  fs.writeFileSync(path.join(bundledDir, "userScript.js"), pad("shipped-main"));
  fs.writeFileSync(path.join(bundledDir, "early.js"), pad("shipped-early"));
  // A newer bundle an earlier (updating) build left in the cache.
  fs.writeFileSync(path.join(cacheDir, "userScript.js"), pad("cached-main"));
  fs.writeFileSync(path.join(cacheDir, "early.js"), pad("cached-early"));
  fs.writeFileSync(path.join(cacheDir, "meta.json"), JSON.stringify({ version: "9.0.0" }));
  return { root, bundledDir, cacheDir };
}

test("bundle updater with updates: false never fetches and serves only the shipped bundle", async () => {
  const d = bundleDirs({ version: "1.0.0", updates: false });
  const calls = [];
  const fetchText = (url) => {
    calls.push(url);
    return Promise.resolve(JSON.stringify({ version: "9.9.9" }));
  };
  try {
    const u = createBundleUpdater({ bundledDir: d.bundledDir, cacheDir: d.cacheDir, packageName: DEFAULT_PACKAGE, fetchText });
    await u.check();
    await u.apply();
    assert.deepEqual(calls, []);
    assert.equal(u.activeVersion(), "1.0.0");
    assert.equal(u.filePath("userScript.js"), path.join(d.bundledDir, "userScript.js"));
    const status = u.status();
    assert.equal(status.disabled, true);
    assert.equal(status.available, false);
    assert.equal(status.error, null);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test("bundle updater without the flag still uses the newer cached bundle and checks the CDN", async () => {
  const d = bundleDirs({ version: "1.0.0" });
  const calls = [];
  const fetchText = (url) => {
    calls.push(url);
    return Promise.resolve(JSON.stringify({ version: "9.0.0" }));
  };
  try {
    const u = createBundleUpdater({ bundledDir: d.bundledDir, cacheDir: d.cacheDir, packageName: DEFAULT_PACKAGE, fetchText });
    await u.check();
    assert.deepEqual(calls, [CDN + DEFAULT_PACKAGE + "@latest/package.json"]);
    assert.equal(u.activeVersion(), "9.0.0");
    assert.equal(u.status().disabled, false);
  } finally {
    fs.rmSync(d.root, { recursive: true, force: true });
  }
});

test("loader with updates: false runs the shipped core even when a newer copy is cached", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "axo-noupd-loader-"));
  const dist = path.join(root, "service", "dist");
  const cache = path.join(dist, "service-cache");
  fs.mkdirSync(cache, { recursive: true });
  fs.copyFileSync(path.join(ROOT, "service", "loader.js"), path.join(dist, "index.js"));
  const core = [
    "global.axotubeListenStarted = true;",
    'console.log("updatesDisabled=" + global.axotubeServiceUpdatesDisabled);',
    "setTimeout(function () { global.axotubeOnHealthy(); }, 20);",
    "setInterval(function () {}, 1000);",
  ].join("\n");
  fs.writeFileSync(path.join(dist, "core.js"), core);
  fs.writeFileSync(path.join(dist, "version.json"), JSON.stringify({ version: "1.0.0", updates: false }));
  const cachedSource = core;
  fs.writeFileSync(path.join(cache, "core-1.1.0.js"), cachedSource);
  const sha256 = require("node:crypto").createHash("sha256").update(cachedSource, "utf8").digest("hex");
  fs.writeFileSync(path.join(cache, "meta.json"), JSON.stringify({ version: "1.1.0", sha256, file: "core-1.1.0.js" }));
  try {
    const result = spawnSync(process.execPath, ["index.js"], {
      cwd: dist,
      encoding: "utf8",
      timeout: 1500,
      env: Object.assign({}, process.env, { AXOTUBE_HEALTH_TIMEOUT_MS: "45000" }),
    });
    const out = (result.stdout || "") + (result.stderr || "");
    assert.match(out, /1\.0\.0 \(shipped\) is answering/);
    assert.doesNotMatch(out, /1\.1\.0 \(downloaded\)/);
    assert.match(out, /updatesDisabled=true/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
