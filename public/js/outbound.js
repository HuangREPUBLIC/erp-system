"use strict";
// 采购出库（侧边栏每个季节下面，只管这个季节）：一批入库发到一个工厂是一张出库单。一张合同的出库单合成一页：
// 主单（出库单号 = 季节 + 合同号，各张合计，只看）+ 各张 A、B…（不管发哪个工厂按先后排，写上来自哪张入库单，在这里改数）。
// 字段照参考表：出库日期、合同号、业务员、供应商、采购品名、颜色、出库数量、单位、采购单价、采购金额、出库工厂；不分货号，
// 同一种料几个货号的合一行，改数按各货号现在的数分回去。每行默认输入框 +「保存」，保存了只读 +「修正」；出库日期整张单一起改。
// 每行「明细」在下面展开：按码的每码出库数（上面一行是入库），各货号这一批的匹数（面料），改了就存。上面筛选条只在前端筛。

async function loadOut(cid) {
  const at = route;
  refreshLookups(); // 出库工厂的下拉
  // 出库单 + 这季全部采购合同（没出库的也列，跟采购入库一样）
  let r, o, n;
  do { // 拿的时候刚好存进去一笔（刚打完就按返回）：拿到的可能是旧数，再拿一次
    n = outDone;
    [r, o] = await Promise.all([api("GET", `/stock/outbound?contractId=${encodeURIComponent(cid)}`), api("GET", `/receipts?contractId=${encodeURIComponent(cid)}`)]);
    if (route !== at) return;
  } while (n !== outDone);
  // slips 里 ret 的是退库（服装工厂退回仓库）；draft = 正在填的「＋ 出库」「＋ 退库」（保存了才有）
  const same = state.out && state.out.cid === cid;
  const put = () => {
    const old = state.out && state.out.cid === cid ? state.out : null; // 看的是主单还是哪批；换页时 outLeave 已经清掉上一页填的，还有的是等的时候刚填的，留着
    state.out = { cid, slips: r.slips, orders: o.orders, open: null, draft: null, retRows: new Set(), tab: new Map(), ...(old && { open: old.open, draft: old.draft, retRows: old.retRows, tab: old.tab }) };
  };
  if (same) swap(put); else put(); // 换了一季的不用等前面的存完
}
/** 存完服务器只回动到的那几张合同（r.pos）的单：换掉这几张的，别的照旧（没有 pos = 老版本服务器，回的是全部）；日子近的在前，跟服务器一样 */
function outPut(st, r) {
  st.slips = [...(r.pos ? st.slips.filter((s) => !r.pos.includes(s.po)) : []), ...r.slips]
    .sort((a, b) => !a.date - !b.date || b.date.localeCompare(a.date) || (a.no || "").localeCompare(b.no || "", "zh-CN", { numeric: true }));
}
LOADERS.outbound = () => loadOut(route.id);
LOADERS.outslip = () => loadOut(outRoute().cid);
/** 一张出库单页的 id = 季节|合同（入库那张单）；以前的链接后面还带 |出库工厂，不看 */
const outRoute = () => { const [cid, po] = String(route.id || "").split("|"); return { cid, po }; };
const outGroupId = (g) => `${state.out.cid}|${g.po}`;
/** 这一页发过的工厂 */
const outFactories = (g) => [...new Set(g.slips.map(([s]) => s.factory).filter(Boolean))];

/** 展开的是哪一行：出库单 + 料，存完重排了也认得 */
const outKey = (n, j) => { const s = state.out.slips[n]; return [s.po, s.rb, s.man, s.factory, s.rows[j].key].join("\n"); };
/** 一张卡片里的哪一张单：同一批入库发两个工厂是两张，要分得开 */
const slipTab = (s) => s.key;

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

/** 这种料（同名同色同单位同价）在这张合同的每一次出库、退库（退库红字负数），照入库的明细排，只看 */
function outHistHtml(x, g) {
  const u = x.unit, list = [];
  for (const s of state.out.slips) {
    const y = s.po === g.po && s.rows.find((z) => z.key === x.key);
    if (y) list.push({ s, y });
  }
  list.sort((a, b) => (a.s.date || "").localeCompare(b.s.date || ""));
  const net = Math.round(list.reduce((t, { s, y }) => t + (s.ret ? -y.qty : y.qty), 0) * 100) / 100;
  const trs = list.map(({ s, y }) => `<tr${s.ret ? ` class="rc-ret"` : ""}>
      <td class="nw">${esc(s.date || "—")}</td><td class="nw">${esc(s.no || "—")}</td>
      <td>${s.ret ? "—" : esc(s.factory || "—")}</td><td>${s.ret ? esc(s.factory || "—") : "—"}</td>
      <td class="r">${qtyText(s.ret ? -y.qty : y.qty, u)} ${esc(u || "")}${y.checked ? "" : ` <span class="tag warn">未保存</span>`}</td></tr>`).join("");
  return `<div class="stk-detail-bar"><span class="stk-sum">合计 <b>${qtyText(net, u)}</b> ${esc(u || "")}</span></div>
    <table class="tbl stk-sub-tbl c-in"><thead><tr><th>日期</th><th>单号</th><th>出库工厂</th><th>退库工厂</th><th class="r">数量</th></tr></thead>
      <tbody>${trs}</tbody></table>`;
}

/** 一批（一张出库单）的内容：出库日期等 + 表（改数、保存在这里） */
function outBatchHtml(s, n, g) {
  const amount = s.rows.reduce((t, x) => t + (x.amount || 0), 0);
  const kv = (k, v) => `<div><div class="kv-k">${k}</div><div class="kv-v">${v}</div></div>`;
  const body = s.rows.map((x, j) => {
    const open = state.out.open === outKey(n, j);
    return `<tr>
      <td class="tn"><b>${esc(x.name || "（没填名称）")}</b></td><td class="t1">${esc(x.color || "—")}</td>
      ${qtyCellHtml(`out-q-${n}-${j}`, x.qty, x.unit, x.checked, x.ref, `${x.name} ${x.color} 出库数量`, `A.outQty(${n},${j},this.value)`)}
      <td class="nw tx">${esc(x.unit)}</td><td class="r t3" data-l="单价">${priceText(x.price)}</td><td class="r t4">${x.amount === null ? "—" : money(x.amount)}</td>
      <td class="sv-cell t7">${expandBtnHtml(open, `A.outOpen(${n},${j})`, "明细")}${saveBtnHtml(x.checked, `A.outSaveRow(${n},${j})`, `A.outFix(${n},${j})`)}</td></tr>
      ${open && (x.sizes || (x.parts || []).length) ? `<tr class="x-row"><td colspan="7">${outSizesHtml(x, n, j)}${outPartsHtml(x, n, j)}</td></tr>` : ""}
      ${open ? `<tr class="stk-detail"><td colspan="7"><div class="stk-detail-in">${outHistHtml(x, g)}</div></td></tr>` : ""}`;
  }).join("");
  return `<section class="group"><div class="card card-pad"><div class="kv-grid">
      <div><div class="kv-k">出库日期</div><input class="in rc-date" id="out-d-${n}" type="date" max="${todayStr()}" value="${esc(s.date)}" aria-label="出库日期" ${dateAttr(`A.outDate(${n},this.value)`)}></div>
      <div><div class="kv-k">出库工厂</div><input class="in" id="out-f-${n}" value="${esc(s.factory)}" placeholder="服装工厂" aria-label="出库工厂" ${dlAttr("factory")} onchange="A.outFactory(${n},this.value)"></div>
      ${kv("出库单号", esc(s.no || "—"))}${kv("入库单号", esc(s.inNo || "—"))}
      ${kv("合同号", s.po ? `<button type="button" class="stk-link" onclick="go('po','${s.po}')">${esc(s.poNo || "—")}</button>` : esc(s.poNo || "—"))}
      ${kv("业务员", esc(s.salesperson || "—"))}${kv("供应商", esc(s.supplier || "—"))}
    </div></div></section>
    <section class="group"><div class="card"><div class="tbl-wrap"><table class="tbl cards out-tbl">
      <thead><tr><th>采购品名</th><th>颜色</th><th class="r">本次出库数量</th><th>单位</th><th class="r">采购单价</th><th class="r">采购金额</th><th></th></tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr><td colspan="5" class="stk-total-k">出库金额</td><td class="r"><b>${money(amount)}</b></td><td></td></tr></tfoot></table></div></div></section>`;
}

/**
 * 正在填的单：「＋ 出库」「＋ 退库」（draft），或点开的一张退库（改）；都不是返回 null。
 * 料照这一组发过的：出库只列同一批入库（rb）的、照第一张的那几批分到各货号；退库几批合一行（不分单价），号照第一张出库单排
 */
function outForm(g) {
  const st = state.out, d = st.draft && st.draft.g === g.key ? st.draft : null, tab = st.tab.get(g.key);
  const slip = !d && st.slips.find((s) => s.ret && s.po === g.po && slipTab(s) === tab);
  if (!d && !slip) return null;
  const out = d && d.kind === "out", mats = new Map();
  const key = (x) => (out ? x.key : JSON.stringify([x.kind, x.name, x.color, x.unit]));
  for (const [s] of g.slips) {
    if (out && s.rb !== d.rb) continue;
    for (const x of s.rows) {
      const m = mats.get(key(x));
      // 出库默认填现在的库存（按码的各码各填），退库自己填
      const leftAt = (z) => ((x.leftSizes || []).find((y) => y[0] === z) || [])[2] || null;
      if (!m) {
        const sizes = x.sizes ? x.sizes.map(([z, sp]) => [z, sp, out ? leftAt(z) : null]) : null;
        const qty = !out ? null : sizes ? Math.round(sizes.reduce((t, y) => t + (y[2] || 0), 0) * 100) / 100 || null : x.left || null;
        mats.set(key(x), { ...x, qty, refs: [...x.refs], sizes });
        continue;
      }
      if (out) continue;
      m.refs.push(...x.refs);
      for (const [z, sp] of x.sizes || []) if (!(m.sizes = m.sizes || []).some((y) => y[0] === z)) m.sizes.push([z, sp, null]);
    }
  }
  if (d) return { kind: d.kind, draft: d, date: d.date, factory: d.factory, rows: [...mats.values()] };
  const rows = slip.rows.map((y) => {
    const m = mats.get(key(y)), q = new Map((y.sizes || []).map(([z, , v]) => [z, v]));
    const sizes = m && m.sizes ? m.sizes.map(([z, sp]) => [z, sp, q.get(z) ?? null]) : y.sizes;
    return { ...y, refs: m ? m.refs : y.refs, sizes };
  });
  return { kind: "ret", no: slip.no, date: slip.date, factory: slip.factory, rows, slip };
}

/** 填出库 / 退库 */
function outFormHtml(g, f) {
  const s0 = g.slips[0][0];
  return slipFormHtml({ ...f, word: f.kind === "ret" ? "退库" : "出库", head: s0, saved: !!f.slip, open: state.out.retRows, save: "A.outFormSave", unlock: "A.outRetRow" });
}

/** 汇总：各批加起来的出库总数、金额，只看；明细里列每次出库、退库 */
function outMainHtml(g) {
  const rows = new Map();
  for (const [s] of g.slips) {
    for (const x of s.rows) {
      const m = rows.get(x.key) || { ...x, qty: 0, amount: 0 };
      m.qty += x.qty || 0;
      m.amount += x.amount || 0;
      rows.set(x.key, m);
    }
  }
  for (const s of state.out.slips) {
    if (!s.ret || s.po !== g.po) continue;
    for (const y of s.rows) {
      const m = rows.get(y.key);
      if (!m) continue;
      m.qty -= y.qty || 0;
      m.amount -= y.qty * (m.price || 0);
    }
  }
  const r2 = (v) => Math.round(v * 100) / 100;
  let amount = 0;
  const body = [...rows.values()].map((x, ri) => {
    amount += x.amount;
    const open = state.out.open === `main\n${g.key}\n${x.key}`;
    return `<tr><td class="tn"><b>${esc(x.name || "（没填名称）")}</b></td><td class="t1">${esc(x.color || "—")}</td>
      <td class="r rc-in t2" data-l="出库"><span class="rc-q">${qtyText(r2(x.qty), x.unit)}</span></td><td class="r t3" data-l="库存">${x.left == null ? "—" : qtyText(x.left, x.unit)}</td>
      <td class="nw tx">${esc(x.unit)}</td><td class="r t5" data-l="单价">${priceText(x.price)}</td>
      <td class="r t4">${money(r2(x.amount))}</td><td class="sv-cell t7">${expandBtnHtml(open, `A.outMainOpen(${ri})`, "明细")}</td></tr>
      ${open ? `<tr class="stk-detail"><td colspan="8"><div class="stk-detail-in">${outHistHtml(x, g)}</div></td></tr>` : ""}`;
  }).join("");
  const s = g.slips[0][0];
  const kv = (k, v) => `<div><div class="kv-k">${k}</div><div class="kv-v">${v}</div></div>`;
  return `<section class="group"><div class="card card-pad"><div class="kv-grid">${kv("出库工厂", esc(outFactories(g).join("、") || "（货号没填工厂）"))}${kv("出库单号", esc(g.slips.map(([x]) => x.no).filter(Boolean).join("、") || "—"))}
      ${kv("合同号", s.po ? `<button type="button" class="stk-link" onclick="go('po','${s.po}')">${esc(s.poNo || "—")}</button>` : esc(s.poNo || "—"))}
      ${kv("业务员", esc(s.salesperson || "—"))}${kv("供应商", esc(s.supplier || "—"))}</div></div></section>
    <section class="group"><div class="card"><div class="tbl-wrap"><table class="tbl cards out-tbl out-main">
      <thead><tr><th>采购品名</th><th>颜色</th><th class="r">出库总数</th><th class="r">库存数量</th><th>单位</th><th class="r">采购单价</th><th class="r">采购金额</th><th></th></tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr><td colspan="6" class="stk-total-k">出库金额</td><td class="r"><b>${money(r2(amount))}</b></td><td></td></tr></tfoot></table></div></div></section>`;
}

/** 出库单按一张合同（入库那张单）分组：汇总（不带尾巴的号）+ 各张 A、B、C…，照号排（退库不算） */
function outGroups() {
  const groups = new Map();
  for (const [n, s] of state.out.slips.entries()) {
    if (s.ret) continue;
    if (!groups.has(s.po)) groups.set(s.po, { key: s.po, po: s.po, slips: [] });
    groups.get(s.po).slips.push([s, n]);
  }
  for (const g of groups.values()) g.slips.sort((a, b) => (a[0].no || "").localeCompare(b[0].no || "", "zh-CN", { numeric: true }));
  return [...groups.values()];
}
/** 正在看的那一组（出库单页） */
function outCurGroup() {
  const r = outRoute();
  return outGroups().find((g) => g.po === r.po) || null;
}

/* ---------- 列表（照采购入库：一张合同一行，点进去看） ---------- */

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
    const retSlips = st.slips.filter((x) => x.ret && x.po === g.po), sum = (s) => s.rows.reduce((u, x) => u + (x.amount || 0), 0);
    const amount = g.slips.reduce((t, [s]) => t + sum(s), 0) - retSlips.reduce((t, s) => t + sum(s), 0);
    const date = g.slips.reduce((d, [s]) => (s.date > d ? s.date : d), "");
    const rets = retSlips.length;
    return `<tr class="tap-row${route.v === "outslip" && outRoute().po === g.po ? " on" : ""}" tabindex="0" onclick="go('outslip',${esc(JSON.stringify(outGroupId(g)))})">
      <td class="t1"><b>${esc(s0.poNo || "—")}</b></td><td class="tx sx">${esc(s0.mainNo || s0.no || "—")}</td>
      <td class="t4">${esc(outFactories(g).join("、") || "—")}</td><td class="t3">${esc(s0.supplier || "—")}</td>
      <td class="t5"><span class="tag ok">已出库${date ? ` ${esc(date.slice(5))}` : ""}</span>${g.slips.length > 1 ? `<span class="muted"> 共 ${g.slips.length} 次</span>` : ""}${left ? `<span class="tag warn ck-tag">${left} 行未保存</span>` : ""}</td>
      <td class="${rets ? "t6" : "tx"}" data-l="退库">${rets ? `<span class="ret-n">${rets} 次</span>` : "—"}</td>
      <td class="r t2">${money(Math.round(amount * 100) / 100)}</td><td class="chev-cell">›</td></tr>`;
  };
  // 照采购入库的顺序：每张合同一行，还没出库的写「未出库」（点了去入库）
  const seen = new Set();
  const out = [];
  for (const o of st.orders) {
    const mine = groups.filter((g) => g.po === o.id);
    mine.forEach((g) => seen.add(g));
    const shown = mine.filter((g) => g.slips.some(([s]) => hit(s)));
    if (shown.length) { out.push(...shown.map(row)); continue; }
    if (mine.length || f.factory || (f.status && f.status !== "none") || !spHit(f, o) || (f.supplier && o.supplier !== f.supplier) || !fbHit(f.kw, [o.poNo, o.supplier])) continue;
    out.push(`<tr class="tap-row" tabindex="0" onclick="go('receipt','${o.id}')">
      <td class="t1"><b>${esc(o.poNo)}</b>${o.baseId ? `<span class="tag grey">追加</span>` : ""}</td><td class="tx sx">—</td><td class="tx">—</td><td class="t3">${esc(o.supplier || "—")}</td>
      <td class="t5"><span class="tag grey">未出库</span>${o.receipt ? "" : `<span class="tag grey ck-tag">未入库</span>`}</td><td class="tx">—</td><td class="r tx">—</td><td class="chev-cell">›</td></tr>`);
  }
  // 用别的季节库存的出库单（合同不在这季）放最后
  for (const g of groups) if (!seen.has(g) && g.slips.some(([s]) => hit(s))) out.push(row(g));
  return `<div class="card">${out.length ? `<div class="tbl-wrap"><table class="tbl cards in-tbl">
      <thead><tr><th>合同号</th><th class="sx">出库单号</th><th>出库工厂</th><th>供应商</th><th>出库</th><th>退库</th><th class="r">出库金额</th><th></th></tr></thead>
      <tbody>${out.join("")}</tbody></table></div>` : emptyHtml("没有符合条件的出库单", "search")}</div>`;
}

function vOutbound(cid = route.id) {
  const st = state.out;
  if (!st || st.cid !== cid) return skeletonHtml(5);
  fbState("outbound", cid, ["sp", "factory", "supplier", "status"], () => { const b = $("out-list"); if (b) b.innerHTML = outListHtml(); });
  const opts = (k) => fbOpts([...st.slips.filter((s) => !s.ret).map((s) => s[k]), ...(k === "supplier" ? st.orders.map((o) => o.supplier) : [])]);
  return `<div class="page-acts"><button type="button" class="btn ghost mini" onclick="A.outLedger()">${icon("download")}导出采购出库</button></div>
    ${st.slips.length || st.orders.length ? `<section class="group"><div class="card">${filterBarHtml("outbound", "搜出库单号 / 合同号 / 品名 / 颜色", [
      spSel([...st.slips, ...st.orders]), ["factory", "全部出库工厂", "出库工厂", opts("factory")], ["supplier", "全部供应商", "供应商", opts("supplier")],
      ["status", "全部状态", "状态", [["none", "未出库"], ["open", "有未保存"], ["done", "已全部保存"]]]])}</div></section>` : ""}
    <div id="out-list">${outListHtml()}</div>`;
}

/* ---------- 一张合同的出库单：汇总 + 各张；每种料的明细里列各次出库、退库，就地加 ---------- */

function vOutslip() {
  const st = state.out;
  if (!st || st.cid !== outRoute().cid) return skeletonHtml(5);
  const g = outCurGroup();
  if (!g) return `<div class="card">${emptyHtml("这张出库单没有了（可能改了出库工厂）", "outbound")}</div>`;
  const s0 = g.slips[0][0], hasMain = !!s0.mainNo;
  const tab = st.tab.get(g.key), form = outForm(g), dr = st.draft && st.draft.g === g.key ? st.draft : null;
  const cur = form || (hasMain && (tab === undefined || tab === -1)) ? null : g.slips.find(([s]) => slipTab(s) === tab) || g.slips[0];
  const rets = st.slips.filter((s) => s.ret && s.po === g.po);
  const backs = ((st.orders.find((o) => o.id === g.po) || {}).receipt || {}).backs || []; // 退给供应商的（冲）：在采购入库那边，点了过去看
  const left = g.slips.reduce((t, [s]) => t + s.rows.filter((x) => !x.checked).length, 0);
  const curLeft = cur ? cur[0].rows.filter((x) => !x.checked).length : 0;
  const btn = (on, click, text, cls = "") => `<button type="button" class="po-chain-item${on ? " on" : ""}${cls}" ${on ? `aria-current="true"` : `onclick="${click}"`}>${esc(text)}</button>`;
  const tabs = `<div class="po-chain" aria-label="出库批次">${hasMain ? btn(!cur && !form, "A.outTab(-1)", "汇总") : ""}${g.slips.map(([s]) =>
    btn(cur && cur[0] === s, esc(`A.outTab(${JSON.stringify(slipTab(s))})`), s.no || "—")).join("")}${rets.map((s) =>
    btn(form && form.slip === s, esc(`A.outTab(${JSON.stringify(slipTab(s))})`), s.no, " ret")).join("")}${backs.map((b) => btn(false, `go('receipt','${g.po}')`, b.no, " ret")).join("")}
    ${dr ? btn(true, "", dr.kind === "ret" ? "＋ 退库" : "＋ 出库", dr.kind === "ret" ? " ret" : "")
    : `<button type="button" class="link-btn ed" onclick="A.outDraft('out')">＋ 出库</button><button type="button" class="link-btn danger ed" onclick="A.outDraft('ret')">＋ 退库</button>`}</div>`;
  return `${form || cur || !g.po ? "" : `<div class="page-acts"><button type="button" class="btn ghost mini" onclick="A.outLedger('${g.po}')">${icon("download")}导出采购出库</button></div>`}
    <div class="st-head"><span class="tag ok">${esc(outFactories(g).join("、") || "（货号没填工厂）")}</span>
      ${left && !form ? `<span class="tag warn">${left} 行未保存</span>` : ""}${tabs}</div>
    ${form ? outFormHtml(g, form) : cur ? outBatchHtml(cur[0], cur[1], g) : outMainHtml(g)}
    <div class="actionbar"><div class="actionbar-in">${form ? (form.slip ? `<button type="button" class="btn danger ghost ed" onclick="A.outRetDel()">撤销退库</button>
      ${st.retRows.size ? `<button type="button" class="btn ghost ed" onclick="A.outFormSave()">全部保存</button>` : ""}
      <button type="button" class="btn" onclick="A.outRetExport()">${icon("download")}导出退库单</button>`
      : `<button type="button" class="btn ghost" onclick="A.outDraftCancel()">取消</button><button type="button" class="btn" onclick="A.outFormSave()">保存</button>`) : `
      ${cur && cur[0].saved ? `<button type="button" class="btn danger ghost ed" onclick="A.outRemove(${cur[1]})">撤销出库</button>` : ""}
      ${curLeft ? `<button type="button" class="btn ghost ed" onclick="A.outSaveAll(${cur[1]})">全部保存</button>` : ""}
      ${cur ? `<button type="button" class="btn" onclick="A.outExport(${cur[1]})">${icon("download")}导出出库单</button>` : ""}`}
    </div></div>`;
}

const outRun = saveQueue();
let outDone = 0; // 存成了几次
/** 返回存成功没有 */
const outSave = (path, body) => { const cid = state.out.cid; return outRun(() => outSaveNow(path, body, cid)); };
async function outSaveNow(path, body, cid) {
  let r = null;
  try { r = await api("PUT", path, { ...body, contractId: cid }); } catch (e) { toast((e && e.error) || "保存失败"); }
  outTake(cid, r, (st) => {
    // 换了工厂就是另一张出库单：跟过去（认改的那几行）
    const moved = path.endsWith("/factory") && slipOf(body.refs[0]);
    if (moved) st.tab.set(moved.po, slipTab(moved));
  });
  return !!r;
}
/** 存完：结果放进现在这份（等的时候可能重新拿过一次、换了页），重画；r 空 = 没存成。then(st) 换完数据、重画前再改别的 */
function outTake(cid, r, then) {
  if (r) outDone++;
  swap(() => {
    const st = state.out;
    if (r && st && st.cid === cid) { outPut(st, r); if (then) then(st); }
  }, "outbound", "outslip");
}
/** 新开单、撤销：跟改数排同一个队 */
async function outCall(method, path, body, then) {
  const r = await outRun(() => api(method, path, body));
  outTake(body.contractId, r, then && ((st) => then(st, r)));
}
const lineBatch = (f) => `${f.materialId}:${f.colorIdx}:${f.batch}`;
/** 这一条料的这一批在哪张出库单上 */
const slipOf = (ref) => state.out.slips.find((s) => s.rows.some((x) => x.refs.some((f) => lineBatch(f) === lineBatch(ref))));
/** 出库页的一格 → 换了数据以后它在哪：改了日期、工厂，单和行的先后会变，认料不认第几张第几行；不是出库的格子返回 null */
function outCellAt(id) {
  const m = /^(out-[qsbef]-)(\d+)-?(\d*)(.*)$/.exec(id), slip = m && state.out && state.out.slips[m[2]], row = slip && slip.rows[m[3] || 0];
  if (!row) return null;
  const refs = JSON.stringify(row.refs);
  return () => {
    if (m[1] === "out-f-") return `out-f-${state.out.slips.indexOf(slipOf(row.refs[0]))}`;
    for (const [n, s] of state.out.slips.entries()) for (const [j, x] of s.rows.entries()) if (JSON.stringify(x.refs) === refs) return `${m[1]}${n}-${j}${m[4]}`;
    return "";
  };
}

const outRow = (n, j) => state.out.slips[n].rows[j];
/** 出库数：空着、不是数字都不行 */
function readOutQty(v) {
  const qty = readQty(v, "出库数量");
  if (qty === null) toast("出库数量要填数字");
  return qty === null ? undefined : qty;
}
/** 展开里每码输入框改了的数 {尺码: 数}（空当 0；没改的不传，服务器照旧）；有不是数字的返回 null */
function outSizesOf(n, j) {
  const sizes = {};
  for (const [k, [s, , q]] of outRow(n, j).sizes.entries()) {
    const el = $(`out-s-${n}-${j}-${k}`);
    const v = el ? readQty(el.value, `${s} 出库数`) : q;
    if (v === undefined) return null;
    if ((v || 0) !== q || (el && el.dataset.ed)) { sizes[s] = v || 0; if (el) el.dataset.ed = 1; } // 改过又改回原数的也要存（同入库）
  }
  return sizes;
}

Object.assign(A, {
  /** 采购出库台账：这个季节的，带上页面上的筛选；汇总页给 po = 只要这张合同的 */
  outLedger(po) {
    const { id, ...f } = po ? { po } : state.fb.outbound || {};
    const qs = { contractId: state.out.cid, ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)) };
    previewExport("采购出库", "outboundLedger", qs, `/stock/outbound/ledger?${new URLSearchParams(qs)}`);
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
    if (sizes && Object.keys(sizes).length) body.sizes = sizes;
    else if (el) {
      const qty = readOutQty(el.value);
      if (qty === undefined) return;
      if (qty !== x.qty) body.qty = qty;
    }
    cellDone(); // 数先存，「保存」排在后面，不然又变回没保存
    return guard(`out-save-${JSON.stringify(x.refs)}`, () => outSave("/stock/outbound", body));
  },
  /** 看主单（-1）还是第几批 */
  outTab(t) {
    const g = outCurGroup();
    if (g) state.out.tab.set(g.key, t);
    state.out.draft = null;
    state.out.retRows = new Set();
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
  /** 「＋ 出库」「＋ 退库」：开一张填的（保存了才有）；工厂默认这张单的，日期今天；出库照正在看的那批入库 */
  outDraft(kind) {
    const st = state.out, g = outCurGroup(), tab = st.tab.get(g.key);
    const base = g.slips.find(([s]) => slipTab(s) === tab) || g.slips[0];
    st.draft = { g: g.key, kind, rb: base[0].rb, date: todayStr(), factory: base[0].factory };
    render();
  },
  outDraftCancel() { state.out.draft = null; render(); },
  /** 存过的退库：点「修改」解锁，「取消」照原样锁回去 */
  outRetRow(j) { cellDone(); state.out.retRows.add(slipRowKey(outForm(outCurGroup()).rows[j])); slipFormRender(); },
  /** 存填的出库 / 退库（几种料一张单一个号）；存完看那张单 */
  outFormSave() {
    const st = state.out, g = outCurGroup(), f = g && outForm(g);
    if (!f) return;
    const word = f.kind === "ret" ? "退库" : "出库", items = slipFormItems(f.rows, word, (x) => ({ refs: x.refs }));
    if (!items) return;
    const body = { items, factory: val("of-f").trim(), date: val("of-d"), contractId: st.cid, ...(f.no ? { no: f.no } : {}) };
    const old = new Set(st.slips.map((s) => s.key)), rows = st.retRows, open = [...rows], sent = slipFormVals(), draft = st.draft;
    if (!f.no && savingNew.has(draft)) return;
    cellDone();
    const save = async () => {
      let back = ""; // 出给了供应商自己：服务器记成冲（退回供应商），这是冲的号
      await outCall(f.no ? "PUT" : "POST", f.kind === "ret" ? "/stock/outbound/returns" : "/stock/outbound/batches", body, (now, r) => {
        // 改存过的：留在正在看的那张，等的时候新点开的行还开着
        if (f.no) return slipFormShut(rows, open, sent);
        back = r.back || "";
        if (now.draft !== draft) return; // 等的时候去了别的合同、又在填另一张：不动
        now.draft = null;
        now.retRows = new Set();
        // 看新的那张（连着开了两张的是号大的）；新出库可能并进同一天发同一个工厂的那张：找不到新的就找那张
        const s = r.slips.filter((y) => !old.has(y.key) && y.ret === (f.kind === "ret")).sort((a, b) => (b.no || "").localeCompare(a.no || "", "zh-CN", { numeric: true }))[0]
          || r.slips.find((y) => !y.ret && y.man && y.po === g.po && y.date === body.date && y.factory === body.factory);
        if (s) now.tab.set(s.po, slipTab(s));
      });
      if (!back) return toast(f.no ? "已保存" : `已${word}`);
      toast(`已退给${body.factory}（${back}），入库和应付都减了`);
      await loadOut(st.cid); // 合同那份里的冲也是新的
      render();
    };
    return f.no ? save().catch(slipFormUndo) : slipFormNew(draft, save);
  },
  /** 撤销正在看的这张退库（整张删，库存跟着少） */
  outRetDel() {
    const st = state.out, g = outCurGroup(), f = outForm(g);
    modal({
      title: `撤销退库 ${f.no}？`, danger: true, okText: "撤销退库",
      onOk: async () => {
        await outCall("DELETE", "/stock/outbound/returns", { no: f.no, contractId: st.cid }, (now) => { if (now.tab.get(g.key) === slipTab(f.slip)) now.tab.set(g.key, -1); });
        toast("已撤销退库");
      },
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
    if (Object.keys(sizes).length) outSave("/stock/outbound", { refs: outRow(n, j).refs, sizes });
  },
  /** 展开里改某个货号这一批的匹数 / 附加费用（空 = 没填） */
  outPart(n, j, k, f, v) {
    const q = readQty(v, f === "bolts" ? "匹数" : "附加费用");
    if (q === undefined) return render();
    outSave("/stock/outbound", { refs: [outRow(n, j).parts[k].ref], [f]: q });
  },
  outFix(n, j) {
    cellDone();
    const { refs } = outRow(n, j);
    return guard(`out-save-${JSON.stringify(refs)}`, () => outSave("/stock/outbound", { refs, checked: false }));
  },
  /** 这张单没保存的全保存（改过的数已经存下了） */
  outSaveAll(n) {
    const refs = state.out.slips[n].rows.filter((x) => !x.checked).flatMap((x) => x.refs);
    return guard(`out-save-${JSON.stringify(refs)}`, () => outSave("/stock/outbound", { refs, checked: true }));
  },
  /** 整张出库单改日期 */
  outDate(n, v) {
    const refs = state.out.slips[n].rows.flatMap((x) => x.refs);
    return outSave("/stock/outbound/date", { refs, date: v });
  },
  /** 离开出库页：正在打的那格先存上，填到一半的单不带到下一页 */
  outLeave() {
    cellDone();
    if (state.out) Object.assign(state.out, { open: null, draft: null, retRows: new Set() });
  },
  /** 整张出库单改出库工厂（空着 = 回到货号的服装工厂）：换了工厂是另一张单（号接着排），outSaveNow 跟过去 */
  outFactory(n, v) {
    const refs = state.out.slips[n].rows.flatMap((x) => x.refs);
    return outSave("/stock/outbound/factory", { refs, factory: v.trim() });
  },
  /** 删掉自己加的那批 */
  outRemove(n) {
    const s = state.out.slips[n];
    modal({
      title: `撤销出库单 ${s.no || ""}？`.replace(" ？", "？"), danger: true, okText: "撤销出库",
      onOk: async () => {
        await outCall("DELETE", "/stock/outbound/batches", { refs: s.rows.flatMap((x) => x.refs), contractId: state.out.cid });
        toast("已撤销出库");
      },
    });
  },
  outRetExport() {
    const g = outCurGroup(), f = g && outForm(g);
    if (f && f.no) previewExport(`退库单 ${f.no}`, "outbound", { no: f.no }, `/stock/outbound/export?${new URLSearchParams({ no: f.no })}`);
  },
  async outExport(n) {
    const ref = state.out.slips[n].rows[0].refs[0];
    if (!(await settle())) return toast("还没存完，等一下再导出"); // 刚改的数、工厂存完再导出
    const s = slipOf(ref);
    if (!s) return;
    const q = { po: s.po, factory: s.factory, ...(s.rb ? { rb: s.rb } : {}), ...(s.man ? { man: s.man } : {}) };
    previewExport(`出库单 ${s.no || s.factory}`, "outbound", q, `/stock/outbound/export?${new URLSearchParams(q)}`);
  },
});
