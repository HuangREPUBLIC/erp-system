"use strict";
// 采购入库（侧边栏每个季节下面，只管这个季节）：这季的采购合同，入库单号 = 季节 + 合同号字头 + 流水（第一次入库时排）；
// 一张合同常分几批到货：不带尾巴的号是主单（各批合计，只看），每批一张入库单，号 = 主单号 + A、B…（「＋ 加一批」，新一批默认 = 采购数 − 前几批保存过的）。
// 「导出采购入库」是这季的采购入库台账（照参考表）。
// 一批的入库：照采购合同带入，同一种料按货号分行（入库单上写货号）。每行默认是输入框 +「保存」，保存了只读 +「修正」，修正又能改；
// 按码的行点「尺码」在这行下面展开每码的数。改了数就存下（算入库了，没填日期记今天），还是「未保存」；出库照每批入库按货号带到各货号。

LOADERS.inbound = async () => {
  const r = await api("GET", `/receipts?contractId=${encodeURIComponent(route.id)}`);
  state.inbound = { cid: route.id, orders: r.orders };
};

/** 入库情况：已入库（最近一批的日期）、几行没保存；没入库。rc = { batches: [{ rows, checked }], date } */
function inboundStatusHtml(rc) {
  if (!rc) return `<span class="tag grey">未入库</span>`;
  const left = rc.batches.reduce((t, b) => t + (b.rows || 0) - (b.checked || 0), 0);
  return `<span class="tag ok">已入库 ${esc((rc.date || "").slice(5))}</span>${left ? `<span class="tag warn ck-tag">${left} 行未保存</span>` : ""}`;
}
/** 一张合同的入库单号：主单 + 每批一个（A、B…） */
const rcNos = (rc) => (rc ? [rc.no, ...rc.batches.map((b) => b.no)].filter(Boolean) : []);

function vInbound() {
  const st = state.inbound;
  if (!st || st.cid !== route.id) return skeletonHtml(5);
  fbState("inbound", route.id, ["sp", "factory", "status"], () => { const b = $("in-list"); if (b) b.innerHTML = inListHtml(); });
  return `<div class="page-acts"><button type="button" class="btn ghost mini" onclick="A.inExport()">${icon("download")}导出采购入库</button></div>
    <section class="group"><div class="card">${filterBarHtml("inbound", "搜合同号 / 入库单号 / 采购工厂", [
      spSel(st.orders), ["factory", "全部工厂", "工厂", fbOpts(st.orders.map((o) => o.supplier))],
      ["status", "全部状态", "状态", [["none", "未入库"], ["in", "已入库"]]],
    ])}</div></section><div id="in-list">${inListHtml()}</div>`;
}

function inListHtml() {
  const all = state.inbound.orders, f = state.fb.inbound;
  const list = all.filter((o) => fbHit(f.kw, [o.poNo, o.supplier, ...rcNos(o.receipt)])
    && spHit(f, o) && (!f.factory || o.supplier === f.factory) && (!f.status || (f.status === "in") === !!o.receipt));
  const rows = list.map((o) => {
    const nos = rcNos(o.receipt);
    return `<tr class="tap-row" onclick="go('receipt','${o.id}')">
      <td><b>${esc(o.poNo)}</b>${o.baseId ? `<span class="tag grey">追加</span>` : ""}</td>
      <td>${nos.length ? `<span>${esc(nos[0])}</span><span class="tag grey">${nos.length - 1} 批</span>` : "—"}</td>
      <td>${esc(o.supplier || "—")}</td><td>${esc(o.orderDate || "—")}</td><td class="r">${money(o.orderAmount)}</td>
      <td>${inboundStatusHtml(o.receipt)}</td><td class="r">${o.receipt ? money(o.receipt.amount) : "—"}</td><td class="chev-cell">›</td></tr>`;
  }).join("");
  return `<div class="card">${rows ? `<div class="tbl-wrap"><table class="tbl in-tbl">
      <thead><tr><th>合同号</th><th>入库单号</th><th>采购工厂</th><th>采购日期</th><th class="r">采购金额</th><th>入库</th><th class="r">入库金额</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>`
    : all.length ? emptyHtml("没有符合条件的采购合同", "search") : emptyHtml("这个季节还没有采购合同", "inbound")}</div>`;
}

/* ---------- 一张采购合同的入库（一批一张入库单） ---------- */

LOADERS.receipt = async () => {
  // 从采购出库点退库过来：直接看那一批
  const asked = state.rcWant && state.rcWant.id === route.id; // k 是 null = 最后一批
  const want = asked ? state.rcWant.k : null;
  state.rcWant = null;
  const r = await api("GET", `/purchase-orders/${route.id}/receipt${want === null ? "" : `?batch=${want}`}`);
  // 入过库的先看主单（各批合计），没入过库直接是第一批 A
  state.rc = { id: route.id, ...r, saving: false, open: {}, main: !asked && !!(r.order.receiptNo && r.order.received) };
};

/** 差多少：入库（出库）− 带入的（没差不显示） */
function diffHtml(qty, base, unit) {
  if (qty === null || qty === undefined || base === null || base === undefined) return "";
  const d = Math.round((qty - base) * 100) / 100;
  if (!d) return "";
  return `<span class="diff ${d > 0 ? "up" : "down"}" title="带入的是 ${esc(qtyText(base, unit))}">${d > 0 ? "+" : "−"}${qtyText(Math.abs(d), unit)}</span>`;
}
/** 保存 / 修正：没保存的是输入框 +「保存」，保存了只读 +「修正」。
 *  mousedown 不让按钮抢走输入框的焦点：否则先触发输入框的 change 存一次、重画把按钮换掉，这一下点击就丢了（要点两次） */
const saveBtnHtml = (saved, onSave, onFix) => (saved
  ? `<button type="button" class="sv-btn fix" onmousedown="event.preventDefault()" onclick="${onFix}">修改</button>`
  : `<button type="button" class="sv-btn" onmousedown="event.preventDefault()" onclick="${onSave}">保存</button>`);

/** 数量格：没保存是输入框，保存了是字；旁边写比带入的多 / 少多少 */
const qtyCellHtml = (id, qty, unit, saved, base, label, onchange) => `<td class="r rc-in">${saved
  ? `<span class="rc-q">${qty === null || qty === undefined ? "—" : qtyText(qty, unit)}</span>`
  : `<input class="in num" id="${id}" value="${qtyVal(qty, unit)}" inputmode="decimal" autocomplete="off" aria-label="${esc(label)}" onchange="${onchange}">`
}${diffHtml(qty, base, unit)}</td>`;

/** 输入框里的数：空 = null；不是数字提示一下、返回 undefined */
function readQty(v, label) {
  const s = String(v == null ? "" : v).trim();
  const n = s === "" ? null : Number(s);
  if (s !== "" && !(n >= 0)) { toast(`${label}要填数字`); return undefined; }
  return n;
}

/** 正在看的是退库那批（工厂退回仓库） */
function rcRet() {
  const st = state.rc;
  const b = route.v === "receipt" && st && st.order && !st.main ? (st.order.batches || [])[st.batch ?? 0] : null;
  return !!(b && b.ret);
}

/** 有批次时带上看的是第几批（还没入过库不带，服务器自己排第一批） */
const rcBatchQ = (st) => ((st.order.batches || []).length ? { batch: st.batch ?? 0 } : {});

/** 主单 + 几批入库排一排（号 = 主单号、+A、+B…），点哪个看哪个；最后一批入过库了才能再「＋ 加一批」 */
function rcBatchesHtml(o, bs, k, main) {
  const add = bs.length && bs[bs.length - 1].rows > 0;
  if (!o.receiptNo && bs.length < 2 && !add) return "";
  const tab = (on, click, text, ret) => `<button type="button" class="po-chain-item${on ? " on" : ""}${ret ? " ret" : ""}" ${on ? `aria-current="true"` : `onclick="${click}"`}>${esc(text)}</button>`;
  return `<div class="po-chain" aria-label="入库批次">${o.receiptNo ? tab(main, "A.rcMain()", o.receiptNo) : ""}${bs.map((b, i) => tab(!main && i === k, `A.rcBatch(${i})`, b.no || `第 ${i + 1} 批`, b.ret)).join("")}
    ${add ? `<button type="button" class="link-btn" onclick="A.rcAddBatch()">＋ 入库</button><button type="button" class="link-btn ret" onclick="A.rcAddReturn()">＋ 退库</button>` : ""}</div>`;
}

/** 按码展开：采购 / 前几批（第 2 批起）/ 入库（没保存是每码一个输入框，改了就存这一行的 sizes） */
function rcSizesHtml(r, i, k) {
  const tpl = r.ordSizes || r.sizes, u = r.unit;
  const by = (list) => { const m = new Map((list || []).map(([s, , q]) => [s, q])); return tpl.map(([s]) => m.get(s)); };
  const rows = [];
  if (r.ordSizes) rows.push(["采购", by(r.ordSizes).map((q) => qtyText(q, u)), qtyText(r.ordered, u)]);
  if (k) rows.push(["前几批", by(r.priorSizes).map((q) => qtyText(q, u)), qtyText(r.prior ?? 0, u)]);
  const cells = by(r.sizes || r.ordSizes).map((q, j) => (r.checked ? qtyText(q, u)
    : `<input class="in cin" id="rc-s-${i}-${j}" value="${qtyVal(q, u)}" inputmode="decimal" autocomplete="off" aria-label="${esc(tpl[j][0])} 入库数量" onchange="A.rcSize(${i})">`));
  rows.push(["入库", cells, qtyText(r.qty, u)]);
  return sizeGridHtml(tpl, rows);
}

/** 这一行的明细：跟库存页的明细一样（浅底一整行、上面一句合计、下面一张表）：每批 日期（悬停看入库单号）、数量、单价、金额、附加费用（每批各填，点「修正」改）、总金额 */
function rcHistHtml(r, i) {
  const list = r.hist || [], u = r.unit, ed = state.rc.feeEdit;
  const amtOf = (h) => { const p = h.price ?? r.price; return h.qty == null || p == null ? null : Math.round(h.qty * p * 100) / 100; };
  const trs = list.map((h) => {
    const price = h.price ?? r.price, amt = amtOf(h);
    const on = ed && ed.key === r.key && ed.k === h.k;
    const fee = on ? `<input class="in num rc-fee-in" id="rc-fee" value="${h.fee.toFixed(2)}" inputmode="decimal" autocomplete="off" aria-label="附加费用"
        onkeydown="if(event.key==='Enter'){event.preventDefault();A.rcFeeSave(${i},${h.k})}">` : money(h.fee);
    const btn = on ? `<button type="button" class="act-btn" onmousedown="event.preventDefault()" onclick="A.rcFeeSave(${i},${h.k})">保存</button>`
      : `<button type="button" class="act-btn" onclick="A.rcFeeFix(${i},${h.k})">修改</button>`;
    return `<tr${h.ret ? ` class="rc-ret"` : ""}><td title="${h.ret ? "退库单号" : "入库单号"} ${esc(h.no || "—")}">${esc(h.date || "—")}</td>
      <td class="r">${h.qty == null ? "—" : qtyText(h.qty, u)} ${esc(u || "")}</td><td class="r">${price == null ? "—" : priceText(price)}</td>
      <td class="r">${amt == null ? "—" : money(amt)}</td><td class="r">${fee}</td><td class="r"><b>${amt == null ? "—" : money(amt + h.fee)}</b></td><td class="r">${btn}</td></tr>`;
  }).join("");
  const q = list.reduce((t, h) => t + (h.qty || 0), 0), tot = list.reduce((t, h) => t + (amtOf(h) || 0) + h.fee, 0);
  const body = list.length ? `<table class="tbl stk-sub-tbl c-in"><thead><tr><th>入库日期</th><th class="r">数量</th><th class="r">单价</th>
      <th class="r">金额</th><th class="r">附加费用</th><th class="r">总金额</th><th></th></tr></thead><tbody>${trs}</tbody></table>` : `<div class="stk-none">还没入过库</div>`;
  return `<tr class="stk-detail"><td colspan="11"><div class="stk-detail-in">
    ${list.length ? `<div class="stk-detail-bar"><span class="stk-sum">${list.length} 批 · ${list.some((h) => h.ret) ? "合计" : "入库"} <b>${qtyText(q, u)}</b> ${esc(u || "")} · 总金额 <b>${money(tot)}</b></span></div>` : ""}
    ${body}</div></td></tr>`;
}

/** 主单：各批（保存过的）加起来的入库总数、金额，只看不改；改数到 A、B…里改，明细里看每批 */
function rcMainHtml(st) {
  const o = st.order, c = st.contract || {}, bs = o.batches || [];
  const kv = (key, html) => `<div><div class="kv-k">${key}</div><div class="kv-v">${html}</div></div>`;
  const histOpen = (r) => !!(st.hist && st.hist[r.key]);
  const tot = (r) => (r.hist || []).reduce((t, h) => t + h.qty, 0);
  const amt = (r) => (r.hist || []).reduce((t, h) => t + Math.round(h.qty * (h.price ?? r.price ?? 0) * 100) / 100, 0);
  let amount = 0;
  const rows = st.rows.map((r, i) => {
    const q = tot(r), a = amt(r);
    amount += a;
    return `<tr class="rc-first${histOpen(r) ? " rc-open" : ""}"><td><b>${esc(r.name || "（没填名称）")}</b></td><td>${esc(r.color || "—")}</td><td class="nw">${esc(r.gsm || "—")}</td>
      <td class="nw">${esc(r.artNo || "—")}</td><td class="r">${r.ordered === null ? "—" : qtyText(r.ordered, r.unit)}</td>
      <td class="r rc-in"><span class="rc-q">${r.hist && r.hist.length ? qtyText(Math.round(q * 100) / 100, r.unit) : "—"}</span></td>
      <td class="nw">${esc(r.unit)}</td><td class="r">${priceText(r.price)}</td><td class="r">${money(Math.round(a * 100) / 100)}</td>
      <td class="nw">${esc(r.factory || "—")}</td><td class="sv-cell">${expandBtnHtml(histOpen(r), `A.rcHist(${i})`, "明细")}</td></tr>
      ${histOpen(r) ? rcHistHtml(r, i) : ""}`;
  }).join("");
  const left = bs.reduce((t, b) => t + b.rows - b.checked, 0);
  const date = bs.filter((b) => b.rows).reduce((d, b) => (b.date > d ? b.date : d), "");
  return `<div class="st-head"><h2 class="st-title">入库 · ${esc(o.poNo)}</h2><span class="tag ok">已入库</span>
      ${left ? `<span class="tag warn">${left} 行未保存</span>` : ""}${rcBatchesHtml(o, bs, 0, true)}</div>
    <section class="group"><div class="card card-pad"><div class="kv-grid">
      ${kv("最近入库", esc(date || "—"))}${kv("入库单号", esc(o.receiptNo))}${kv("批数", `${bs.length} 批`)}
      ${kv("合同号", `<button type="button" class="stk-link" onclick="go('po','${o.id}')">${esc(o.poNo)}</button>`)}
      ${kv("业务员", esc(c.salesperson || "—"))}${kv("采购工厂", esc(o.supplier || "—"))}
      ${kv("采购日期", esc(o.orderDate || "—"))}${kv("交期", esc(o.delivery || "—"))}
    </div></div></section>
    <section class="group"><div class="card"><div class="tbl-wrap"><table class="tbl rc-tbl">
        <thead><tr><th>采购品名</th><th>颜色</th><th>克重</th><th>货号</th><th class="r">采购数量</th><th class="r">入库总数</th><th>单位</th><th class="r">采购单价</th><th class="r">采购金额</th><th>待发工厂</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><td colspan="8" class="stk-total-k">入库金额</td><td class="r"><b>${money(Math.round(amount * 100) / 100)}</b></td><td colspan="2"></td></tr></tfoot>
      </table></div></div></section>`;
}

function vReceipt() {
  const st = state.rc;
  if (!st || st.id !== route.id || !st.order) return skeletonHtml(5);
  if (st.main) return rcMainHtml(st);
  const o = st.order, c = st.contract || {}, bs = o.batches || [], k = st.batch ?? 0, b = bs[k];
  const got = !!(b && b.rows);
  const ret = !!(b && b.ret), word = ret ? "退库" : "入库";
  const kv = (key, html) => `<div><div class="kv-k">${key}</div><div class="kv-v">${html}</div></div>`;
  const isOpen = (r) => !!(st.open[r.key] && (r.ordSizes || r.sizes));
  const histOpen = (r) => !!(st.hist && st.hist[r.key]);
  // 同一种料几个货号：品名、颜色、克重只在第一行写，跨几行（展开着的尺码也算一行）
  // 明细是另起的一整行（从最左边开始），所以合并到它前面为止，明细下面接着的行重新写一遍品名
  const heads = new Map(); // 行号 → 跨几行
  let at = -1;
  st.rows.forEach((r, i) => {
    if (at < 0 || st.rows[at].group !== r.group || histOpen(st.rows[i - 1])) { at = i; heads.set(i, 0); }
    heads.set(at, heads.get(at) + 1 + isOpen(r));
  });
  const rows = st.rows.map((r, i) => {
    const first = heads.has(i), n = heads.get(i);
    // 带入的 = 采购数 − 前几批（新一批默认就是这个）
    const base = r.ordered === null || ret ? null : Math.max(0, Math.round((r.ordered - (r.prior ?? 0)) * 100) / 100);
    const sz = r.ordSizes || r.sizes ? expandBtnHtml(isOpen(r), `A.rcOpen(${i})`, "尺码") : "";
    const mat = first ? `<td rowspan="${n}"><b>${esc(r.name || "（没填名称）")}</b>${r.orphan ? `<span class="tag grey">采购合同里已没有</span>` : ""}</td>
      <td rowspan="${n}">${esc(r.color || "—")}</td><td rowspan="${n}" class="nw">${esc(r.gsm || "—")}</td>` : "";
    return `<tr class="${first ? "rc-first" : ""}${histOpen(r) ? " rc-open" : ""}">${mat}<td class="nw">${esc(r.artNo || "—")}</td>
      <td class="r">${r.ordered === null ? "—" : qtyText(r.ordered, r.unit)}</td>
      ${qtyCellHtml(`rc-q-${i}`, r.qty, r.unit, r.checked, base, `${r.artNo || ""} ${r.name} ${r.color} ${word}数量`, `A.rcQty(${i},this.value)`)}
      <td class="nw">${esc(r.unit)}</td><td class="r">${priceText(r.price)}</td>
      <td class="r">${r.qty === null ? "—" : money(Math.round(r.qty * (r.price || 0) * 100) / 100)}</td>
      <td class="nw">${esc(r.factory || "—")}</td><td class="sv-cell">${sz}${expandBtnHtml(histOpen(r), `A.rcHist(${i})`, "明细")}${saveBtnHtml(r.checked, `A.rcSaveRow(${i})`, `A.rcFix(${i})`)}</td></tr>
      ${isOpen(r) ? `<tr class="x-row"><td colspan="8">${rcSizesHtml(r, i, k)}</td></tr>` : ""}
      ${histOpen(r) ? rcHistHtml(r, i) : ""}`;
  }).join("");
  const left = st.rows.filter((r) => !r.checked).length;
  return `<div class="st-head"><h2 class="st-title">${word} · ${esc(o.poNo)}</h2>
      ${got ? `<span class="tag ${ret ? "bad" : "ok"}">已${word}</span>` : `<span class="tag grey">未${word}</span>`}${left ? `<span class="tag warn">${left} 行未保存</span>` : ""}${rcBatchesHtml(o, bs, k, false)}</div>
    <section class="group"><div class="card card-pad"><div class="kv-grid">
      <div><div class="kv-k">${word}日期</div><input class="in rc-date" type="date" max="${todayStr()}" value="${esc((b && b.date) || "")}" aria-label="${word}日期" onchange="A.rcDate(this.value)"></div>
      ${kv(ret ? "退库单号" : "入库单号", esc((b && b.no) || "—"))}
      ${kv("合同号", `<button type="button" class="stk-link" onclick="go('po','${o.id}')">${esc(o.poNo)}</button>`)}
      ${kv("业务员", esc(c.salesperson || "—"))}${kv("采购工厂", esc(o.supplier || "—"))}
      ${kv("采购日期", esc(o.orderDate || "—"))}${kv("交期", esc(o.delivery || "—"))}
    </div></div></section>
    <section class="group"><div class="card"><div class="tbl-wrap"><table class="tbl rc-tbl">
        <thead><tr><th>采购品名</th><th>颜色</th><th>克重</th><th>货号</th><th class="r">采购数量</th><th class="r">${word}数量</th><th>单位</th><th class="r">采购单价</th><th class="r">采购金额</th><th>待发工厂</th><th></th></tr></thead>
        <tbody>${rows || `<tr><td colspan="11">${emptyHtml("这张采购合同还没有物料", "cart")}</td></tr>`}</tbody>
        <tfoot><tr><td colspan="8" class="stk-total-k">${ret ? "总金额" : "入库金额"}</td><td class="r"><b>${money(ret ? Math.round(st.order.batches.reduce((t, x) => t + x.amount, 0) * 100) / 100 : st.amount)}</b></td><td colspan="2"></td></tr></tfoot>
      </table></div></div></section>
    <div class="actionbar"><div class="actionbar-in">
      ${b && k === bs.length - 1 && (got || k) ? `<button type="button" class="btn danger ghost" onclick="A.rcClear()">撤销${word}</button>` : ""}
      ${left ? `<button type="button" class="btn ghost" onclick="A.rcSaveAll()">全部保存</button>` : ""}
      <button type="button" class="btn" onclick="A.rcExport()">${icon("download")}导出${ret ? "退库单" : "入库单"}</button>
    </div></div>`;
}

/** 存一次（存到正在看的这批）：body 是 { date } / { rows } / { clear }；存完照服务器的结果重画，光标留在原来那格。返回存成功没有 */
/** 一次只发一个保存，按点的先后排队：后点的不会被先点的（晚回来的）结果盖掉 */
let rcQueue = Promise.resolve();
function rcSave(body) { const p = rcQueue.then(() => rcSaveNow(body)); rcQueue = p.catch(() => {}); return p; }
async function rcSaveNow(body) {
  const st = state.rc;
  let ok = false;
  st.saving = true;
  try {
    const r = await api("PUT", `/purchase-orders/${st.id}/receipt`, { ...rcBatchQ(st), ...body });
    if (state.rc === st) Object.assign(st, r);
    ok = true;
  } catch (e) {
    toast((e && e.error) || "保存失败");
  } finally {
    st.saving = false;
    if (state.rc === st && route.v === "receipt") {
      // 存的时候可能已经在下一格打字了：重画后光标、打了一半的数都照旧
      const a = document.activeElement;
      const keep = a && /^rc-[qs]-/.test(a.id) ? { id: a.id, value: a.value, pos: a.selectionStart } : null;
      render();
      const el = keep && $(keep.id);
      if (el) {
        el.value = keep.value;
        el.focus();
        try { el.setSelectionRange(keep.pos, keep.pos); } catch (e) { /* 有的输入框不支持 */ }
      }
    }
  }
  return ok;
}

/** 展开着的每码输入框：跟现在的数不一样才返回 {码: 数}；没展开、没改 null，不是数字 undefined */
function rcSizesIn(i) {
  const r = state.rc.rows[i], tpl = r.ordSizes || r.sizes;
  if (!tpl || !$(`rc-s-${i}-0`)) return null;
  const cur = new Map((r.sizes || r.ordSizes).map(([s, , q]) => [s, q]));
  const sizes = {};
  for (const [j, [s]] of tpl.entries()) {
    const q = readQty(val(`rc-s-${i}-${j}`), s);
    if (q === undefined) return undefined;
    sizes[s] = q ?? 0;
  }
  return tpl.some(([s]) => sizes[s] !== cur.get(s)) ? sizes : null;
}

/** 一行要存的：输入框里的数（数量、展开着的每码）和原来不一样才带上；不是数字返回 null */
function rcRowBody(i, checked) {
  const r = state.rc.rows[i];
  const el = $(`rc-q-${i}`);
  const out = { key: r.key, checked };
  if (el) {
    const qty = readQty(el.value, "入库数量");
    if (qty === undefined) return null;
    if (qty !== r.qty) out.qty = qty;
  }
  const sizes = rcSizesIn(i);
  if (sizes === undefined) return null;
  if (sizes) out.sizes = sizes;
  return out;
}

/** 换一批看（GET ?batch=k）/ 加一批（POST）：换成服务器给的那一批，展开的照旧 */
function rcSwitch(method, path, body) {
  const st = state.rc;
  return guard("rc-batch", async () => {
    try {
      const r = await api(method, `/purchase-orders/${st.id}/receipt${path}`, body);
      if (state.rc !== st) return;
      state.rc = { id: st.id, ...r, saving: false, open: st.open };
      if (route.v === "receipt") render();
    } catch (e) { toast((e && e.error) || "操作失败"); }
  });
}

Object.assign(A, {
  /** 采购入库台账：这个季节的 */
  inExport() {
    const contractId = state.inbound.cid;
    previewExport("采购入库", "receiptLedger", { contractId }, `/receipts/export?${new URLSearchParams({ contractId })}`);
  },

  rcBatch(k) { A.rcLeave(); return rcSwitch("GET", `?batch=${k}`); },
  /** 看主单：输入框里打了一半的先存上 */
  rcMain() {
    A.rcLeave();
    state.rc.main = true;
    render();
  },
  rcFeeFix(i, k) {
    state.rc.feeEdit = { key: state.rc.rows[i].key, k };
    render();
    const el = $("rc-fee");
    if (el) { el.focus(); el.select(); }
  },
  /** 明细里某一批的附加费用：存到那一批（feeBatch），页面还看着原来这批 */
  async rcFeeSave(i, k) {
    const st = state.rc, el = $("rc-fee");
    const fee = readQty(el && el.value, "附加费用");
    if (fee === undefined) return;
    st.feeEdit = null;
    await guard("rc-save", () => rcSave({ feeBatch: k, rows: [{ key: st.rows[i].key, fee: fee ?? 0 }] }));
  },
  rcAddBatch() { A.rcLeave(); return rcSwitch("POST", "/batches"); },
  /** 退库：单独一批，工厂退回仓库，加库存 */
  rcAddReturn() { A.rcLeave(); return rcSwitch("POST", "/batches", { ret: true }); },
  /** 按码的行展开 / 收起（只记在页面上）；输入框里打了一半的先存上，重画不丢 */
  rcHist(i) {
    A.rcLeave();
    const st = state.rc, key = st.rows[i].key;
    st.hist = { ...st.hist, [key]: !(st.hist && st.hist[key]) };
    render();
  },
  rcOpen(i) {
    A.rcLeave();
    const st = state.rc, key = st.rows[i].key;
    st.open[key] = !st.open[key];
    render();
  },
  /** 改入库数量：存下，还是未保存（空着 = 没收到） */
  rcQty(i, v) {
    const qty = readQty(v, "入库数量");
    if (qty === undefined) return render();
    rcSave({ rows: [{ key: state.rc.rows[i].key, qty }] });
  },
  /** 改了一码：这一行各码一起存（数量 = 各码之和） */
  rcSize(i) {
    const sizes = rcSizesIn(i);
    if (sizes === undefined) return render();
    if (sizes) rcSave({ rows: [{ key: state.rc.rows[i].key, sizes }] });
  },
  rcSaveRow(i) {
    const row = rcRowBody(i, true);
    if (row) return guard("rc-save", () => rcSave({ rows: [row] }));
  },
  rcFix(i) {
    return guard("rc-save", () => rcSave({ rows: [{ key: state.rc.rows[i].key, checked: false }] }));
  },
  /** 没保存的全保存（输入框里的数一起存上）；还没入库的就是照带入的数入库 */
  rcSaveAll() {
    const rows = [];
    for (const [i, r] of state.rc.rows.entries()) {
      if (r.checked) continue;
      const row = rcRowBody(i, true);
      if (!row) return;
      rows.push(row);
    }
    return guard("rc-save", () => rcSave({ rows }));
  },
  rcDate(v) { return guard("rc-save", () => rcSave({ date: v })); },
  /** 只能撤销最后一批：第一批清成没入库，后面的批整批删掉 */
  rcClear() {
    const st = state.rc, b = (st.order.batches || [])[st.batch ?? 0];
    if (b && b.ret) {
      return modal({ title: `撤销退库 ${b.no}？`, danger: true, okText: "撤销退库", body: "这一批退库删掉，库存跟着减。", onOk: () => rcSave({ clear: true }) });
    }
    modal({
      title: `撤销 ${st.batch && b ? b.no : st.order.poNo} 的入库？`, danger: true, okText: "撤销入库",
      body: st.batch ? "这一批删掉，照这批入库带到各货号的出库（没保存过的）一起删掉。" : "入库数清掉，照入库带到各货号的出库（没保存过的）一起删掉。",
      onOk: () => rcSave({ clear: true }),
    });
  },
  rcExport() {
    return guard("rc-export", async () => {
      for (let i = 0; i < 50 && state.rc.saving; i++) await new Promise((r) => setTimeout(r, 100));
      const st = state.rc, q = rcBatchQ(st), b = (st.order.batches || [])[st.batch ?? 0];
      // 只导出点过「保存」的行；一行都没保存就不导出
      if (!st.rows.some((r) => r.checked)) return toast("还没有保存的行，先保存再导出");
      previewExport(`${b && b.ret ? "退库单" : "入库单"} ${(b && b.no) || st.order.poNo}`, "receipt", { id: st.id, ...q }, `/purchase-orders/${st.id}/receipt/export?${new URLSearchParams(q)}`);
    });
  },
  /** 离开入库页：输入框还没失焦的那格先存上 */
  rcLeave() {
    const el = document.activeElement;
    if (el && /^rc-[qs]-/.test(el.id)) el.blur();
  },
});
