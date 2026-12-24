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
  const [r, o] = await Promise.all([api("GET", `/stock/outbound?contractId=${encodeURIComponent(cid)}`), api("GET", `/receipts?contractId=${encodeURIComponent(cid)}`)]);
  if (route !== at) return;
  const old = state.out && state.out.cid === cid ? state.out : null; // 看的是主单还是哪批
  // slips 里 ret 的是退库（服装工厂退回仓库）；draft = 正在填的「＋ 出库」「＋ 退库」（保存了才有）
  state.out = { cid, slips: r.slips, orders: o.orders, open: null, draft: null, retRows: new Set(), tab: old ? old.tab : new Map() };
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
/** 一张卡片里的哪一张单：第几批入库 + 自己加的第几次；退库按号 */
const slipTab = (s) => (s.ret ? `ret:${s.no}` : `${s.rb}:${s.man || 0}`);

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
      <td><b>${esc(x.name || "（没填名称）")}</b></td><td>${esc(x.color || "—")}</td>
      ${qtyCellHtml(`out-q-${n}-${j}`, x.qty, x.unit, x.checked, x.ref, `${x.name} ${x.color} 出库数量`, `A.outQty(${n},${j},this.value)`)}
      <td class="nw">${esc(x.unit)}</td><td class="r">${priceText(x.price)}</td><td class="r">${x.amount === null ? "—" : money(x.amount)}</td>
      <td class="sv-cell">${expandBtnHtml(open, `A.outOpen(${n},${j})`, "明细")}${saveBtnHtml(x.checked, `A.outSaveRow(${n},${j})`, `A.outFix(${n},${j})`)}</td></tr>
      ${open && (x.sizes || (x.parts || []).length) ? `<tr class="x-row"><td colspan="7">${outSizesHtml(x, n, j)}${outPartsHtml(x, n, j)}</td></tr>` : ""}
      ${open ? `<tr class="stk-detail"><td colspan="7"><div class="stk-detail-in">${outHistHtml(x, g)}</div></td></tr>` : ""}`;
  }).join("");
  return `<section class="group"><div class="card card-pad"><div class="kv-grid">
      <div><div class="kv-k">出库日期</div><input class="in rc-date" type="date" max="${todayStr()}" value="${esc(s.date)}" aria-label="出库日期" onchange="A.outDate(${n},this.value)"></div>
      <div><div class="kv-k">出库工厂</div><input class="in" value="${esc(s.factory)}" placeholder="服装工厂" aria-label="出库工厂" ${dlAttr("factory")} onchange="A.outFactory(${n},this.value)"></div>
      ${kv("出库单号", esc(s.no || "—"))}${kv("入库单号", esc(s.inNo || "—"))}
      ${kv("合同号", s.po ? `<button type="button" class="stk-link" onclick="go('po','${s.po}')">${esc(s.poNo || "—")}</button>` : esc(s.poNo || "—"))}
      ${kv("业务员", esc(s.salesperson || "—"))}${kv("供应商", esc(s.supplier || "—"))}
    </div></div></section>
    <section class="group"><div class="card"><div class="tbl-wrap"><table class="tbl out-tbl">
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
  if (d) return { kind: d.kind, date: d.date, factory: d.factory, rows: [...mats.values()] };
  const rows = slip.rows.map((y) => {
    const m = mats.get(key(y)), q = new Map((y.sizes || []).map(([z, , v]) => [z, v]));
    const sizes = m && m.sizes ? m.sizes.map(([z, sp]) => [z, sp, q.get(z) ?? null]) : y.sizes;
    return { ...y, refs: m ? m.refs : y.refs, sizes };
  });
  return { kind: "ret", no: slip.no, date: slip.date, factory: slip.factory, rows, slip };
}

/** 填出库 / 退库：日期、工厂 + 每种料一格数量（按码的下面每码一格），空着 = 不出（不退） */
function outFormHtml(g, f) {
  const word = f.kind === "ret" ? "退库" : "出库", s0 = g.slips[0][0];
  // 存过的退库跟入库、出库单一样：每行存了是字 +「修改」，点了是输入框 +「保存」；新开的单都是输入框，底下一起保存
  const edit = (j) => !f.slip || state.out.retRows.has(j);
  const kv = (k, v) => `<div><div class="kv-k">${k}</div><div class="kv-v">${v}</div></div>`;
  const inp = (id, v, x, label, cls, j) => (!edit(j) ? `<span class="rc-q">${v == null ? "—" : qtyText(v, x.unit)}</span>`
    : `<input class="in ${cls}" id="${id}" value="${qtyVal(v, x.unit)}" inputmode="decimal" autocomplete="off" aria-label="${esc(label)}"${cls === "cin" ? ` oninput="A.outFormTot(${j})"` : ""}>`);
  const sv = (j) => (f.slip ? `<td class="sv-cell">${saveBtnHtml(!edit(j), `A.outFormSave(${j})`, `A.outRetRow(${j})`)}</td>` : "");
  const body = f.rows.map((x, j) => `<tr><td><b>${esc(x.name || "（没填名称）")}</b></td><td>${esc(x.color || "—")}</td>
      <td class="r rc-in">${x.sizes ? `<span class="rc-q">${x.qty == null ? "—" : qtyText(x.qty, x.unit)}</span>` : inp(`of-q-${j}`, x.qty, x, `${x.name} ${x.color} ${word}数量`, "num", j)}</td>
      <td class="nw">${esc(x.unit)}</td><td class="r">${priceText(x.price)}</td>
      <td class="r">${x.qty == null || x.price == null ? "—" : money(Math.round(x.qty * x.price * 100) / 100)}</td>${sv(j)}</tr>
      ${x.sizes ? `<tr class="x-row"><td colspan="${f.slip ? 7 : 6}">${sizeGridHtml(x.sizes, [[word, x.sizes.map(([z, , q], k) => inp(`of-s-${j}-${k}`, q, x, `${x.name} ${z} ${word}数`, "cin", j)),
        `<span id="of-t-${j}">${x.qty == null ? "—" : qtyText(x.qty, x.unit)}</span>`]])}</td></tr>` : ""}`).join("");
  return `<section class="group"><div class="card card-pad"><div class="kv-grid">
      <div><div class="kv-k">${word}日期</div><input class="in rc-date" id="of-d" type="date" max="${todayStr()}" value="${esc(f.date || "")}" aria-label="${word}日期"${f.slip ? ` onchange="A.outFormSave()"` : ""}></div>
      <div><div class="kv-k">${word}工厂</div><input class="in" id="of-f" value="${esc(f.factory || "")}" placeholder="服装工厂" aria-label="${word}工厂" ${dlAttr("factory")}${f.slip ? ` onchange="A.outFormSave()"` : ""}></div>
      ${f.no ? kv(`${word}单号`, esc(f.no)) : ""}
      ${kv("合同号", s0.po ? `<button type="button" class="stk-link" onclick="go('po','${s0.po}')">${esc(s0.poNo || "—")}</button>` : esc(s0.poNo || "—"))}
      ${kv("业务员", esc(s0.salesperson || "—"))}${kv("供应商", esc(s0.supplier || "—"))}
    </div></div></section>
    <section class="group"><div class="card"><div class="tbl-wrap"><table class="tbl out-tbl${f.kind === "ret" ? " out-ret" : ""}">
      <thead><tr><th>采购品名</th><th>颜色</th><th class="r">本次${word}数量</th><th>单位</th><th class="r">采购单价</th><th class="r">采购金额</th>${f.slip ? "<th></th>" : ""}</tr></thead>
      <tbody>${body}</tbody></table></div></div></section>`;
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
    return `<tr><td><b>${esc(x.name || "（没填名称）")}</b></td><td>${esc(x.color || "—")}</td>
      <td class="r rc-in"><span class="rc-q">${qtyText(r2(x.qty), x.unit)}</span></td><td class="r">${x.left == null ? "—" : qtyText(x.left, x.unit)}</td>
      <td class="nw">${esc(x.unit)}</td><td class="r">${priceText(x.price)}</td>
      <td class="r">${money(r2(x.amount))}</td><td class="sv-cell">${expandBtnHtml(open, `A.outMainOpen(${ri})`, "明细")}</td></tr>
      ${open ? `<tr class="stk-detail"><td colspan="8"><div class="stk-detail-in">${outHistHtml(x, g)}</div></td></tr>` : ""}`;
  }).join("");
  const s = g.slips[0][0];
  const kv = (k, v) => `<div><div class="kv-k">${k}</div><div class="kv-v">${v}</div></div>`;
  return `<section class="group"><div class="card card-pad"><div class="kv-grid">${kv("出库工厂", esc(outFactories(g).join("、") || "（货号没填工厂）"))}${kv("出库单号", esc(g.slips.map(([x]) => x.no).filter(Boolean).join("、") || "—"))}
      ${kv("合同号", s.po ? `<button type="button" class="stk-link" onclick="go('po','${s.po}')">${esc(s.poNo || "—")}</button>` : esc(s.poNo || "—"))}
      ${kv("业务员", esc(s.salesperson || "—"))}${kv("供应商", esc(s.supplier || "—"))}</div></div></section>
    <section class="group"><div class="card"><div class="tbl-wrap"><table class="tbl out-tbl out-main">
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
/** 到某张出库单（它那张合同那一页的那一张）；换了合同就换页 */
function outShow(slip, replace) {
  state.out.tab.set(slip.po, slipTab(slip));
  const g = outCurGroup();
  if (g && g.po === slip.po) return render();
  go("outslip", `${state.out.cid}|${slip.po}`, replace ? { replace: true } : undefined);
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
    return `<tr class="tap-row" onclick="go('outslip',${esc(JSON.stringify(outGroupId(g)))})">
      <td><b>${esc(s0.poNo || "—")}</b></td><td>${esc(s0.mainNo || s0.no || "—")}</td>
      <td>${esc(outFactories(g).join("、") || "—")}</td><td>${esc(s0.supplier || "—")}</td>
      <td><span class="tag ok">已出库${date ? ` ${esc(date.slice(5))}` : ""}</span>${g.slips.length > 1 ? `<span class="muted"> 共 ${g.slips.length} 次</span>` : ""}${left ? `<span class="tag warn ck-tag">${left} 行未保存</span>` : ""}</td>
      <td>${rets ? `<span class="ret-n">${rets} 次</span>` : "—"}</td>
      <td class="r">${money(Math.round(amount * 100) / 100)}</td><td class="chev-cell">›</td></tr>`;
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
    out.push(`<tr class="tap-row" onclick="go('receipt','${o.id}')">
      <td><b>${esc(o.poNo)}</b>${o.baseId ? `<span class="tag grey">追加</span>` : ""}</td><td>—</td><td>—</td><td>${esc(o.supplier || "—")}</td>
      <td><span class="tag grey">未出库</span>${o.receipt ? "" : `<span class="tag grey ck-tag">未入库</span>`}</td><td>—</td><td class="r">—</td><td class="chev-cell">›</td></tr>`);
  }
  // 用别的季节库存的出库单（合同不在这季）放最后
  for (const g of groups) if (!seen.has(g) && g.slips.some(([s]) => hit(s))) out.push(row(g));
  return `<div class="card">${out.length ? `<div class="tbl-wrap"><table class="tbl in-tbl">
      <thead><tr><th>合同号</th><th>出库单号</th><th>出库工厂</th><th>供应商</th><th>出库</th><th>退库</th><th class="r">出库金额</th><th></th></tr></thead>
      <tbody>${out.join("")}</tbody></table></div>` : emptyHtml("没有符合条件的出库单", "search")}</div>`;
}

function vOutbound() {
  const st = state.out;
  if (!st || st.cid !== route.id) return skeletonHtml(5);
  fbState("outbound", route.id, ["sp", "factory", "supplier", "status"], () => { const b = $("out-list"); if (b) b.innerHTML = outListHtml(); });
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
  const left = g.slips.reduce((t, [s]) => t + s.rows.filter((x) => !x.checked).length, 0);
  const curLeft = cur ? cur[0].rows.filter((x) => !x.checked).length : 0;
  const btn = (on, click, text, cls = "") => `<button type="button" class="po-chain-item${on ? " on" : ""}${cls}" ${on ? `aria-current="true"` : `onclick="${click}"`}>${esc(text)}</button>`;
  const tabs = `<div class="po-chain" aria-label="出库批次">${hasMain ? btn(!cur && !form, "A.outTab(-1)", "汇总") : ""}${g.slips.map(([s]) =>
    btn(cur && cur[0] === s, `A.outTab('${slipTab(s)}')`, s.no || "—")).join("")}${rets.map((s) =>
    btn(form && form.slip === s, esc(`A.outTab(${JSON.stringify(slipTab(s))})`), s.no, " ret")).join("")}
    ${dr ? btn(true, "", dr.kind === "ret" ? "＋ 退库" : "＋ 出库", dr.kind === "ret" ? " ret" : "")
    : `<button type="button" class="link-btn" onclick="A.outDraft('out')">＋ 出库</button><button type="button" class="link-btn danger" onclick="A.outDraft('ret')">＋ 退库</button>`}</div>`;
  return `${form || cur || !g.po ? "" : `<div class="page-acts"><button type="button" class="btn ghost mini" onclick="A.outLedger('${g.po}')">${icon("download")}导出采购出库</button></div>`}
    <div class="st-head"><h2 class="st-title">出库 · ${esc(s0.poNo || "")}</h2><span class="tag ok">${esc(outFactories(g).join("、") || "（货号没填工厂）")}</span>
      ${left && !form ? `<span class="tag warn">${left} 行未保存</span>` : ""}${tabs}</div>
    ${form ? outFormHtml(g, form) : cur ? outBatchHtml(cur[0], cur[1], g) : outMainHtml(g)}
    <div class="actionbar"><div class="actionbar-in">${form ? (form.slip ? `<button type="button" class="btn danger ghost" onclick="A.outRetDel()">撤销退库</button>
      ${st.retRows.size ? `<button type="button" class="btn ghost" onclick="A.outFormSave()">全部保存</button>` : ""}
      <button type="button" class="btn" onclick="A.outRetExport()">${icon("download")}导出退库单</button>`
      : `<button type="button" class="btn ghost" onclick="A.outDraftCancel()">取消</button><button type="button" class="btn" onclick="A.outFormSave()">保存</button>`) : `
      ${cur && cur[0].saved ? `<button type="button" class="btn danger ghost" onclick="A.outRemove(${cur[1]})">撤销出库</button>` : ""}
      ${curLeft ? `<button type="button" class="btn ghost" onclick="A.outSaveAll(${cur[1]})">全部保存</button>` : ""}
      ${cur ? `<button type="button" class="btn" onclick="A.outExport(${cur[1]})">${icon("download")}导出出库单</button>` : ""}`}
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
    outPut(st, r);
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
  /** 按码填的：合计跟着各码变 */
  outFormTot(j) {
    const t = $(`of-t-${j}`);
    if (!t) return;
    let sum = 0;
    for (let k = 0, el; (el = $(`of-s-${j}-${k}`)); k++) sum += Number(el.value) || 0;
    t.textContent = qtyText(Math.round(sum * 100) / 100, "");
  },
  outDraftCancel() { state.out.draft = null; render(); },
  /** 存过的退库：点「修改」解锁，「取消」照原样锁回去 */
  outRetRow(j) { state.out.retRows.add(j); render(); },
  /** 存填的出库 / 退库（几种料一张单一个号）；存完看那张单 */
  outFormSave() {
    const st = state.out, g = outCurGroup(), f = g && outForm(g);
    const cell = (id, v, unit) => ($(id) ? val(id) : v == null ? "" : qtyVal(v, unit)); // 锁着的行照存的数
    if (!f) return;
    const word = f.kind === "ret" ? "退库" : "出库", items = [];
    for (const [j, x] of f.rows.entries()) {
      const it = { refs: x.refs };
      if (x.sizes) {
        it.sizes = {};
        for (const [k, [z]] of x.sizes.entries()) {
          const q = readQty(cell(`of-s-${j}-${k}`, x.sizes[k][2], x.unit), `${x.name} ${z} ${word}数`);
          if (q === undefined) return;
          it.sizes[z] = q || 0;
        }
        if (!Object.values(it.sizes).some((q) => q)) continue;
      } else {
        const q = readQty(cell(`of-q-${j}`, x.qty, x.unit), `${x.name} ${word}数量`);
        if (q === undefined) return;
        if (!q) continue;
        it.qty = q;
      }
      items.push(it);
    }
    if (!items.length) return toast(`请填${word}数`);
    const body = { items, factory: val("of-f").trim(), date: val("of-d"), contractId: st.cid, ...(f.no ? { no: f.no } : {}) };
    const old = new Set(st.slips.map((s) => s.key));
    return guard("out-add", async () => {
      try {
        const r = await api(f.no ? "PUT" : "POST", f.kind === "ret" ? "/stock/outbound/returns" : "/stock/outbound/batches", body);
        if (state.out !== st) return;
        outPut(st, r);
        st.draft = null;
        st.retRows = new Set();
        // 新出库可能并进同一天发同一个工厂的那张：找不到新的就找那张
        const s = r.slips.find((y) => (f.no ? y.no === f.no : !old.has(y.key)) && y.ret === (f.kind === "ret"))
          || r.slips.find((y) => !y.ret && y.man && y.po === g.po && y.date === body.date && y.factory === body.factory);
        if (s) outShow(s);
        else render();
        toast(f.no ? "已保存" : `已${word}`);
      } catch (e) { toast((e && e.error) || "保存失败"); }
    });
  },
  /** 撤销正在看的这张退库（整张删，库存跟着少） */
  outRetDel() {
    const st = state.out, g = outCurGroup(), f = outForm(g);
    modal({
      title: `撤销退库 ${f.no}？`, danger: true, okText: "撤销退库",
      onOk: async () => {
        outPut(st, await api("DELETE", "/stock/outbound/returns", { no: f.no, contractId: st.cid }));
        st.tab.set(g.key, -1);
        render();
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
  /** 整张出库单改出库工厂（空着 = 回到货号的服装工厂）：换了工厂是另一张单（号接着排），跟过去 */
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
  /** 删掉自己加的那批 */
  outRemove(n) {
    const s = state.out.slips[n];
    modal({
      title: `撤销出库单 ${s.no || ""}？`.replace(" ？", "？"), danger: true, okText: "撤销出库",
      onOk: async () => {
        const st = state.out;
        outPut(st, await api("DELETE", "/stock/outbound/batches", { refs: s.rows.flatMap((x) => x.refs), contractId: st.cid }));
        render();
        toast("已撤销出库");
      },
    });
  },
  outRetExport() {
    const g = outCurGroup(), f = g && outForm(g);
    if (f && f.no) previewExport(`退库单 ${f.no}`, "outbound", { no: f.no }, `/stock/outbound/export?${new URLSearchParams({ no: f.no })}`);
  },
  outExport(n) {
    const s = state.out.slips[n];
    const q = { po: s.po, factory: s.factory, ...(s.rb ? { rb: s.rb } : {}), ...(s.man ? { man: s.man } : {}) };
    previewExport(`出库单 ${s.no || s.factory}`, "outbound", q, `/stock/outbound/export?${new URLSearchParams(q)}`);
  },
});
