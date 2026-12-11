"use strict";
// 采购出库：各货号「出库与成本」里的出库批次，同一天发到同一个工厂的合成一张出库单（按季节看或全部）。
// 字段照用户给的参考表：出库日期、合同号（来源采购订单）、业务员、采购工厂、采购品名、颜色、克重、出库数量、单位、采购单价、采购金额、出库工厂，
// 另外带上季节、货号。出库照入库带入（标「未校正」，按各货号订料数分的），真发多少改出库数量（改过的标「已校正」，旁边显示比带入的多 / 少多少）；
// 出库日期整张单一起改；每张导出出库单（单位 = 出库工厂）；「导出」是采购出库台账（一条一行）。

LOADERS.outbound = async () => {
  const r = await api("GET", "/stock/outbound");
  state.out = { season: "", kw: "", ...(state.out || {}), rows: r.rows };
};

/** 这个季节的，按 出库日期 + 工厂 合成出库单，日子近的在前（没填日期的在最后）；搜到一行就整张单列出来 */
function outSlips() {
  const st = state.out;
  const kw = st.kw.trim().toLowerCase();
  const slips = new Map();
  st.rows.forEach((x, i) => {
    if (st.season && x.contractId !== st.season) return;
    const key = JSON.stringify([x.date, x.factory]);
    if (!slips.has(key)) slips.set(key, { key, date: x.date, factory: x.factory, idx: [] });
    slips.get(key).idx.push(i);
  });
  const hit = (s) => !kw || s.idx.some((i) => {
    const x = st.rows[i];
    return [x.factory, x.artNo, x.contractNo, x.salesperson, x.name, x.color, x.srcNo, x.supplier].some((v) => String(v || "").toLowerCase().includes(kw));
  });
  return [...slips.values()].filter(hit).sort((a, b) => (!a.date) - (!b.date) || String(b.date).localeCompare(String(a.date))
    || String(a.factory).localeCompare(String(b.factory), "zh-CN"));
}

function outSlipHtml(s, n) {
  const st = state.out;
  const rows = s.idx.map((i) => st.rows[i]);
  const amount = rows.reduce((t, x) => t + (x.amount || 0), 0);
  const unchecked = rows.filter((x) => !x.checked).length;
  const body = s.idx.map((i) => {
    const x = st.rows[i];
    return `<tr class="${x.checked ? "" : "ck-no"}">
      <td>${x.srcId ? `<b>${esc(x.srcNo)}</b>` : `<span class="muted">—</span>`}</td>
      <td>${esc(x.salesperson || "—")}</td><td>${esc(x.supplier || "—")}</td>
      <td><b>${esc(x.name || "（没填名称）")}</b></td><td>${esc(x.color || "—")}</td><td>${esc(x.gsm || "—")}</td>
      <td class="r rc-in"><input class="in num" id="out-q-${i}" value="${qtyVal(x.qty, x.unit)}" inputmode="decimal" autocomplete="off"
        aria-label="${esc(`${x.artNo} ${x.name} ${x.color} 出库数量`)}" onchange="A.outQty(${i},this.value)">${diffHtml(x.qty, x.ref, x.unit)}</td>
      <td>${esc(x.unit)}</td><td class="r">${priceText(x.price)}</td><td class="r">${x.amount === null ? "—" : money(x.amount)}</td>
      <td>${esc(x.contractNo)}</td>
      <td><button type="button" class="stk-link" onclick="A.stockGo('${x.styleId}')">${esc(x.artNo)}</button></td>
      <td>${checkBtnHtml(x.checked, `A.outCheck(${i})`)}</td></tr>`;
  }).join("");
  return `<section class="group out-slip"><div class="card">
    <div class="out-head">
      <label class="out-date"><span>出库日期</span><input class="in" type="date" max="${todayStr()}" value="${esc(s.date)}" onchange="A.outDate(${n},this.value)"></label>
      <div class="out-party"><span class="kv-k">出库工厂</span><b>${esc(s.factory || "（货号没填工厂）")}</b></div>
      <div class="out-meta">${rows.length} 批 · ${money(amount)}${unchecked ? `<span class="tag warn ck-tag">未校正 ${unchecked}</span>` : ""}</div>
      <div class="out-acts">${unchecked ? `<button type="button" class="link-btn" onclick="A.outCheckAll(${n})">全部校正</button>` : ""}
        <button type="button" class="act-btn" onclick="A.outExport(${n})">${icon("download")}导出出库单</button></div>
    </div>
    <div class="tbl-wrap"><table class="tbl out-tbl">
      <thead><tr><th>合同号</th><th>业务员</th><th>采购工厂</th><th>采购品名</th><th>颜色</th><th>克重</th><th class="r">出库数量</th><th>单位</th><th class="r">采购单价</th><th class="r">采购金额</th><th>季节</th><th>货号</th><th>校正</th></tr></thead>
      <tbody>${body}</tbody></table></div></div></section>`;
}

function outListHtml() {
  const slips = outSlips();
  state.out.slips = slips; // 按钮按第几张单找
  if (!slips.length) return `<div class="card">${emptyHtml(state.out.kw.trim() ? "没找到" : "还没有出库", "outbound")}</div>`;
  return slips.map(outSlipHtml).join("");
}

function vOutbound() {
  const st = state.out;
  if (!st) return skeletonHtml(5);
  return `<div class="stk-bar">${seasonSegHtml(seasonsOf(st.rows), st.season, "A.outSeason")}
      ${searchbarHtml("out-q", st.kw, "搜工厂、合同号、货号、业务员、品名", "A.outSearch")}
      <button type="button" class="btn ghost mini" onclick="A.outLedger()">${icon("download")}导出</button></div>
    <div id="out-list">${outListHtml()}</div>`;
}

const outRef = (x) => ({ materialId: x.materialId, colorIdx: x.colorIdx, batch: x.batch });

/** 存完照服务器的结果重画；光标、打了一半的数照旧 */
async function outSave(path, body) {
  const st = state.out;
  try {
    const r = await api("PUT", path, body);
    if (state.out === st) st.rows = r.rows;
  } catch (e) {
    toast((e && e.error) || "保存失败");
  }
  if (state.out !== st || route.v !== "outbound") return;
  const a = document.activeElement;
  const keep = a && /^out-q-\d+$/.test(a.id) ? { id: a.id, value: a.value } : null;
  render();
  const el = keep && $(keep.id);
  if (el) { el.value = keep.value; el.focus(); }
}

Object.assign(A, {
  outSeason(id) { state.out.season = id; render(); },
  outSearch(v) {
    if (A._ime) return;
    state.out.kw = v;
    const box = $("out-list");
    if (box) box.innerHTML = outListHtml();
  },
  /** 采购出库台账：现在看的季节（没选就全部） */
  outLedger() {
    const q = new URLSearchParams({ contractId: state.out.season || "" });
    return guard("out-ledger", () => exportFile(`/stock/outbound/ledger?${q}`));
  },
  /** 改出库数量：这批就是已校正 */
  outQty(i, v) {
    const x = state.out.rows[i];
    const s = String(v).trim();
    const qty = s === "" ? null : Number(s);
    if (s !== "" && !(qty >= 0)) { toast("出库数量要填数字"); return render(); }
    outSave("/stock/outbound", { ...outRef(x), qty });
  },
  outCheck(i) {
    const x = state.out.rows[i];
    return guard("out-save", () => outSave("/stock/outbound", { ...outRef(x), checked: !x.checked }));
  },
  outCheckAll(n) {
    const s = state.out.slips[n];
    const refs = s.idx.map((i) => state.out.rows[i]).filter((x) => !x.checked).map(outRef);
    return guard("out-save", () => outSave("/stock/outbound", { refs, checked: true }));
  },
  /** 整张出库单改日期 */
  outDate(n, v) {
    const s = state.out.slips[n];
    const refs = s.idx.map((i) => outRef(state.out.rows[i]));
    return guard("out-save", () => outSave("/stock/outbound/date", { refs, date: v }));
  },
  outExport(n) {
    const s = state.out.slips[n];
    const q = new URLSearchParams({ date: s.date, factory: s.factory, contractId: state.out.season || "" });
    return guard("out-export", () => exportFile(`/stock/outbound/export?${q}`));
  },
});
