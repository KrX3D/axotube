"use strict";
// The limits on pairing code guesses: per address, and shared by all other devices.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const auth = require(path.join(__dirname, "..", "..", "service", "routes", "auth.js"));

function pairing(t) {
  t.mock.timers.enable({ apis: ["Date"], now: 1000000 });
  const routes = {};
  auth.mountAuthRoutes(
    { get() {}, use() {}, post(url, handler) { routes[url] = handler; } },
    { pairingCode: "123456", authToken: "token" },
  );
  return (address, code) => {
    let status = 200;
    const res = { status(s) { status = s; return this; }, json() {} };
    routes["/api/pair"]({ socket: { remoteAddress: address }, headers: {}, body: { code: code || "000000" } }, res);
    return status;
  };
}

test("one address gets 10 tries a minute and does not use up the tries of others", (t) => {
  const pair = pairing(t);
  for (let i = 0; i < 10; i++) assert.equal(pair("192.168.1.10"), 403);
  for (let i = 0; i < 100; i++) assert.equal(pair("192.168.1.10", "123456"), 429);
  assert.equal(pair("192.168.1.11", "123456"), 200);
});

test("all other devices share 30 tries a minute, the TV itself is not affected", (t) => {
  const pair = pairing(t);
  for (let i = 0; i < 30; i++) assert.equal(pair("192.168.1." + (10 + i)), 403);
  assert.equal(pair("192.168.1.200", "123456"), 429, "a new address does not help");
  assert.equal(pair("127.0.0.1", "123456"), 200);
  t.mock.timers.setTime(1000000 + 60001);
  assert.equal(pair("192.168.1.200", "123456"), 200, "a minute later");
});

test("tries from the TV itself do not count for the others", (t) => {
  const pair = pairing(t);
  for (let i = 0; i < 10; i++) pair("127.0.0.1");
  for (let i = 0; i < 10; i++) pair("::ffff:127.0.0.1");
  for (let i = 0; i < 10; i++) pair("::1");
  assert.equal(pair("192.168.1.10", "123456"), 200);
});

test("pairing correctly does not reset the shared count", (t) => {
  const pair = pairing(t);
  for (let i = 0; i < 29; i++) pair("192.168.1." + (10 + i));
  assert.equal(pair("192.168.1.100", "123456"), 200);
  assert.equal(pair("192.168.1.101"), 429);
});

test("a clock that jumps back starts a new window", (t) => {
  const pair = pairing(t);
  for (let i = 0; i < 30; i++) pair("192.168.1." + (10 + i));
  t.mock.timers.setTime(5000);
  assert.equal(pair("192.168.1.10", "123456"), 200);
});
