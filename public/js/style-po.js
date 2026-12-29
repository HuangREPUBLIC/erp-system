"use strict";
// 物料卡片上的采购弹窗：勾物料生成采购合同、追加采购合同、确认使用库存、批量添加到本季节别的货号。
// 弹窗里的草稿放在 spDraft（同一时间只开一个弹窗）；勾选只改那一行的样式不重画，填了一半的合同号不丢。

let spDraft = null;
const spKey = (m, l) => `${m.id}:${l.colorIdx == null ? "" : l.colorIdx}`; // 跟后端 lineKey 一样
/** 输入框里的数：空是 null，不是数字是 NaN */
const spNum = (v) => { const t = String(v ?? "").trim().replace(/[,，]/g, ""); return t === "" ? null : Number(t); };
const spR2 = (v) => Math.round(v * 100) / 100;
const spSize = (size, spec) => `${esc(size)}${spec ? ` ${esc(spec)}` : ""}`;
const spColor = (x) => esc([x.colorIdx ? `VAR.${x.colorIdx}` : "", x.color].filter(Boolean).join(" ") || "—");
const spRedraw = (html) => { modalState.html = html; const box = $("mask").querySelector(".m-html"); if (box) box.innerHTML = html; };
/** 按钮点了拉数据：转圈、防连点，出错提示 */
const spTry = (key, fn) => guard(key, () => fn().catch((e) => toast((e && e.error) || "操作失败")));
/** 先存盘（服务器按存上的算）；存不上说原因 */
async function spFlushed() {
  if (await seFlush()) return true;
  toast((state.se.err && state.se.err.msg) || "还有修改没保存上");
  return false;
}

/* ---------- 勾物料 → 生成采购合同 ---------- */
/** 能不能勾：整条都没进采购合同（勾了生成、删除都行），或者还有没进的行要采购；没进的那几行采购数是 0（色组没填数量）就不出方框 */
const spOpen = (m) => {
  const none = !m.lines.some((l) => l.poId), c = state.se.calc.materials[state.se.doc.materials.indexOf(m)];
  return m.kind !== "labor" && m.lines.some((l, j) => !l.poId && (none || c.lines[j].buyMat > 0));
};
const spPicked = (m) => !!(state.se.poPick && state.se.poPick[m.id]) && spOpen(m);

function spGenHtml() {
  const g = spDraft;
  const rows = g.rows.map((x, k) => `<tr class="${x.on ? "" : "off"}">
    <td class="sp-ck"><input type="checkbox" ${x.on ? "checked" : ""} aria-label="${esc(x.artNo)} ${spColor(x)}" onchange="A.spOn(${k},this)"></td>
    <td class="sp-art">${esc(x.artNo)}</td><td>${esc(x.name)}</td><td>${spColor(x)}</td>
    <td class="r">${qtyText(x.orderMat, x.unit)} ${esc(x.unit || "")}${x.stockUsed > 0 ? `<div class="sp-sub">用库存 ${qtyText(x.stockUsed, x.unit)}</div>` : ""}${
      x.bySize ? `<div class="sp-sub">${x.bySize.filter((s) => s[2]).map(([s, spec, q]) => `${spSize(s, spec)} ${qtyText(q, x.unit)}`).join("　")}</div>` : ""}</td></tr>`).join("");
  return `<div class="sp-head">${mField("sp-no", "合同号", g.poNo)}${mField("sp-sup", "供应商", g.supplier, "readonly")}</div>
    <div class="tbl-wrap sp-wrap"><table class="tbl sp-tbl"><thead><tr><th class="sp-ck"></th><th>货号</th><th>名称</th><th>颜色</th><th class="r">采购数</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

/* ---------- 追加：在采购合同里的行，缺口 = 实裁需要 − 已采购 − 已用库存（按码的每码算，取正数之和） ---------- */
function spGap(m, i, j) {
  const l = m.lines[j], c = state.se.calc.materials[i].lines[j];
  if (!l.poId || !c) return 0;
  // 已采购：链上最后一张锁住了按锁住的数，没锁住就是现在实时的采购数
  const b = (state.se.bought || {})[spKey(m, l)];
  if (c.inBySize && (!b || b.sizes)) {
    return Object.keys(c.inBySize).reduce((t, s) => {
      const u = (c.usedBySize && c.usedBySize[s]) || 0;
      const got = b ? (b.sizes && b.sizes[s]) || 0 : Math.max(0, ((c.bySize && c.bySize[s]) || 0) - u);
      return t + Math.max(0, c.inBySize[s] - got - u);
    }, 0);
  }
  const u = c.used || 0;
  return c.inMat - (b ? b.qty : Math.max(0, c.orderMat - u)) - u;
}
const spAppendable = (m, i) => m.kind !== "labor" && m.lines.some((l, j) => spGap(m, i, j) > 1e-6);
const spSum = (sizes) => sizes.reduce((t, s) => t + (spNum(s.qty) || 0), 0);

function spAppendHtml(r) {
  const rows = spDraft.rows.map((x, k) => {
    const u = esc(x.unit || "");
    const add = x.sizes
      ? `<div class="sp-szs">${x.sizes.map((s, q) => `<label><span>${spSize(s.size, s.spec)}</span><input class="in" value="${qtyVal(s.qty, x.unit)}" inputmode="decimal"
          autocomplete="off" aria-label="${esc(x.artNo)} ${esc(s.size)} 追加数" oninput="A.spAppSize(${k},${q},this.value)"></label>`).join("")}
          <span>合计 <b id="sp-tot-${k}">${qtyText(spSum(x.sizes), x.unit)}</b> ${u}</span></div>`
      : `<input class="in sp-q" value="${qtyVal(x.qty, x.unit)}" inputmode="decimal" autocomplete="off" aria-label="${esc(x.artNo)} 追加数"
          oninput="A.spSet(${k},'qty',this.value)"> ${u}`;
    return `<tr class="${x.on ? "" : "off"}"><td class="sp-ck"><input type="checkbox" ${x.on ? "checked" : ""} aria-label="追加 ${esc(x.artNo)} ${spColor(x)}" onchange="A.spOn(${k},this)"></td>
      <td class="sp-art">${esc(x.artNo)}</td><td>${spColor(x)}</td>
      <td class="r">${qtyText(x.need, x.unit)}</td><td class="r">${qtyText(x.bought, x.unit)}</td><td class="r">${qtyText(x.used, x.unit)}</td><td>${add}</td></tr>`;
  }).join("");
  return `<div class="sp-head">${mField("sp-no", "合同号", r.poNo)}${mField("sp-sup", "供应商", r.supplier, "readonly")}</div>
    <div class="tbl-wrap sp-wrap"><table class="tbl sp-tbl"><thead><tr><th class="sp-ck"></th><th>货号</th><th>颜色</th>
      <th class="r">实裁需要</th><th class="r">已采购</th><th class="r">已用库存</th><th>追加数</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

async function spAppendOk(r) {
  const lines = [];
  for (const x of spDraft.rows.filter((y) => y.on)) {
    const bad = (n) => n !== null && !(n >= 0);
    if (x.sizes) {
      const sizes = {};
      for (const s of x.sizes) {
        const n = spNum(s.qty);
        if (bad(n)) { toast(`${x.artNo} ${s.size} 追加数不对`); return false; }
        if (n !== null) sizes[s.size] = n;
      }
      lines.push({ key: x.key, sizes });
    } else {
      const n = spNum(x.qty);
      if (bad(n)) { toast(`${x.artNo} 追加数不对`); return false; }
      lines.push({ key: x.key, qty: n || 0 });
    }
  }
  const poNo = val("sp-no");
  const res = await api("POST", `/purchase-orders/${r.rootId}/append`, { poNo, lines });
  toast(`已追加 ${(res.order && res.order.poNo) || poNo}`);
  await LOADERS.style();
  render();
}

/* ---------- 确认使用库存：按单价分组，每组填用多少（按码的每码填），每个库存原单写一批 use 出库 ---------- */
function spUseOpen(i, j) {
  const se = state.se, m = se.doc.materials[i], l = m.lines[j], c = se.calc.materials[i].lines[j];
  const sizes = m.bySize ? se.doc.sizes : [""];
  // 还差 = 总需要（订料数）− 已用库存，按码订货的每码算
  const left = {};
  for (const s of sizes) left[s] = s ? ((c.bySize && c.bySize[s]) || 0) - ((c.usedBySize && c.usedBySize[s]) || 0) : c.orderMat - (c.used || 0);
  const groups = [];
  for (const it of stkLine(m, l)) {
    const price = it.price == null ? null : Math.round(it.price * 1e4) / 1e4;
    let g = groups.find((x) => x.price === price);
    if (!g) groups.push((g = { price, items: [], avail: {}, qty: {} }));
    g.items.push(it);
    g.avail[it.size] = (g.avail[it.size] || 0) + it.qty;
  }
  // 默认从第一组起依次取 min(库存, 还差)
  for (const g of groups) {
    for (const s of sizes) {
      const n = Math.max(0, Math.min(g.avail[s] || 0, left[s]));
      g.qty[s] = n > 1e-9 ? qtyVal(spR2(n), m.unit) : "";
      left[s] -= n;
    }
  }
  const used = l.batches.filter((b) => b.use);
  if (!groups.length && !used.length) { A.modalCancel(); return toast("没有能用的库存"); }
  spDraft = { i, j, groups, sizes, used };
  const u = esc(m.unit || "");
  const src = (id) => { const o = stockOrderOf(id) || {}; return [o.contractNo, o.poNo || se.poNos[id]].filter(Boolean).join(" ") || "—"; };
  const top = used.map((b, n) => `<div class="sp-used-row"><span class="tag ok">已用 ${esc(src(b.src))}</span><b>${qtyText(b.picked, m.unit)}</b> ${u}
      <span class="muted">单价 ${priceText(b.price)}${b.sizes ? ` · ${b.sizes.map(([s, spec, q]) => `${spSize(s, spec)} ${qtyText(q, m.unit)}`).join("　")}` : ""}</span>
      <button type="button" class="act-btn o-red" onclick="A.spUseUndo(${n},this)">撤销</button></div>`).join("");
  const rows = groups.map((g, n) => `<tr><td class="r">${priceText(g.price)}</td>
      <td>${esc([...new Set(g.items.map((it) => `${it.contractNo} ${it.poNo}`))].join("、"))}</td>
      <td><div class="sp-szs">${sizes.map((s, q) => (g.avail[s] > 0 ? `<label>${s ? `<span>${spSize(s, stkSpec(m, s))}</span>` : ""}
        <input class="in" value="${esc(g.qty[s])}" inputmode="decimal" autocomplete="off" aria-label="${esc(s)} 使用数量" oninput="A.spUseQty(${n},${q},this.value)">
        <small>库存 ${qtyText(g.avail[s], m.unit)}</small></label>` : "")).join("")}</div></td></tr>`).join("");
  modal({
    title: `使用库存 · ${matTitle(m)}${l.color ? ` ${l.color}` : ""}`, cls: "wide", okText: "确认使用", onOk: spUseOk,
    html: `${top ? `<div class="sp-used">${top}</div>` : ""}${rows ? `<div class="tbl-wrap sp-wrap"><table class="tbl sp-tbl">
      <thead><tr><th class="r">单价</th><th>库存在</th><th>使用数量（${u}）</th></tr></thead><tbody>${rows}</tbody></table></div>` : ""}`,
  });
}

function spUseOk() {
  const { i, j, groups, sizes } = spDraft;
  const m = state.se.doc.materials[i], l = m.lines[j];
  const out = new Map(); // 库存原单 + 单价 → 一批（按码的各码合在这一批的 sizes 里）
  for (const g of groups) {
    for (const s of sizes) {
      const want = spNum(g.qty[s]);
      if (want === null || want === 0) continue;
      if (!(want > 0) || want > spR2(g.avail[s] || 0) + 1e-6) { toast(`使用数量不对（这组库存 ${qtyText(g.avail[s] || 0, m.unit)}）`); return false; }
      let left = want;
      for (const it of g.items) {
        if (it.size !== s || left <= 1e-9) continue;
        const take = Math.min(it.qty, left), k = `${it.poId}|${g.price}`;
        left -= take;
        if (!out.has(k)) out.set(k, { src: it.poId, price: g.price, by: {} });
        out.get(k).by[s] = (out.get(k).by[s] || 0) + take;
      }
    }
  }
  if (!out.size) { toast("先填使用数量"); return false; }
  for (const b of out.values()) {
    const sz = sizes.filter((s) => b.by[s] > 0).map((s) => [s, stkSpec(m, s), spR2(b.by[s])]);
    l.batches.push({ date: todayStr(), bolts: null, picked: spR2(sz.reduce((t, x) => t + x[2], 0)), extraFee: null,
      src: b.src, use: true, price: b.price, ...(m.bySize ? { sizes: sz } : {}) });
  }
  spUseChanged();
  // 说清楚这下变了什么：用了多少、订料数（采购数）减到多少、订料金额
  const c = state.se.calc.materials[i].lines[j], u = m.unit || "";
  toast(`已用库存 ${qtyText(c.used, m.unit)}${u}，订料数 ${qtyText(c.orderMat, m.unit)} → ${qtyText(c.buyMat, m.unit)}${u}，订料金额 ${money(c.orderAmount)}`);
}

/** 改了使用库存：重算、保存；存上后再拉一次库存，标签上的数跟着变 */
function spUseChanged() {
  const se = state.se;
  seTouch();
  render();
  seFlush().then(loadStockAvail).then(() => { if (state.se === se && route.v === "style" && !modalState) render(); });
}

/* ---------- 批量添加：这条物料（只读）加到本季节别的货号，每个货号填使用部位、净单耗、颜色 ---------- */
function spBatchHtml() {
  const g = spDraft, m = state.se.doc.materials[g.i], k = m.kind, byColor = m.basis === "color";
  const dl = k === "fabric" ? (matPrint(m) ? "printColor" : "color.solid") : `color.${k}`;
  const kv = (label, v) => (v === null || v === undefined || v === "" ? "" : `<div><span>${label}</span>${esc(v)}</div>`);
  const info = `<div class="sp-info">${kv("类别", ERP_CALC.KINDS[k])}${kv("品类", m.label)}${kv("名称", m.name)}${kv("供应商", m.supplier)}${kv("单位", m.unit)}${
    k === "fabric" ? kv("门幅（米）", m.width) + kv("克重（g/㎡）", m.gsm) : ""}${kv("单价", priceRangeText(m))}${kv("数量按", ERP_CALC.BASIS[m.basis])}${
    kv("损耗率", m.lossRate ? `${pctVal(m.lossRate)}%` : "")}</div>`;
  const off = (on) => (on ? "" : "disabled");
  const rows = g.rows.map((r, n) => `<tr class="${r.on ? "" : "off"}">
    <td class="sp-ck"><input type="checkbox" ${r.on ? "checked" : ""} aria-label="加到 ${esc(r.artNo)}" onchange="A.spBatchOn(${n},this.checked)"></td>
    <td class="sp-art">${esc(r.artNo)}</td>
    <td><input class="in sp-part" value="${esc(r.part)}" placeholder="使用部位" aria-label="${esc(r.artNo)} 使用部位" ${off(r.on)} ${dlAttr(`part.${k}`)}
      oninput="A.spSet(${n},'part',this.value)"></td>
    <td><input class="in sp-q" value="${esc(r.netUse)}" inputmode="decimal" autocomplete="off" placeholder="单耗" aria-label="${esc(r.artNo)} 单耗" ${off(r.on)}
      oninput="A.spSet(${n},'netUse',this.value)"></td>
    <td>${!byColor ? `<input class="in sp-one" value="${esc(r.color)}" placeholder="颜色 / 规格" aria-label="${esc(r.artNo)} 颜色" ${off(r.on)} ${dlAttr(dl)}
        oninput="A.spSet(${n},'color',this.value)">`
      : r.colors.length ? `<div class="sp-colors">${r.colors.map((c, q) => `<span class="sp-c${c.on ? "" : " off"}">
        <label><input type="checkbox" ${c.on ? "checked" : ""} ${off(r.on)} onchange="A.spBatchColorOn(${n},${q},this.checked)"><b>VAR.${c.idx}</b>${esc(c.name || "")}</label>
        <input class="in" value="${esc(c.color)}" placeholder="颜色" aria-label="${esc(r.artNo)} VAR.${c.idx} 颜色" ${off(r.on && c.on)} ${dlAttr(dl)}
          oninput="A.spBatchColor(${n},${q},this.value)"></span>`).join("")}</div>`
      : `<span class="muted">这个货号还没有色组</span>`}</td></tr>`).join("");
  const all = g.rows.every((r) => r.on);
  return `${info}<div class="tbl-wrap sp-wrap"><table class="tbl sp-tbl"><thead><tr>
    <th class="sp-ck"><input type="checkbox" ${all ? "checked" : ""} aria-label="全选" onchange="A.spBatchAll(this.checked)"></th>
    <th>货号</th><th>使用部位</th><th>${k === "fabric" ? `净单耗（${ERP_CALC.byLength(m) ? esc(m.unit) : "米"}/件）` : "每件用量"}</th><th>${byColor ? "色组 · 颜色" : "颜色 / 规格"}</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

async function spBatchOk() {
  const g = spDraft, se = state.se, m = se.doc.materials[g.i];
  const rows = g.rows.filter((r) => r.on);
  if (!rows.length) { toast("先勾要加到哪些货号"); return false; }
  const bad = rows.find((r) => Number.isNaN(spNum(r.netUse)));
  if (bad) { toast(`${bad.artNo} 单耗不是数字`); return false; }
  const byColor = m.basis === "color";
  const none = byColor && rows.find((r) => !r.colors.some((c) => c.on));
  if (none) { toast(`${none.artNo} 至少勾一个色组`); return false; }
  // 单价：各色组一样就带上，不一样留空（别的货号的颜色对不上）
  const prices = [...new Set(m.lines.map((l) => spNum(l.price)))];
  const { kind, label, name, supplier, unit, width, gsm, lossRate, basis, inBagCost, inBoxCost, roundQty } = m;
  const material = { kind, label, part: partsOf(m), name, supplier, unit, width, gsm, lossRate, basis, inBagCost, inBoxCost, roundQty,
    price: prices.length === 1 && !Number.isNaN(prices[0]) ? prices[0] : null };
  const targets = rows.map((r) => ({ styleId: r.id, part: r.part.trim(), netUse: spNum(r.netUse), color: r.color.trim(),
    lines: byColor ? r.colors.filter((c) => c.on).map((c) => ({ colorIdx: c.idx, color: c.color.trim() })) : [] }));
  const res = await api("POST", `/contracts/${se.doc.contractId}/materials`, { material, targets,
    ...(imgsOf(se, m.id).length ? { from: { styleId: se.id, materialId: m.id } } : {}) });
  toast(`已加到 ${res.count} 个货号`);
}

Object.assign(A, {
  sePoPick(i, on) {
    const se = state.se;
    (se.poPick || (se.poPick = {}))[se.doc.materials[i].id] = on;
    render();
  },

  /** 这一类勾的物料生成一张采购合同：先存盘；候选是本季节同类、同供应商、同名称还没进采购合同的行，本货号勾的默认勾上 */
  sePoGen(kind) {
    return spTry("sp-gen", async () => {
      const se = state.se, d = se.doc;
      const mats = d.materials.filter((m) => m.kind === kind && spPicked(m));
      const sups = new Set(mats.map((m) => String(m.supplier || "").trim()));
      if (!mats.length) return;
      if (sups.has("")) return toast("先填供应商");
      if (sups.size > 1) return toast("一张采购合同只能一个供应商");
      if (!(await spFlushed())) return;
      const r = await api("GET", `/contracts/${d.contractId}/open-lines`);
      const supplier = [...sups][0], ids = new Set(mats.map((m) => m.id));
      const names = new Set(mats.map((m) => String(m.name || m.label || "").trim()));
      // 采购数为 0（全用库存）的不列；本货号勾的排上面
      const rows = r.lines.filter((x) => x.kind === kind && String(x.supplier || "").trim() === supplier && names.has(String(x.name || "").trim()) && x.orderMat > 0)
        .map((x) => ({ ...x, on: x.styleId === se.id && ids.has(String(x.key).split(":")[0]) }))
        .sort((a, b) => b.on - a.on);
      if (!rows.some((x) => x.on)) return toast("勾的物料订料数是 0，不用采购");
      spDraft = { poNo: (r.nextNos && r.nextNos[kind]) || "", supplier, rows };
      modal({
        title: "生成采购合同", cls: "xwide", html: spGenHtml(), okText: "生成",
        onOk: async () => {
          const keys = spDraft.rows.filter((x) => x.on).map((x) => x.key);
          if (!keys.length) { toast("先勾要采购的物料"); return false; }
          const poNo = val("sp-no");
          const res = await api("POST", `/contracts/${d.contractId}/purchase-orders`, { poNo, supplier, keys });
          toast(`已生成 ${(res.order && res.order.poNo) || poNo}`);
          await LOADERS.style();
          render();
        },
      });
    });
  },
  spOn(k, el) {
    spDraft.rows[k].on = el.checked;
    el.closest("tr").classList.toggle("off", !el.checked);
  },
  spSet(k, key, v) { spDraft.rows[k][key] = v; },

  /** 追加：拿这条物料第一行有缺口的所在采购合同链，列出链上同名称的各行（跨货号） */
  seMatAppend(i) {
    return spTry("sp-append", async () => {
      const m = state.se.doc.materials[i];
      if (!(await spFlushed())) return;
      // 有缺口的那行优先；没缺口也能打开（自己填追加数）
      let j = m.lines.findIndex((l, k) => spGap(m, i, k) > 1e-6);
      if (j < 0) j = m.lines.findIndex((l) => l.poId);
      if (j < 0) return toast("这条物料还没进采购合同，先勾上生成采购合同");
      const l = m.lines[j];
      const r = await api("GET", `/purchase-orders/${l.poId}/append-preview?key=${encodeURIComponent(spKey(m, l))}`);
      const def = (gap, toInt) => (gap > 1e-6 ? (toInt ? Math.ceil(gap - 1e-6) : spR2(gap)) : 0);
      spDraft = { rows: r.rows.map((x) => ({ ...x, on: x.sizes ? x.sizes.some((s) => s.gap > 1e-6) : x.gap > 1e-6,
        qty: def(x.gap, x.toInt), sizes: x.sizes && x.sizes.map((s) => ({ ...s, qty: def(s.gap, x.toInt) })) })) };
      modal({ title: "追加采购合同", cls: "xwide", html: spAppendHtml(r), okText: "追加", onOk: () => spAppendOk(r) });
    });
  },
  spAppSize(k, q, v) {
    const x = spDraft.rows[k];
    x.sizes[q].qty = v;
    const el = $("sp-tot-" + k);
    if (el) el.textContent = qtyText(spSum(x.sizes), x.unit);
  },

  /** 确认使用：先存盘再拉一次库存（刚确认、还没存上的也扣掉） */
  seUseStock(i, j) {
    return spTry("sp-use", async () => {
      if (!(await spFlushed())) return;
      await loadStockAvail();
      spUseOpen(i, j);
    });
  },
  spUseQty(n, q, v) { spDraft.groups[n].qty[spDraft.sizes[q]] = v; },
  /** 撤销一批：从这条物料行删掉（按批次对象找，连点、点别的行都不会删错），存上后重新拉库存再列 */
  spUseUndo(n, el) {
    const se = state.se, { i, j, used } = spDraft, l = se.doc.materials[i].lines[j];
    const at = l.batches.indexOf(used[n]);
    if (at < 0) return;
    l.batches.splice(at, 1);
    el.closest(".sp-used-row").remove();
    seTouch();
    render();
    return spTry("sp-use", async () => {
      if (!(await spFlushed())) return;
      await loadStockAvail();
      // 库存退回来了：页面也重画，不然「确认使用」按钮要等下次刷新才回来（关了弹窗就看不到了）
      if (state.se === se && route.v === "style") render();
      if (modalState) spUseOpen(i, j);
    });
  },

  seMatBatch(i) {
    return spTry("sp-batch", async () => {
      const se = state.se, m = se.doc.materials[i];
      if (!String(m.name || m.label || "").trim()) return toast("物料要填名称");
      const list = (await api("GET", `/contracts/${se.doc.contractId}`)).styles.filter((s) => s.id !== se.id);
      if (!list.length) return toast("这个季节没有别的货号");
      // 面料各款用量不同，净单耗不带；辅料、包装一般一样就带上
      const part = partsOf(m), netUse = m.kind === "fabric" || m.netUse == null ? "" : String(m.netUse);
      const color = m.basis === "color" ? "" : (m.lines[0] && m.lines[0].color) || "";
      spDraft = { i, rows: list.map((s) => ({ id: s.id, artNo: s.artNo, on: false, part, netUse, color,
        colors: (s.colors || []).map((c) => ({ idx: c.idx, name: c.name, on: true, color: "" })) })) };
      modal({ title: `批量添加「${matTitle(m)}」`, cls: "xwide", html: spBatchHtml(), okText: "加到勾的货号", onOk: spBatchOk });
    });
  },
  spBatchOn(n, on) { spDraft.rows[n].on = on; spRedraw(spBatchHtml()); },
  spBatchAll(on) { for (const r of spDraft.rows) r.on = on; spRedraw(spBatchHtml()); },
  spBatchColorOn(n, q, on) { spDraft.rows[n].colors[q].on = on; spRedraw(spBatchHtml()); },
  spBatchColor(n, q, v) { spDraft.rows[n].colors[q].color = v; },
});
