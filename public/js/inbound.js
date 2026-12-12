"use strict";
// 采购入库（侧边栏每个季节下面，只管这个季节）：这季的采购订单，每张一次入库，入库单号 = 季节 + 合同号字头 + 流水（第一次入库时排）；
// 「导出采购入库」是这季的采购入库台账（照参考表）。
// 一张单的入库：照采购订单带入，同一种料按货号分行（入库单上写货号）。每行默认是输入框 +「保存」，保存了只读 +「修正」，修正又能改。
// 改了数就存下（算入库了，没填日期记今天），还是「未保存」；出库照入库按货号带到各货号。

LOADERS.inbound = async () => {
  const r = await api("GET", `/receipts?contractId=${encodeURIComponent(route.id)}`);
  state.inbound = { cid: route.id, orders: r.orders };
};

/** 入库情况：已入库（日期）、几行没保存；没入库 */
function inboundStatusHtml(rc) {
  if (!rc) return `<span class="tag grey">未入库</span>`;
  const left = rc.rows - rc.checked;
  return `<span class="tag ok">已入库 ${esc(rc.receivedOn.slice(5))}</span>${left ? `<span class="tag warn ck-tag">${left} 行未保存</span>` : ""}`;
}

function vInbound() {
  const st = state.inbound;
  if (!st || st.cid !== route.id) return skeletonHtml(5);
  const rows = st.orders.map((o) => `<tr class="tap-row" onclick="go('receipt','${o.id}')">
      <td><b>${esc(o.poNo)}</b>${o.baseId ? `<span class="tag grey">追加</span>` : ""}</td><td>${o.receipt ? esc(o.receipt.no || "—") : "—"}</td>
      <td>${esc(o.supplier || "—")}</td><td>${esc(o.orderDate || "—")}</td><td class="r">${money(o.orderAmount)}</td>
      <td>${inboundStatusHtml(o.receipt)}</td><td class="r">${o.receipt ? money(o.receipt.amount) : "—"}</td><td class="chev-cell">›</td></tr>`).join("");
  return `<div class="page-acts"><button type="button" class="btn ghost mini" onclick="A.inExport()">${icon("download")}导出采购入库</button></div>
    <div class="card">${rows ? `<div class="tbl-wrap"><table class="tbl in-tbl">
      <thead><tr><th>合同号</th><th>入库单号</th><th>采购工厂</th><th>采购日期</th><th class="r">采购金额</th><th>入库</th><th class="r">入库金额</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>` : emptyHtml("这个季节还没有采购合同", "inbound")}</div>`;
}

/* ---------- 一张采购订单的入库 ---------- */

LOADERS.receipt = async () => {
  const r = await api("GET", `/purchase-orders/${route.id}/receipt`);
  state.rc = { id: route.id, ...r, saving: false };
};

/** 差多少：入库（出库）− 带入的（没差不显示） */
function diffHtml(qty, base, unit) {
  if (qty === null || qty === undefined || base === null || base === undefined) return "";
  const d = Math.round((qty - base) * 100) / 100;
  if (!d) return "";
  return `<span class="diff ${d > 0 ? "up" : "down"}" title="带入的是 ${esc(qtyText(base, unit))}">${d > 0 ? "+" : "−"}${qtyText(Math.abs(d), unit)}</span>`;
}
/** 保存 / 修正：没保存的是输入框 +「保存」，保存了只读 +「修正」 */
const saveBtnHtml = (saved, onSave, onFix) => (saved
  ? `<button type="button" class="sv-btn fix" onclick="${onFix}">修正</button>`
  : `<button type="button" class="sv-btn" onclick="${onSave}">保存</button>`);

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

function vReceipt() {
  const st = state.rc;
  if (!st || st.id !== route.id || !st.order) return skeletonHtml(5);
  const o = st.order, c = st.contract || {};
  const kv = (k, html) => `<div><div class="kv-k">${k}</div><div class="kv-v">${html}</div></div>`;
  // 同一种料几个货号：品名、颜色、克重只在第一行写，跨几行
  const span = new Map();
  for (const r of st.rows) span.set(r.group, (span.get(r.group) || 0) + 1);
  const seen = new Set();
  const rows = st.rows.map((r, i) => {
    const first = !seen.has(r.group);
    seen.add(r.group);
    const n = span.get(r.group);
    const mat = first ? `<td rowspan="${n}"><b>${esc(r.name || "（没填名称）")}</b>${r.orphan ? `<span class="tag grey">采购合同里已没有</span>` : ""}</td>
      <td rowspan="${n}">${esc(r.color || "—")}</td><td rowspan="${n}" class="nw">${esc(r.gsm || "—")}</td>` : "";
    return `<tr class="${first ? "rc-first" : ""}">${mat}<td class="nw">${esc(r.artNo || "—")}</td>
      <td class="r">${r.ordered === null ? "—" : qtyText(r.ordered, r.unit)}</td>
      ${qtyCellHtml(`rc-q-${i}`, r.qty, r.unit, r.checked, r.ordered, `${r.artNo || ""} ${r.name} ${r.color} 入库数量`, `A.rcQty(${i},this.value)`)}
      <td class="nw">${esc(r.unit)}</td><td class="r">${priceText(r.price)}</td>
      <td class="r">${r.qty === null ? "—" : money(Math.round(r.qty * (r.price || 0) * 100) / 100)}</td>
      <td class="nw">${esc(r.factory || "—")}</td><td class="sv-cell">${saveBtnHtml(r.checked, `A.rcSaveRow(${i})`, `A.rcFix(${i})`)}</td></tr>`;
  }).join("");
  const left = st.rows.filter((r) => !r.checked).length;
  return `<div class="st-head"><h2 class="st-title">入库 · ${esc(o.poNo)}</h2>
      ${o.received ? `<span class="tag ok">已入库</span>` : `<span class="tag grey">未入库</span>`}${left ? `<span class="tag warn">${left} 行未保存</span>` : ""}</div>
    <section class="group"><div class="card card-pad"><div class="kv-grid">
      <div><div class="kv-k">入库日期</div><input class="in rc-date" type="date" max="${todayStr()}" value="${esc(o.receivedOn || "")}" aria-label="入库日期" onchange="A.rcDate(this.value)"></div>
      ${kv("入库单号", esc(o.received && o.receiptNo ? o.receiptNo : "—"))}
      ${kv("合同号", `<button type="button" class="stk-link" onclick="go('po','${o.id}')">${esc(o.poNo)}</button>`)}
      ${kv("业务员", esc(c.salesperson || "—"))}${kv("采购工厂", esc(o.supplier || "—"))}
      ${kv("采购日期", esc(o.orderDate || "—"))}${kv("交期", esc(o.delivery || "—"))}
    </div></div></section>
    <section class="group"><div class="card"><div class="tbl-wrap"><table class="tbl rc-tbl">
        <thead><tr><th>采购品名</th><th>颜色</th><th>克重</th><th>货号</th><th class="r">采购数量</th><th class="r">入库数量</th><th>单位</th><th class="r">采购单价</th><th class="r">采购金额</th><th>待发工厂</th><th></th></tr></thead>
        <tbody>${rows || `<tr><td colspan="11">${emptyHtml("这张采购合同还没有物料", "cart")}</td></tr>`}</tbody>
        <tfoot><tr><td colspan="8" class="stk-total-k">入库金额</td><td class="r"><b>${money(st.amount)}</b></td><td colspan="2"></td></tr></tfoot>
      </table></div></div></section>
    <div class="actionbar"><div class="actionbar-in">
      ${o.received ? `<button type="button" class="btn danger ghost" onclick="A.rcClear()">撤销入库</button>` : ""}
      ${left ? `<button type="button" class="btn ghost" onclick="A.rcSaveAll()">全部保存</button>` : ""}
      <button type="button" class="btn" onclick="A.rcExport()">${icon("download")}导出入库单</button>
    </div></div>`;
}

/** 存一次：body 是 { receivedOn } / { rows } / { clear }；存完照服务器的结果重画，光标留在原来那格 */
async function rcSave(body) {
  const st = state.rc;
  st.saving = true;
  try {
    const r = await api("PUT", `/purchase-orders/${st.id}/receipt`, body);
    if (state.rc === st) Object.assign(st, r);
  } catch (e) {
    toast((e && e.error) || "保存失败");
  } finally {
    st.saving = false;
    if (state.rc === st && route.v === "receipt") {
      // 存的时候可能已经在下一格打字了：重画后光标、打了一半的数都照旧
      const a = document.activeElement;
      const keep = a && /^rc-q-\d+$/.test(a.id) ? { id: a.id, value: a.value, pos: a.selectionStart } : null;
      render();
      const el = keep && $(keep.id);
      if (el) {
        el.value = keep.value;
        el.focus();
        try { el.setSelectionRange(keep.pos, keep.pos); } catch (e) { /* 有的输入框不支持 */ }
      }
    }
  }
}

/** 一行要存的：输入框里的数和原来不一样才带上 qty；不是数字返回 null */
function rcRowBody(i, checked) {
  const r = state.rc.rows[i];
  const el = $(`rc-q-${i}`);
  const out = { key: r.key, checked };
  if (el) {
    const qty = readQty(el.value, "入库数量");
    if (qty === undefined) return null;
    if (qty !== r.qty) out.qty = qty;
  }
  return out;
}

Object.assign(A, {
  /** 采购入库台账：这个季节的 */
  inExport() {
    const contractId = state.inbound.cid;
    previewExport("采购入库", "receiptLedger", { contractId }, `/receipts/export?${new URLSearchParams({ contractId })}`);
  },

  /** 改入库数量：存下，还是未保存（空着 = 没收到） */
  rcQty(i, v) {
    const qty = readQty(v, "入库数量");
    if (qty === undefined) return render();
    rcSave({ rows: [{ key: state.rc.rows[i].key, qty }] });
  },
  rcSaveRow(i) {
    const row = rcRowBody(i, true);
    if (row) return guard("rc-save", () => rcSave({ rows: [row] }));
  },
  rcFix(i) {
    return guard("rc-save", () => rcSave({ rows: [{ key: state.rc.rows[i].key, checked: false }] }));
  },
  /** 没保存的全保存（输入框里的数一起存上）；还没入库的就是照采购数量入库 */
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
  rcDate(v) { return guard("rc-save", () => rcSave({ receivedOn: v })); },
  rcClear() {
    const o = state.rc.order;
    modal({
      title: `撤销 ${o.poNo} 的入库？`, body: "入库数清掉，照入库带到各货号的出库（没保存过的）一起删掉。", danger: true, okText: "撤销入库",
      onOk: () => rcSave({ clear: true }),
    });
  },
  rcExport() {
    return guard("rc-export", async () => {
      for (let i = 0; i < 50 && state.rc.saving; i++) await new Promise((r) => setTimeout(r, 100));
      const id = state.rc.id;
      previewExport(`入库单 ${state.rc.order.receiptNo || state.rc.order.poNo}`, "receipt", { id }, `/purchase-orders/${id}/receipt/export`);
    });
  },
  /** 离开入库页：输入框还没失焦的那格先存上 */
  rcLeave() {
    const el = document.activeElement;
    if (el && /^rc-q-\d+$/.test(el.id)) el.blur();
  },
});
