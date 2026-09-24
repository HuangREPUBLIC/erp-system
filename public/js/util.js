"use strict";
// 通用小工具：转义、数字/金额格式、相对时间、提示条、防重复提交、骨架屏/空状态。

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const val = (id) => { const el = $(id); return el ? String(el.value).trim() : ""; };

// 格式器建一次反复用（每次 toLocaleString 都新建一个，改一格数字要重排几百个数，慢几十倍）
const numFmts = {};
const moneyFmt = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** 数字：最多保留 digits 位小数，去掉多余的 0，带千分位 */
function fmtNum(n, digits = 3) {
  if (n === null || n === undefined || n === "" || !isFinite(n)) return "—";
  const fmt = numFmts[digits] || (numFmts[digits] = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: digits }));
  return fmt.format(Number(Number(n).toFixed(digits)));
}
const fmtInt = (n) => fmtNum(n, 0);
/** 金额：¥ + 千分位 + 两位小数 */
const money = (n) => "¥" + moneyFmt.format(Math.round(Number(n || 0) * 100) / 100);
/** 每件成本：四位小数（跟原表决算一样细） */
const unitMoney = (n) => "¥" + (Math.round(Number(n || 0) * 10000) / 10000).toFixed(4);

const hhmm = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

/** 「刚刚」「5 分钟前」「昨天 14:20」「9月3日」 */
function fmtAgo(ms) {
  if (!ms) return "";
  const d = new Date(ms), now = new Date(), diff = (now - d) / 1000;
  const hm = hhmm(ms);
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return `今天 ${hm}`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `昨天 ${hm}`;
  return d.getFullYear() === now.getFullYear() ? `${d.getMonth() + 1}月${d.getDate()}日` : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}
/** 款式号 + 款式，列表里货号后面那段灰字 */
const modelText = (s) => [s.modelNo, s.modelName].filter(Boolean).join(" ");

/** 提示条；带 action 时右边多一个按钮，停留 5 秒 */
function toast(s, sticky, action) {
  const m = $("msg");
  m.textContent = "";
  const t = document.createElement("span"); t.textContent = s; m.appendChild(t);
  if (action) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "msg-act"; b.textContent = action.label;
    b.onclick = () => { m.classList.remove("show"); clearTimeout(toast._t); action.fn(); };
    m.appendChild(b);
  }
  m.classList.toggle("has-act", !!action);
  m.classList.add("show");
  clearTimeout(toast._t);
  if (!sticky) toast._t = setTimeout(() => m.classList.remove("show"), action ? 5000 : 2400);
}

/** 防重复提交：还在跑时再点直接忽略，按钮同时转圈 */
const busyKeys = {};
async function guard(key, fn) {
  if (busyKeys[key]) return undefined;
  busyKeys[key] = true;
  const ev = window.event;
  const btn = ev && ev.target && ev.target.closest ? ev.target.closest("button") : null;
  if (btn) { btn.disabled = true; btn.classList.add("is-busy"); }
  try { return await fn(); }
  finally {
    busyKeys[key] = false;
    if (btn && btn.isConnected) { btn.disabled = false; btn.classList.remove("is-busy"); }
  }
}

// 中文输入法拼音还在组字时不要触发搜索重绘（重绘会把输入框换掉，拼了一半的字就没了）
const IME_ATTRS = `oncompositionstart="A._ime=true" oncompositionend="A._ime=false;this.dispatchEvent(new Event('input'))"`;

function skeletonHtml(rows) {
  const inner = Array.from({ length: rows || 3 }, () => `<div class="sk-row"><span class="sk sk-av"></span>
    <span class="sk-lines"><span class="sk sk-l1"></span><span class="sk sk-l2"></span></span></div>`).join("");
  return `<section class="group"><div class="card" aria-busy="true" aria-label="加载中">${inner}</div></section>`;
}
function emptyHtml(text, ic, actionHtml) {
  return `<div class="empty">${ic ? `<span class="empty-ic">${icon(ic)}</span>` : ""}<div>${esc(text)}</div>${actionHtml || ""}</div>`;
}

const me = () => state.me;
const isAdmin = () => !!me() && me().role === "admin";
const shortName = (s) => (s || "").length > 2 ? s.slice(-2) : (s || "");

/** 下载文件（导出 Excel）：接口要带登录令牌，不能直接用 <a href> */
function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
