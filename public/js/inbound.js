"use strict";
// 采购入库（侧边栏每个季节下面，只管这个季节）：这季的采购合同，入库单号 = 季节 + 合同号字头 + 流水（第一次入库时排）；
// 一张合同常分几批到货：不带尾巴的号是主单（各批合计，只看），每批一张入库单，号 = 主单号 + A、B…（「＋ 加一批」，新一批默认 = 采购数 − 前几批保存过的）。
// 「导出采购入库」是采购入库台账（照参考表）：外面的照筛选导，汇总页的只导这张合同。
// 一批的入库：照采购合同带入，同一种料按货号分行（入库单上写货号）。每行默认是输入框 +「保存」，保存了只读 +「修正」，修正又能改；
// 「＋ 冲」= 质量不行退回供应商，算负的入库（红字）；已经发给工厂的先在出库页退库，再冲。
// 按码的行点「尺码」在这行下面展开每码的数。改了数就存下（算入库了，没填日期记今天），还是「未保存」；出库照每批入库按货号带到各货号。

LOADERS.inbound = async () => {
  const at = route;
  const r = await api("GET", `/receipts?contractId=${encodeURIComponent(route.id)}`);
  if (route !== at) return;
  state.inbound = { cid: route.id, orders: r.orders };
};

/** 入库情况：已入库（最近一批的日期）、几行没保存；没入库。rc = { batches: [{ rows, checked }], date } */
function inboundStatusHtml(rc) {
  if (!rc) return `<span class="tag grey">未入库</span>`;
  const left = rc.batches.reduce((t, b) => t + (b.rows || 0) - (b.checked || 0), 0);
  const n = rc.batches.filter((b) => b.rows).length;
  return `<span class="tag ok">已入库 ${esc((rc.date || "").slice(5))}</span>${n > 1 ? `<span class="muted"> 共 ${n} 次</span>` : ""}${left ? `<span class="tag warn ck-tag">${left} 行未保存</span>` : ""}`;
}
/** 一张合同的入库单号：主单 + 每批一个（A、B…）+ 每张冲一个 */
const rcNos = (rc) => (rc ? [rc.no, ...rc.batches.map((b) => b.no), ...rc.backs.map((b) => b.no)].filter(Boolean) : []);
/** 数量 × 单价取到分；冲（负的）跟入库照一样的数取，才抵得平 */
const amountOf = (qty, price) => Math.sign(qty) * Math.round(Math.abs(qty) * (price || 0) * 100) / 100;

function vInbound() {
  const st = state.inbound;
  if (!st || st.cid !== route.id) return skeletonHtml(5);
  fbState("inbound", route.id, ["sp", "factory", "status"], () => { const b = $("in-list"); if (b) b.innerHTML = inListHtml(); });
  return `<div class="page-acts"><button type="button" class="btn ghost mini" onclick="A.inExport()">${icon("download")}导出采购入库</button></div>
    <section class="group"><div class="card">${filterBarHtml("inbound", "搜合同号 / 入库单号 / 供应商", [
      spSel(st.orders), ["factory", "全部供应商", "供应商", fbOpts(st.orders.map((o) => o.supplier))],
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
      <td>${nos.length ? esc(nos[0]) : "—"}</td>
      <td>${esc(o.supplier || "—")}</td><td>${esc(o.orderDate || "—")}</td><td class="r">${money(o.orderAmount)}</td>
      <td>${inboundStatusHtml(o.receipt)}</td><td>${o.receipt && o.receipt.backs.length ? `<span class="ret-n">${o.receipt.backs.length} 次</span>` : "—"}</td>
      <td class="r">${o.receipt ? money(o.receipt.amount) : "—"}</td><td class="chev-cell">›</td></tr>`;
  }).join("");
  return `<div class="card">${rows ? `<div class="tbl-wrap"><table class="tbl in-tbl">
      <thead><tr><th>合同号</th><th>入库单号</th><th>供应商</th><th>采购日期</th><th class="r">采购金额</th><th>入库</th><th>冲</th><th class="r">入库金额</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>`
    : all.length ? emptyHtml("没有符合条件的采购合同", "search") : emptyHtml("这个季节还没有采购合同", "inbound")}</div>`;
}

/* ---------- 一张采购合同的入库（一批一张入库单） ---------- */

LOADERS.receipt = async () => {
  const at = route;
  refreshLookups(); // 服装工厂的下拉
  const r = await api("GET", `/purchase-orders/${route.id}/receipt`);
  if (route !== at) return;
  // 入过库的先看汇总（各批合计），没入过库直接是第一批 A
  // back = 正在看的那张冲（号，"" 是正在填的新的，没有 = 不在看冲）；backRows = 它点了「修改」的行
  state.rc = { id: route.id, ...r, back: undefined, backRows: new Set(), saving: false, open: {}, main: !!(r.order.receiptNo && r.order.received) };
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

/**
 * 填一张单（出库、退库、冲共用）：日期、工厂 + 每种料一格数量（按码的下面每码一格），空着 = 不出（不退、不冲）。
 * f = { word, date, factory（不给 = 没有工厂这一格）, no, head: { po, poNo, salesperson, supplier }, rows, saved: 存过的, open: 点了「修改」的行, save / unlock: 存、点「修改」调哪个 }；
 * rows 带 got（一共入库多少，冲用）的多列货号、入库数量。
 * 存过的跟入库、出库单一样：每行是字 +「修改」，点了是输入框 +「保存」；新开的都是输入框，底下一起保存
 */
function slipFormHtml(f) {
  const { word, head } = f, edit = (j) => !f.saved || f.open.has(j), art = f.rows.some((x) => x.got);
  const kv = (k, v) => `<div><div class="kv-k">${k}</div><div class="kv-v">${v}</div></div>`;
  const inp = (id, v, x, label, cls, j, size = "") => (!edit(j) ? `<span class="rc-q">${v == null ? "—" : qtyText(v, x.unit)}</span>`
    : `<input class="in ${cls}" id="${id}" data-k="${esc(JSON.stringify([x.key || "", x.name, x.color, x.unit, size]))}" value="${qtyVal(v, x.unit)}" inputmode="decimal" autocomplete="off" aria-label="${esc(label)}"${cls === "cin" ? ` oninput="A.slipFormTot(${j})"` : ""}>`);
  const sv = (j) => (f.saved ? `<td class="sv-cell">${saveBtnHtml(!edit(j), `${f.save}(${j})`, `${f.unlock}(${j})`)}</td>` : "");
  const sizes = (x, j) => {
    const has = art && new Map((x.got.sizes || []).map(([z, , q]) => [z, q]));
    return sizeGridHtml(x.sizes, [...(art ? [["入库", x.sizes.map(([z]) => qtyText(has.get(z) || 0, x.unit)), qtyText(x.got.qty, x.unit)]] : []),
      [word, x.sizes.map(([z, , q], k) => inp(`of-s-${j}-${k}`, q, x, `${x.name} ${z} ${word}数`, "cin", j, z)), `<span id="of-t-${j}">${x.qty == null ? "—" : qtyText(x.qty, x.unit)}</span>`]]);
  };
  const body = f.rows.map((x, j) => `<tr><td><b>${esc(x.name || "（没填名称）")}</b></td><td>${esc(x.color || "—")}</td>
      ${art ? `<td class="rc-art">${esc(x.artNo || "—")}</td><td class="r">${qtyText(x.got.qty, x.unit)}</td>` : ""}
      <td class="r rc-in">${x.sizes ? `<span class="rc-q">${x.qty == null ? "—" : qtyText(x.qty, x.unit)}</span>` : inp(`of-q-${j}`, x.qty, x, `${x.name} ${x.color} ${word}数量`, "num", j)}</td>
      <td class="nw">${esc(x.unit)}</td><td class="r">${priceText(x.price)}</td>
      <td class="r">${x.qty == null || x.price == null ? "—" : money(Math.round(x.qty * x.price * 100) / 100)}</td>${sv(j)}</tr>
      ${x.sizes ? `<tr class="x-row"><td colspan="${6 + (art ? 2 : 0) + (f.saved ? 1 : 0)}">${sizes(x, j)}</td></tr>` : ""}`).join("");
  const change = f.saved ? ` onchange="${f.save}()"` : "";
  return `<section class="group"><div class="card card-pad"><div class="kv-grid">
      <div><div class="kv-k">${word}日期</div><input class="in rc-date" id="of-d" type="date" max="${todayStr()}" value="${esc(f.date || "")}" aria-label="${word}日期" ${f.saved ? dateAttr(`${f.save}()`) : ""}></div>
      ${f.factory === undefined ? "" : `<div><div class="kv-k">${word}工厂</div><input class="in" id="of-f" value="${esc(f.factory || "")}" placeholder="服装工厂" aria-label="${word}工厂" ${dlAttr("factory")}${change}></div>`}
      ${f.no ? kv(`${word}单号`, esc(f.no)) : ""}
      ${kv("合同号", head.po ? `<button type="button" class="stk-link" onclick="go('po','${head.po}')">${esc(head.poNo || "—")}</button>` : esc(head.poNo || "—"))}
      ${kv("业务员", esc(head.salesperson || "—"))}${kv("供应商", esc(head.supplier || "—"))}
    </div></div></section>
    <section class="group"><div class="card"><div class="tbl-wrap"><table class="tbl ${art ? "rc-tbl rc-back" : "out-tbl"}${word === "出库" ? "" : " out-ret"}">
      <thead><tr><th>采购品名</th><th>颜色</th>${art ? `<th>货号</th><th class="r">入库数量</th>` : ""}<th class="r">本次${word}数量</th><th>单位</th><th class="r">采购单价</th><th class="r">采购金额</th>${f.saved ? "<th></th>" : ""}</tr></thead>
      <tbody>${body}</tbody></table></div></div></section>`;
}
/** 日期一改就存（fn = 存的那句）：键盘一位一位打的，打完离开那格才存，不然年月日还没打全就存了 */
const dateAttr = (fn) => `onkeydown="this.dataset.kb=1" onpointerdown="delete this.dataset.kb" onchange="if(!this.dataset.kb)${fn}" onblur="if(this.dataset.kb&&this.value!==this.defaultValue)${fn}"`;
/** 重画，正在填的单打了一半的数、光标照旧：按料和尺码放回去（重画后行数可能变了），那行没有了就不放 */
function slipFormRender() {
  const all = () => [...document.querySelectorAll("input[id^=of-]")], at = (el) => el.dataset.k || el.id, a = document.activeElement;
  const keep = new Map(all().map((el) => [at(el), { v: el.value, typed: el.value !== el.defaultValue, on: el === a, sel: selOf(el) }]));
  render();
  const tot = new Set();
  for (const el of all()) {
    const k = keep.get(at(el));
    if (k && k.typed) { el.value = k.v; el.dataset.kb = 1; if (el.id.startsWith("of-s-")) tot.add(el.id.split("-")[2]); }
    if (k && k.on) focusAt(el, k.sel);
  }
  for (const j of tot) A.slipFormTot(j);
}
/** 重画后光标放回原来那格原来的位置；选中的照旧选中（Tab 过来是全选的，接着打是换掉原来的数） */
const selOf = (el) => [el.selectionStart, el.selectionEnd];
function focusAt(el, sel) {
  el.focus();
  try { el.setSelectionRange(...sel); } catch (e) { /* 有的输入框不支持 */ }
}
/** 填的单要存的各行（空的不要）：base(行) = 认这一行用的；有不是数字的、一个数都没填的提示一下，返回 null */
function slipFormItems(rows, word, base) {
  const cell = (id, v, unit) => ($(id) ? val(id) : v == null ? "" : qtyVal(v, unit)); // 锁着的行照存的数
  const items = [];
  for (const [j, x] of rows.entries()) {
    const it = base(x);
    if (x.sizes) {
      it.sizes = {};
      for (const [k, [z, , v]] of x.sizes.entries()) {
        const q = readQty(cell(`of-s-${j}-${k}`, v, x.unit), `${x.name} ${z} ${word}数`);
        if (q === undefined) return null;
        it.sizes[z] = q || 0;
      }
      if (!Object.values(it.sizes).some((q) => q)) continue;
    } else {
      const q = readQty(cell(`of-q-${j}`, x.qty, x.unit), `${x.name} ${word}数量`);
      if (q === undefined) return null;
      if (!q) continue;
      it.qty = q;
    }
    items.push(it);
  }
  if (!items.length) { toast(`请填${word}数`); return null; }
  return items;
}

/** 有批次时带上看的是第几批（还没入过库不带，服务器自己排第一批） */
const rcBatchQ = (st) => ((st.order.batches || []).length ? { batch: st.batch ?? 0 } : {});

/** 汇总（不带尾巴的号只是统计，不是一张单）+ 几批入库（A、B…）+ 几张冲排一排，点哪个看哪个；最后一批入过库了才能再「＋ 入库」，有入过库的料就能「＋ 冲」 */
function rcBatchesHtml(o, bs, k, main) {
  const add = bs.length && bs[bs.length - 1].rows > 0;
  if (!o.receiptNo && bs.length < 2 && !add) return "";
  const at = state.rc.back, back = state.rc.rows.some((r) => r.got.qty > 0);
  const tab = (on, click, text, cls = "") => `<button type="button" class="po-chain-item${on ? " on" : ""}${cls}" ${on ? `aria-current="true"` : `onclick="${esc(click)}"`}>${esc(text)}</button>`;
  return `<div class="po-chain" aria-label="入库批次">${o.receiptNo ? tab(main, "A.rcMain()", "汇总") : ""}${bs.map((b, i) => tab(!main && i === k, `A.rcBatch(${i})`, b.no || `第 ${i + 1} 批`)).join("")}${o.backs.map((b) =>
    tab(b.no === at, `A.rcBack(${JSON.stringify(b.no)})`, b.no, " ret")).join("")}
    ${at === "" ? tab(true, "", "＋ 冲", " ret") : `${add ? `<button type="button" class="link-btn" onclick="A.rcAddBatch()">＋ 入库</button>` : ""}${back
      ? `<button type="button" class="link-btn danger" onclick="A.rcBack('')">＋ 冲</button>` : ""}`}</div>`;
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

/** 这一行的明细（cols = 表一共几列，明细那一行占满，跟上面的行一样宽）：跟库存页的明细一样（浅底一整行、上面一句合计、下面一张表）：每批 日期（悬停看入库单号）、数量、单价、金额、附加费用（每批各填，点「修正」改）、总金额 */
function rcHistHtml(r, i, cols) {
  const list = r.hist || [], u = r.unit, ed = state.rc.feeEdit;
  const amtOf = (h) => { const p = h.price ?? r.price; return h.qty == null || p == null ? null : amountOf(h.qty, p); };
  const trs = list.map((h) => {
    const price = h.price ?? r.price, amt = amtOf(h);
    const on = ed && ed.key === r.key && ed.k === h.k;
    const fee = on ? `<input class="in num rc-fee-in" id="rc-fee" value="${h.fee.toFixed(2)}" inputmode="decimal" autocomplete="off" aria-label="附加费用"
        onkeydown="if(event.key==='Enter'){event.preventDefault();A.rcFeeSave(${i},${h.k})}">` : money(h.fee);
    const btn = h.back ? "" : on ? `<button type="button" class="act-btn" onmousedown="event.preventDefault()" onclick="A.rcFeeSave(${i},${h.k})">保存</button>`
      : `<button type="button" class="act-btn" onclick="A.rcFeeFix(${i},${h.k})">修改</button>`;
    return `<tr${h.back ? ` class="rc-ret"` : ""}><td title="${h.back ? "冲" : "入库"}单号 ${esc(h.no || "—")}">${esc(h.date || "—")}${h.back ? " 冲" : ""}</td>
      <td class="r">${h.qty == null ? "—" : qtyText(h.qty, u)} ${esc(u || "")}</td><td class="r">${price == null ? "—" : priceText(price)}</td>
      <td class="r">${amt == null ? "—" : money(amt)}</td><td class="r">${fee}</td><td class="r"><b>${amt == null ? "—" : money(amt + h.fee)}</b></td><td class="r">${btn}</td></tr>`;
  }).join("");
  const n = list.filter((h) => !h.back).length, sum = list.filter((h) => !h.off), q = Math.round(sum.reduce((t, h) => t + (h.qty || 0), 0) * 100) / 100, tot = sum.reduce((t, h) => t + (amtOf(h) || 0) + h.fee, 0);
  const body = list.length ? `<table class="tbl stk-sub-tbl c-in"><thead><tr><th>入库日期</th><th class="r">数量</th><th class="r">单价</th>
      <th class="r">金额</th><th class="r">附加费用</th><th class="r">总金额</th><th></th></tr></thead><tbody>${trs}</tbody></table>` : `<div class="stk-none">还没入过库</div>`;
  return `<tr class="stk-detail"><td colspan="${cols}"><div class="stk-detail-in">
    ${list.length ? `<div class="stk-detail-bar"><span class="stk-sum">${n} 次${list.length > n ? ` · 冲 ${list.length - n} 次` : ""} · 入库 <b>${qtyText(q, u)}</b> ${esc(u || "")} · 总金额 <b>${money(tot)}</b></span></div>` : ""}
    ${body}</div></td></tr>`;
}

/** 主单：各批（保存过的）加起来、减掉冲的入库总数、金额，只看不改；改数到 A、B…里改，明细里看每批 */
function rcMainHtml(st) {
  const o = st.order, c = st.contract || {}, bs = o.batches || [];
  const kv = (key, html) => `<div><div class="kv-k">${key}</div><div class="kv-v">${html}</div></div>`;
  const histOpen = (r) => !!(st.hist && st.hist[r.key]);
  const counted = (r) => r.hist.filter((h) => !h.off); // 入库点了「修改」还没再存：冲先不算（列表、台账、库存也一样）
  const tot = (r) => counted(r).reduce((t, h) => t + h.qty, 0);
  const amt = (r) => counted(r).reduce((t, h) => t + amountOf(h.qty, h.price ?? r.price), 0);
  let amount = 0;
  const rows = st.rows.map((r, i) => {
    const q = tot(r), a = amt(r);
    amount += a;
    return `<tr class="rc-first${histOpen(r) ? " rc-open" : ""}"><td><b>${esc(r.name || "（没填名称）")}</b></td><td>${esc(r.color || "—")}</td>
      <td class="rc-art">${esc(r.artNo || "—")}</td><td class="r">${r.ordered === null ? "—" : qtyText(r.ordered, r.unit)}</td>
      <td class="r rc-in"><span class="rc-q">${counted(r).length ? qtyText(Math.round(q * 100) / 100, r.unit) : "—"}</span></td>
      <td class="r">${r.ordered === null ? "—" : qtyText(Math.max(0, Math.round((r.ordered - q) * 100) / 100), r.unit)}</td>
      <td class="nw">${esc(r.unit)}</td><td class="r">${priceText(r.price)}</td><td class="r">${money(Math.round(a * 100) / 100)}</td>
      <td class="nw">${esc(r.factory || "—")}</td><td class="sv-cell">${expandBtnHtml(histOpen(r), `A.rcHist(${i})`, "明细")}</td></tr>
      ${histOpen(r) ? rcHistHtml(r, i, 11) : ""}`;
  }).join("");
  const left = bs.reduce((t, b) => t + b.rows - b.checked, 0);
  const date = bs.filter((b) => b.rows).reduce((d, b) => (b.date > d ? b.date : d), "");
  return `<div class="page-acts"><button type="button" class="btn ghost mini" onclick="A.rcLedger()">${icon("download")}导出采购入库</button></div>
    <div class="st-head"><h2 class="st-title">入库 · ${esc(o.poNo)}</h2><span class="tag ok">已入库</span>
      ${left ? `<span class="tag warn">${left} 行未保存</span>` : ""}${rcBatchesHtml(o, bs, 0, true)}</div>
    <section class="group"><div class="card card-pad"><div class="kv-grid">
      ${kv("最近入库", esc(date || "—"))}${kv("入库单号", esc(bs.filter((b) => b.rows).map((b) => b.no).filter(Boolean).join("、") || "—"))}
      ${kv("合同号", `<button type="button" class="stk-link" onclick="go('po','${o.id}')">${esc(o.poNo)}</button>`)}
      ${kv("业务员", esc(c.salesperson || "—"))}${kv("供应商", esc(o.supplier || "—"))}
      ${kv("采购日期", esc(o.orderDate || "—"))}${kv("交期", esc(o.delivery || "—"))}
    </div></div></section>
    <section class="group"><div class="card"><div class="tbl-wrap"><table class="tbl rc-tbl rc-sum">
        <thead><tr><th>采购品名</th><th>颜色</th><th>货号</th><th class="r">采购数量</th><th class="r">入库总数</th><th class="r">未入库</th><th>单位</th><th class="r">采购单价</th><th class="r">采购金额</th><th>服装工厂</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><td colspan="8" class="stk-total-k">入库金额</td><td class="r"><b>${money(Math.round(amount * 100) / 100)}</b></td><td colspan="2"></td></tr></tfoot>
      </table></div></div></section>`;
}

/* ---------- 冲（质量不行，退回供应商）：算负的入库，库存、应付、成本都减 ---------- */

/** 正在填的「＋ 冲」（st.back = ""）或点开的一张冲（st.back = 号）：入过库的每行一格，存过的只列冲了的行 */
function rcBackForm(st) {
  const no = st.back, b = no && st.order.backs.find((x) => x.no === no);
  const rows = st.rows.map((r) => {
    const h = no ? r.hist.find((x) => x.back && x.no === no) : null, mine = new Map(((h && h.sizes) || []).map(([z, , q]) => [z, q]));
    // 入库数量 = 各批合计 − 别的冲（自己这张加回来），最多冲这么多
    const got = h ? { qty: Math.round((r.got.qty - h.qty) * 100) / 100, sizes: r.got.sizes && r.got.sizes.map(([z, sp, q]) => [z, sp, Math.round((q + (mine.get(z) || 0)) * 100) / 100]) } : r.got;
    return { ...r, got, qty: h ? -h.qty : null, price: h ? h.price : r.price, sizes: got.sizes && got.sizes.map(([z, sp]) => [z, sp, mine.get(z) ?? null]), shown: no ? !!h : got.qty > 0 };
  }).filter((r) => r.shown);
  const c = st.contract || {};
  return { word: "冲", no, date: b ? b.date : todayStr(), rows, saved: !!no, open: st.backRows, save: "A.rcBackSave", unlock: "A.rcBackRow",
    head: { po: st.order.id, poNo: st.order.poNo, salesperson: c.salesperson, supplier: st.order.supplier } };
}
function rcBackHtml(st) {
  const o = st.order, f = rcBackForm(st);
  return `<div class="st-head"><h2 class="st-title">入库 · ${esc(o.poNo)}</h2>${rcBatchesHtml(o, o.batches || [], -1, false)}</div>
    ${slipFormHtml(f)}
    <div class="actionbar"><div class="actionbar-in">${f.saved ? `<button type="button" class="btn danger ghost" onclick="A.rcBackDel()">撤销冲</button>
      ${st.backRows.size ? `<button type="button" class="btn ghost" onclick="A.rcBackSave()">全部保存</button>` : ""}
      <button type="button" class="btn" onclick="A.rcBackExport()">${icon("download")}导出冲单</button>`
    : `<button type="button" class="btn ghost" onclick="A.rcMain()">取消</button><button type="button" class="btn" onclick="A.rcBackSave()">保存</button>`}</div></div>`;
}

function vReceipt() {
  const st = state.rc;
  if (!st || st.id !== route.id || !st.order) return skeletonHtml(5);
  if (st.back !== undefined) return rcBackHtml(st);
  if (st.main) return rcMainHtml(st);
  const o = st.order, c = st.contract || {}, bs = o.batches || [], k = st.batch ?? 0, b = bs[k];
  const got = !!(b && b.rows);
  const kv = (key, html) => `<div><div class="kv-k">${key}</div><div class="kv-v">${html}</div></div>`;
  const isOpen = (r) => !!(st.open[r.key] && (r.ordSizes || r.sizes));
  const histOpen = (r) => !!(st.hist && st.hist[r.key]);
  // 同一种料几个货号：品名、颜色只在第一行写，跨几行（展开着的尺码也算一行）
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
    const base = r.ordered === null ? null : Math.max(0, Math.round((r.ordered - (r.prior ?? 0)) * 100) / 100);
    const sz = r.ordSizes || r.sizes ? expandBtnHtml(isOpen(r), `A.rcOpen(${i})`, "尺码") : "";
    const mat = first ? `<td rowspan="${n}"><b>${esc(r.name || "（没填名称）")}</b>${r.orphan ? `<span class="tag grey">采购合同里已没有</span>` : ""}</td>
      <td rowspan="${n}">${esc(r.color || "—")}</td>` : "";
    return `<tr class="${first ? "rc-first" : ""}${histOpen(r) ? " rc-open" : ""}">${mat}<td class="rc-art">${esc(r.artNo || "—")}</td>
      <td class="r">${r.ordered === null ? "—" : qtyText(r.ordered, r.unit)}</td>
      ${qtyCellHtml(`rc-q-${i}`, r.qty, r.unit, r.checked, base, `${r.artNo || ""} ${r.name} ${r.color} 入库数量`, `A.rcQty(${i},this.value)`)}
      <td class="nw">${esc(r.unit)}</td><td class="r">${priceText(r.price)}</td>
      <td class="r">${r.qty === null ? "—" : money(Math.round(r.qty * (r.price || 0) * 100) / 100)}</td>
      <td><input class="in rc-fac" id="rc-f-${i}" value="${esc(r.factory || "")}" aria-label="${esc(`${r.artNo || ""} 服装工厂`)}" ${dlAttr("factory")} onchange="A.rcFactory(${i},this.value)"></td><td class="sv-cell">${sz}${expandBtnHtml(histOpen(r), `A.rcHist(${i})`, "明细")}${saveBtnHtml(r.checked, `A.rcSaveRow(${i})`, `A.rcFix(${i})`)}</td></tr>
      ${isOpen(r) ? `<tr class="x-row"><td colspan="8">${rcSizesHtml(r, i, k)}</td></tr>` : ""}
      ${histOpen(r) ? rcHistHtml(r, i, 10) : ""}`;
  }).join("");
  const left = st.rows.filter((r) => !r.checked).length;
  return `<div class="st-head"><h2 class="st-title">入库 · ${esc(o.poNo)}</h2>
      ${got ? `<span class="tag ok">已入库</span>` : `<span class="tag grey">未入库</span>`}${left ? `<span class="tag warn">${left} 行未保存</span>` : ""}${rcBatchesHtml(o, bs, k, false)}</div>
    <section class="group"><div class="card card-pad"><div class="kv-grid">
      <div><div class="kv-k">入库日期</div><input class="in rc-date" type="date" max="${todayStr()}" value="${esc((b && b.date) || "")}" aria-label="入库日期" ${dateAttr("A.rcDate(this.value)")}></div>
      ${kv("入库单号", esc((b && b.no) || "—"))}
      ${kv("合同号", `<button type="button" class="stk-link" onclick="go('po','${o.id}')">${esc(o.poNo)}</button>`)}
      ${kv("业务员", esc(c.salesperson || "—"))}${kv("供应商", esc(o.supplier || "—"))}
      ${kv("采购日期", esc(o.orderDate || "—"))}${kv("交期", esc(o.delivery || "—"))}
    </div></div></section>
    <section class="group"><div class="card"><div class="tbl-wrap"><table class="tbl rc-tbl">
        <thead><tr><th>采购品名</th><th>颜色</th><th>货号</th><th class="r">采购数量</th><th class="r">本次入库数量</th><th>单位</th><th class="r">采购单价</th><th class="r">采购金额</th><th>服装工厂</th><th></th></tr></thead>
        <tbody>${rows || `<tr><td colspan="10">${emptyHtml("这张采购合同还没有物料", "cart")}</td></tr>`}</tbody>
        <tfoot><tr><td colspan="7" class="stk-total-k">入库金额</td><td class="r"><b>${money(st.amount)}</b></td><td colspan="2"></td></tr></tfoot>
      </table></div></div></section>
    <div class="actionbar"><div class="actionbar-in">
      ${b && k === bs.length - 1 && (got || k) ? `<button type="button" class="btn danger ghost" onclick="A.rcClear()">撤销入库</button>` : ""}
      ${left ? `<button type="button" class="btn ghost" onclick="A.rcSaveAll()">全部保存</button>` : ""}
      <button type="button" class="btn" onclick="A.rcExport()">${icon("download")}导出入库单</button>
    </div></div>`;
}

/** 存一次（存到正在看的这批）：body 是 { date } / { rows } / { clear }；存完照服务器的结果重画，光标留在原来那格。返回存成功没有 */
/** 一次只发一个保存，按点的先后排队：后点的不会被先点的（晚回来的）结果盖掉 */
let rcQueue = Promise.resolve();
const rcRun = (fn) => { const p = rcQueue.then(fn); rcQueue = p.catch(() => {}); return p; };
function rcSave(body) {
  const st = state.rc, q = { ...rcBatchQ(st), ...body }; // 存到打字时看着的那一批：轮到它的时候可能已经换了一批、换了一张合同
  return rcRun(() => rcSaveNow(st, q));
}
async function rcSaveNow(st, body) {
  const url = `/purchase-orders/${st.id}/receipt`;
  let ok = false;
  st.saving = true;
  try {
    let r = await api("PUT", url, body);
    ok = true;
    const now = state.rc;
    if (now !== st && now.id === st.id) r = await api("GET", `${url}?batch=${now.batch ?? 0}`); // 已经换了一批看：各批合计、前几批的数照新的
    if (state.rc === now && now.id === st.id) Object.assign(now, r);
  } catch (e) {
    toast((e && e.error) || "保存失败");
  } finally {
    st.saving = false;
    if (state.rc.id === st.id && route.v === "receipt") {
      // 存的时候可能已经在下一格打字了，也可能已经在填冲了：重画后光标、打了一半的数都照旧
      const a = document.activeElement;
      const keep = a && /^rc-[qsf]-/.test(a.id) ? { id: a.id, value: a.value, sel: selOf(a) } : null;
      slipFormRender();
      const el = keep && $(keep.id);
      if (el) { el.value = keep.value; focusAt(el, keep.sel); }
    }
  }
  return ok;
}

/** 展开着的每码输入框：只返回跟现在的数不一样的 {码: 数}（别的码可能还在存，框里是旧数，不能一起传）；没展开、没改 null，不是数字 undefined */
function rcSizesIn(i) {
  const r = state.rc.rows[i], tpl = r.ordSizes || r.sizes;
  if (!tpl || !$(`rc-s-${i}-0`)) return null;
  const cur = new Map((r.sizes || r.ordSizes).map(([s, , q]) => [s, q]));
  const sizes = {};
  for (const [j, [s]] of tpl.entries()) {
    const q = readQty(val(`rc-s-${i}-${j}`), s);
    if (q === undefined) return undefined;
    if ((q ?? 0) !== cur.get(s)) sizes[s] = q ?? 0;
  }
  return Object.keys(sizes).length ? sizes : null;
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
  const st = state.rc, sw = st.sw = {};
  return guard("rc-batch", async () => {
    try {
      const r = await rcRun(() => api(method, `/purchase-orders/${st.id}/receipt${path}`, body)); // 前面的存完再换
      if (state.rc !== st) return;
      if (st.sw !== sw) { st.order = r.order; return slipFormRender(); } // 等的时候点了「＋ 冲」：留在那张，批次照新的
      A.rcLeave(); // 等的时候又打了数：算在原来那批
      state.rc = { id: st.id, ...r, back: undefined, backRows: new Set(), saving: false, open: st.open };
      if (route.v === "receipt") render();
    } catch (e) { toast((e && e.error) || "操作失败"); }
  });
}

Object.assign(A, {
  /** 采购入库台账：这个季节的，带上页面上的筛选；汇总页给 q = 只要这张合同的 */
  inExport(q) {
    const p = q ? null : state.fb.inbound; // 直接打开汇总页时还没有筛选；页面上的 factory 筛的是供应商
    const f = q || { contractId: state.inbound.cid, sp: p.sp, supplier: p.factory, status: p.status, kw: p.kw };
    const qs = Object.fromEntries(Object.entries(f).filter(([, v]) => v));
    previewExport("采购入库", "receiptLedger", qs, `/receipts/export?${new URLSearchParams(qs)}`);
  },
  /** 汇总页：这张合同的采购入库 */
  rcLedger() { const o = state.rc.order; A.inExport({ contractId: o.contractId, po: o.id }); },

  rcBatch(k) { A.rcLeave(); return rcSwitch("GET", `?batch=${k}`); },
  /** 看主单：输入框里打了一半的先存上 */
  rcMain() {
    A.rcLeave();
    Object.assign(state.rc, { main: true, back: undefined, sw: null });
    render();
  },
  /** 按码填的：合计跟着各码变 */
  slipFormTot(j) {
    const t = $(`of-t-${j}`);
    if (!t) return;
    let sum = 0;
    for (let k = 0, el; (el = $(`of-s-${j}-${k}`)); k++) sum += Number(el.value) || 0;
    t.textContent = qtyText(Math.round(sum * 100) / 100, "");
  },
  /** 看一张冲；"" = 填一张新的 */
  rcBack(no) {
    A.rcLeave();
    Object.assign(state.rc, { main: false, back: no, backRows: new Set(), sw: null });
    render();
  },
  rcBackRow(j) { state.rc.backRows.add(j); slipFormRender(); },
  /** 存填的冲（几行一张单一个号）；存完看那张 */
  rcBackSave() {
    const st = state.rc, f = rcBackForm(st), items = slipFormItems(f.rows, "冲", (x) => ({ key: x.key }));
    if (!items) return;
    const body = { items, date: val("of-d"), ...(f.no ? { no: f.no } : {}) }, open = new Set(st.backRows);
    const run = async () => {
      try {
        const { back, ...r } = await rcRun(() => api(f.no ? "PUT" : "POST", `/purchase-orders/${st.id}/receipt/backs`, body));
        toast(f.no ? "已保存" : "已冲");
        if (state.rc !== st) { // 等的时候去看别的批了：只换上面的批次，不拉回来
          const now = state.rc;
          if (now.id !== st.id) return;
          const fresh = await rcRun(() => api("GET", `/purchase-orders/${st.id}/receipt?batch=${now.batch ?? 0}`)); // 各批合计、前几批的数照新的
          if (state.rc !== now) return;
          Object.assign(now, fresh);
        } else {
          Object.assign(st, r);
          if (st.back === f.no) Object.assign(st, { back, backRows: new Set([...st.backRows].filter((j) => !open.has(j))) }); // 等的时候新点开的行还开着
        }
        if (route.v !== "receipt") return;
        A.rcLeave();
        slipFormRender();
      } catch (e) { toast((e && e.error) || "保存失败"); }
    };
    return f.no ? run() : guard("rc-back", run); // 改存过的：前一次还没回来也排着队存，不丢
  },
  /** 撤销正在看的这张冲（整张删，库存、应付、成本都回来） */
  rcBackDel() {
    const st = state.rc;
    modal({
      title: `撤销冲 ${st.back}？`, danger: true, okText: "撤销冲",
      onOk: async () => {
        Object.assign(st, await api("DELETE", `/purchase-orders/${st.id}/receipt/backs`, { no: st.back }), { main: true, back: undefined });
        render();
        toast("已撤销冲");
      },
    });
  },
  rcBackExport() {
    const { id, back } = state.rc;
    previewExport(`冲单 ${back}`, "receipt", { id, back }, `/purchase-orders/${id}/receipt/export?${new URLSearchParams({ back })}`);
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
  /** 改这一行的服装工厂：只存在这张入库上（货号以后再改不跟着变；空着 = 照货号），出库默认跟它 */
  rcFactory(i, v) { return guard("rc-save", () => rcSave({ rows: [{ key: state.rc.rows[i].key, factory: v.trim() }] })); },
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
      previewExport(`入库单 ${(b && b.no) || st.order.poNo}`, "receipt", { id: st.id, ...q }, `/purchase-orders/${st.id}/receipt/export?${new URLSearchParams(q)}`);
    });
  },
  /** 离开入库页：输入框还没失焦的那格先存上 */
  rcLeave() {
    const el = document.activeElement;
    if (el && /^rc-[qs]-/.test(el.id)) el.blur();
  },
});
