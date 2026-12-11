"use strict";
// 采购出库（侧边栏每个季节下面，只管这个季节）：一张入库单发到一个工厂是一张出库单（出库单号 = 季节 + 合同号字头 + 流水，写上来自哪张入库单）。
// 字段照参考表：出库日期、合同号、业务员、采购工厂、采购品名、颜色、克重、出库数量、单位、采购单价、采购金额、出库工厂；不分货号，
// 同一种料几个货号的合一行，改数按各货号现在的数分回去。每行默认输入框 +「保存」，保存了只读 +「修正」；出库日期整张单一起改。

LOADERS.outbound = async () => {
  const r = await api("GET", `/stock/outbound?contractId=${encodeURIComponent(route.id)}`);
  state.out = { cid: route.id, slips: r.slips };
};

function outSlipHtml(s, n) {
  const left = s.rows.filter((x) => !x.checked).length;
  const amount = s.rows.reduce((t, x) => t + (x.amount || 0), 0);
  const kv = (k, v) => `<div><div class="kv-k">${k}</div><div class="kv-v">${v}</div></div>`;
  const body = s.rows.map((x, j) => `<tr>
      <td><b>${esc(x.name || "（没填名称）")}</b></td><td>${esc(x.color || "—")}</td><td>${esc(x.gsm || "—")}</td>
      ${qtyCellHtml(`out-q-${n}-${j}`, x.qty, x.unit, x.checked, x.ref, `${x.name} ${x.color} 出库数量`, `A.outQty(${n},${j},this.value)`)}
      <td class="nw">${esc(x.unit)}</td><td class="r">${priceText(x.price)}</td><td class="r">${x.amount === null ? "—" : money(x.amount)}</td>
      <td class="sv-cell">${saveBtnHtml(x.checked, `A.outSaveRow(${n},${j})`, `A.outFix(${n},${j})`)}</td></tr>`).join("");
  return `<section class="group"><div class="card">
    <div class="out-head">
      <div class="out-no"><span class="kv-k">出库单号</span><b>${esc(s.no || "—")}</b>${left ? `<span class="tag warn">${left} 行未保存</span>` : ""}</div>
      <div class="out-acts">${left ? `<button type="button" class="link-btn" onclick="A.outSaveAll(${n})">全部保存</button>` : ""}
        <button type="button" class="act-btn" onclick="A.outExport(${n})">${icon("download")}导出出库单</button></div>
    </div>
    <div class="kv-grid out-kv">
      <div><div class="kv-k">出库日期</div><input class="in rc-date" type="date" max="${todayStr()}" value="${esc(s.date)}" aria-label="出库日期" onchange="A.outDate(${n},this.value)"></div>
      ${kv("出库工厂", esc(s.factory || "（货号没填工厂）"))}${kv("入库单号", esc(s.inNo || "—"))}
      ${kv("合同号", esc(s.poNo || "—"))}${kv("业务员", esc(s.salesperson || "—"))}${kv("采购工厂", esc(s.supplier || "—"))}
    </div>
    <div class="tbl-wrap"><table class="tbl out-tbl">
      <thead><tr><th>采购品名</th><th>颜色</th><th>克重</th><th class="r">出库数量</th><th>单位</th><th class="r">采购单价</th><th class="r">采购金额</th><th></th></tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr><td colspan="6" class="stk-total-k">出库金额</td><td class="r"><b>${money(amount)}</b></td><td></td></tr></tfoot></table></div></div></section>`;
}

function vOutbound() {
  const st = state.out;
  if (!st || st.cid !== route.id) return skeletonHtml(5);
  return `<div class="page-acts"><button type="button" class="btn ghost mini" onclick="A.outLedger()">${icon("download")}导出采购出库</button></div>
    ${st.slips.length ? st.slips.map(outSlipHtml).join("") : `<div class="card">${emptyHtml("这个季节还没有出库", "outbound")}</div>`}`;
}

/** 存完照服务器的结果重画；光标、打了一半的数照旧 */
async function outSave(path, body) {
  const st = state.out;
  try {
    const r = await api("PUT", path, { ...body, contractId: st.cid });
    if (state.out === st) st.slips = r.slips;
  } catch (e) {
    toast((e && e.error) || "保存失败");
  }
  if (state.out !== st || route.v !== "outbound") return;
  const a = document.activeElement;
  const keep = a && /^out-q-\d+-\d+$/.test(a.id) ? { id: a.id, value: a.value } : null;
  render();
  const el = keep && $(keep.id);
  if (el) { el.value = keep.value; el.focus(); }
}

const outRow = (n, j) => state.out.slips[n].rows[j];
/** 出库数：空着、不是数字都不行 */
function readOutQty(v) {
  const qty = readQty(v, "出库数量");
  if (qty === null) toast("出库数量要填数字");
  return qty === null ? undefined : qty;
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
    if (el) {
      const qty = readOutQty(el.value);
      if (qty === undefined) return;
      if (qty !== x.qty) body.qty = qty;
    }
    return guard("out-save", () => outSave("/stock/outbound", body));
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
  outExport(n) {
    const s = state.out.slips[n];
    const q = { po: s.po, factory: s.factory };
    previewExport(`出库单 ${s.no || s.factory}`, "outbound", q, `/stock/outbound/export?${new URLSearchParams(q)}`);
  },
});
