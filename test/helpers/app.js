"use strict";
// 测试用：在临时目录里起一个完整的服务（真库、真路由），测完删掉，不碰开发数据。
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.NODE_ENV = "test";
const { loadConfig } = require("../../server/config");
const { createApp, CLIENT_FORMAT } = require("../../server/app");

const ADMIN = { phone: "13800000001", password: "test1234" };
const OPERATOR = { phone: "13800000002", password: "test1234" };

async function startApp(overrides = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "erp-test-"));
  const ctx = createApp(loadConfig({ dataDir, ...overrides }));
  const server = await new Promise((resolve) => {
    const s = ctx.app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  // body 是普通对象就按 JSON 发；是 FormData 就原样发（上传文件）
  async function api(method, url, body, token) {
    const headers = { "X-ERP-Client": String(CLIENT_FORMAT) };
    if (token) headers.Authorization = `Bearer ${token}`;
    let payload;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) { headers["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
    const res = await fetch(base + url, { method, headers, body: payload });
    const type = res.headers.get("content-type") || "";
    const data = type.includes("application/json") ? await res.json()
      : type.includes("spreadsheet") || type.startsWith("image/") ? Buffer.from(await res.arrayBuffer())
      : await res.text();
    return { status: res.status, body: data, headers: res.headers };
  }

  async function login(who = ADMIN) {
    const r = await api("POST", "/api/login", who);
    if (r.status !== 200) throw new Error(`登录失败 ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.token;
  }

  async function stop() {
    await new Promise((resolve) => server.close(resolve));
    ctx.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  return { ...ctx, dataDir, base, api, login, stop };
}

module.exports = { startApp, ADMIN, OPERATOR };
