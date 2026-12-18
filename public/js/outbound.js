"use strict";
// 采购出库（侧边栏每个季节下面，只管这个季节）：一批入库发到一个工厂是一张出库单。一张合同发一个工厂合成一张卡片：
// 主单（出库单号 = 季节 + 合同号字头 + 流水，各批合计，只看）+ 各批 A、B…（跟入库的批一一对应，写上来自哪张入库单，在这里改数）。
// 字段照参考表：出库日期、合同号、业务员、采购工厂、采购品名、颜色、克重、出库数量、单位、采购单价、采购金额、出库工厂；不分货号，
// 同一种料几个货号的合一行，改数按各货号现在的数分回去。每行默认输入框 +「保存」，保存了只读 +「修正」；出库日期整张单一起改。
// 每行「明细」在下面展开：按码的每码出库数（上面一行是入库），各货号这一批的匹数（面料），改了就存。上面筛选条只在前端筛。

LOADERS.outbound = async () => {
  refreshLookups(); // 出库工厂的下拉
  const r = await api("GET", `/stock/outbound?contractId=${encodeURIComponent(route.id)}`);
  const old = state.out && state.out.cid === route.id ? state.out : null; // 展开着的卡片（默认都收起）、看的是主单还是哪批
  state.out = { cid: route.id, slips: r.slips, open: null, shown: old ? old.shown : new Set(), tab: old ? old.tab : new Map() };
};

/** 展开的是哪一行：出库单 + 料，存完重排了也认得 */
const outKey = (n, j) => { const s = state.out.slips[n]; return [s.po, s.rb, s.man, s.factory, s.rows[j].key].join("\n"); };
/** 一张卡片里的哪一张单：第几批入库 + 自己加的第几次 */
const slipTab = (s) => `${s.rb}:${s.man || 0}`;

/** 展开里的按码表：入库（这行各批带入的，有才列）/ 出库（没保存是每码一个输入框） */
function outSizesHtml(x, n, j) {
  if (!x.sizes) return "";
  const u = x.unit, tot = (list) => qtyText(list.reduce((t, y) => t + (Number(y[2]) || 0), 0), u);
  const ref = new Map((x.refSizes || []).map((y) => [y[0], y[2]]));
  const rows = x.refSizes ? [["入库", x.sizes.map(([s]) => (ref.has(s) ? qtyText(ref.get(s), u) : "—")), tot(x.refSizes)]] : [];
  rows.push(["出库", x.sizes.map(([s, , q], k) => (x.checked ? qtyText(q, u)
    : `<input class="in cin" id="out-s-${n}-${j}-${k}" value="${qtyVal(q, u)}" inputmode="decimal" autocomplete="off" aria-label="${esc(s)} 出库数" onchange="A.outSize(${n},${j})">`)), tot(x.sizes)]);
  return sizeGridHtml(x.sizes.map(([s, spec]) => [s, spec]), rows);
}

/** 展开里的各货号（一个货号 / 色组的一批一行）：匹数（只面料）改了就存到那一批；附加费用在物料单价后面填，这里不填 */
function outPartsHtml(x, n, j) {
  const parts = x.parts || [];
  if (!parts.length) return "";
  const fab = x.kind === "fabric";
  const inp = (k, f, v, label) => `<input class="in num" id="out-${f[0]}-${n}-${j}-${k}" value="${esc(v)}" inputmode="decimal" autocomplete="off"
    aria-label="${esc(label)}" onchange="A.outPart(${n},${j},${k},'${f}',this.value)">`;
  const fee = parts.some((p) => p.fee != null);
  return `<table class="tbl stk-sub-tbl out-parts"><thead><tr><th>货号</th><th>色组</th><th class="r">出库数</th>${fab ? `<th class="r">匹数</th>` : ""}
      ${fee ? `<th class="r">附加费用</th><th>备注</th>` : ""}</tr></thead>
    <tbody>${parts.map((p, k) => `<tr><td class="nw">${esc(p.artNo || "—")}</td><td>${esc(p.colorName || "—")}</td><td class="r">${qtyText(p.qty, x.unit)}</td>
      ${fab ? `<td class="r">${inp(k, "bolts", p.bolts ?? "", `${p.artNo || ""} 匹数`)}</td>` : ""}
      ${fee ? `<td class="r">${p.fee == null ? "—" : money(p.fee)}</td><td>${esc(p.feeNote || "")}</td>` : ""}</tr>`).join("")}</tbody></table>`;
}

/** 这种料（同名同色同单位）在这个季节的每一次出库：出库单号、日期、出库工厂、数量 */
function outHistHtml(x) {
  const list = [];
  for (const s of state.out.slips) for (const y of s.rows) if (y.key === x.key) list.push([s, y]);
  if (list.length < 2) return "";
  list.sort((a, b) => (a[0].date || "").localeCompare(b[0].date || ""));
  return `<div class="kv-k out-hist-k">各次出库</div><table class="tbl stk-sub-tbl"><thead><tr><th>出库单号</th><th>日期</th><th>出库工厂</th><th class="r">数量</th></tr></thead>
    <tbody>${list.map(([s, y]) => `<tr${y === x ? ` class="on"` : ""}><td class="nw">${esc(s.no || "—")}</td><td class="nw">${esc(s.date || "—")}</td>
      <td>${esc(s.factory || "—")}</td><td class="r">${qtyText(y.qty, y.unit)}</td></tr>`).join("")}</tbody></table>`;
}

/** 一批（一张出库单）的内容：出库日期等 + 表（改数、保存在这里） */
function outBatchHtml(s, n) {
  const amount = s.rows.reduce((t, x) => t + (x.amount || 0), 0);
  const kv = (k, v) => `<div><div class="kv-k">${k}</div><div class="kv-v">${v}</div></div>`;
  const body = s.rows.map((x, j) => {
    const open = state.out.open === outKey(n, j);
    return `<tr>
      <td><b>${esc(x.name || "（没填名称）")}</b></td><td>${esc(x.color || "—")}</td><td class="nw">${esc(x.gsm || "—")}</td>
      ${qtyCellHtml(`out-q-${n}-${j}`, x.qty, x.unit, x.checked, x.ref, `${x.name} ${x.color} 出库数量`, `A.outQty(${n},${j},this.value)`)}
      <td class="nw">${esc(x.unit)}</td><td class="r">${priceText(x.price)}</td><td class="r">${x.amount === null ? "—" : money(x.amount)}</td>
      <td class="sv-cell">${expandBtnHtml(open, `A.outOpen(${n},${j})`, "明细")}${saveBtnHtml(x.checked, `A.outSaveRow(${n},${j})`, `A.outFix(${n},${j})`)}</td></tr>
      ${open ? `<tr class="x-row"><td colspan="8">${outSizesHtml(x, n, j)}${outPartsHtml(x, n, j)}${outHistHtml(x)}
        <button type="button" class="link-btn" onclick="A.outAdd(${n},${j})">＋ 再出一批</button></td></tr>` : ""}`;
  }).join("");
  return `<div class="kv-grid out-kv">
      <div><div class="kv-k">出库日期</div><input class="in rc-date" type="date" max="${todayStr()}" value="${esc(s.date)}" aria-label="出库日期" onchange="A.outDate(${n},this.value)"></div>
      <div><div class="kv-k">出库工厂</div><input class="in" value="${esc(s.factory)}" placeholder="货号的服装工厂" aria-label="出库工厂" ${dlAttr("factory")} onchange="A.outFactory(${n},this.value)"></div>
      ${kv("入库单号", esc(s.inNo || "—"))}
      ${kv("合同号", esc(s.poNo || "—"))}${kv("业务员", esc(s.salesperson || "—"))}${kv("采购工厂", esc(s.supplier || "—"))}
    </div>
    <div class="tbl-wrap"><table class="tbl out-tbl">
      <thead><tr><th>采购品名</th><th>颜色</th><th>克重</th><th class="r">出库数量</th><th>单位</th><th class="r">采购单价</th><th class="r">采购金额</th><th></th></tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr><td colspan="6" class="stk-total-k">出库金额</td><td class="r"><b>${money(amount)}</b></td><td></td></tr></tfoot></table></div>`;
}

/** 主单：各批加起来的出库总数、金额，只看；明细里列每批（出库单号、日期、数量、金额） */
function outMainHtml(g, gi) {
  const rows = new Map();
  for (const [s] of g.slips) {
    for (const x of s.rows) {
      const m = rows.get(x.key) || { ...x, qty: 0, amount: 0, per: [] };
      m.qty += x.qty || 0;
      m.amount += x.amount || 0;
      m.per.push([s, x]);
      rows.set(x.key, m);
    }
  }
  const r2 = (v) => Math.round(v * 100) / 100;
  let amount = 0;
  const body = [...rows.values()].map((x) => {
    amount += x.amount;
    const ok = `main\n${g.key}\n${x.key}`, open = state.out.open === ok, ri = [...rows.keys()].indexOf(x.key);
    return `<tr><td><b>${esc(x.name || "（没填名称）")}</b></td><td>${esc(x.color || "—")}</td><td class="nw">${esc(x.gsm || "—")}</td>
      <td class="r rc-in"><span class="rc-q">${qtyText(r2(x.qty), x.unit)}</span></td><td class="nw">${esc(x.unit)}</td><td class="r">${priceText(x.price)}</td>
      <td class="r">${money(r2(x.amount))}</td><td class="sv-cell">${expandBtnHtml(open, `A.outMainOpen(${gi},${ri})`, "明细")}</td></tr>
      ${open ? `<tr class="stk-detail"><td colspan="8"><div class="stk-detail-in"><table class="tbl stk-sub-tbl c-in">
        <thead><tr><th>出库单号</th><th>出库日期</th><th class="r">数量</th><th class="r">金额</th><th></th></tr></thead>
        <tbody>${x.per.map(([s, y]) => `<tr><td class="nw">${esc(s.no || "—")}</td><td class="nw">${esc(s.date || "—")}</td><td class="r">${qtyText(y.qty, y.unit)} ${esc(y.unit || "")}</td>
          <td class="r">${y.amount === null ? "—" : money(y.amount)}</td><td class="r">${y.checked ? "" : `<span class="tag warn">未保存</span>`}</td></tr>`).join("")}</tbody></table></div></td></tr>` : ""}`;
  }).join("");
  const s = g.slips[0][0];
  const kv = (k, v) => `<div><div class="kv-k">${k}</div><div class="kv-v">${v}</div></div>`;
  return `<div class="kv-grid out-kv">${kv("出库工厂", esc(s.factory || "（货号没填工厂）"))}${kv("批数", `${g.slips.length} 批`)}
      ${kv("合同号", esc(s.poNo || "—"))}${kv("业务员", esc(s.salesperson || "—"))}${kv("采购工厂", esc(s.supplier || "—"))}</div>
    <div class="tbl-wrap"><table class="tbl out-tbl">
      <thead><tr><th>采购品名</th><th>颜色</th><th>克重</th><th class="r">出库总数</th><th>单位</th><th class="r">采购单价</th><th class="r">采购金额</th><th></th></tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr><td colspan="6" class="stk-total-k">出库金额</td><td class="r"><b>${money(r2(amount))}</b></td><td></td></tr></tfoot></table></div>`;
}

/** 一张合同发到一个工厂是一张卡片：主单（不带尾巴的号）+ 各批 A、B…（跟入库的批一一对应），点哪个看哪个 */
function outGroupHtml(g, gi) {
  const st = state.out, shown = st.shown.has(g.key);
  const s0 = g.slips[0][0], hasMain = !!s0.mainNo;
  const tab = st.tab.get(g.key);
  const cur = hasMain && (tab === undefined || tab === -1) ? null : g.slips.find(([s]) => slipTab(s) === tab) || g.slips[0];
  const left = g.slips.reduce((t, [s]) => t + s.rows.filter((x) => !x.checked).length, 0);
  const amount = g.slips.reduce((t, [s]) => t + s.rows.reduce((u, x) => u + (x.amount || 0), 0), 0);
  const btn = (on, click, text) => `<button type="button" class="po-chain-item${on ? " on" : ""}" ${on ? `aria-current="true"` : `onclick="${click}"`}>${esc(text)}</button>`;
  const tabs = hasMain || g.slips.length > 1 ? `<div class="po-chain" aria-label="出库批次">${hasMain ? btn(!cur, `A.outTab(${gi},-1)`, s0.mainNo) : ""}${g.slips.map(([s]) =>
    btn(cur && cur[0] === s, `A.outTab(${gi},'${slipTab(s)}')`, s.no || "—")).join("")}</div>` : "";
  const curLeft = cur ? cur[0].rows.filter((x) => !x.checked).length : 0;
  return `<section class="group"><div class="card">
    <div class="out-head">
      <div class="out-no"><span class="kv-k">出库单号</span>${shown && tabs ? tabs : `<b>${esc(hasMain ? s0.mainNo : s0.no || "—")}</b>`}${left ? `<span class="tag warn">${left} 行未保存</span>` : ""}</div>
      <div class="out-acts">${shown && curLeft ? `<button type="button" class="link-btn" onclick="A.outSaveAll(${cur[1]})">全部保存</button>` : ""}
        ${shown && cur && cur[0].man ? `<button type="button" class="link-btn danger" onclick="A.outRemove(${cur[1]})">删除这批</button>` : ""}
        ${shown && cur ? `<button type="button" class="act-btn" onclick="A.outExport(${cur[1]})">${icon("download")}导出出库单</button>` : ""}
        <button type="button" class="act-btn ghost out-fold" aria-expanded="${shown}" onclick="A.outFold(${gi})">${shown ? "收起" : "展开"}</button></div>
    </div>${shown ? `${cur ? outBatchHtml(cur[0], cur[1]) : outMainHtml(g, gi)}`
    : `<div class="out-sum muted">${esc([s0.factory, s0.poNo && `合同 ${s0.poNo}`, `${g.slips.length} 批`].filter(Boolean).join(" · "))}<b>${money(amount)}</b></div>`}
  </div></section>`;
}

/** 筛过的出库单：关键字命中单号、合同号或任何一行的品名、颜色，整张显示 */
function outListHtml() {
  const st = state.out, f = state.fb.outbound;
  if (!st.slips.length) return `<div class="card">${emptyHtml("这个季节还没有出库", "outbound")}</div>`;
  // 筛的是整张卡片：哪批命中整张卡片都显示，主单照全部批算
  const hit = (s) => spHit(f, s) && (!f.factory || s.factory === f.factory) && (!f.supplier || s.supplier === f.supplier)
    && (!f.status || (f.status === "open") === s.rows.some((x) => !x.checked))
    && (fbHit(f.kw, [s.no, s.mainNo, s.poNo]) || s.rows.some((x) => fbHit(f.kw, [x.name, x.color])));
  const groups = new Map();
  for (const [n, s] of st.slips.entries()) {
    const k = `${s.po}\n${s.factory}`;
    if (!groups.has(k)) groups.set(k, { key: k, slips: [] });
    groups.get(k).slips.push([s, n]);
  }
  for (const g of groups.values()) g.slips.sort((a, b) => a[0].rb - b[0].rb || (a[0].man || 0) - (b[0].man || 0));
  st.groups = [...groups.values()].filter((g) => g.slips.some(([s]) => hit(s)));
  return st.groups.length ? st.groups.map(outGroupHtml).join("") : `<div class="card">${emptyHtml("没有符合条件的出库单", "search")}</div>`;
}

function vOutbound() {
  const st = state.out;
  if (!st || st.cid !== route.id) return skeletonHtml(5);
  fbState("outbound", route.id, ["sp", "factory", "supplier", "status"], () => { const b = $("out-list"); if (b) b.innerHTML = outListHtml(); });
  const opts = (k) => fbOpts(st.slips.map((s) => s[k]));
  return `<div class="page-acts"><button type="button" class="btn ghost mini" onclick="A.outLedger()">${icon("download")}导出采购出库</button></div>
    ${st.slips.length ? `<section class="group"><div class="card">${filterBarHtml("outbound", "搜出库单号 / 合同号 / 品名 / 颜色", [
      spSel(st.slips), ["factory", "全部出库工厂", "出库工厂", opts("factory")], ["supplier", "全部采购工厂", "采购工厂", opts("supplier")],
      ["status", "全部状态", "状态", [["open", "有未保存"], ["done", "已全部保存"]]]])}</div></section>` : ""}
    <div id="out-list">${outListHtml()}</div>`;
}

/** 存完照服务器的结果重画；光标、打了一半的数照旧。返回存成功没有 */
/** 一次只发一个保存，按先后排队（同入库） */
let outQueue = Promise.resolve();
function outSave(path, body) { const p = outQueue.then(() => outSaveNow(path, body)); outQueue = p.catch(() => {}); return p; }
async function outSaveNow(path, body) {
  const st = state.out;
  let ok = false;
  try {
    const r = await api("PUT", path, { ...body, contractId: st.cid });
    if (state.out === st) st.slips = r.slips;
    ok = true;
  } catch (e) {
    toast((e && e.error) || "保存失败");
  }
  if (state.out !== st || route.v !== "outbound") return ok;
  const a = document.activeElement;
  const keep = a && /^out-[qsbe]-[\d-]+$/.test(a.id) ? { id: a.id, value: a.value } : null;
  render();
  const el = keep && $(keep.id);
  if (el) { el.value = keep.value; el.focus(); }
  return ok;
}

const outRow = (n, j) => state.out.slips[n].rows[j];
/** 出库数：空着、不是数字都不行 */
function readOutQty(v) {
  const qty = readQty(v, "出库数量");
  if (qty === null) toast("出库数量要填数字");
  return qty === null ? undefined : qty;
}
/** 展开里每码输入框的数 {尺码: 数}（空当 0，不在页面上的照旧）；有不是数字的返回 null */
function outSizesOf(n, j) {
  const sizes = {};
  for (const [k, [s, , q]] of outRow(n, j).sizes.entries()) {
    const el = $(`out-s-${n}-${j}-${k}`);
    const v = el ? readQty(el.value, `${s} 出库数`) : q;
    if (v === undefined) return null;
    sizes[s] = v || 0;
  }
  return sizes;
}

Object.assign(A, {
  /** 采购出库台账：这个季节的 */
  outLedger() {
    const contractId = state.out.cid;
    previewExport("采购出库", "outboundLedger", { contractId }, `/stock/outbound/ledger?${new URLSearchParams({ contractId })}`);
  },
  /** 改出库数：存下，还是未保存 */
  outQty(n, j, v) {
    const qty = readOutQty(v);
    if (qty === undefined) return render();
    outSave("/stock/outbound", { refs: outRow(n, j).refs, qty });
  },
  outSaveRow(n, j) {
    const x = outRow(n, j);
    const el = $(`out-q-${n}-${j}`);
    const body = { refs: x.refs, checked: true };
    // 还没离开的那格也算：展开着的每码输入框改了就按码存，不然看出库数那格
    const sizes = x.sizes && $(`out-s-${n}-${j}-0`) ? outSizesOf(n, j) : undefined;
    if (sizes === null) return;
    if (sizes && x.sizes.some(([s, , q]) => sizes[s] !== q)) body.sizes = sizes;
    else if (el) {
      const qty = readOutQty(el.value);
      if (qty === undefined) return;
      if (qty !== x.qty) body.qty = qty;
    }
    return guard("out-save", () => outSave("/stock/outbound", body));
  },
  /** 一张卡片（一张合同发一个工厂）收起 / 展开（默认收起，只记在页面上） */
  outFold(gi) {
    const st = state.out, k = st.groups[gi].key;
    if (!st.shown.delete(k)) st.shown.add(k);
    render();
  },
  /** 看主单（-1）还是第几批 */
  outTab(gi, rb) {
    state.out.tab.set(state.out.groups[gi].key, rb);
    render();
  },
  /** 主单里一行的明细：卡片 gi 的第 ri 种料 */
  outMainOpen(gi, ri) {
    const st = state.out, g = st.groups[gi];
    const keys = [...new Set(g.slips.flatMap(([s]) => s.rows.map((x) => x.key)))];
    const k = `main\n${g.key}\n${keys[ri]}`;
    st.open = st.open === k ? null : k;
    render();
  },
  outOpen(n, j) {
    const st = state.out, k = outKey(n, j);
    st.open = st.open === k ? null : k;
    render();
  },
  /** 展开里改了一码：这行各码一起存，每码照各批这一码现在的数分回去 */
  outSize(n, j) {
    const sizes = outSizesOf(n, j);
    if (!sizes) return render();
    outSave("/stock/outbound", { refs: outRow(n, j).refs, sizes });
  },
  /** 展开里改某个货号这一批的匹数 / 附加费用（空 = 没填） */
  outPart(n, j, k, f, v) {
    const q = readQty(v, f === "bolts" ? "匹数" : "附加费用");
    if (q === undefined) return render();
    outSave("/stock/outbound", { refs: [outRow(n, j).parts[k].ref], [f]: q });
  },
  outFix(n, j) { return guard("out-save", () => outSave("/stock/outbound", { refs: outRow(n, j).refs, checked: false })); },
  /** 这张单没保存的全保存（改过的数已经存下了） */
  outSaveAll(n) {
    const refs = state.out.slips[n].rows.filter((x) => !x.checked).flatMap((x) => x.refs);
    return guard("out-save", () => outSave("/stock/outbound", { refs, checked: true }));
  },
  /** 整张出库单改日期 */
  outDate(n, v) {
    const refs = state.out.slips[n].rows.flatMap((x) => x.refs);
    return guard("out-save", () => outSave("/stock/outbound/date", { refs, date: v }));
  },
  /** 整张出库单改出库工厂（空着 = 回到货号的服装工厂）：换了工厂就到那个工厂的卡片里 */
  outFactory(n, v) {
    const refs = state.out.slips[n].rows.flatMap((x) => x.refs);
    return guard("out-save", () => outSave("/stock/outbound/factory", { refs, factory: v.trim() }));
  },
  /** 自己加一批：照这一行（同一批入库、同一种料、同几个货号）再出一次，数量、工厂、日期自己填；按码的按码填 */
  outAdd(n, j) {
    const s = state.out.slips[n], x = s.rows[j];
    const sized = x.sizes && x.sizes.length;
    modal({
      title: `再出一批 · ${x.name} ${x.color}`.trim(),
      html: (sized ? x.sizes.map(([size], k) => mField(`oa-s-${k}`, `${size} 出库数（${x.unit}）`, "", `inputmode="decimal"`)).join("")
        : mField("oa-qty", `出库数量（${x.unit}）`, "", `inputmode="decimal"`))
        + mField("oa-factory", "出库工厂", s.factory, dlAttr("factory"))
        + `<label class="m-field"><span>出库日期</span><input class="in" id="oa-date" type="date" max="${todayStr()}" value="${todayStr()}"></label>`,
      okText: "出库",
      onOk: async () => {
        const body = { refs: x.refs, factory: val("oa-factory"), date: val("oa-date"), contractId: state.out.cid };
        if (sized) {
          body.sizes = {};
          for (const [k, [size]] of x.sizes.entries()) {
            const q = readQty(val(`oa-s-${k}`), `${size} 出库数`);
            if (q === undefined) return false;
            body.sizes[size] = q || 0;
          }
        } else {
          const q = readOutQty(val("oa-qty"));
          if (q === undefined) return false;
          body.qty = q;
        }
        const r = await api("POST", "/stock/outbound/batches", body);
        state.out.slips = r.slips;
        render();
      },
    });
  },
  /** 删掉自己加的那批 */
  outRemove(n) {
    const s = state.out.slips[n];
    modal({
      title: `删除出库单 ${s.no || ""}？`.replace(" ？", "？"), danger: true, okText: "删除",
      onOk: async () => {
        const r = await api("DELETE", "/stock/outbound/batches", { refs: s.rows.flatMap((x) => x.refs), contractId: state.out.cid });
        state.out.slips = r.slips;
        render();
      },
    });
  },
  outExport(n) {
    const s = state.out.slips[n];
    const q = { po: s.po, factory: s.factory, ...(s.rb ? { rb: s.rb } : {}), ...(s.man ? { man: s.man } : {}) };
    previewExport(`出库单 ${s.no || s.factory}`, "outbound", q, `/stock/outbound/export?${new URLSearchParams(q)}`);
  },
});
