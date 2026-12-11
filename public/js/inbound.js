"use strict";
// 采购入库：全部采购订单（按季节看或全部），每张一次入库；「导出」是采购入库台账（照用户给的参考表，一条一行）。
// 入库页的字段照参考表：入库日期、合同号、业务员、采购工厂、采购品名、颜色、克重、入库数量、单位、采购单价、采购金额、待发工厂。
// 先照采购订单一模一样带入（入库数量 = 采购数量，标「未校正」），真到货了改入库数量（改过的标「已校正」，旁边显示比采购多 / 少多少），
// 数量对的点「未校正」确认；一改就算入库了（没填日期记今天），所有行存下、出库照入库带到各货号。

LOADERS.inbound = async () => {
  const r = await api("GET", "/receipts");
  state.inbound = { season: "", kw: "", ...(state.inbound || {}), orders: r.orders };
};

function inboundStatusHtml(rc) {
  if (!rc) return `<span class="tag grey">未入库</span>`;
  return `<span class="tag ok">已入库 ${esc(rc.receivedOn.slice(5))}</span>${rc.checked < rc.rows ? `<span class="tag warn ck-tag">校正 ${rc.checked}/${rc.rows}</span>` : ""}`;
}

function inboundListHtml() {
  const st = state.inbound;
  const kw = st.kw.trim().toLowerCase();
  const list = st.orders.filter((o) => (!st.season || o.contractId === st.season)
    && (!kw || [o.poNo, o.supplier, o.salesperson, o.contractNo].some((v) => String(v || "").toLowerCase().includes(kw))));
  if (!list.length) return `<div class="card">${emptyHtml(kw ? "没找到" : "还没有采购订单", "inbound")}</div>`;
  const rows = list.map((o) => `<tr class="tap-row" onclick="go('receipt','${o.id}')">
      <td>${esc(o.contractNo)}</td><td><b>${esc(o.poNo)}</b>${o.baseId ? `<span class="tag grey">追加</span>` : ""}</td>
      <td>${esc(o.salesperson || "—")}</td><td>${esc(o.supplier || "—")}</td><td>${esc(o.orderDate || "—")}</td>
      <td class="r">${money(o.orderAmount)}</td><td>${inboundStatusHtml(o.receipt)}</td>
      <td class="r">${o.receipt ? money(o.receipt.amount) : "—"}</td><td class="chev-cell">›</td></tr>`).join("");
  return `<div class="card"><div class="tbl-wrap"><table class="tbl in-tbl">
    <thead><tr><th>季节</th><th>合同号</th><th>业务员</th><th>采购工厂</th><th>采购日期</th><th class="r">采购金额</th><th>入库</th><th class="r">入库金额</th><th></th></tr></thead>
    <tbody>${rows}</tbody></table></div></div>`;
}

function vInbound() {
  const st = state.inbound;
  if (!st) return skeletonHtml(5);
  return `<div class="stk-bar">${seasonSegHtml(seasonsOf(st.orders), st.season, "A.inSeason")}
      ${searchbarHtml("in-q", st.kw, "搜合同号、采购工厂、业务员", "A.inSearch")}
      <button type="button" class="btn ghost mini" onclick="A.inExport()">${icon("download")}导出</button></div>
    <div id="in-list">${inboundListHtml()}</div>`;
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
/** 未校正 / 已校正：点一下切换（不改数） */
const checkBtnHtml = (checked, onclick) => `<button type="button" class="ck-btn ${checked ? "on" : ""}" aria-pressed="${checked}" onclick="${onclick}">
  ${checked ? `${icon("check")}已校正` : "未校正"}</button>`;

function vReceipt() {
  const st = state.rc;
  if (!st || st.id !== route.id || !st.order) return skeletonHtml(5);
  const o = st.order, c = st.contract || {};
  const kv = (k, v, html) => `<div><div class="kv-k">${k}</div><div class="kv-v">${html || esc(v || "—")}</div></div>`;
  const rows = st.rows.map((r, i) => `<tr class="${r.checked ? "" : "ck-no"}">
      <td><b>${esc(r.name || "（没填名称）")}</b>${r.orphan ? `<span class="tag grey">采购订单里已没有</span>` : ""}</td>
      <td>${esc(r.color || "—")}</td><td>${esc(r.gsm || "—")}</td>
      <td class="r">${r.ordered === null ? "—" : qtyText(r.ordered, r.unit)}</td>
      <td class="r rc-in"><input class="in num" id="rc-q-${i}" value="${qtyVal(r.qty, r.unit)}" inputmode="decimal" autocomplete="off"
        aria-label="${esc(`${r.name} ${r.color} 入库数量`)}" onchange="A.rcQty(${i},this.value)">${diffHtml(r.qty, r.ordered, r.unit)}</td>
      <td>${esc(r.unit)}</td><td class="r">${priceText(r.price)}</td>
      <td class="r">${r.qty === null ? "—" : money(Math.round(r.qty * (r.price || 0) * 100) / 100)}</td>
      <td>${esc(r.factory || "—")}</td><td>${checkBtnHtml(r.checked, `A.rcCheck(${i})`)}</td></tr>`).join("");
  const unchecked = st.rows.filter((r) => !r.checked).length;
  return `<div class="st-head"><h2 class="st-title">入库 · ${esc(o.poNo)}</h2>
      ${o.received ? `<span class="tag ok">已入库</span>` : `<span class="tag grey">未入库</span>`}</div>
    <section class="group"><div class="card card-pad"><div class="kv-grid">
      <div><div class="kv-k">入库日期</div><input class="in rc-date" type="date" max="${todayStr()}" value="${esc(o.receivedOn || "")}" aria-label="入库日期" onchange="A.rcDate(this.value)"></div>
      ${kv("合同号", "", `<button type="button" class="stk-link" onclick="go('po','${o.id}')">${esc(o.poNo)}</button>`)}
      ${kv("业务员", c.salesperson)}${kv("采购工厂", o.supplier)}
      ${kv("季节", "", c.id ? `<button type="button" class="stk-link" onclick="go('contract','${c.id}')">${esc(c.contractNo)}</button>` : "—")}
      ${kv("客户", c.customer)}${kv("采购日期", o.orderDate)}${kv("交期", o.delivery)}
    </div></div></section>
    <section class="group"><div class="group-title">明细 · ${st.rows.length}<span class="right">
      ${unchecked ? `<button type="button" class="link-btn" onclick="A.rcCheckAll()">全部校正</button>` : ""}</span></div>
      <div class="card"><div class="tbl-wrap"><table class="tbl rc-tbl">
        <thead><tr><th>采购品名</th><th>颜色</th><th>克重</th><th class="r">采购数量</th><th class="r">入库数量</th><th>单位</th><th class="r">采购单价</th><th class="r">采购金额</th><th>待发工厂</th><th>校正</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="10">${emptyHtml("这张采购订单还没有物料", "cart")}</td></tr>`}</tbody>
        <tfoot><tr><td colspan="7" class="stk-total-k">入库金额</td><td class="r"><b>${money(st.amount)}</b></td><td colspan="2"></td></tr></tfoot>
      </table></div></div></section>
    <div class="actionbar"><div class="actionbar-in">
      ${o.received ? `<button type="button" class="btn danger ghost" onclick="A.rcClear()">撤销入库</button>`
    : `<button type="button" class="btn ghost" onclick="A.rcConfirm()">照采购数量入库</button>`}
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

Object.assign(A, {
  inSeason(id) { state.inbound.season = id; render(); },
  inSearch(v) {
    if (A._ime) return;
    state.inbound.kw = v;
    const box = $("in-list");
    if (box) box.innerHTML = inboundListHtml();
  },

  /** 采购入库台账：现在看的季节（没选就全部） */
  inExport() {
    const q = new URLSearchParams({ contractId: state.inbound.season || "" });
    return guard("in-export", () => exportFile(`/receipts/export?${q}`));
  },

  /** 改入库数量：这行就是已校正（空着 = 没收到） */
  rcQty(i, v) {
    const r = state.rc.rows[i];
    const s = String(v).trim();
    const qty = s === "" ? null : Number(s);
    if (s !== "" && !(qty >= 0)) { toast("入库数量要填数字"); return render(); }
    rcSave({ rows: [{ key: r.key, qty, checked: true }] });
  },
  rcCheck(i) {
    const r = state.rc.rows[i];
    return guard("rc-save", () => rcSave({ rows: [{ key: r.key, checked: !r.checked }] }));
  },
  rcCheckAll() {
    return guard("rc-save", () => rcSave({ rows: state.rc.rows.map((r) => ({ key: r.key, checked: true })) }));
  },
  rcDate(v) { return guard("rc-save", () => rcSave({ receivedOn: v })); },
  /** 数量都对：照订料数存下（还是未校正，以后可以再改） */
  rcConfirm() { return guard("rc-save", () => rcSave({})); },
  rcClear() {
    const o = state.rc.order;
    modal({
      title: `撤销 ${o.poNo} 的入库？`, body: "实收数清掉，照入库带到各货号的出库（没改过的）一起删掉。", danger: true, okText: "撤销入库",
      onOk: () => rcSave({ clear: true }),
    });
  },
  rcExport() {
    return guard("rc-export", async () => {
      for (let i = 0; i < 50 && state.rc.saving; i++) await new Promise((r) => setTimeout(r, 100));
      return exportFile(`/purchase-orders/${state.rc.id}/receipt/export`);
    });
  },
  /** 离开入库页：输入框还没失焦的那格先存上 */
  rcLeave() {
    const el = document.activeElement;
    if (el && /^rc-q-\d+$/.test(el.id)) el.blur();
  },
});
