"use strict";
// 接口请求，以及「进页面前先拉数据」的注册表：各功能文件用 LOADERS.<页面名> = async () => {…} 登记自己要的接口。

// 跟 server/app.js 的 CLIENT_FORMAT 对上：服务器更新了接口格式，还开着的老页面存不进去，会提示刷新
const CLIENT_FORMAT = 10;

// 断网 / 超时给人话提示；抛出的对象带 status，调用方能区分「别人刚改过」(409) 和「网断了」
async function request(method, path, { json, form, raw } = {}) {
  const headers = { "X-ERP-Client": String(CLIENT_FORMAT) };
  if (state.token) headers.Authorization = "Bearer " + state.token;
  const opts = { method, headers };
  if (json !== undefined) { headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(json); }
  if (form) opts.body = form;
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), form || raw ? 180000 : 30000) : null;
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
  if (method !== "GET") sideSoon();
  return j;
}
const api = (method, path, body) => request(method, path, { json: body });
const apiForm = (path, form) => request("POST", path, { form });

/** 传文件带进度（fetch 拿不到上传进度）：onProgress(0–100)；signal 取消就停 */
function uploadForm(path, form, onProgress, signal) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", "/api" + path);
    x.setRequestHeader("X-ERP-Client", String(CLIENT_FORMAT));
    if (state.token) x.setRequestHeader("Authorization", "Bearer " + state.token);
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.floor((e.loaded / e.total) * 100)); };
    x.onload = () => {
      let j = null; try { j = JSON.parse(x.responseText); } catch (e) { }
      if (x.status === 401 && state.token) { A.forceLogout(); return reject({ error: "登录已失效，请重新登录", status: 401 }); }
      if (x.status < 200 || x.status >= 300) return reject(Object.assign({ status: x.status }, j || { error: x.status >= 500 ? "服务器出错了，请稍后再试" : "请求失败" }));
      if (j === null) return reject({ error: "数据没收全，请检查网络后重试", network: true });
      resolve(j);
    };
    x.onerror = () => reject({ error: "网络连接失败，请检查网络后重试", network: true });
    x.onabort = () => reject({ error: "已取消", cancelled: true });
    if (signal) signal.addEventListener("abort", () => x.abort());
    x.send(form);
  });
}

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

/** 导出前先看：弹窗里画出跟下载一模一样的表（几张表的上面切换），看了再点「下载 Excel」。kind、params 见 /api/sheets/:kind */
// 一次只取、只画正在看的那一张（两百个货号的订单有几百张表，全取全画浏览器会卡死）；看过的留着，切回来不再取
function previewExport(title, kind, params, filePath) {
  modal({ title, cls: "pv", html: skeletonHtml(3), okText: "下载 Excel", okIcon: "download", onOk: () => exportFile(filePath),
    extra: `<button type="button" class="btn ghost" onclick="A.pvPrint()">${icon("print")}打印</button>` });
  const st = modalState;
  Object.assign(st, { pv: { kind, params, names: [], pages: {}, at: 0 } });
  pvLoad(st, 0);
}
function pvShow(st) {
  if (modalState !== st) return;
  const { names, pages, at, error } = st.pv;
  const page = pages[at];
  // 车缝物料、包装物料那几张归在一组（下拉里先一级「包装物料」，下面是图片、外箱贴…）
  const groups = st.pv.groups || [], opt = (n, i) => `<option value="${i}"${i === at ? " selected" : ""}>${esc(n)}</option>`;
  const picks = names.map((n, i) => (groups[i] && groups[i] === groups[i - 1] ? "" : groups[i] ? `${i ? "</optgroup>" : ""}<optgroup label="${esc(groups[i])}">`
    : groups[i - 1] ? "</optgroup>" : "") + opt(n, i)).join("") + (groups[names.length - 1] ? "</optgroup>" : "");
  const tabs = names.length <= 1 ? ""
    : names.length > 8 || groups.some(Boolean) ? `<select class="in pv-pick" aria-label="选表" onchange="A.pvTab(+this.value)">${picks}</select>`
    : `<div class="seg pv-tabs" role="tablist">${names.map((n, i) => `<button type="button" role="tab" class="${i === at ? "on" : ""}"
        aria-selected="${i === at}" onclick="A.pvTab(${i})">${esc(n || `第 ${i + 1} 张`)}</button>`).join("")}</div>`;
  st.html = error && !names.length ? emptyHtml(error, "warn")
    : tabs + (error ? emptyHtml(error, "warn") : page ? `<div class="sheet-paper pv-page">${gridHtml(page.sheet, page.styles)}</div>${page.cut ? `<p class="pv-cut">共 ${page.rows} 行，这里只画了前 ${page.cut} 行，下载的是全的</p>` : ""}` : skeletonHtml(3));
  const box = $("mask").querySelector(".m-html");
  if (box) box.innerHTML = st.html;
}
function pvLoad(st, n) {
  st.pv.at = n; st.pv.error = "";
  pvShow(st);
  if (st.pv.pages[n]) return;
  api("GET", `/sheets/${st.pv.kind}?${new URLSearchParams({ ...st.pv.params, sheet: n })}`).then((r) => {
    st.pv.names = r.names; st.pv.groups = r.groups; st.pv.pages[r.at] = r;
    if (st.pv.at === n) pvShow(st);
  }, (e) => { if (st.pv.at === n) { st.pv.error = (e && e.error) || "预览失败"; pvShow(st); } });
}
A.pvTab = (n) => { if (modalState && modalState.pv) pvLoad(modalState, n); };
A.pvPrint = () => { if (modalState && modalState.pv) printExport(modalState.pv.kind, modalState.pv.params); };

/** 打印：取全部表（不截行），一张表从新的一页起、照它的横竖版，调电脑自带的打印 */
async function printExport(kind, params) {
  toast("正在准备打印…");
  let r;
  try { r = await api("GET", `/sheets/${kind}?${new URLSearchParams(params)}`); } catch (e) { toast((e && e.error) || "打印失败"); return; }
  let root = $("print-root");
  if (!root) { root = document.createElement("div"); root.id = "print-root"; document.body.appendChild(root); }
  root.innerHTML = r.sheets.map((g) => `<section class="pp ${g.print && g.print.orientation === "landscape" ? "pp-land" : "pp-port"}">
    <div class="sheet-paper">${gridHtml(g, r.styles)}</div></section>`).join("");
  document.body.classList.add("printing");
  const done = () => { document.body.classList.remove("printing"); root.innerHTML = ""; window.removeEventListener("afterprint", done); };
  window.addEventListener("afterprint", done);
  setTimeout(() => window.print(), 50); // 等图片、表格排好
}

/** 弹窗「确定」里用：出错往外抛（弹窗不关，填的内容还在），成功后刷新当前页 */
async function act(fn, okMsg) {
  const result = await fn();
  await loadView(route.v);
  render();
  if (okMsg) toast(okMsg);
  return result;
}

// 拉的时候又换了页（route 换了）就别再写 state：晚到的旧数据会盖住新页面，货号页还会把这款的内容存到那款去
const LOADERS = {};
async function loadView(v) {
  const load = LOADERS[v];
  if (load) await load();
}
