"use strict";
// 采购订单页：抬头（订单编号、供应商、订单负责人、交期、落单日期）→ 勾物料行（订单里全部货号，可跨货号；按尺码订的点开看每码）
// → 条款（品质要求、印花注意、检测指标，新建时带上一张的）→ 预览、导出。改动停 0.8 秒自动保存。
// 明细（名称、门幅、颜色、单价、订料数、金额）都从货号的物料来，这里只管勾哪些。
// 保存时只发这次勾上 / 取消的（pend.add / pend.drop），存完按服务器的结果重排：别人在别处的改动不会被这页盖掉。
// 追加订单：客户加数量时点「追加订单」，这张锁住（只能改抬头、条款），新出一张 ML026A，数量是多出来的；
// 物料行一律挂在原单上（rootId），原单、追加单在页面顶上连成一串。入库情况、去入库也在这页；别的采购订单里有库存的料标出来。

const PO_SAVE_DELAY = 800;
const PO_FIELDS = ["poNo", "supplier", "delivery", "owner", "orderDate", "quality", "printNote", "testNote"];

LOADERS.po = async () => {
  const cur = state.po;
  const same = cur && cur.id === route.id && cur.order;
  if (same && (cur.dirty || cur.saving)) return;
  const [r] = await Promise.all([api("GET", `/purchase-orders/${route.id}`), refreshLookups(), loadStockAvail()]);
  state.po = {
    id: route.id, order: r.order, contract: r.contract, lines: r.lines, chain: r.chain, appendNo: r.appendNo, receipt: r.receipt,
    picked: new Set(r.lines.filter((l) => l.poId === r.order.rootId).map((l) => l.key)),
    pend: { add: new Set(), drop: new Set() },
    dirty: false, saving: false, seq: 0, err: null, savedAt: null,
    showAll: same ? cur.showAll : false, terms: same ? cur.terms : false, preview: null,
    sizesOpen: same ? cur.sizesOpen : new Set(), // 按尺码订的物料，点开了每码明细的那几行
  };
};

/** 合计：勾了的物料行 */
function poTotals(st) {
  const mine = st.lines.filter((l) => st.picked.has(l.key));
  const units = [...new Set(mine.map((l) => l.unit).filter(Boolean))];
  return {
    count: mine.length, units,
    qty: mine.reduce((t, l) => t + l.orderMat, 0), amount: mine.reduce((t, l) => t + l.amount, 0),
    useMissing: mine.filter((l) => l.useMissing).length,
  };
}

function poStateHtml() {
  const st = state.po;
  if (st.err) return `<button type="button" class="save-state err" id="po-save" onclick="A.poErr()"><i></i>没保存上，点这里看原因</button>`;
  if (st.saving) return `<span class="save-state saving" id="po-save" role="status"><i></i>保存中…</span>`;
  if (st.dirty) return `<span class="save-state dirty" id="po-save" role="status"><i></i>有修改，马上保存</span>`;
  return `<span class="save-state" id="po-save" role="status"><i></i>${st.savedAt ? `已保存 ${hhmm(st.savedAt)}` : "已保存"}</span>`;
}
const poPaintSave = () => { const el = $("po-save"); if (el && state.po) el.outerHTML = poStateHtml(); };

/** 一行物料：勾选框 + 名称、颜色、数量金额；按尺码订的下面多一个「按尺码」，点开列出每码的规格和订料数（导出时也是按码拆行） */
function poLineHtml(l, st) {
  const on = st.picked.has(l.key);
  const elsewhere = !on && l.poId && l.poId !== st.order.rootId;
  const frozen = st.order.frozen;
  const sub = [l.color, l.shade, l.part, l.supplier].filter(Boolean).join(" · ");
  const sizes = l.bySize ? l.bySize.filter(([, , qty]) => qty !== 0) : [];
  const open = sizes.length > 0 && st.sizesOpen.has(l.key);
  return `<div class="po-item${on ? " on" : ""}"><label class="po-line">
    <input type="checkbox" ${on ? "checked" : ""} ${frozen ? "disabled" : ""} onchange="A.poPick('${l.key}',this.checked)">
    <div class="row-main"><div class="row-label">${esc(l.name || "（没填名称）")}${l.useMissing ? `<span class="est">单耗待填</span>` : ""}
        ${elsewhere ? `<span class="tag warn">在 ${esc(l.poNo)}</span>` : ""}${stockTagHtml(stockFor(l.kind, l.name, l.color, l.unit, st.order.rootId), l.unit)}</div>
      <div class="row-sub">${esc(sub)}</div></div>
    <div class="row-value"><b>${qtyText(l.orderMat, l.unit)}</b> ${esc(l.unit || "")}<br>${money(l.amount)}</div></label>
    ${sizes.length ? `<button type="button" class="po-sz-btn" aria-expanded="${open}" onclick="A.poSizes('${l.key}')">按尺码 · ${sizes.length} 个码
      <span class="po-sz-chev" aria-hidden="true">›</span></button>` : ""}
    ${open ? `<div class="po-sizes">${sizes.map(([size, spec, qty]) => `<div class="po-sz"><span class="po-sz-k">${esc(size)}</span>
      <span class="po-sz-spec">${esc(spec)}</span><span class="po-sz-v"><b>${qtyText(qty, l.unit)}</b> ${esc(l.unit || "")}</span></div>`).join("")}</div>` : ""}
  </div>`;
}

/** 物料行按货号分组；默认只列这个供应商的和已经勾了的，其余的点「显示其他供应商的」 */
function poLinesHtml(st) {
  const mineSupplier = (l) => l.supplier === st.order.supplier || st.picked.has(l.key);
  const shown = st.showAll ? st.lines : st.lines.filter(mineSupplier);
  const hidden = st.lines.length - shown.length;
  const groups = [];
  for (const l of shown) {
    let g = groups.find((x) => x.styleId === l.styleId);
    if (!g) groups.push((g = { styleId: l.styleId, artNo: l.artNo, factory: l.factory, lines: [] }));
    g.lines.push(l);
  }
  const body = groups.map((g) => {
    const all = g.lines.every((l) => st.picked.has(l.key));
    return `<div class="po-group"><div class="po-group-head"><b>${esc(g.artNo)}</b><span class="muted">${esc(g.factory || "")}</span>
        ${st.order.frozen ? "" : `<button type="button" class="link-btn" onclick="A.poPickStyle('${g.styleId}',${!all})">${all ? "全不选" : "全选"}</button>`}</div>
      ${g.lines.map((l) => poLineHtml(l, st)).join("")}</div>`;
  }).join("");
  const more = !st.order.frozen && (hidden || st.showAll)
    ? `<div class="btn-row"><button type="button" class="btn ghost mini" onclick="A.poShowAll()">${st.showAll ? "只看这个供应商的" : `显示其他供应商的物料（${hidden}）`}</button></div>` : "";
  return `<div class="card">${body || emptyHtml(st.lines.length ? "这个供应商在这个订单里没有物料" : "这个订单的货号还没有物料", "style")}${more}</div>`;
}

/** 原单 → 追加单连成一串，点哪张去哪张；锁住的标出来 */
function poChainHtml(st) {
  if (st.chain.length < 2) return "";
  return `<div class="po-chain" aria-label="原单和追加单">${st.chain.map((c, i) => `${i ? `<span class="po-chain-sep" aria-hidden="true">→</span>` : ""}
    <button type="button" class="po-chain-item${c.id === st.id ? " on" : ""}" ${c.id === st.id ? `aria-current="page"` : `onclick="go('po','${c.id}')"`}>
      ${esc(c.poNo)}${c.frozen ? `<span class="tag grey">已锁</span>` : ""}</button>`).join("")}</div>`;
}

/** 入库情况：没入库 / 哪天入的、校正了几行、实收金额；点进入库页 */
function poReceiptHtml(st) {
  const rc = st.receipt;
  return `<section class="group"><div class="card"><div class="row-item tap" role="button" tabindex="0" onclick="go('receipt','${st.id}')">
    <span class="row-ic c-in">${icon("inbound")}</span>
    <div class="row-main"><div class="row-label">采购入库 ${inboundStatusHtml(rc)}</div>
      ${rc ? `<div class="row-sub">实收 ${money(rc.amount)}</div>` : ""}</div><span class="chev">›</span></div></div></section>`;
}

function vPurchaseOrder() {
  const st = state.po;
  if (!st || st.id !== route.id || !st.order) return skeletonHtml(5);
  const o = st.order;
  const last = st.chain[st.chain.length - 1].id === st.id;
  const t = poTotals(st);
  const f = (label, key, attrs = "", ph = "") => `<label class="field"><span>${label}</span>
    <input class="in" value="${esc(o[key] || "")}" placeholder="${esc(ph)}" autocomplete="off" data-k="${key}" oninput="A.poIn(this)" ${IME_ATTRS} ${attrs}></label>`;
  const date = (label, key) => `<label class="field"><span>${label}</span>
    <input class="in" type="date" value="${esc(o[key] || "")}" data-k="${key}" oninput="A.poIn(this)"></label>`;
  const area = (label, key, rows) => `<label class="m-field"><span>${label}</span>
    <textarea class="in" rows="${rows}" data-k="${key}" oninput="A.poIn(this)" ${IME_ATTRS}>${esc(o[key] || "")}</textarea></label>`;
  const units = t.units.length === 1 ? t.units[0] : "";

  return `<div class="st-head"><h2 class="st-title">${esc(o.poNo)}</h2>${o.baseId ? `<span class="tag grey">追加</span>` : ""}
      ${o.frozen ? `<span class="tag warn" title="已经追加过，数量锁住了；要加减物料到最后一张追加单里改">已锁</span>` : ""}${poStateHtml()}
      <div class="st-sub">${esc([st.contract && `订单 ${st.contract.contractNo}`, o.supplier].filter(Boolean).join(" · "))}</div>
      ${poChainHtml(st)}</div>
    <section class="group"><div class="card">
      <div class="field-row">${f("订单编号", "poNo", `onblur="poNoBlur()"`, "ML026")}${f("面料厂 / 供应商", "supplier", dlAttr("supplier"))}</div>
      <div class="field-row">${f("订单负责人", "owner", dlAttr("salesperson"))}${date("交期（到厂）", "delivery")}</div>
      <div class="field-row">${date("落单日期", "orderDate")}</div>
    </div></section>
    <section class="group"><div class="stat-row po-stats">
      <div class="stat"><div class="stat-k">物料</div><div class="stat-v">${t.count}<small>条</small></div></div>
      <div class="stat"><div class="stat-k">订料数</div><div class="stat-v">${t.units.length > 1 ? "—" : qtyText(t.qty, t.units[0])}<small>${esc(units)}</small></div></div>
      <div class="stat"><div class="stat-k">订料金额</div><div class="stat-v money-v">${money(t.amount)}</div></div>
    </div>${t.useMissing ? `<div class="warn-box">有 ${t.useMissing} 条物料单耗还没填，订料数是 0。</div>` : ""}</section>
    ${poReceiptHtml(st)}
    <section class="group"><div class="group-title">物料</div>${poLinesHtml(st)}</section>
    <section class="group"><div class="card">
      <div class="row-item tap" role="button" tabindex="0" aria-expanded="${st.terms}" onclick="A.poTerms()">
        <div class="row-main"><div class="row-label">条款</div><div class="row-sub">品质要求、印花注意、检测指标</div></div><span class="chev">${st.terms ? "⌃" : "›"}</span></div>
      ${st.terms ? `<div class="card-pad" style="padding-top:0">${area("品质要求（一行一条）", "quality", 9)}${area("印花注意", "printNote", 4)}
        ${area("检测指标（表格一行一条，格子之间用 | 隔开）", "testNote", 14)}</div>` : ""}
    </div></section>
    ${st.preview ? `<section class="group"><div class="group-title">预览</div>${st.preview === "loading" ? skeletonHtml(4)
      : st.preview.error ? emptyHtml(st.preview.error, "warn") : `<div class="sheet-paper">${gridHtml(st.preview.sheets[0], st.preview.styles)}</div>`}</section>` : ""}
    <div class="actionbar"><div class="actionbar-in">
      ${last ? `<button type="button" class="icon-btn danger" aria-label="删除这张采购订单" title="删除这张采购订单" onclick="A.poDelete()">${icon("trash")}</button>` : ""}
      ${last && !o.frozen ? `<button type="button" class="btn ghost" onclick="A.poAppend()">${icon("plus")}追加订单</button>` : ""}
      <button type="button" class="btn ghost" onclick="A.poPreview()">${st.preview ? "收起预览" : "预览"}</button>
      <button type="button" class="btn" onclick="A.poExport()">${icon("download")}导出采购订单</button>
    </div></div>`;
}

/** 勾上 / 取消一行：页面马上变，保存时只发这些改动 */
function poToggle(st, key, on) {
  if (on) { st.picked.add(key); st.pend.add.add(key); st.pend.drop.delete(key); }
  else { st.picked.delete(key); st.pend.drop.add(key); st.pend.add.delete(key); }
}

function poSchedule(delay = PO_SAVE_DELAY) {
  clearTimeout(poSchedule._t);
  poSchedule._t = setTimeout(() => poSaveNow(), delay);
}

function poTouch() {
  const st = state.po;
  st.seq++;
  st.dirty = true;
  if (st.err && st.err.kind !== "invalid") st.err = null;
  poSchedule();
  poPaintSave();
}

async function poSaveNow() {
  const st = state.po;
  if (!st || st.saving || !st.dirty) return;
  clearTimeout(poSchedule._t);
  st.saving = true;
  const seq = st.seq;
  poPaintSave();
  const body = Object.fromEntries(PO_FIELDS.map((k) => [k, st.order[k]]));
  const sent = { add: [...st.pend.add], drop: [...st.pend.drop] };
  if (sent.add.length) body.add = sent.add;
  if (sent.drop.length) body.drop = sent.drop;
  try {
    const r = await api("PUT", `/purchase-orders/${st.id}`, body);
    st.err = null;
    st.savedAt = Date.now();
    if (st.seq === seq) st.dirty = false;
    // 发出去的已经生效；保存期间又勾的留着下次发。勾选以服务器为准，再叠上还没发的
    sent.add.forEach((k) => st.pend.add.delete(k));
    sent.drop.forEach((k) => st.pend.drop.delete(k));
    const before = [...st.picked].sort().join();
    st.lines = r.lines;
    Object.assign(st, { chain: r.chain, appendNo: r.appendNo, receipt: r.receipt });
    st.picked = new Set(r.lines.filter((l) => l.poId === st.order.rootId).map((l) => l.key));
    st.pend.add.forEach((k) => st.picked.add(k));
    st.pend.drop.forEach((k) => st.picked.delete(k));
    // 勾选跟页面上不一样了（别人刚改过）就重画；正在打字时先不动，免得打断输入
    const typing = document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName) && document.activeElement.type !== "checkbox";
    if (state.po === st && before !== [...st.picked].sort().join() && !typing) render();
  } catch (e) {
    st.err = { kind: e.network ? "network" : "invalid", msg: (e && e.error) || "保存失败" };
  } finally {
    st.saving = false;
    if (state.po === st) {
      poPaintSave();
      if (st.dirty && !st.err) poSchedule();
      if (st.err && st.err.kind === "network") poSchedule(10000);
    }
  }
}

/** 编号输入框离开时存（打字时不存） */
function poNoBlur() { if (state.po && state.po.dirty) poTouch(); }

/** 等保存完（导出、预览、离开之前），存不上返回 false */
async function poFlush() {
  const st = state.po;
  if (!st) return true;
  for (let i = 0; i < 100 && st.saving; i++) await new Promise((r) => setTimeout(r, 100));
  if (st.dirty) await poSaveNow();
  return !st.dirty && !st.err;
}

window.addEventListener("beforeunload", (e) => {
  const st = state.po;
  if (route.v === "po" && st && (st.dirty || st.saving)) { e.preventDefault(); e.returnValue = ""; }
});

Object.assign(A, {
  poIn(el) {
    if (A._ime) return;
    const st = state.po;
    st.order[el.dataset.k] = el.value;
    // 编号打到一半可能跟别的采购订单撞号：先记下没存，离开输入框再存（poNoBlur）；离开页面、导出前照样会存
    if (el.dataset.k === "poNo") { st.seq++; st.dirty = true; poPaintSave(); return; }
    poTouch();
  },

  poPick(key, on) {
    poToggle(state.po, key, on);
    poTouch();
    render();
  },

  poPickStyle(styleId, on) {
    const st = state.po;
    const shown = st.lines.filter((l) => l.styleId === styleId && (st.showAll || l.supplier === st.order.supplier || st.picked.has(l.key)));
    for (const l of shown) poToggle(st, l.key, on);
    poTouch();
    render();
  },

  poShowAll() { state.po.showAll = !state.po.showAll; render(); },
  poSizes(key) {
    const open = state.po.sizesOpen;
    if (!open.delete(key)) open.add(key);
    render();
  },
  poTerms() { state.po.terms = !state.po.terms; render(); },

  poErr() {
    const st = state.po;
    if (!st || !st.err) return;
    toast(st.err.msg);
    if (st.err.kind === "network") { st.err = null; poSaveNow(); }
  },

  poLeave() {
    const st = state.po;
    if (st && st.dirty) poSaveNow();
  },

  poPreview() {
    return guard("po-preview", async () => {
      const st = state.po;
      if (st.preview) { st.preview = null; return render(); }
      st.preview = "loading";
      render();
      if (!(await poFlush())) { st.preview = { error: "还有修改没保存上，先处理页面顶部的保存问题" }; return render(); }
      try { st.preview = await api("GET", `/purchase-orders/${st.id}/sheet`); }
      catch (e) { st.preview = { error: (e && e.error) || "加载失败" }; }
      if (state.po === st) render();
    });
  },

  poExport() {
    return guard("po-export", async () => {
      if (!(await poFlush())) return toast("还有修改没保存上，先处理保存的问题");
      const id = state.po.id;
      previewExport(`采购订单 ${state.po.order.poNo}`, "purchaseOrder", { id }, `/purchase-orders/${id}/export`);
    });
  },

  /** 追加订单：这张锁住，新出一张（编号默认 ML026A，能改，不能跟别的重） */
  poAppend() {
    const st = state.po;
    modal({
      title: `在 ${st.order.poNo} 上追加订单`,
      body: `${st.order.poNo} 的数量锁住不再变；新单的数量 = 以后货号里算出来的 − 已经订的。`,
      html: mField("pa-no", "追加单编号", st.appendNo, `autocomplete="off"`),
      okText: "追加",
      onOk: async () => {
        if (!(await poFlush())) { toast("还有修改没保存上，先处理保存的问题"); return false; }
        const r = await api("POST", `/purchase-orders/${st.id}/append`, { poNo: val("pa-no") });
        toast(`已追加 ${r.order.poNo}`);
        go("po", r.order.id);
      },
    });
  },

  poDelete() {
    const st = state.po;
    modal({
      title: `删除采购订单 ${st.order.poNo}？`,
      body: st.order.baseId ? "删了这张追加单，前一张解锁，数量重新照货号算。删了找不回来。" : "勾的物料会放回去（货号里的物料不受影响），删了找不回来。",
      danger: true, okText: "删除",
      onOk: async () => {
        clearTimeout(poSchedule._t);
        await api("DELETE", `/purchase-orders/${st.id}`);
        st.dirty = false;
        const cid = st.order.contractId;
        state.po = null;
        toast("已删除");
        go("contract", cid, { replace: true });
        return false;
      },
    });
  },
});
