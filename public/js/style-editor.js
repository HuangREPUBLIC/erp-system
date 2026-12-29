"use strict";
// 货号编辑页的骨架：顶部货号和保存状态、4 个步骤、底部操作栏，以及自动保存。
//
// 录入方式：输入框带 data-p="数据路径"，改动时 A.seIn 写回 state.se.doc，本地马上重算（ERP_CALC），
// 只刷新页面上带 data-c/data-x 的数字，不重画输入框（光标和输入法不受影响）；加减色组、物料这类结构变化才整页重画。
// 自动保存：停 1.5 秒存一次；每次改动先在本机 localStorage 留一份，网断了、页面关了也不丢，下次打开会问要不要恢复。

const SAVE_DELAY = 1500;
const RETRY_DELAY = 10000;
const STEPS = [
  ["basic", "款式"], ["qty", "颜色与数量"], ["mat", "物料"], ["cost", "成本"],
];
const backupKey = (id) => "erp_bk_" + id;
/** 今天，yyyy-mm-dd（入库、出库日期框的上限也用它） */
const todayStr = () => {
  const d = new Date(), z = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
};
/** 前端新建物料时就起好 id，保存前后不变（采购订单按物料 id 认） */
const newId = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/-/g, "").slice(0, 20);

/** 老格式的数据（本机备份等）补齐：分数用不用、物料 id、每码规格、物料行的采购订单、领料批次 */
function normalizeDoc(doc) {
  for (const p of doc.packings) {
    if (p.used === undefined) p.used = Number(p.target) > 0 || Object.keys(p.qty || {}).length > 0;
    if (!p.inQty) p.inQty = {};
    if (!p.shipQty) p.shipQty = {};
  }
  for (const m of doc.materials) {
    if (!m.id) m.id = newId();
    if (!m.sizeSpecs || typeof m.sizeSpecs !== "object") m.sizeSpecs = {};
    if (typeof m.sizeSpecUnit !== "string") m.sizeSpecUnit = "";
    if (m.roundQty === undefined) m.roundQty = null;
    for (const l of m.lines) {
      if (l.poId === undefined) l.poId = null;
      if (!Array.isArray(l.batches)) l.batches = ERP_CALC.batchesOf(l);
    }
  }
  return doc;
}

LOADERS.style = async () => {
  const at = route;
  const cur = state.se;
  const same = cur && cur.id === route.id && cur.doc;
  // 有没存上的修改时不重新拉，免得把正在录的内容冲掉；其余每次进来都拿最新的（别人或采购订单可能刚改过）
  if (same && (cur.dirty || cur.saving || cur.err)) return;
  const [r] = await Promise.all([api("GET", `/styles/${route.id}`), refreshLookups(), loadStockAvail()]);
  if (route !== at) return;
  state.se = {
    id: route.id, doc: normalizeDoc(r.style), version: r.style.version, contract: r.contract, poNos: r.poNos || {}, images: r.images || [], matImages: r.materialImages || {}, imgBusy: same ? cur.imgBusy : {},
    updatedByName: r.updatedByName, updatedAt: r.style.updatedAt,
    step: "basic", openMat: null, sizeGroup: null,
    bought: r.bought || {}, printColors: r.printColors || [],
    dirty: false, saving: false, seq: 0, err: null, lastSaved: null,
    undo: same ? cur.undo : [], snap: JSON.stringify(r.style), undoAt: 0,
    // 同一个货号重新拉数据时，停在原来的步骤、展开的物料
    ...(same ? { step: cur.step, openMat: cur.openMat, sizeGroup: cur.sizeGroup } : {}),
  };
  seRecalc();
  offerBackup();
};

/* ---------- 本地重算 ---------- */
function seRecalc() {
  const se = state.se;
  se.calc = ERP_CALC.computeStyle(se.doc);
  se.extra = extraOf(se.doc, se.calc);
}

/** 页面要显示、但计算结果里没有现成的数：列合计、行合计、每条物料的金额合计（面料算式里的门幅、克重）、步骤完成度 */
function extraOf(doc, calc) {
  const sum = (arr) => arr.reduce((t, v) => t + (Number(v) || 0), 0);
  const ratioSum = {};
  for (const s of doc.sizes) ratioSum[s] = sum(doc.colors.map((c) => c.ratio[s]));
  // 色组 × 尺码的格子 → 行合计、列合计、总数；订单 / 实裁 / 出运三行各一份，再算跟上一行差多少
  const grid = (m) => {
    const row = {}, col = {};
    for (const c of doc.colors) row[c.idx] = sum(doc.sizes.map((s) => m[c.idx] && m[c.idx][s]));
    for (const s of doc.sizes) col[s] = sum(doc.colors.map((c) => m[c.idx] && m[c.idx][s]));
    return { cells: m, row, col, tot: sum(Object.values(row)) };
  };
  const less = (a, b) => {
    const row = {}, col = {};
    for (const k of Object.keys(a.row)) row[k] = a.row[k] - b.row[k];
    for (const k of Object.keys(a.col)) col[k] = a.col[k] - b.col[k];
    return { row, col, tot: a.tot - b.tot };
  };
  const pk = calc.packings.map((p) => {
    const ord = grid(p.qty), inn = grid(p.inEff), ship = grid(p.shipEff);
    return { row: ord.row, col: ord.col, inn, ship, innD: less(inn, ord), shipD: less(ship, inn) };
  });
  // 订单数量合计 / 胶袋、纸盒数量小计：每色每码的订单、实裁、出运 = 这几种分数加起来
  const across = (ps, key) => {
    const m = {};
    for (const c of doc.colors) {
      m[c.idx] = {};
      for (const s of doc.sizes) m[c.idx][s] = sum(ps.map((p) => p[key][c.idx][s]));
    }
    return m;
  };
  const sumOf = (ps) => {
    const ord = grid(across(ps, "qty")), inn = grid(across(ps, "inEff")), ship = grid(across(ps, "shipEff"));
    return { n: ps.length, ord, inn, ship, innD: less(inn, ord), shipD: less(ship, inn) };
  };
  // 胶袋 / 纸盒小计只算勾了的分数：一种纸盒分数都没勾，就不显示纸盒小计
  const usedOf = (pack) => calc.packings.filter((p, i) => p.pack === pack && doc.packings[i] && doc.packings[i].used);
  const sumAll = { all: sumOf(calc.packings), bag: sumOf(usedOf("bag")), box: sumOf(usedOf("box")) };
  const mat = calc.materials.map((m, i) => ({
    orderAmount: sum(m.lines.map((l) => l.orderAmount)), width: doc.materials[i].width, gsm: doc.materials[i].gsm,
    // 物料列表那一行：各色组订料数（扣掉用的库存）合计、单价（一样就一个数，不一样写最低/最高）
    orderMat: Math.round(sum(m.lines.map((l) => l.buyMat)) * 100) / 100, price: priceRangeText(doc.materials[i]),
  }));
  const todo = ERP_CALC.todoList(doc, calc);
  // 溢短装 = 出运总数 ÷ 订单总数 − 1
  const ord = calc.cut.total, over = ord ? calc.basis.all.ship / ord - 1 : null;
  return { ratioSum, pk, mat, todo, status: stepStatus(todo), over, sum: sumAll };
}

/** 各步骤：还有待填的是 todo（步骤上显示几项），填齐了是 done */
function stepStatus(todo) {
  const n = (k) => todo.filter((x) => x.step === k).length;
  const st = (k) => (n(k) ? "todo" : "done");
  return { basic: st("basic"), qty: st("qty"), mat: st("mat"), cost: "", n: { basic: n("basic"), qty: n("qty"), mat: n("mat"), cost: 0 } };
}

/* ---------- 数据路径读写 ---------- */
function getPath(obj, path) {
  return String(path).split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
}
function setPath(obj, path, value) {
  const keys = String(path).split(".");
  let o = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    if (o[keys[i]] == null || typeof o[keys[i]] !== "object") o[keys[i]] = {};
    o = o[keys[i]];
  }
  o[keys[keys.length - 1]] = value;
}

/** 输入框的值 → 数据：num 数字、pct 百分数（存小数）、text 文字；数字没填完整时不写回 */
function parseInput(el) {
  const raw = el.value.trim();
  const t = el.dataset.t || "text";
  if (t === "text") return { ok: true, v: el.value };
  if (raw === "") return { ok: true, v: null };
  const n = Number(raw.replace(/[,，]/g, ""));
  if (!isFinite(n)) return { ok: false };
  if (t === "pct") return { ok: true, v: Math.round(n * 1e6) / 1e8 };
  return { ok: true, v: n };
}

/* ---------- 只刷新数字 ---------- */
function fmtBy(f, v, el) {
  if (v === undefined || v === null) return "—";
  // 物料数量：data-m 是第几条物料，按它的单位（公斤两位小数）
  if (f === "q") { const m = state.se && el && state.se.doc.materials[el.dataset.m]; return qtyText(v, m ? m.unit : ""); }
  if (f === "int") return fmtInt(v);
  if (f === "d") return v ? `${v > 0 ? "+" : "−"}${fmtInt(Math.abs(v))}` : ""; // 跟上一行差多少，没差不显示
  if (f === "money") return money(v);
  if (f === "n4") return fmtNum(v, 4);
  if (f === "text") return String(v);
  if (f === "pct") return v == null ? "—" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${fmtNum(Math.abs(v) * 100, 1)}%`;
  return fmtNum(v, 3);
}
function paint() {
  const se = state.se;
  if (!se || route.v !== "style") return;
  document.querySelectorAll("[data-c]").forEach((el) => { el.textContent = fmtBy(el.dataset.f, getPath(se.calc, el.dataset.c), el); });
  document.querySelectorAll("[data-x]").forEach((el) => { el.textContent = fmtBy(el.dataset.f, getPath(se.extra, el.dataset.x), el); });
  const ov = $("se-over"); if (ov) ov.classList.toggle("bad", Math.abs(se.extra.over || 0) > 0.05); // 超过 ±5% 标红
  // 没填时灰字显示按默认规则算出来的值（确认单耗、领料数）
  document.querySelectorAll("[data-ph]").forEach((el) => { el.placeholder = "默认 " + fmtBy(el.dataset.f, getPath(se.calc, el.dataset.ph), el); });
  // 实裁、出运格子：灰字就是照上一行带入的数
  document.querySelectorAll("[data-pv]").forEach((el) => { el.placeholder = fmtBy(el.dataset.f, getPath(se.calc, el.dataset.pv), el); });
  const steps = $("se-steps"); if (steps) steps.innerHTML = stepsInner();
  const todo = $("se-todo"); if (todo) todo.outerHTML = todoChipHtml();
  paintSave();
}

/* ---------- 待填：标题旁「待填 N」，点开是清单，点一项跳到那个格子、标黄 ---------- */
function todoChipHtml() {
  const n = state.se.extra.todo.length;
  return n ? `<button type="button" class="todo-chip" id="se-todo" onclick="A.todoOpen()">待填 ${n}</button>` : `<span id="se-todo" hidden></span>`;
}

/** 跳到那一步（物料先展开第 m 条），找 data-p 是 p 的格子（没有就找 p 下面的第一个，再没有就那条物料 / 那一块），滚到中间、标黄几秒 */
function seJump({ step, p, m }) {
  const se = state.se;
  A.modalCancel();
  if (reading()) mEditing = true; // 手机上点「待填」就是要填
  se.step = step;
  if (m !== undefined) se.openMat = m;
  render();
  const el = p.startsWith("#") ? $(p.slice(1))
    : document.querySelector(`[data-p="${CSS.escape(p)}"]`) || document.querySelector(`[data-p^="${CSS.escape(p + ".")}"]`)
      || (m !== undefined && $("mat-" + m)) || $({ colors: "se-ratio", sizes: "se-sizes", packings: "se-pk" }[p.split(".")[0]]);
  if (!el) return;
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  el.classList.remove("hl");
  void el.offsetWidth; // 重新触发动画
  el.classList.add("hl");
  if (el.matches("input, select, textarea")) el.focus({ preventScroll: true });
}

/** 保存失败时后端给的出错位置（doc 路径，跟 data-p 一样）→ 哪一步、第几条物料 */
function errSpot(field) {
  const [head, i] = field.split(".");
  if (head === "materials") return { step: "mat", p: field, m: i === undefined ? undefined : Number(i) };
  return { step: ["colors", "sizes", "packings"].includes(head) ? "qty" : "basic", p: field };
}

/* ---------- 保存状态 ---------- */
function saveStateHtml() {
  const se = state.se;
  const undo = se.undo.length ? `<button type="button" class="save-state undo" title="撤回上一步（还能撤 ${se.undo.length} 步）"
    onclick="A.seUndo()">↶ 撤回</button>` : "";
  const box = (html) => `<span class="save-box" id="se-save">${html}${undo}</span>`;
  if (se.err) return box(`<button type="button" class="save-state err" onclick="A.seErr()"><i></i>${esc(se.err.short)}</button>`);
  if (se.saving) return box(`<span class="save-state saving" role="status"><i></i>保存中…</span>`);
  if (se.dirty) return box(`<span class="save-state dirty" role="status"><i></i>有修改，马上保存</span>`);
  const at = se.lastSaved || se.updatedAt;
  return box(`<span class="save-state" role="status"><i></i>${se.lastSaved ? `已保存 ${hhmm(at)}` : `已保存 · ${esc(fmtAgo(at))}`}</span>`);
}
function paintSave() {
  const el = $("se-save");
  if (el) el.outerHTML = saveStateHtml();
}

/* ---------- 自动保存与本机备份 ---------- */
function writeBackup() {
  const se = state.se;
  try { localStorage.setItem(backupKey(se.id), JSON.stringify({ doc: se.doc, version: se.version, at: Date.now() })); } catch (e) { }
}
function readBackup(id) {
  try { return JSON.parse(localStorage.getItem(backupKey(id)) || "null"); } catch (e) { return null; }
}
const dropBackup = (id) => { try { localStorage.removeItem(backupKey(id)); } catch (e) { } };

/** 打开货号时，本机有一份比服务器新的没存上的修改，问要不要恢复 */
function offerBackup() {
  const se = state.se;
  const bk = readBackup(se.id);
  if (!bk || !bk.doc || bk.at <= (se.updatedAt || 0)) { if (bk) dropBackup(se.id); return; }
  const stale = bk.version !== se.version;
  setTimeout(() => modal({
    title: "有没保存上的修改",
    body: `${fmtAgo(bk.at)}在这台设备上改过这个货号，还没存到服务器。${stale ? "\n注意：之后别人也改过，恢复会用你的覆盖掉。" : ""}`,
    okText: "恢复我的修改", cancelText: "不要了",
    onOk: () => {
      const server = se.doc;
      se.doc = normalizeDoc(bk.doc);
      adoptPoIds(se.doc, server); // 采购订单的勾选不在货号页改，以服务器的为准
      seTouch();
      render();
      toast("已恢复，正在保存");
    },
    onCancel: () => dropBackup(se.id),
  }), 0);
}

/** 数据改了：记下、备份、重算、排队保存、刷新数字。
 *  撤回：每次改之前的样子压一份；连着打字（隔不到 1 秒）算一步 */
function seTouch(undoing) {
  const se = state.se;
  if (!undoing && Date.now() - se.undoAt > 1000) se.undo.push(se.snap);
  se.undoAt = undoing ? 0 : Date.now();
  se.snap = JSON.stringify(se.doc);
  se.seq++;
  se.dirty = true;
  if (se.err && se.err.kind !== "conflict") se.err = null;
  writeBackup();
  seRecalc();
  scheduleSave(SAVE_DELAY);
  paint();
}

function scheduleSave(delay) {
  clearTimeout(scheduleSave._t);
  scheduleSave._t = setTimeout(() => seSaveNow(), delay);
}

async function seSaveNow() {
  const se = state.se;
  if (!se || se.saving || !se.dirty || (se.err && se.err.kind === "conflict")) return;
  clearTimeout(scheduleSave._t);
  se.saving = true;
  const seq = se.seq;
  paintSave();
  try {
    const r = await api("PUT", `/styles/${se.id}`, { doc: se.doc, version: se.version });
    se.version = r.style.version;
    se.lastSaved = Date.now();
    se.updatedAt = r.style.updatedAt;
    se.updatedByName = r.updatedByName;
    se.err = null;
    // 保存期间又改了的话还要再存一次，备份先留着
    if (se.seq === seq) { se.dirty = false; dropBackup(se.id); }
  } catch (e) {
    if (e.status === 409) se.err = { kind: "conflict", short: "别人刚改过，点这里处理", msg: e.error };
    else if (e.network) se.err = { kind: "network", short: "没连上网，已存在本机", msg: e.error };
    else se.err = { kind: "invalid", short: "没保存上，点这里去改", msg: (e && e.error) || "保存失败", field: (e && e.field) || null };
  } finally {
    se.saving = false;
    if (state.se === se) {
      paintSave();
      if (se.dirty && !se.err) scheduleSave(SAVE_DELAY);
      if (se.err && se.err.kind === "network") scheduleSave(RETRY_DELAY);
      if (se.err && se.err.kind === "conflict") A.seErr();
    }
  }
}

/** 等保存完（导出、复制之前用），存不上就返回 false */
async function seFlush() {
  const se = state.se;
  if (!se) return true;
  for (let i = 0; i < 100 && se.saving; i++) await new Promise((r) => setTimeout(r, 100));
  if (se.dirty) await seSaveNow();
  return !se.dirty && !se.err;
}

window.addEventListener("beforeunload", (e) => {
  const se = state.se;
  if (route.v === "style" && se && (se.dirty || se.saving)) { e.preventDefault(); e.returnValue = ""; }
});

/** 用自己的覆盖、撤回、恢复备份时：采购合同的勾选和出库批次（采购出库页、入库带出来的、使用库存）以服务器 / 现在的为准，货号页的旧样子不能把它们盖回去 */
function adoptPoIds(doc, server) {
  const by = new Map();
  for (const m of server.materials) for (const l of m.lines) by.set(`${m.id}:${l.colorIdx}`, l);
  for (const m of doc.materials) for (const l of m.lines) {
    const s = by.get(`${m.id}:${l.colorIdx}`);
    l.poId = (s && s.poId) || null;
    l.batches = s ? s.batches || [] : [];
  }
}

/** 清掉采购合同里已经没有的入库行（只在点了保存、删了物料 / 颜色之后，自动保存不清）：清了出库会重算，重新拉这个货号 */
async function sePrune() {
  const se = state.se;
  if (!se || !(await seFlush())) return;
  let r;
  try { r = await api("POST", `/styles/${se.id}/prune`); } catch (e) { return; }
  if ((r.n || r.reload) && state.se === se && route.v === "style") {
    const { step, openMat } = se;
    await LOADERS.style();
    Object.assign(state.se, { step, openMat });
    render();
    if (r.n) toast(`采购合同里已经没有的入库行清掉了 ${r.n} 行`);
  }
}

/* ---------- 页面 ---------- */
function stepsInner() {
  const se = state.se, st = se.extra.status;
  return STEPS.map(([k, label], i) => {
    const s = st[k];
    const dot = s === "done" ? icon("check") : String(i + 1);
    const n = st.n[k];
    return `<button type="button" class="step ${se.step === k ? "on" : ""} ${s}" onclick="A.seStep('${k}')"
      ${se.step === k ? `aria-current="step"` : ""}><span class="dot">${dot}</span>${label}${n ? `<span class="step-n" title="待填 ${n} 项">${n}</span>` : ""}</button>`;
  }).join("") + saveStateHtml(); // 保存状态、撤回跟步骤一起钉在上面，往下拉也看得到
}

function vStyle() {
  const se = state.se;
  if (!se || se.id !== route.id || !se.doc) return skeletonHtml(5);
  const d = se.doc;
  const body = { basic: vStyleBasic, qty: vStyleQuantity, mat: vStyleMaterials, cost: vStyleCost }[se.step]();
  const idx = STEPS.findIndex(([k]) => k === se.step);
  const next = STEPS[idx + 1];
  return `<div class="st-head">
      <div class="st-sub">${esc([se.contract && `订单 ${se.contract.contractNo}`, d.modelNo, d.modelName].filter(Boolean).join(" · "))}
        ${se.updatedByName ? ` · ${esc(se.updatedByName)} 最后修改` : ""}</div></div>
    <div class="steps" id="se-steps" role="tablist">${stepsInner()}</div>
    ${isWide() ? `<div class="st-wide${se.step === "basic" ? " basic" : ""}">${se.step === "basic" ? "" : `<aside class="st-side">${sideImgsHtml()}</aside>`}<div id="se-body">${body}</div></div>`
      : `<div id="se-body">${body}</div>`}
    <div class="actionbar ed"><div class="actionbar-in">
      <button type="button" class="icon-btn" aria-label="复制这个货号" title="复制这个货号" onclick="A.seCopy()">${icon("copy")}</button>
      ${idx > 0 ? `<button type="button" class="btn ghost" onclick="A.seStep('${STEPS[idx - 1][0]}')">上一步</button>` : ""}
      ${next ? `<button type="button" class="btn" onclick="A.seStep('${next[0]}')">下一步<span class="wide-only">：${next[1]}</span></button>` : ""}
    </div></div>`;
}

Object.assign(A, {
  /** 输入框改动（data-p 路径 + data-t 类型） */
  seIn(el) {
    const r = parseInput(el);
    el.classList.toggle("bad", !r.ok);
    if (!r.ok) return;
    setPath(state.se.doc, el.dataset.p, r.v);
    if (/^colors\.\d+\.name/.test(el.dataset.p)) seColorPair(el);
    seTouch();
  },

  todoOpen() {
    const todo = state.se.extra.todo;
    const html = STEPS.filter(([k]) => todo.some((x) => x.step === k)).map(([k, label]) => `<div class="todo-sec">${label}</div>
      ${todo.map((x, i) => (x.step === k ? `<button type="button" class="todo-item" onclick="A.todoGo(${i})">${esc(x.label)}<span class="chev">›</span></button>` : "")).join("")}`).join("");
    modal({ title: `待填 ${todo.length} 项`, html: `<div class="todo-list">${html}</div>`, cancelOnly: true, cancelText: "关闭" });
  },
  todoGo(i) {
    const x = state.se.extra.todo[i];
    if (x) seJump(x);
  },

  /** 撤回上一步，可以一直往回撤；采购合同的勾选以现在的为准（不在货号页改） */
  seUndo() {
    const se = state.se;
    const prev = se.undo.pop();
    if (!prev) return;
    const doc = normalizeDoc(JSON.parse(prev));
    adoptPoIds(doc, se.doc);
    se.doc = doc;
    seTouch(true);
    render();
  },

  seStep(k) {
    const se = state.se;
    se.step = k;
    render();
    window.scrollTo(0, 0);
  },

  /** 离开货号页：立刻存一次（不等） */
  seLeave() {
    const se = state.se;
    if (se && se.dirty) seSaveNow();
  },

  seErr() {
    const se = state.se;
    if (!se || !se.err) return;
    if (se.err.kind === "conflict") {
      modal({
        title: "别人刚改过这个货号",
        body: "你的修改还在这台设备上。可以用你的覆盖掉别人的，或者放弃你的、看别人改后的样子。",
        okText: "用我的覆盖", cancelText: "看别人的",
        onOk: async () => {
          const r = await api("GET", `/styles/${se.id}`);
          se.version = r.style.version;
          se.poNos = r.poNos || {};
          se.bought = r.bought || {};
          se.printColors = r.printColors || [];
          adoptPoIds(se.doc, r.style);
          se.err = null;
          await seSaveNow();
          if (!se.err) toast("已用你的修改覆盖");
        },
        onCancel: () => A.seReload(),
      });
    } else if (se.err.kind === "invalid") {
      const f = se.err.field, out = /\.batches(\.|$)/.test(String(f || ""));
      modal({ title: "没保存上", body: se.err.msg,
        // 出库批次（匹数、附加费用）在「采购出库」页改，货号页上没有
        ...(f ? { okText: out ? "去采购出库改" : "去改",
          onOk: () => (out ? go("outbound", se.contract.id) : seJump(errSpot(String(f)))) }
          : { cancelOnly: true, cancelText: "知道了" }) });
    } else {
      toast(se.err.msg);
      se.err = null;
      seSaveNow();
    }
  },

  /** 丢掉本地修改，重新读服务器上的 */
  async seReload() {
    const se = state.se;
    dropBackup(se.id);
    state.se = null;
    await loadView("style");
    render();
  },

  seCopy() {
    return guard("se-copy", async () => {
      if (!(await seFlush())) return toast("还有修改没保存上，先处理保存的问题");
      try {
        const r = await api("POST", `/styles/${state.se.id}/copy`);
        toast(`已复制为 ${r.style.artNo}`);
        go("style", r.style.id, { edit: true });
      } catch (e) { toast((e && e.error) || "复制失败"); }
    });
  },
});
