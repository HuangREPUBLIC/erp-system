"use strict";
// 接口请求，以及「进页面前先拉数据」的注册表：各功能文件用 LOADERS.<页面名> = async () => {…} 登记自己要的接口。

// 跟 server/app.js 的 CLIENT_FORMAT 对上：服务器更新了接口格式，还开着的老页面存不进去，会提示刷新
const CLIENT_FORMAT = 6;

// 断网 / 超时给人话提示；抛出的对象带 status，调用方能区分「别人刚改过」(409) 和「网断了」
async function request(method, path, { json, form, raw } = {}) {
  const headers = { "X-ERP-Client": String(CLIENT_FORMAT) };
  if (state.token) headers.Authorization = "Bearer " + state.token;
  const opts = { method, headers };
  if (json !== undefined) { headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(json); }
  if (form) opts.body = form;
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), form ? 180000 : 30000) : null;
  if (ctrl) opts.signal = ctrl.signal;
  let r;
  try { r = await fetch("/api" + path, opts); }
  catch (e) {
    throw { error: e && e.name === "AbortError" ? "请求超时，请检查网络后重试" : "网络连接失败，请检查网络后重试", network: true };
  } finally { if (timer) clearTimeout(timer); }
  if (r.status === 401 && state.token) { A.forceLogout(); throw { error: "登录已失效，请重新登录", status: 401 }; }
  if (raw && r.ok) return r;
  let j = null; try { j = await r.json(); } catch (e) { }
  if (!r.ok) throw Object.assign({ status: r.status }, j || { error: r.status >= 500 ? "服务器出错了，请稍后再试" : "请求失败" });
  if (j === null) throw { error: "数据没收全，请检查网络后重试", network: true };
  return j;
}
const api = (method, path, body) => request(method, path, { json: body });
const apiForm = (path, form) => request("POST", path, { form });

/** 下载接口返回的文件，文件名取响应头里的 filename*（中文不乱码） */
async function download(path) {
  const r = await request("GET", path, { raw: true });
  const cd = r.headers.get("content-disposition") || "";
  const m = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  saveBlob(await r.blob(), m ? decodeURIComponent(m[1]) : "导出.xlsx");
}

/** 导出按钮：提示生成中 → 下载 → 提示结果 */
async function exportFile(path) {
  try { toast("正在生成 Excel…", true); await download(path); toast("已导出"); }
  catch (e) { toast((e && e.error) || "导出失败"); }
}

/** 弹窗「确定」里用：出错往外抛（弹窗不关，填的内容还在），成功后刷新当前页 */
async function act(fn, okMsg) {
  const result = await fn();
  await loadView(route.v);
  render();
  if (okMsg) toast(okMsg);
  return result;
}

const LOADERS = {};
async function loadView(v) {
  const load = LOADERS[v];
  if (load) await load();
}
