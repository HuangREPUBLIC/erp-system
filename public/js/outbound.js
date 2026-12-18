"use strict";
// 采购出库（侧边栏每个季节下面，只管这个季节）：一批入库发到一个工厂是一张出库单。一张合同发一个工厂合成一张卡片：
// 主单（出库单号 = 季节 + 合同号字头 + 流水，各批合计，只看）+ 各批 A、B…（跟入库的批一一对应，写上来自哪张入库单，在这里改数）。
// 字段照参考表：出库日期、合同号、业务员、采购工厂、采购品名、颜色、克重、出库数量、单位、采购单价、采购金额、出库工厂；不分货号，
// 同一种料几个货号的合一行，改数按各货号现在的数分回去。每行默认输入框 +「保存」，保存了只读 +「修正」；出库日期整张单一起改。
// 每行「明细」在下面展开：按码的每码出库数（上面一行是入库），各货号这一批的匹数（面料），改了就存。上面筛选条只在前端筛。

async function loadOut(cid) {
  refreshLookups(); // 出库工厂的下拉
  // 出库单 + 这季全部采购合同（没出库的也列，跟采购入库一样）
  const [r, o] = await Promise.all([api("GET", `/stock/outbound?contractId=${encodeURIComponent(cid)}`), api("GET", `/receipts?contractId=${encodeURIComponent(cid)}`)]);
  const old = state.out && state.out.cid === cid ? state.out : null; // 看的是主单还是哪批
  state.out = { cid, slips: r.slips, rets: r.rets || [], orders: o.orders, open: null, tab: old ? old.tab : new Map() };
}
LOADERS.outbound = () => loadOut(route.id);
LOADERS.outslip = () => loadOut(outRoute().cid);
/** 一张出库单页的 id = 季节|合同（入库那张单）|出库工厂 */
const outRoute = () => { const [cid, po, ...f] = String(route.id || "").split("|"); return { cid, po, factory: f.join("|") }; };
const outGroupId = (g) => `${state.out.cid}|${g.po}|${g.factory}`;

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
  return `<section class="group"><div class="card card-pad"><div class="kv-grid">
      <div><div class="kv-k">出库日期</div><input class="in rc-date" type="date" max="${todayStr()}" value="${esc(s.date)}" aria-label="出库日期" onchange="A.outDate(${n},this.value)"></div>
      <div><div class="kv-k">出库工厂</div><input class="in" value="${esc(s.factory)}" placeholder="货号的服装工厂" aria-label="出库工厂" ${dlAttr("factory")} onchange="A.outFactory(${n},this.value)"></div>
      ${kv("出库单号", esc(s.no || "—"))}${kv("入库单号", esc(s.inNo || "—"))}
      ${kv("合同号", s.po ? `<button type="button" class="stk-link" onclick="go('po','${s.po}')">${esc(s.poNo || "—")}</button>` : esc(s.poNo || "—"))}
      ${kv("业务员", esc(s.salesperson || "—"))}${kv("采购工厂", esc(s.supplier || "—"))}
    </div></div></section>
    <section class="group"><div class="card"><div class="tbl-wrap"><table class="tbl out-tbl">
      <thead><tr><th>采购品名</th><th>颜色</th><th>克重</th><th class="r">出库数量</th><th>单位</th><th class="r">采购单价</th><th class="r">采购金额</th><th></th></tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr><td colspan="6" class="stk-total-k">出库金额</td><td class="r"><b>${money(amount)}</b></td><td></td></tr></tfoot></table></div></div></section>`;
}

/** 主单：各批加起来的出库总数、金额，只看；明细里列每批（出库单号、日期、数量、金额） */
function outMainHtml(g) {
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
  const body = [...rows.values()].map((x, ri) => {
    amount += x.amount;
    const open = state.out.open === `main\n${g.key}\n${x.key}`;
    return `<tr><td><b>${esc(x.name || "（没填名称）")}</b></td><td>${esc(x.color || "—")}</td><td class="nw">${esc(x.gsm || "—")}</td>
      <td class="r rc-in"><span class="rc-q">${qtyText(r2(x.qty), x.unit)}</span></td><td class="nw">${esc(x.unit)}</td><td class="r">${priceText(x.price)}</td>
      <td class="r">${money(r2(x.amount))}</td><td class="sv-cell">${expandBtnHtml(open, `A.outMainOpen(${ri})`, "明细")}</td></tr>
      ${open ? `<tr class="stk-detail"><td colspan="8"><div class="stk-detail-in"><table class="tbl stk-sub-tbl c-in">
        <thead><tr><th>出库单号</th><th>出库日期</th><th class="r">数量</th><th class="r">金额</th><th></th></tr></thead>
        <tbody>${x.per.map(([s, y]) => `<tr><td class="nw">${esc(s.no || "—")}</td><td class="nw">${esc(s.date || "—")}</td><td class="r">${qtyText(y.qty, y.unit)} ${esc(y.unit || "")}</td>
          <td class="r">${y.amount === null ? "—" : money(y.amount)}</td><td class="r">${y.checked ? "" : `<span class="tag warn">未保存</span>`}</td></tr>`).join("")}</tbody></table></div></td></tr>` : ""}`;
  }).join("");
  const s = g.slips[0][0];
  const kv = (k, v) => `<div><div class="kv-k">${k}</div><div class="kv-v">${v}</div></div>`;
  return `<section class="group"><div class="card card-pad"><div class="kv-grid">${kv("出库工厂", esc(s.factory || "（货号没填工厂）"))}${kv("出库单号", esc(s.mainNo || "—"))}${kv("批数", `${g.slips.length} 批`)}
      ${kv("合同号", s.po ? `<button type="button" class="stk-link" onclick="go('po','${s.po}')">${esc(s.poNo || "—")}</button>` : esc(s.poNo || "—"))}
      ${kv("业务员", esc(s.salesperson || "—"))}${kv("采购工厂", esc(s.supplier || "—"))}</div></div></section>
    <section class="group"><div class="card"><div class="tbl-wrap"><table class="tbl out-tbl">
      <thead><tr><th>采购品名</th><th>颜色</th><th>克重</th><th class="r">出库总数</th><th>单位</th><th class="r">采购单价</th><th class="r">采购金额</th><th></th></tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr><td colspan="6" class="stk-total-k">出库金额</td><td class="r"><b>${money(r2(amount))}</b></td><td></td></tr></tfoot></table></div></div></section>`;
}

/** 出库单按「一张合同（入库那张单）发一个工厂」分组：主单（不带尾巴的号）+ 各批 A、B…、自己加的 -2… */
function outGroups() {
  const groups = new Map();
  for (const [n, s] of state.out.slips.entries()) {
    const k = `${s.po}\n${s.factory}`;
    if (!groups.has(k)) groups.set(k, { key: k, po: s.po, factory: s.factory, slips: [] });
    groups.get(k).slips.push([s, n]);
  }
  for (const g of groups.values()) g.slips.sort((a, b) => a[0].rb - b[0].rb || (a[0].man || 0) - (b[0].man || 0));
  return [...groups.values()];
}
/** 到某张出库单（它所在那一组的那一批）；换了组就换页 */
function outShow(slip, replace) {
  state.out.tab.set(`${slip.po}\n${slip.factory}`, slipTab(slip));
  const g = outCurGroup();
  if (g && g.po === slip.po && g.factory === slip.factory) return render();
  go("outslip", `${state.out.cid}|${slip.po}|${slip.factory}`, replace ? { replace: true } : undefined);
}
/** 刚加的那批（同一批入库号尾最大的） */
function outShowNew(from) {
  const mine = state.out.slips.filter((x) => x.po === from.po && x.rb === from.rb && x.man);
  const last = mine.reduce((a, b) => (!a || b.man > a.man ? b : a), null);
  if (last) outShow(last); else render();
}
/** 正在看的那一组（出库单页） */
function outCurGroup() {
  const r = outRoute();
  return outGroups().find((g) => g.po === r.po && g.factory === r.factory) || null;
}

/* ---------- 列表（照采购入库：一张合同发一个工厂一行，点进去看） ---------- */

function outListHtml() {
  const st = state.out, f = state.fb.outbound;
  if (!st.orders.length && !st.slips.length) return `<div class="card">${emptyHtml("这个季节还没有采购合同", "outbound")}</div>`;
  const hit = (s) => spHit(f, s) && (!f.factory || s.factory === f.factory) && (!f.supplier || s.supplier === f.supplier)
    && (!f.status || (f.status === "open" ? s.rows.some((x) => !x.checked) : f.status === "done" && s.rows.every((x) => x.checked)))
    && (fbHit(f.kw, [s.no, s.mainNo, s.poNo]) || s.rows.some((x) => fbHit(f.kw, [x.name, x.color])));
  const groups = outGroups();
  const row = (g) => {
    const s0 = g.slips[0][0];
    const left = g.slips.reduce((t, [s]) => t + s.rows.filter((x) => !x.checked).length, 0);
    const amount = g.slips.reduce((t, [s]) => t + s.rows.reduce((u, x) => u + (x.amount || 0), 0), 0);
    const date = g.slips.reduce((d, [s]) => (s.date > d ? s.date : d), "");
    const rets = st.rets.filter((x) => x.po === g.po).length;
    return `<tr class="tap-row" onclick="go('outslip',${esc(JSON.stringify(outGroupId(g)))})">
      <td><b>${esc(s0.poNo || "—")}</b></td>
      <td><span>${esc(s0.mainNo || s0.no || "—")}</span>${g.slips.length > 1 ? `<span class="tag grey">${g.slips.length} 批</span>` : ""}${rets ? `<span class="tag bad">退库 ${rets}</span>` : ""}</td>
      <td>${esc(g.factory || "—")}</td><td>${esc(s0.supplier || "—")}</td>
      <td><span class="tag ok">已出库${date ? ` ${esc(date.slice(5))}` : ""}</span>${left ? `<span class="tag warn ck-tag">${left} 行未保存</span>` : ""}</td>
      <td class="r">${money(Math.round(amount * 100) / 100)}</td><td class="chev-cell">›</td></tr>`;
  };
  // 照采购入库的顺序：每张合同发了几个工厂就几行，还没出库的一行写「未出库」（点了去入库）
  const seen = new Set();
  const out = [];
  for (const o of st.orders) {
    const mine = groups.filter((g) => g.po === o.id);
    mine.forEach((g) => seen.add(g));
    const shown = mine.filter((g) => g.slips.some(([s]) => hit(s)));
    if (shown.length) { out.push(...shown.map(row)); continue; }
    if (mine.length || f.factory || (f.status && f.status !== "none") || !spHit(f, o) || (f.supplier && o.supplier !== f.supplier) || !fbHit(f.kw, [o.poNo, o.supplier])) continue;
    out.push(`<tr class="tap-row" onclick="go('receipt','${o.id}')">
      <td><b>${esc(o.poNo)}</b>${o.baseId ? `<span class="tag grey">追加</span>` : ""}</td><td>—</td><td>—</td><td>${esc(o.supplier || "—")}</td>
      <td><span class="tag grey">未出库</span>${o.receipt ? "" : `<span class="tag grey ck-tag">未入库</span>`}</td><td class="r">—</td><td class="chev-cell">›</td></tr>`);
  }
  // 用别的季节库存的出库单（合同不在这季）放最后
  for (const g of groups) if (!seen.has(g) && g.slips.some(([s]) => hit(s))) out.push(row(g));
  return `<div class="card">${out.length ? `<div class="tbl-wrap"><table class="tbl in-tbl">
      <thead><tr><th>合同号</th><th>出库单号</th><th>出库工厂</th><th>采购工厂</th><th>出库</th><th class="r">出库金额</th><th></th></tr></thead>
      <tbody>${out.join("")}</tbody></table></div>` : emptyHtml("没有符合条件的出库单", "search")}</div>`;
}

function vOutbound() {
  const st = state.out;
  if (!st || st.cid !== route.id) return skeletonHtml(5);
  fbState("outbound", route.id, ["sp", "factory", "supplier", "status"], () => { const b = $("out-list"); if (b) b.innerHTML = outListHtml(); });
  const opts = (k) => fbOpts([...st.slips.map((s) => s[k]), ...(k === "supplier" ? st.orders.map((o) => o.supplier) : [])]);
  return `<div class="page-acts"><button type="button" class="btn ghost mini" onclick="A.outLedger()">${icon("download")}导出采购出库</button></div>
    ${st.slips.length || st.orders.length ? `<section class="group"><div class="card">${filterBarHtml("outbound", "搜出库单号 / 合同号 / 品名 / 颜色", [
      spSel([...st.slips, ...st.orders]), ["factory", "全部出库工厂", "出库工厂", opts("factory")], ["supplier", "全部采购工厂", "采购工厂", opts("supplier")],
      ["status", "全部状态", "状态", [["none", "未出库"], ["open", "有未保存"], ["done", "已全部保存"]]]])}</div></section>` : ""}
    <div id="out-list">${outListHtml()}</div>`;
}

/* ---------- 一张出库单（一张合同发一个工厂）：主单 + 各批，退库红字（点了到入库那边） ---------- */

function vOutslip() {
  const st = state.out;
  if (!st || st.cid !== outRoute().cid) return skeletonHtml(5);
  const g = outCurGroup();
  if (!g) return `<div class="card">${emptyHtml("这张出库单没有了（可能改了出库工厂）", "outbound")}</div>`;
  const s0 = g.slips[0][0], hasMain = !!s0.mainNo;
  const tab = st.tab.get(g.key);
  const cur = hasMain && (tab === undefined || tab === -1) ? null : g.slips.find(([s]) => slipTab(s) === tab) || g.slips[0];
  const left = g.slips.reduce((t, [s]) => t + s.rows.filter((x) => !x.checked).length, 0);
  const curLeft = cur ? cur[0].rows.filter((x) => !x.checked).length : 0;
  const btn = (on, click, text, cls = "") => `<button type="button" class="po-chain-item${on ? " on" : ""}${cls}" ${on ? `aria-current="true"` : `onclick="${click}"`}>${esc(text)}</button>`;
  const rets = st.rets.filter((x) => x.po === g.po);
  const tabs = `<div class="po-chain" aria-label="出库批次">${hasMain ? btn(!cur, "A.outTab(-1)", s0.mainNo) : ""}${g.slips.map(([s]) =>
    btn(cur && cur[0] === s, `A.outTab('${slipTab(s)}')`, s.no || "—")).join("")}${rets.map((x) => btn(false, `A.outRet(${x.k})`, x.no, " ret")).join("")}
    ${g.po ? `<button type="button" class="link-btn" onclick="A.outAddSlip(${(cur || g.slips.filter(([s]) => !s.man).at(-1) || g.slips[0])[1]})">＋ 出库</button><button type="button" class="link-btn ret" onclick="A.outAddRet()">＋ 退库</button>` : ""}</div>`;
  return `<div class="st-head"><h2 class="st-title">出库 · ${esc(s0.poNo || "")}</h2><span class="tag ok">${esc(g.factory || "（货号没填工厂）")}</span>
      ${left ? `<span class="tag warn">${left} 行未保存</span>` : ""}${tabs}</div>
    ${cur ? outBatchHtml(cur[0], cur[1]) : outMainHtml(g)}
    <div class="actionbar"><div class="actionbar-in">
      ${cur && cur[0].man ? `<button type="button" class="btn danger ghost" onclick="A.outRemove(${cur[1]})">删除这批</button>` : ""}
      ${curLeft ? `<button type="button" class="btn ghost" onclick="A.outSaveAll(${cur[1]})">全部保存</button>` : ""}
      ${cur ? `<button type="button" class="btn" onclick="A.outExport(${cur[1]})">${icon("download")}导出出库单</button>` : ""}
    </div></div>`;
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
  if (state.out !== st || (route.v !== "outbound" && route.v !== "outslip")) return ok;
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
  /** 看主单（-1）还是第几批 */
  outTab(t) {
    const g = outCurGroup();
    if (g) state.out.tab.set(g.key, t);
    render();
  },
  /** 主单里一行的明细：第 ri 种料 */
  outMainOpen(ri) {
    const st = state.out, g = outCurGroup();
    const keys = [...new Set(g.slips.flatMap(([s]) => s.rows.map((x) => x.key)))];
    const k = `main\n${g.key}\n${keys[ri]}`;
    st.open = st.open === k ? null : k;
    render();
  },
  /** 退库是入库那边的一批（同一笔账）：点了到那张入库单的那一批 */
  outRet(k) {
    const po = outCurGroup().po;
    state.rcWant = { id: po, k };
    go("receipt", po);
  },
  /** 加一批退库（工厂退回仓库）：在这张合同的入库上加，到那边填数 */
  outAddRet() {
    const po = outCurGroup().po;
    return guard("out-ret", async () => {
      try {
        const r = await api("POST", `/purchase-orders/${po}/receipt/batches`, { ret: true });
        state.rcWant = { id: po, k: r.batch };
      } catch (e) {
        // 上一批退库开了没存：到那一批接着填
        if (!/退库还没存/.test((e && e.error) || "")) return toast((e && e.error) || "加不了退库");
        state.rcWant = { id: po, k: null };
      }
      go("receipt", po);
    });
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
    const s = state.out.slips[n], refs = s.rows.flatMap((x) => x.refs);
    return guard("out-save", async () => {
      if (!(await outSave("/stock/outbound/factory", { refs, factory: v.trim() })) || route.v !== "outslip") return;
      // 换了工厂就是另一张出库单：跟过去（认改的那几行）
      const r0 = refs[0];
      const moved = state.out.slips.find((x) => x.rows.some((y) => y.refs.some((f) => f.materialId === r0.materialId && f.colorIdx === r0.colorIdx && f.batch === r0.batch)));
      if (moved) outShow(moved, true);
    });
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
        outShowNew(s);
      },
    });
  },
  /** 「＋ 出库」：照这张单（同一批入库）的几种料再出一批，合成一张出库单（号尾 -2、-3）；填了数的才出，按码的按码填 */
  outAddSlip(n) {
    const s = state.out.slips[n];
    const f = (id, label) => mField(id, label, "", `inputmode="decimal"`);
    const html = s.rows.map((x, j) => {
      if (x.use) return ""; // 用别的单库存的行不能在这里再出
      const what = `${x.name} ${x.color}`.trim();
      return x.sizes && x.sizes.length ? x.sizes.map(([size], k) => f(`os-${j}-${k}`, `${what} ${size}（${x.unit}）`)).join("") : f(`os-${j}`, `${what}（${x.unit}）`);
    }).join("");
    modal({
      title: "再出一批", wide: true,
      html: html + mField("os-factory", "出库工厂", s.factory, dlAttr("factory"))
        + `<label class="m-field"><span>出库日期</span><input class="in" id="os-date" type="date" max="${todayStr()}" value="${todayStr()}"></label>`,
      okText: "出库",
      onOk: async () => {
        const items = [];
        for (const [j, x] of s.rows.entries()) {
          if (x.use) continue;
          if (x.sizes && x.sizes.length) {
            const sizes = {};
            for (const [k, [size]] of x.sizes.entries()) {
              const q = readQty(val(`os-${j}-${k}`), `${x.name} ${size} 出库数`);
              if (q === undefined) return false;
              sizes[size] = q || 0;
            }
            if (Object.values(sizes).some((v) => v)) items.push({ refs: x.refs, sizes });
          } else {
            const q = readQty(val(`os-${j}`), `${x.name} 出库数`);
            if (q === undefined) return false;
            if (q) items.push({ refs: x.refs, qty: q });
          }
        }
        if (!items.length) { toast("请填出库数"); return false; }
        const r = await api("POST", "/stock/outbound/batches", { items, factory: val("os-factory"), date: val("os-date"), contractId: state.out.cid });
        state.out.slips = r.slips;
        outShowNew(s);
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
