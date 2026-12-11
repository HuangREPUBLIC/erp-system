"use strict";
// 货号编辑页的骨架：顶部货号和保存状态、5 个步骤、底部操作栏，以及自动保存。
//
// 录入方式：输入框带 data-p="数据路径"，改动时 A.seIn 写回 state.se.doc，本地马上重算（ERP_CALC），
// 只刷新页面上带 data-c/data-x 的数字，不重画输入框（光标和输入法不受影响）；加减色组、物料这类结构变化才整页重画。
// 自动保存：停 1.5 秒存一次；每次改动先在本机 localStorage 留一份，网断了、页面关了也不丢，下次打开会问要不要恢复。

const SAVE_DELAY = 1500;
const RETRY_DELAY = 10000;
const STEPS = [
  ["basic", "款式"], ["qty", "颜色与数量"], ["mat", "物料"], ["cost", "成本"], ["sheets", "业务资料"],
];
const backupKey = (id) => "erp_bk_" + id;
/** 别的页要直接打开货号的某一步（库存点货号 → 成本），进货号页时用一次 */
let seStepHint = null;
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
  const cur = state.se;
  const same = cur && cur.id === route.id && cur.doc;
  const hint = seStepHint; // 库存点货号：打开到「成本」（进来就取走，不留给下一个货号）
  seStepHint = null;
  // 有没存上的修改时不重新拉，免得把正在录的内容冲掉；其余每次进来都拿最新的（别人或采购订单可能刚改过）
  if (same && (cur.dirty || cur.saving || cur.err)) { if (hint) cur.step = hint; return; }
  const [r] = await Promise.all([api("GET", `/styles/${route.id}`), refreshLookups(), loadStockAvail()]);
  state.se = {
    id: route.id, doc: normalizeDoc(r.style), version: r.style.version, contract: r.contract, poNos: r.poNos || {}, images: r.images || [],
    updatedByName: r.updatedByName, updatedAt: r.style.updatedAt,
    step: "basic", openMat: null, sizeGroup: null, sheets: null, sheetIdx: 0,
    dirty: false, saving: false, seq: 0, err: null, lastSaved: null,
    // 同一个货号重新拉数据时，停在原来的步骤、展开的物料
    ...(same ? { step: cur.step, openMat: cur.openMat, sizeGroup: cur.sizeGroup } : {}),
    ...(hint ? { step: hint } : {}),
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
  // 色组 × 尺码的格子 → 行合计、列合计、总数；订单 / 入库 / 出运三行各一份，再算跟上一行差多少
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
  // 每色汇总展开的入库、出运：各分数加起来
  const across = (key) => {
    const m = {};
    for (const c of doc.colors) {
      m[c.idx] = {};
      for (const s of doc.sizes) m[c.idx][s] = sum(calc.packings.map((p) => p[key][c.idx][s]));
    }
    return m;
  };
  const sOrd = grid(calc.cut.qty), sInn = grid(across("inEff")), sShip = grid(across("shipEff"));
  const mat = calc.materials.map((m, i) => ({
    orderAmount: sum(m.lines.map((l) => l.orderAmount)), width: doc.materials[i].width, gsm: doc.materials[i].gsm,
    // 物料列表那一行：各色组订料数合计、单价（一样就一个数，不一样写最低–最高）
    orderMat: Math.round(sum(m.lines.map((l) => l.orderMat)) * 100) / 100, price: priceRangeText(doc.materials[i]),
  }));
  // 每色汇总最下面一行：每个尺码所有色组的裁剪数、加裁合计
  const cutCol = {};
  for (const s of doc.sizes) cutCol[s] = sum(doc.colors.map((c) => calc.cut.qty[c.idx] && calc.cut.qty[c.idx][s]));
  const todo = ERP_CALC.todoList(doc, calc);
  return { ratioSum, pk, mat, cutCol, extraCut: sum(doc.colors.map((c) => c.extraCut)), todo, status: stepStatus(todo, calc),
    sum: { inn: sInn, ship: sShip, innD: less(sInn, sOrd), shipD: less(sShip, sInn) } };
}

/** 各步骤完成没有：done 完成 / warn 能用但要留意 / todo 还没填完 */
/** 各步骤：还有待填的是 todo（步骤上显示几项），填齐了是 done；成本那步面料出库数还没有、按订料估的是 warn */
function stepStatus(todo, calc) {
  const n = (k) => todo.filter((x) => x.step === k).length;
  const st = (k) => (n(k) ? "todo" : "done");
  const mat = st("mat");
  return { basic: st("basic"), qty: st("qty"), mat, cost: mat === "todo" ? "todo" : calc.costing.estimated ? "warn" : "done", sheets: "",
    n: { basic: n("basic"), qty: n("qty"), mat: n("mat") } };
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
  if (f === "unit") return unitMoney(v);
  if (f === "n4") return fmtNum(v, 4);
  if (f === "text") return String(v);
  return fmtNum(v, 3);
}
function paint() {
  const se = state.se;
  if (!se || route.v !== "style") return;
  document.querySelectorAll("[data-c]").forEach((el) => { el.textContent = fmtBy(el.dataset.f, getPath(se.calc, el.dataset.c), el); });
  document.querySelectorAll("[data-x]").forEach((el) => { el.textContent = fmtBy(el.dataset.f, getPath(se.extra, el.dataset.x), el); });
  // 没填时灰字显示按默认规则算出来的值（确认单耗、领料数）
  document.querySelectorAll("[data-ph]").forEach((el) => { el.placeholder = "默认 " + fmtBy(el.dataset.f, getPath(se.calc, el.dataset.ph), el); });
  // 入库、出运格子：灰字就是照上一行带入的数
  document.querySelectorAll("[data-pv]").forEach((el) => { el.placeholder = fmtBy(el.dataset.f, getPath(se.calc, el.dataset.pv), el); });
  document.querySelectorAll("[data-est]").forEach((el) => { el.hidden = !getPath(se.calc, el.dataset.est); });
  const steps = $("se-steps"); if (steps) steps.innerHTML = stepsInner();
  const todo = $("se-todo"); if (todo) todo.outerHTML = todoChipHtml();
  paintSave();
}

/* ---------- 待填：标题旁「待填 N」，点开是清单，点一项跳到那个格子、标黄 ---------- */
function todoChipHtml() {
  const n = state.se.extra.todo.length;
  return n ? `<button type="button" class="todo-chip" id="se-todo" onclick="A.todoOpen()">待填 ${n}</button>` : `<span id="se-todo" hidden></span>`;
}

/* ---------- 保存状态 ---------- */
function saveStateHtml() {
  const se = state.se;
  if (se.err) return `<button type="button" class="save-state err" id="se-save" onclick="A.seErr()"><i></i>${esc(se.err.short)}</button>`;
  if (se.saving) return `<span class="save-state saving" id="se-save" role="status"><i></i>保存中…</span>`;
  if (se.dirty) return `<span class="save-state dirty" id="se-save" role="status"><i></i>有修改，马上保存</span>`;
  const at = se.lastSaved || se.updatedAt;
  return `<span class="save-state" id="se-save" role="status"><i></i>${se.lastSaved ? `已保存 ${hhmm(at)}` : `已保存 · ${esc(fmtAgo(at))}`}</span>`;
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

/** 数据改了：记下、备份、重算、排队保存、刷新数字 */
function seTouch() {
  const se = state.se;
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
    else se.err = { kind: "invalid", short: "没保存上，点这里看原因", msg: (e && e.error) || "保存失败" };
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

/** 等保存完（导出、看业务资料之前用），存不上就返回 false */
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

/** 用自己的覆盖时，采购订单的勾选以服务器为准（货号页不改它，是订单页的采购订单改的） */
function adoptPoIds(doc, server) {
  const po = new Map();
  for (const m of server.materials) for (const l of m.lines) po.set(`${m.id}:${l.colorIdx}`, l.poId || null);
  for (const m of doc.materials) for (const l of m.lines) l.poId = po.get(`${m.id}:${l.colorIdx}`) || null;
}

/* ---------- 页面 ---------- */
function stepsInner() {
  const se = state.se, st = se.extra.status;
  return STEPS.map(([k, label], i) => {
    const s = st[k];
    const dot = s === "done" ? icon("check") : s === "warn" ? "!" : String(i + 1);
    const n = st.n[k];
    return `<button type="button" class="step ${se.step === k ? "on" : ""} ${s}" onclick="A.seStep('${k}')"
      ${se.step === k ? `aria-current="step"` : ""}><span class="dot">${dot}</span>${label}${n ? `<span class="step-n" title="待填 ${n} 项">${n}</span>` : ""}</button>`;
  }).join("");
}

function vStyle() {
  const se = state.se;
  if (!se || se.id !== route.id || !se.doc) return skeletonHtml(5);
  const d = se.doc;
  const body = { basic: vStyleBasic, qty: vStyleQuantity, mat: vStyleMaterials, cost: vStyleCost, sheets: vStyleSheets }[se.step]();
  const idx = STEPS.findIndex(([k]) => k === se.step);
  const next = STEPS[idx + 1];
  return `<div class="st-head">
      <h2 class="st-title">${esc(d.artNo)}</h2>${saveStateHtml()}
      <div class="st-sub">${esc([se.contract && `订单 ${se.contract.contractNo}`, d.modelNo, d.modelName].filter(Boolean).join(" · "))}
        ${se.updatedByName ? ` · ${esc(se.updatedByName)} 最后修改` : ""}</div></div>
    <div class="steps" id="se-steps" role="tablist">${stepsInner()}</div>
    <div id="se-body">${body}</div>
    <div class="actionbar"><div class="actionbar-in">
      <button type="button" class="icon-btn" aria-label="复制这个货号" title="复制这个货号" onclick="A.seCopy()">${icon("copy")}</button>
      <button type="button" class="icon-btn danger" aria-label="删除这个货号" title="删除这个货号" onclick="A.seDelete()">${icon("trash")}</button>
      ${idx > 0 ? `<button type="button" class="btn ghost" onclick="A.seStep('${STEPS[idx - 1][0]}')">上一步</button>` : ""}
      ${next ? `<button type="button" class="btn" onclick="A.seStep('${next[0]}')">下一步<span class="wide-only">：${next[1]}</span></button>`
    : `<button type="button" class="btn" onclick="A.seExport()">${icon("download")}导出业务资料</button>`}
    </div></div>`;
}

Object.assign(A, {
  /** 输入框改动（data-p 路径 + data-t 类型） */
  seIn(el) {
    if (A._ime) return;
    const r = parseInput(el);
    el.classList.toggle("bad", !r.ok);
    if (!r.ok) return;
    setPath(state.se.doc, el.dataset.p, r.v);
    seTouch();
  },

  todoOpen() {
    const todo = state.se.extra.todo;
    const html = STEPS.filter(([k]) => todo.some((x) => x.step === k)).map(([k, label]) => `<div class="todo-sec">${label}</div>
      ${todo.map((x, i) => (x.step === k ? `<button type="button" class="todo-item" onclick="A.todoGo(${i})">${esc(x.label)}<span class="chev">›</span></button>` : "")).join("")}`).join("");
    modal({ title: `待填 ${todo.length} 项`, html: `<div class="todo-list">${html}</div>`, cancelOnly: true, cancelText: "关闭" });
  },
  /** 跳到那一步（物料先展开那一条），滚到那个格子、标黄几秒 */
  todoGo(i) {
    const se = state.se, x = se.extra.todo[i];
    if (!x) return;
    A.modalCancel();
    se.step = x.step;
    if (x.m !== undefined) se.openMat = x.m;
    render();
    const el = x.p.startsWith("#") ? $(x.p.slice(1))
      : document.querySelector(`[data-p="${CSS.escape(x.p)}"]`) || $({ colors: "se-ratio", packings: "se-pk" }[x.p.split(".")[0]]);
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.remove("hl");
    void el.offsetWidth; // 重新触发动画
    el.classList.add("hl");
    if (el.matches("input, select, textarea")) el.focus({ preventScroll: true });
  },

  seStep(k) {
    const se = state.se;
    se.step = k;
    render();
    window.scrollTo(0, 0);
    if (k === "sheets") A.seLoadSheets();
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
          adoptPoIds(se.doc, r.style);
          se.err = null;
          await seSaveNow();
          if (!se.err) toast("已用你的修改覆盖");
        },
        onCancel: () => A.seReload(),
      });
    } else {
      toast(se.err.msg);
      if (se.err.kind === "invalid") return;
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

  seExport() {
    return guard("se-export", async () => {
      if (!(await seFlush())) return toast("还有修改没保存上，先处理保存的问题");
      const st = state.se.extra.status;
      const todo = STEPS.filter(([k]) => st[k] === "todo").map(([, l]) => l);
      const id = state.se.id;
      const doExport = () => previewExport(`${state.se.doc.artNo} 业务资料`, "style", { id }, `/styles/${id}/export`);
      if (!todo.length) return doExport();
      modal({ title: "还没填完", body: `「${todo.join("、")}」还没填完，导出来的表会缺内容。仍然导出吗？`, okText: "仍然导出", onOk: doExport });
    });
  },

  seCopy() {
    return guard("se-copy", async () => {
      if (!(await seFlush())) return toast("还有修改没保存上，先处理保存的问题");
      try {
        const r = await api("POST", `/styles/${state.se.id}/copy`);
        toast(`已复制为 ${r.style.artNo}`);
        go("style", r.style.id);
      } catch (e) { toast((e && e.error) || "复制失败"); }
    });
  },

  seDelete() {
    const se = state.se;
    modal({
      title: `删除货号 ${se.doc.artNo}？`, body: "配比、数量、物料会一起删掉，删了找不回来。", danger: true, okText: "删除",
      onOk: async () => {
        clearTimeout(scheduleSave._t);
        await api("DELETE", `/styles/${se.id}`);
        dropBackup(se.id);
        se.dirty = false;
        const cid = se.doc.contractId;
        state.se = null;
        toast("已删除");
        go("contract", cid, { replace: true });
        return false;
      },
    });
  },
});
