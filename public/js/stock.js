"use strict";
// 库存管理（每个季节一本账，侧边栏季节下面那页 id = 季节）；库存汇总（没有 id，侧边栏单独一项、手机底部「库存」）是所有季节一张表。库存只认采购入库和出库。
// 一行 = 一张采购合同（合同号，追加单算在原单下）里的一种料，面料辅料不分开列；
// 库存 = 入库 − 出库 + 退库 ± 校正，金额 = 库存 × 入库均价（同名同色排在一起，先用库存里剩的）；
// 点「明细」分入库、出库、校正看；点「校正」填实际数。入库只算点过「保存」的行。
// 按码的（拉链按长度、尺码标…）同一种料各码合成一行，明细带尺码列，「校正」弹横排表一码一格。上面筛选条只在前端筛。
// 这里也放库存提示（物料页、采购订单页、出库选来源）：别的采购订单里同类同名同色同单位还有库存。

const stockZero = (it) => Math.abs(it.qty) < 1e-6;

LOADERS.stock = async () => {
  const at = route, cid = route.id || "";
  const r = await api("GET", `/stock${cid ? `?contractId=${encodeURIComponent(cid)}` : ""}`);
  if (route !== at) return;
  state.stock = { open: null, tab: "in", showZero: false, ...(state.stock || {}), cid, items: r.items };
};

/* ---------- 库存提示 ---------- */

async function loadStockAvail() {
  try { state.stockAvail = await api("GET", "/stock/available"); } catch (e) { /* 拿不到就不提示，不耽误页面 */ }
}
const stkNorm = (v) => String(v == null ? "" : v).trim();
/** 别的采购订单（不是 exceptPoId）里同类同名同色同单位、库存大于 0 的 */
function stockFor(kind, name, color, unit, exceptPoId) {
  const a = state.stockAvail;
  if (!a) return [];
  return a.items.filter((it) => it.kind === kind && it.name === stkNorm(name) && it.color === stkNorm(color)
    && it.unit === stkNorm(unit) && it.poId !== exceptPoId);
}
/** 「库存 120公斤」，鼠标放上去看在哪几张单 */
function stockTagHtml(list, unit) {
  if (!list.length) return "";
  const qty = list.reduce((t, it) => t + it.qty, 0);
  const title = list.map((it) => `${it.contractNo} ${it.poNo}${it.size ? ` ${it.size}` : ""}：${qtyText(it.qty, it.unit)}${it.unit}`).join("\n");
  return `<span class="stk-hint" title="${esc(title)}">库存 ${qtyText(qty, unit)}${esc(unit || "")}</span>`;
}
/** 按尺码订货的每码规格（30cm），跟后端 specText 一样 */
const stkSpec = (m, size) => (m.sizeSpecs && m.sizeSpecs[size] ? `${m.sizeSpecs[size]}${m.sizeSpecUnit || ""}` : "");
/** 物料页：这条物料这个色组能用的库存（不是它自己的采购合同），按码订货的每码按「名称+规格」各找；每项带 size（不按码是 ""） */
function stkLine(m, l) {
  const name = stkNorm(m.name || m.label), find = (n, size) => stockFor(m.kind, n, l.color, m.unit, l.poId || null).map((it) => ({ ...it, size }));
  return m.bySize ? state.se.doc.sizes.flatMap((s) => find(ERP_CALC.sizedName(name, stkSpec(m, s), s), s)) : find(name, "");
}
/** 原单 id → 编号、季节（出库来源显示用） */
const stockOrderOf = (id) => ((state.stockAvail && state.stockAvail.orders) || []).find((o) => o.id === id);

/* ---------- 库存管理页 ---------- */

/** 库存数：负的（出多了 / 欠）标红 */
function stockQtyHtml(qty, unit) {
  return `<span class="stk-q${qty < -1e-6 ? " bad" : ""}">${qtyText(qty, unit)}</span> ${esc(unit)}`;
}
const checkTag = () => ""; // 库存里不标「未保存」：入库只算点过保存的

/** 一行的 key：按码的几条（同一张合同、同类同名同色同单位，只差尺码）算一行 */
const stkKey = (it) => (it.size == null ? it.key : JSON.stringify(["sz", it.poId, it.kind, it.baseName, it.color, it.unit]));
/** 按码的合成一行：库存、金额、入库、出库相加，名称用 baseName，入库 / 出库 / 校正记录带上尺码；parts = 合进来的各码（照尺码顺序），不按码的就是它自己 */
function stockRows(items) {
  const groups = new Map();
  for (const it of items) {
    const k = stkKey(it);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  return [...groups].map(([key, parts]) => {
    const it = parts[0];
    if (it.size == null) return { ...it, parts };
    const order = orderSizes(parts.map((p) => p.size));
    parts.sort((a, b) => order.indexOf(a.size) - order.indexOf(b.size));
    const sum = (f) => Math.round(parts.reduce((t, p) => t + (p[f] || 0), 0) * 100) / 100;
    const recs = (f) => parts.flatMap((p) => (p[f] || []).map((x) => ({ ...x, size: p.size })));
    return { ...it, key, name: it.baseName ?? it.name, parts, qty: sum("qty"), inQty: sum("inQty"), outQty: sum("outQty"), retQty: sum("retQty"),
      amount: parts.every((p) => p.amount === null) ? null : sum("amount"), ins: recs("ins"), outs: recs("outs"), rets: recs("rets"), fixes: recs("fixes"),
      arts: [...new Map(parts.flatMap((p) => p.arts || []).map((a) => [a.artNo, a])).values()],
      };
  });
}

function stockDetailHtml(it) {
  const st = state.stock;
  const tabs = [["in", "入库", it.ins.length], ["out", "出库", it.outs.length], ["ret", "退库", it.rets.length], ["fix", "修改", it.fixes.length]]
    .map(([k, label, n]) => `<button type="button" role="tab" class="c-${k}${st.tab === k ? " on" : ""}" aria-selected="${st.tab === k}"
      onclick="event.stopPropagation();A.stockTab('${k}')">${label}<span class="seg-n">${n}</span></button>`).join("");
  // 按码合成的行：每条记录多一列尺码
  const szTh = it.size == null ? "" : "<th>尺码</th>", szTd = (x) => (it.size == null ? "" : `<td>${esc(x.size)}</td>`);
  let body;
  if (st.tab === "in") {
    body = it.ins.length ? `<table class="tbl stk-sub-tbl c-in"><thead><tr><th>入库日期</th><th>合同号</th>${szTh}<th class="r">数量</th><th class="r">单价</th><th class="r">金额</th><th></th></tr></thead>
      <tbody>${it.ins.map((x) => `<tr><td>${esc(x.date || "—")}</td>
        <td><button type="button" class="stk-link" onclick="go('receipt','${x.poId}')">${esc(x.poNo)}</button></td>${szTd(x)}
        <td class="r">${qtyText(x.qty, it.unit)} ${esc(it.unit)}</td><td class="r">${priceText(x.price)}</td><td class="r">${money(x.amount)}</td>
        <td>${checkTag(x.checked)}</td></tr>`).join("")}</tbody></table>` : `<div class="stk-none">还没入库</div>`;
  } else if (st.tab === "out") {
    body = it.outs.length ? `<table class="tbl stk-sub-tbl c-out"><thead><tr><th>出库日期</th><th>季节</th><th>货号</th><th>业务员</th><th>工厂</th>${szTh}<th class="r">数量</th><th></th></tr></thead>
      <tbody>${it.outs.map((x) => `<tr><td>${esc(x.date || "—")}</td><td>${esc(x.contractNo)}</td>
        <td><button type="button" class="stk-link" onclick="go('outbound','${x.contractId}')">${esc(x.artNo)}</button> <span class="muted">第 ${x.batch} 批</span></td>
        <td>${esc(x.salesperson || "—")}</td><td>${esc(x.factory || "—")}</td>${szTd(x)}
        <td class="r">${qtyText(x.qty, it.unit)} ${esc(it.unit)}</td><td>${checkTag(x.checked)}</td></tr>`).join("")}</tbody></table>` : `<div class="stk-none">还没出库</div>`;
  } else if (st.tab === "ret") {
    // 退库（服装工厂退回仓库）：单价按入库均价
    body = it.rets.length ? `<table class="tbl stk-sub-tbl"><thead><tr><th>退库日期</th><th>退库单号</th><th>退库工厂</th><th>合同号</th>${szTh}<th class="r">数量</th><th class="r">单价</th><th class="r">金额</th></tr></thead>
      <tbody>${it.rets.map((x) => `<tr class="rc-ret"><td>${esc(x.date || "—")}</td><td class="nw">${esc(x.no || "—")}</td><td>${esc(x.factory || "—")}</td>
        <td><button type="button" class="stk-link" onclick="go('outbound','${x.contractId}')">${esc(it.poNo)}</button></td>${szTd(x)}
        <td class="r">${qtyText(x.qty, it.unit)} ${esc(it.unit)}</td><td class="r">${priceText(it.price)}</td>
        <td class="r">${it.price == null ? "—" : money(Math.round(x.qty * it.price * 100) / 100)}</td></tr>`).join("")}</tbody></table>` : `<div class="stk-none">没退过库</div>`;
  } else {
    body = it.fixes.length ? `<table class="tbl stk-sub-tbl"><thead><tr><th>时间</th><th>谁</th>${szTh}<th class="r">修改前</th><th class="r">实际</th></tr></thead>
      <tbody>${it.fixes.map((f) => `<tr><td>${esc(fmtAgo(f.at))}</td><td>${esc(f.userName || "")}</td>${szTd(f)}
        <td class="r">${qtyText(f.before, it.unit)}</td><td class="r"><b>${qtyText(f.after, it.unit)}</b> ${esc(it.unit)}</td></tr>`).join("")}</tbody></table>` : `<div class="stk-none">没修改过</div>`;
  }
  return `<div class="stk-detail-in" onclick="event.stopPropagation()">
    <div class="stk-detail-bar"><span class="seg" role="tablist" aria-label="明细">${tabs}</span>
      <span class="stk-sum">入库 ${qtyText(it.inQty, it.unit)} − 出库 ${qtyText(it.outQty, it.unit)} + 退库 ${qtyText(it.retQty || 0, it.unit)}${it.fixes.length ? " ± 修改" : ""} = <b>${qtyText(it.qty, it.unit)}</b> ${esc(it.unit)}</span></div>
    ${body}</div>`;
}

/** 一行（按码的看各码）有没有余料 / 欠料、是不是都为零：筛选「全部 / 余料 / 欠料 / 为零」用 */
const STK_STATUS = {
  more: (g) => g.parts.some((p) => p.qty > 1e-6),
  less: (g) => g.parts.some((p) => p.qty < -1e-6),
  zero: (g) => g.parts.every(stockZero),
};

/** 这个季节、筛过的行；「全部」时库存为 0 的另外收起来 */
function stockShown() {
  const st = state.stock, f = state.fb.stock;
  const all = stockRows(st.items.filter((it) => (!f.season || it.contractId === f.season) && spHit(f, it) && (!f.supplier || it.supplier === f.supplier) && (!f.kind || it.kind === f.kind)))
    .filter((g) => fbHit(f.kw, [g.name, g.color, g.supplier, g.poNo, g.contractNo]) && (!f.status || STK_STATUS[f.status](g)));
  return { all, shown: f.status || st.showZero ? all : all.filter((g) => !STK_STATUS.zero(g)) };
}

function stockListHtml() {
  const st = state.stock, f = state.fb.stock;
  const { all, shown } = stockShown();
  const zeros = f.status ? 0 : all.filter(STK_STATUS.zero).length;
  const one = !!route.id; // 只看一季：不列季节
  const arts = one && isDesk(); // 只看一季：不列季节；电脑端多一列货号（手机卡片放不下）
  const cols = one && !arts ? 7 : 8;
  const rows = shown.map((g, n) => {
    const i = st.items.indexOf(g.parts[0]);
    const open = st.open === g.key;
    // 同名同色（不同单子）排在一起，换一种料加一道分隔
    const prev = shown[n - 1];
    const first = !prev || prev.name !== g.name || prev.color !== g.color || prev.unit !== g.unit;
    return `<tr class="stk-row${open ? " open" : ""}${first && n ? " stk-first" : ""}" onclick="A.stockOpen(${i})" aria-expanded="${open}">
        ${one ? "" : `<td class="nw">${esc(g.contractNo)}</td>`}<td><b>${esc(g.poNo)}</b></td>
        ${arts ? `<td class="nw stk-arts">${(g.arts || []).map((a) => (a.styleId
          ? `<button type="button" class="stk-link" onclick="event.stopPropagation();go('style','${esc(a.styleId)}')">${esc(a.artNo)}</button>` : esc(a.artNo))).join("<br>") || "—"}</td>` : ""}
        <td><div class="stk-name" title="${esc(g.name)}">${esc(g.name || "（没填名称）")}</div></td>
        <td>${esc(g.color || "—")}</td><td class="muted stk-sup">${esc(g.supplier || "—")}</td>
        <td class="r stk-qty">${stockQtyHtml(g.qty, g.unit)}</td>
        <td class="r">${g.amount === null ? "—" : money(g.amount)}</td>
        <td class="r stk-acts">${expandBtnHtml(open, `A.stockOpen(${i})`, "明细")}<button type="button" class="act-btn" onclick="event.stopPropagation();A.stockFix(${i})">修改</button></td></tr>
      ${open ? `<tr class="stk-detail"><td colspan="${cols}">${stockDetailHtml(g)}</td></tr>` : ""}`;
  }).join("");
  const more = !f.status && (zeros || st.showZero)
    ? `<div class="btn-row"><button type="button" class="btn ghost mini" onclick="A.stockZero()">${st.showZero ? "不看库存为 0 的" : `显示库存为 0 的（${zeros}）`}</button></div>` : "";
  if (!shown.length) return `<div class="card">${emptyHtml([f.kw.trim(), f.season, f.sp, f.supplier, f.kind, f.status].some(Boolean) ? "没找到" : "没有库存", "stock")}${more}</div>`;
  const total = shown.reduce((t, g) => t + (g.amount || 0), 0);
  return `<div class="card"><div class="tbl-wrap"><table class="tbl stk-tbl${one ? " stk-one" : ""}">
      <thead><tr>${one ? "" : "<th>季节</th>"}<th>合同号</th>${arts ? "<th>货号</th>" : ""}<th>名称</th><th>颜色</th><th>供应商</th><th class="r">库存</th><th class="r">金额</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><td colspan="${one && !arts ? 5 : 6}" class="stk-total-k">合计</td><td class="r"><b>${money(total)}</b></td><td></td></tr></tfoot></table></div>${more}</div>`;
}

/** 列表里出现过的季节 [id, 季节]，新的在前 */
function seasonsOf(list) {
  const map = new Map();
  for (const x of list) if (x.contractId && !map.has(x.contractId)) map.set(x.contractId, x.contractNo);
  return [...map.entries()].sort((a, b) => String(b[1]).localeCompare(String(a[1]), "zh-CN", { numeric: true }));
}

/** 筛选条：库存汇总（没有 id）多一个季节；筛了只重画表格，搜索框不换 */
function vStock() {
  const st = state.stock;
  if (!st || st.cid !== (route.id || "")) return skeletonHtml(4);
  fbState("stock", route.id || "", ["season", "sp", "supplier", "kind", "status"], paintStockList);
  const mine = st.items;
  return `<section class="group"><div class="card">${filterBarHtml("stock", "搜名称 / 颜色 / 供应商 / 合同号", [
      ...(route.id ? [] : [["season", "全部季节", "季节", seasonsOf(st.items)]]),
      spSel(mine), ["supplier", "全部供应商", "供应商", fbOpts(mine.map((it) => it.supplier))],
      ["kind", "全部类别", "类别", Object.entries(ERP_CALC.KINDS).filter(([k]) => k !== "labor")],
      ["status", "全部", "库存", [["more", "余料"], ["less", "欠料"], ["zero", "为零"]]]])}</div></section>
    <div id="stk-list">${stockListHtml()}</div>`;
}

const paintStockList = () => { const box = $("stk-list"); if (box) box.innerHTML = stockListHtml(); };

Object.assign(A, {
  /** 展开 / 收起这一行的明细 */
  stockOpen(i) {
    const st = state.stock, key = stkKey(st.items[i]);
    st.open = st.open === key ? null : key;
    paintStockList();
  },
  stockTab(k) { state.stock.tab = k; paintStockList(); },
  stockZero() { state.stock.showZero = !state.stock.showZero; paintStockList(); },
  /** 校正：填实际数，在现在的库存上记一笔改前 → 改后；按码的一码一格（上面列着各码入库、出库、库存），改了的码各记一笔 */
  stockFix(i) {
    const st = state.stock, key = stkKey(st.items[i]);
    const g = stockRows(st.items.filter((x) => stkKey(x) === key))[0], u = g.unit, sized = g.size != null;
    const row = (label, f, cell = (p) => qtyText(p[f], u)) => [label, g.parts.map(cell), qtyText(g[f], u)];
    modal({
      title: `修改 ${g.poNo} ${[g.name, g.color].filter(Boolean).join(" ")}`,
      wide: sized,
      html: sized ? `<div class="muted">实际数（${esc(u || "单位没填")}，欠的填负数）</div>${sizeGridHtml(g.parts.map((p) => [p.size, p.spec || ""]), [
          row("入库", "inQty"), row("出库", "outQty"), row("库存", "qty", (p) => `<span class="stk-q${p.qty < -1e-6 ? " bad" : ""}">${qtyText(p.qty, u)}</span>`),
          ["实际", g.parts.map((p, n) => `<input class="in cin" id="sf-${n}" inputmode="decimal" autocomplete="off" value="${qtyVal(p.qty, u)}" aria-label="${esc(p.size)} 实际数量">`), ""]])}`
        : mField("sf-qty", `实际数量（${u || "单位没填"}，欠的填负数）`, qtyVal(g.qty, u), `inputmode="decimal"`),
      okText: "保存",
      onOk: async () => {
        const todo = sized ? g.parts.map((p, n) => [p.key, val(`sf-${n}`)]).filter(([, v], n) => v !== "" && Number(v) !== g.parts[n].qty) : [[g.key, val("sf-qty")]];
        if (todo.some(([, v]) => v === "" || !isFinite(Number(v)))) { toast("实际数量要填数字"); return false; }
        if (!todo.length) return;
        const r = await api("POST", "/stock/fixes", { items: todo.map(([k, qty]) => ({ key: k, qty })), contractId: st.cid });
        st.items = r.items; // 存的时候换了季节的，别写到新的那页
        render();
        toast("已修改");
      },
    });
  },
});
