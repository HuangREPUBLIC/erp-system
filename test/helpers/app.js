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

/**
 * 入库只认点过「保存」的行。测试里入库默认就是保存了：PUT …/receipt（撤销除外）没写 checked 的行都当点过保存，
 * 没发的行也一起保存；要测没保存的，在那行写 checked: false。
 */
function receiveSaved(t) {
  const raw = t.api;
  t.api = async (method, url, body, token) => {
    if (method === "PUT" && /\/receipt$/.test(url) && body && !body.clear) {
      const cur = await raw("GET", url + (body.batch !== undefined ? `?batch=${body.batch}` : ""), undefined, token);
      if (cur.status === 200) {
        const sent = new Map((body.rows || []).map((r) => [r.key, r]));
        body = { ...body, rows: cur.body.rows.map((r) => ({ checked: true, ...(sent.get(r.key) || { key: r.key }) })) };
      }
    }
    return raw(method, url, body, token);
  };
  return t;
}

module.exports = { startApp, receiveSaved, ADMIN, OPERATOR };
