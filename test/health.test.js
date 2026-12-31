"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startApp } = require("./helpers/app");

let t;
before(async () => { t = await startApp(); });
after(async () => { await t.stop(); });

test("健康检查返回 ok", async () => {
  const r = await t.api("GET", "/api/health");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true });
});

test("不存在的接口返回 404 JSON", async () => {
  const r = await t.api("GET", "/api/no-such-thing");
  assert.equal(r.status, 404);
  assert.equal(typeof r.body.error, "string");
});

test("页面和接口都带安全响应头", async () => {
  for (const url of ["/", "/api/health"]) {
    const { headers } = await t.api("GET", url);
    assert.equal(headers.get("x-frame-options"), "DENY");
    assert.equal(headers.get("x-content-type-options"), "nosniff");
  }
});
