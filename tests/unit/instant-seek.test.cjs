"use strict";
// Instant seek, run with the real key dispatcher, scheduler and one-press mode on a fake clock.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");
const { blankSyntax } = require("../support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const LEFT = 37;
const UP = 38;
const RIGHT = 39;
const OK = 13;

function build({ delay = 500, onePress = false, keyboardEvent = true } = {}) {
  let now = 1000000;
  let nextId = 1;
  const timers = new Map();
  const listeners = {};
  const state = { controls: true, overlay: false, watch: true };
  const presses = [];
  const seeks = [];
  const config = { enableInstantSeek: true, instantSeekDelayMs: delay, enableOnePressMode: onePress };
  const lifecycle = { leave: new Set(), change: new Set() };
  const subscribe = (set) => (fn) => { set.add(fn); return () => set.delete(fn); };

  function send(ev) {
    for (const l of (listeners[ev.type] || []).slice()) {
      if (ev.stopped) break;
      l(ev);
    }
    return ev;
  }
  const bar = {
    tagName: "YTLR-PROGRESS-BAR",
    dispatchEvent(ev) {
      ev.isTrusted = false;
      ev.preventDefault = ev.preventDefault || function () {};
      presses.push(ev.type + ":" + ev.keyCode);
      send(ev);
    },
  };
  const button = { tagName: "YTLR-BUTTON-RENDERER" };
  const doc = {
    activeElement: bar,
    querySelector: () => null,
    querySelectorAll: () => [],
    createEvent: () => ({ initEvent(type) { this.type = type; } }),
  };
  const win = {
    document: doc,
    location: { hash: "#/watch?v=abc123" },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter((f) => f !== fn); },
  };
  const video = { currentTime: 100, duration: 600, paused: false, playbackRate: 1, pause() {}, play() {} };
  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    console,
    KeyboardEvent: function (type) {
      this.type = type;
      // Oldest TVs: a fixed keyCode of 0.
      if (!keyboardEvent) Object.defineProperty(this, "keyCode", { value: 0 });
    },
    configRead: (k) => config[k],
    debugLog: () => {},
    reportNonFatal: (where, e) => { throw e; },
    isTextInputActive: () => false,
    isWatchPageActive: () => state.watch,
    isPlayerControlsVisible: () => state.controls,
    hasOpenOverlayInDom: () => state.overlay,
    getFocusedLeaf: () => doc.activeElement,
    onWatchLeave: subscribe(lifecycle.leave),
    onVideoChange: subscribe(lifecycle.change),
    getCurrentVideo: () => video,
    getCurrentPlayer: () => null,
    getCurrentTime: () => video.currentTime,
    getDuration: () => video.duration,
    controllerSeekTo: (t) => { seeks.push(t); video.currentTime = t; },
    Date: { now: () => now },
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: () => 0,
    clearInterval: () => {},
  });
  // Each module keeps its own scope, as in the bundle; only its exports are shared.
  const load = (rel, names) => {
    const src = blankSyntax(fs.readFileSync(path.join(ROOT, rel), "utf8"));
    const out = names.map((n) => "this." + n + "=" + n + ";").join("");
    vm.runInContext("(function(){" + src + "\n" + out + "}).call(this);", ctx, { filename: rel });
  };
  load("mods/shared/scheduler.js", ["scheduleTimeout", "scheduleInterval"]);
  load("mods/shared/keyDispatcher.js", ["registerKeyHandler", "KEY_PRIORITIES", "swallowNextKeyUp", "getRegisteredKeyHandlers"]);
  // Instant seek first: it must run last whatever the start order is.
  load("mods/features/instantSeek.js", ["initInstantSeek", "destroyInstantSeek"]);
  load("mods/features/onePressMode.js", ["initOnePressMode"]);
  ctx.initInstantSeek();
  if (onePress) ctx.initOnePressMode();

  const key = (type, code, extra) => send(Object.assign({
    type, keyCode: code, isTrusted: true, target: doc.activeElement, defaultPrevented: false, stopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {},
    stopImmediatePropagation() { this.stopped = true; },
  }, extra));
  const advance = (ms) => {
    const end = now + ms;
    for (;;) {
      let next = null;
      for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next.t.at)) next = { id, t };
      if (!next) break;
      timers.delete(next.id);
      now = next.t.at;
      next.t.fn();
    }
    now = end;
  };
  return {
    ctx, state, doc, bar, button, presses, seeks, config, lifecycle, timers, listeners, advance,
    down: (code, extra) => key("keydown", code, extra),
    up: (code) => key("keyup", code),
    tap(code) { this.down(code); advance(50); this.up(code); },
  };
}

const JUMP = ["keydown:13", "keyup:13"];

test("a tap on the seek bar jumps once, after the set delay", () => {
  const t = build();
  t.tap(RIGHT);
  t.advance(499);
  assert.deepEqual(t.presses, []);
  t.advance(1);
  assert.deepEqual(t.presses, JUMP);
  t.advance(10000);
  assert.deepEqual(t.presses, JUMP);
});

test("several taps make one jump, counted from the last release", () => {
  const t = build();
  for (let i = 0; i < 5; i++) { t.tap(LEFT); t.advance(300); }
  assert.deepEqual(t.presses, []);
  t.advance(200);
  assert.deepEqual(t.presses, JUMP);
});

test("holding never jumps before release, even with a slow first repeat and the shortest delay", () => {
  const t = build({ delay: 250 });
  t.down(RIGHT);
  t.advance(700);
  for (let i = 0; i < 40; i++) { t.down(RIGHT, { repeat: true }); t.advance(100); }
  assert.deepEqual(t.presses, []);
  t.up(RIGHT);
  t.advance(250);
  assert.deepEqual(t.presses, JUMP);
});

test("a lost key release still ends in a jump", () => {
  const t = build();
  t.down(RIGHT);
  t.advance(2500);
  assert.deepEqual(t.presses, JUMP);
});

test("releasing the first key does not start the wait while the other is held", () => {
  const t = build();
  t.down(RIGHT);
  t.down(LEFT);
  t.up(RIGHT);
  t.advance(1000);
  assert.deepEqual(t.presses, []);
  t.up(LEFT);
  t.advance(500);
  assert.deepEqual(t.presses, JUMP);
});

test("the delay is read live and kept between 250 and 1500 ms", () => {
  for (const [set, want] of [[1, 250], [250, 250], [1500, 1500], [9000, 1500], ["x", 500], [undefined, 500]]) {
    const t = build();
    t.config.instantSeekDelayMs = set;
    t.tap(RIGHT);
    t.advance(want - 1);
    assert.deepEqual(t.presses, [], String(set));
    t.advance(1);
    assert.deepEqual(t.presses, JUMP, String(set));
  }
});

test("OK, Up or any other key drops the pending jump", () => {
  for (const code of [OK, UP, 40, 10009, 415]) {
    const t = build();
    t.tap(RIGHT);
    t.tap(code);
    t.advance(5000);
    assert.deepEqual(t.presses, [], "key " + code);
  }
});

test("nothing happens off the seek bar, with hidden controls, or off the watch page", () => {
  for (const change of [
    (t) => { t.doc.activeElement = t.button; },
    (t) => { t.doc.activeElement = null; },
    (t) => { t.state.controls = false; },
    (t) => { t.state.watch = false; },
    (t) => { t.state.overlay = true; },
  ]) {
    const before = build();
    change(before);
    before.tap(RIGHT);
    before.advance(5000);
    assert.deepEqual(before.presses, []);

    const during = build();
    during.tap(RIGHT);
    change(during);
    during.advance(5000);
    assert.deepEqual(during.presses, []);
  }
});

test("leaving the page or a new video drops the pending jump", () => {
  for (const what of ["leave", "change"]) {
    const t = build();
    t.tap(RIGHT);
    t.lifecycle[what].forEach((fn) => fn());
    t.advance(5000);
    assert.deepEqual(t.presses, []);
  }
});

test("a key taken by another handler is not ours", () => {
  const t = build();
  t.tap(RIGHT);
  t.ctx.registerKeyHandler({ id: "undo", priority: 50, handler: () => true });
  t.tap(LEFT);
  t.advance(5000);
  assert.deepEqual(t.presses, []);
});

test("one-press mode skips while the bar is hidden, instant seek acts while it is shown", () => {
  const t = build({ onePress: true });
  t.state.controls = false;
  t.doc.activeElement = { tagName: "YTLR-WATCH-DEFAULT" };
  t.tap(RIGHT);
  t.advance(5000);
  assert.deepEqual(t.seeks, [110]);
  assert.deepEqual(t.presses, []);

  t.state.controls = true;
  t.doc.activeElement = t.bar;
  t.tap(RIGHT);
  t.advance(500);
  assert.deepEqual(t.seeks, [110]);
  assert.deepEqual(t.presses, JUMP);
});

test("the OK press works where keyCode of a KeyboardEvent cannot be set", () => {
  const t = build({ keyboardEvent: false });
  t.tap(RIGHT);
  t.advance(500);
  assert.deepEqual(t.presses, JUMP);
});

test("turning it off removes the handler, the subscriptions and the pending jump", () => {
  const t = build();
  t.tap(RIGHT);
  t.ctx.destroyInstantSeek();
  t.advance(5000);
  assert.deepEqual(t.presses, []);
  assert.equal(t.timers.size, 0);
  assert.equal(t.ctx.getRegisteredKeyHandlers().length, 0);
  assert.equal(t.lifecycle.leave.size + t.lifecycle.change.size, 0);
  t.ctx.initInstantSeek();
  t.tap(RIGHT);
  t.advance(500);
  assert.deepEqual(t.presses, JUMP);
});
