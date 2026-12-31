"use strict";
// 货号第 3 步「物料」：按类别分组；收起时一行摘要，点开就地编辑，数字跟着实时算。
// 卡片最上面 5 列 × 2 行（名称、门幅、克重、单位、供应商 / 单耗那几格，单耗可以以后再填），下面每个色组一行「使用部位 · 颜色 · 色系 · 单价」，
// 再下面每个色组「订单数 × 单耗 = 订料数」和别的采购合同里的库存（确认使用）。工费只要供应商、单位、数量、单价、总价。
// 出库数、匹数、附加费用在季节的「采购出库」里填；勾物料生成采购合同、追加、使用库存、批量添加见 style-po.js。
// 辅料、包装、印绣花都能「按尺码订货」（不管数量按哪种算），每码规格的单位单独选。
// 「四舍五入」开关在算式右边：亮着数量取整，熄了留两位小数；没动过按单位定（公斤、米…留两位，其余取整）。

const kindLabel = ERP_CALC.kindLabel;
// 辅料的数量按什么算（面料固定按色组，工费按胶袋/纸盒订单）
const BASIS_OPTS = [["color", "每个颜色分别填"], ["all", "全部订单"], ["bag", "只算胶袋订单"], ["box", "只算纸盒订单"], ["pack", "按分数"]];
// 新加一条物料时的默认值（跟原 Excel 各类物料的惯例一样；损耗率见 shared/calc）
const MAT_DEFAULTS = {
  fabric: { unit: "公斤", basis: "color", inBagCost: true, inBoxCost: true },
  sewing: { unit: "个", basis: "color", inBagCost: true, inBoxCost: true },
  packing: { unit: "个", basis: "all", netUse: 1, inBagCost: true, inBoxCost: true },
  print: { unit: "套", basis: "all", netUse: 1, inBagCost: true, inBoxCost: true },
  labor: { unit: "套", basis: "bag", netUse: 1, inBagCost: true, inBoxCost: false },
};
// 每行第一格填什么：包装辅料填规格（胶袋 38x30cm、纸盒 31*23*5.5），其余填用在哪
const PART_LABEL = { fabric: "使用部位", sewing: "部位", packing: "规格", print: "部位", labor: "" };
const LABEL_PH = { sewing: "主标 / 纽扣 / 织带", packing: "吊牌 / 胶袋 / 纸盒", print: "印花 / 绣花" };

/** 包装、印花、工费算进哪个决算跟着数量依据走：只算胶袋 → 胶袋决算，只算纸盒 → 纸盒决算，其余两个都算 */
const costFlags = (basis) => ({ inBagCost: basis !== "box", inBoxCost: basis !== "bag" });

const emptyLine = (colorIdx, part = "") => ({ colorIdx, poId: null, part, color: "", shade: "", price: null, batches: [] });
/** 照着已有的一行给另一个颜色（或另一条物料）起一行：领料批次、采购订单是各自的，不带过去 */
const freshLine = ({ picked: _p, bolts: _b, extraFee: _e, fee: _f, feeNote: _n, ...l }, colorIdx) => ({ ...l, colorIdx, batches: [], poId: null });

function newMaterial(kind, colors, basis) {
  const m = {
    id: newId(), kind, label: "", part: "", supplier: "", name: "", unit: "", width: null, gsm: null, netUse: null,
    lossRate: ERP_CALC.defaultLossRate(kind), confirmUse: null, basis: "all", inBagCost: false, inBoxCost: false,
    bySize: false, sizeSpecs: {}, sizeSpecUnit: "", roundQty: null, lines: [],
    ...MAT_DEFAULTS[kind],
  };
  if (basis) Object.assign(m, { basis }, costFlags(basis));
  m.lines = m.basis === "color" ? colors.map((c) => emptyLine(c.idx)) : [emptyLine(null)];
  return m;
}

/** 进了采购合同（或照合同出过库、用了库存）的不能直接删、改结构：采购合同、入库出库都按物料行认。导入老表带的领料数不算 */
let lineOk = false; // 进了采购合同的颜色行：弹窗确认过再删
const inPo = (m) => m.lines.some((l) => l.poId || (l.batches || []).some((b) => b.po || b.src || b.use || b.ret));
const pctVal = (v) => (v === null || v === undefined ? "" : String(Math.round(v * 1e8) / 1e6));
const noUse = (m) => m.kind !== "labor" && (m.netUse === null || m.netUse === undefined || m.netUse === "");
const matTitle = (m) => (m.kind === "labor" ? kindLabel(m) : m.name || m.label || `${ERP_CALC.KINDS[m.kind]}（还没填名称）`);
/** 使用部位按行填，物料上的 part 是各行去重连起来的（老备份里行上没有就用它） */
const partsOf = (m) => (m.lines.length ? [...new Set(m.lines.map((l) => l.part ?? m.part).filter(Boolean))].join("、") : m.part || "");
/** 面料颜色带 # 是素色、不带是印花；「素色 | 印花」只换颜色下拉，不存（没点过按已填的颜色定） */
const matPrint = (m) => { const v = state.se.matPrint && state.se.matPrint[m.id]; return v !== undefined ? v : m.lines.some((l) => String(l.color || "").trim() && !/[#＃]/.test(l.color)); };
/** 采购合同号标签：点了打开那张采购合同 */
/** 采购合同号：只写号，面料 / 车缝 / 包装 / 印绣花 / 工费各一种颜色 */
const poTag = (ids, kind) => [...new Set(ids)].filter((id) => id && state.se.poNos[id]).map((id) => `<button type="button" class="tag po po-${esc(kind)}"
  title="打开采购合同 ${esc(state.se.poNos[id])}" onclick="event.stopPropagation();go('po','${esc(id)}')">${esc(state.se.poNos[id])}</button>`).join("");

/** 单价一栏：各色组一样就一个数，不一样写最低/最高；都没填是 — */
function priceRangeText(m) {
  const ps = m.lines.map((l) => l.price).filter((v) => v !== null && v !== undefined && v !== "" && isFinite(v)).map(Number);
  if (!ps.length) return "—";
  const lo = Math.min(...ps), hi = Math.max(...ps);
  return lo === hi ? priceText(lo) : `${priceText(lo)}/${priceText(hi)}`;
}

/** 物料一行：电脑上按表头一格一格排（名称 | 品类·部位 | 供应商 | 数量按 | 订料数 | 单价 | 订料金额），手机上还是名称 + 灰字 + 金额 */
function matSummaryHtml(m, i) {
  const se = state.se;
  const labor = m.kind === "labor";
  const parts = partsOf(m);
  // 品类跟名称一样（纸盒 / 纸盒）就不再写一遍；没填的不写
  const label = m.label && m.name && String(m.label).trim() !== String(m.name).trim() ? m.label : "";
  const part = labor ? m.label || "" : m.kind === "fabric" ? parts : [label, parts].filter(Boolean).join(" · ");
  const basis = m.basis === "color" ? `${m.lines.length} 色` : ERP_CALC.BASIS[m.basis];
  const meta = labor ? [m.label, se.doc.factory, basis] : [parts, label, m.supplier, basis];
  // 别的采购订单里有同名同色同单位的库存：先用库存里剩的
  const stock = labor ? [] : m.lines.flatMap((l) => stkLine(m, l));
  const cell = (cls, html) => `<span class="mc-cell ${cls}">${html}</span>`;
  // 还有要采购的行没进采购合同：最左边勾选，勾了这一类标题上出「生成采购合同」
  const ck = spOpen(m) ? `<label class="mat-ck" onclick="event.stopPropagation()"><input type="checkbox" ${spPicked(m) ? "checked" : ""}
    aria-label="生成采购合同：${esc(matTitle(m))}" onchange="A.sePoPick(${i},this.checked)"></label>` : "";
  return `<div class="mat-sum" role="button" tabindex="0" aria-expanded="${se.openMat === i}" onclick="A.seMatOpen(${i})">
    <div class="row-main"><div class="mat-name">${ck}<span class="mn-t" title="${esc(matTitle(m))}">${esc(matTitle(m))}</span>${noUse(m) ? `<span class="est">单耗待填</span>` : ""}${poTag(m.lines.map((l) => l.poId), m.kind)}${!labor && spAppendable(m, i) ? `<span class="tag warn" title="实裁需要比已采购的多，点开用「追加」补上">需追加</span>` : ""}${
      stock.length ? `<span class="stk-hint" title="${esc(stock.map((it) => `${it.contractNo} ${it.poNo} ${it.color}${it.size ? ` ${it.size}` : ""}：${qtyText(it.qty, it.unit)}${it.unit}`).join("\n"))}">有库存</span>` : ""}</div>
      <div class="mat-meta">${esc(meta.filter(Boolean).join(" · "))}</div></div>
    ${cell("c-part", esc(part || "—"))}${cell("c-sup", esc((labor ? se.doc.factory : m.supplier) || "—"))}${cell("c-basis", esc(basis))}
    ${cell("c-qty r", `<b data-x="mat.${i}.orderMat" data-f="q" data-m="${i}">${qtyText(se.extra.mat[i].orderMat, m.unit)}</b> ${esc(m.unit || "")}`)}
    ${cell("c-price r", `<span data-x="mat.${i}.price" data-f="text">${esc(priceRangeText(m))}</span>`)}
    <div class="mat-amt"><b data-x="mat.${i}.orderAmount" data-f="money">${money(se.extra.mat[i].orderAmount)}</b><span>${labor ? "总价" : "订料金额"}</span></div>
    <span class="chev">${se.openMat === i ? "⌃" : "›"}</span></div>`;
}

/** 一个输入框：label + input；attrs 里放数据路径、下拉提示 */
const fld = (label, value, attrs, ph = "", cls = "") => `<label class="${cls}"><span>${label}</span>
  <input class="in" value="${vOf(value)}" placeholder="${esc(ph)}" autocomplete="off" ${attrs}></label>`;
const textAttr = (path, dl) => `${dl ? dlAttr(dl) : ""} ${seAttr(path)}`;
/** 单价、供应商：改完离开输入框时，别的货号有同一种物料的问一声要不要一起改 */
const SYNC_ATTR = `onfocus="this.dataset.old=this.value" onblur="A.seMatSync(this)"`;

/** 各色组一行：使用部位、颜色（面料还有色系）、单价、附加费用和备注（没有就空着）；按色组算的可以单独去掉某个颜色 */
function colorLinesHtml(m, i) {
  const se = state.se, d = se.doc;
  const fabric = m.kind === "fabric", print = fabric && matPrint(m);
  const row = (j, head, del) => {
    const l = m.lines[j], p = `materials.${i}.lines.${j}`;
    return `<div class="mc-row${fabric ? "" : " nos"}">
      <div class="mc-head">${head}${poTag([l.poId], m.kind)}${del || ""}</div>
      <input class="in mc-part" value="${vOf(l.part ?? m.part)}" placeholder="${PART_LABEL[m.kind]}" aria-label="${PART_LABEL[m.kind]}" ${textAttr(`${p}.part`, `part.${m.kind}`)}>
      <input class="in" value="${vOf(l.color)}" placeholder="${fabric ? (print ? "印花颜色" : "颜色") : "颜色"}" aria-label="颜色" autocomplete="off"
        ${textAttr(`${p}.color`, fabric ? (print ? "printColor" : "color.solid") : `color.${m.kind}`)}>
      ${fabric ? `<input class="in" value="${vOf(l.shade)}" placeholder="色系" aria-label="色系" autocomplete="off" ${textAttr(`${p}.shade`, "shade")}>` : ""}
      <input class="in mc-price" value="${to2(l.price)}" placeholder="单价" aria-label="单价" ${numAttr(`${p}.price`)} ${SYNC_ATTR} ${FIX2}>
      <input class="in mc-fee" value="${to2(l.fee)}" placeholder="" aria-label="附加费用" ${numAttr(`${p}.fee`)} ${FIX2}>
      <input class="in mc-note" value="${vOf(l.feeNote)}" placeholder="" aria-label="附加费用备注" autocomplete="off" ${seAttr(`${p}.feeNote`)}>
    </div>`;
  };
  const seg = fabric ? `<span class="seg mat-seg" role="group" aria-label="素色或印花">${[[false, "素色"], [true, "印花"]].map(([v, t]) =>
    `<button type="button" class="${print === v ? "on" : ""}" aria-pressed="${print === v}" onclick="A.seMatPrint(${i},${v})">${t}</button>`).join("")}</span>` : "";
  // 电脑上每个字对在自己那一列上面（跟 .mc-row 同一套列宽）；手机上连成一句
  const cols = [PART_LABEL[m.kind], "颜色", ...(fabric ? ["色系"] : []), "单价", "附加费用", "备注"];
  // 「素色 | 印花」跟在「颜色」后面（它换的就是颜色下拉）
  const title = `<div class="mat-sec mc-cols${fabric ? "" : " nos"}"><span class="mc-c0"></span>${cols.map((t) => `<span class="mc-c">${t}${t === "颜色" ? seg : ""}</span>`).join("")}</div>`;
  if (m.basis !== "color") return `${title}<div class="mc-list">${row(0, `<span class="mc-var">${ERP_CALC.BASIS[m.basis]}</span>`)}</div>`;
  if (!d.colors.length) return `${title}<div class="mc-list"><div class="muted mc-empty">先在「颜色与数量」里加色组</div></div>`;
  const rows = d.colors.map((c) => {
    const j = m.lines.findIndex((l) => l.colorIdx === c.idx);
    const head = `<span class="mc-var">VAR.${c.idx}</span><span class="mc-cname">${esc(c.name || "")}</span>`;
    if (j < 0) {
      return `<div class="mc-row off"><div class="mc-head">${head}</div>
        <button type="button" class="link-btn mc-on" onclick="A.seMatLine(${i},${c.idx})">＋ 这个颜色也用</button></div>`;
    }
    return row(j, head, `<button type="button" class="icon-btn sm mc-del" aria-label="VAR.${c.idx} 不用这条物料" title="这个颜色不用"
      onclick="A.seMatLine(${i},${c.idx})">${icon("close")}</button>`);
  }).join("");
  return `${title}<div class="mc-list">${rows}</div>`;
}

/**
 * 单耗那几格（卡片最上面 5 列 × 2 行的第二行）：调损耗率时马上看到订多少。
 * 面料：公司单耗 = 净单耗 × (1 + 损耗率)（米/件），折成公斤 = × 门幅 × 克重 ÷ 1000（只读，就是确认单耗的默认值）；
 * 单位是米、码的不折公斤：订料数 = 订单数 × 公司单耗，门幅、克重只写在合同上。
 * 导出的面料表照原表，「公司单耗」一栏还是折好的公斤数（订料单耗）。
 */
function useFieldsHtml(m, i) {
  const p = `materials.${i}`, fabric = m.kind === "fabric";
  const first = state.se.calc.materials[i].lines[0];
  const calc = (label, key) => `<label><span>${label}</span><div class="in calc" data-c="${p}.lines.0.${key}" data-f="n4">${first ? fmtNum(first[key], 4) : "—"}</div></label>`;
  const len = ERP_CALC.byLength(m) ? esc(m.unit) : ""; // 按米、码订的
  const box = ERP_CALC.byBoxes(m); // 外箱贴：每箱几张，旁边写装箱配比
  return `${fld(fabric ? `净单耗（${len || "米"}/件）` : box ? "每箱用量" : "每件用量", m.netUse, numAttr(`${p}.netUse`), fabric ? "0.53" : box ? "2" : "1")}
    ${box ? `<label><span>装箱配比（件/箱）</span><div class="in calc" data-c="perBox" data-f="int">${fmtInt(state.se.calc.perBox)}</div></label>` : ""}
    <label><span>损耗率（%）</span><input class="in" value="${pctVal(m.lossRate)}" placeholder="0" ${numAttr(`${p}.lossRate`, "pct")}></label>
    ${fabric ? calc(`公司单耗（${len || "米"}/件）`, "companyUse") + (len ? "" : calc("公司单耗（公斤/件）", "orderUse")) : calc("订料单耗", "orderUse")}
    ${fabric ? `<label class="cu-hl"><span>确认单耗（${len || "公斤"}/件）</span><input class="in hl-field" value="${vOf(m.confirmUse)}" data-ph="${p}.lines.0.confirmUse" data-f="n4"
      placeholder="默认 ${first ? fmtNum(first.confirmUse, 4) : ""}" ${numAttr(`${p}.confirmUse`)}></label>` : ""}`;
}

/** 每个色组「订单数 × 单耗 = 订料数」，用了库存接着写「− 库存 = 采购数」；旁边是别的采购合同里的库存、「确认使用」 */
function ordHtml(m, i) {
  const p = `materials.${i}`, fabric = m.kind === "fabric", len = ERP_CALC.byLength(m);
  const cl = state.se.calc.materials[i].lines;
  const orders = m.lines.map((l, j) => {
    const lp = `${p}.lines.${j}`;
    const factor = len ? `<b data-c="${lp}.companyUse" data-f="n4"></b>` : fabric
      ? `<b data-c="${lp}.companyUse" data-f="n4"></b> × <b data-x="mat.${i}.width" data-f="n4"></b> × <b data-x="mat.${i}.gsm" data-f="n4"></b> ÷ 1000`
      : `<b data-c="${lp}.orderUse" data-f="n4"></b>`;
    const stock = stkLine(m, l), used = cl[j] && cl[j].used > 0 ? cl[j].used : 0;
    return `<div class="ord-row"><span class="ord-k">${l.colorIdx ? `VAR.${l.colorIdx}` : esc(ERP_CALC.BASIS[m.basis])}</span>
      <span class="ord-f"><b data-c="${lp}.order" data-f="int"></b> ${ERP_CALC.byBoxes(m) ? "箱" : "件"} × ${factor} =
        <b class="${used ? "" : "ord-v"}" data-c="${lp}.orderMat" data-f="q" data-m="${i}"></b> ${esc(m.unit || "")}${used ? `
        − <span class="ord-use">库存 <b data-c="${lp}.used" data-f="q" data-m="${i}"></b></span> = <b class="ord-v" data-c="${lp}.buyMat" data-f="q" data-m="${i}"></b> ${esc(m.unit || "")}` : ""}</span>
      ${stockTagHtml(stock, m.unit)}${stock.length || used ? `<button type="button" class="act-btn o-green ed" onclick="A.seUseStock(${i},${j})">${used ? "改库存用量" : "确认使用"}</button>` : ""}
      <span class="ord-amt" data-c="${lp}.orderAmount" data-f="money"></span></div>`;
  }).join("");
  const flag = (on, label, onclick, locked) => `<button type="button" class="flag ${on ? "on" : ""}" aria-pressed="${on}" onclick="${onclick}" ${locked ? "disabled" : ""}>${on ? "✓ " : ""}${label}</button>`;
  // 按尺码订货、四舍五入放在算式标题右边：点了马上看到订料数怎么变
  const flags = (fabric ? "" : flag(!!m.bySize, "按尺码订货", `A.seMatFlag(${i},'bySize')`, ERP_CALC.mustBySize(m)))
    + flag(ERP_CALC.roundsToInt(m), "四舍五入", `A.seMatRound(${i})`);
  return `<div class="ord-list"><div class="ord-title"><span>订料数 = ${ERP_CALC.byBoxes(m) ? "各分数箱数相加 × 每箱用量" : `订单数 × ${len ? "公司单耗" : fabric ? "公司单耗 × 门幅 × 克重 ÷ 1000" : "订料单耗"}`}</span>
      <span class="ord-flags">${flags}</span></div>${orders}</div>`;
}

/** 面料单位：公斤 | 米 | 码，点哪个就按哪个的公式算（米、码不乘门幅克重）；老表里写了别的单位也列出来 */
function unitSegHtml(m, i) {
  const units = [...new Set(["公斤", "米", "码", m.unit].filter(Boolean))];
  return `<div class="m-unit"><span class="m-unit-l">单位</span><div class="seg unit-seg" role="group" aria-label="单位" data-p="materials.${i}.unit">${units.map((u) =>
    `<button type="button" class="${u === m.unit ? "on" : ""}" aria-pressed="${u === m.unit}" onclick="A.seMatSet(${i},'unit',this.textContent)">${esc(u)}</button>`).join("")}</div></div>`;
}

function fabricBodyHtml(m, i) {
  const p = `materials.${i}`;
  return `<div class="mat-grid g-top">
      ${fld("物料名称", m.name, `${textAttr(`${p}.name`, "name.fabric")} onchange="A.seFabSpec(${i})"`, "40s全棉紧塞纺汗布125~130G", "wide")}
      ${fld("门幅（米）", m.width, `${dlAttr("width")} ${numAttr(`${p}.width`)}`, "1.9")}
      ${fld("克重（g/㎡）", m.gsm, `${dlAttr("gsm")} ${numAttr(`${p}.gsm`)}`, "126")}
      ${unitSegHtml(m, i)}
      ${fld("供应商", m.supplier, `${textAttr(`${p}.supplier`, "supplier.fabric")} ${SYNC_ATTR}`, "惠民晨瑶", "m")}
      ${useFieldsHtml(m, i)}
    </div>
    ${colorLinesHtml(m, i)}
    ${ordHtml(m, i)}`;
}

function accessoryBodyHtml(m, i) {
  const p = `materials.${i}`, k = m.kind;
  return `<div class="mat-grid g-top">
      ${fld("品类", m.label, `${textAttr(`${p}.label`, `label.${k}`)} onchange="A.seMatLabel(${i})"`, LABEL_PH[k], "m")}
      ${fld("名称", m.name, `${textAttr(`${p}.name`, `name.${k}`)} onchange="A.seMatLabel(${i})"`, "", "wide")}
      <label><span>数量按</span><select class="in hl-field" onchange="A.seMatSet(${i},'basis',this.value)">
        ${BASIS_OPTS.map(([v, t]) => `<option value="${v}" ${m.basis === v ? "selected" : ""}>${t}</option>`).join("")}</select></label>
      ${fld("单位", m.unit, textAttr(`${p}.unit`, "unit"), "个")}
      ${fld("供应商", m.supplier, `${textAttr(`${p}.supplier`, `supplier.${k}`)} ${SYNC_ATTR}`, "", "m")}
      ${useFieldsHtml(m, i)}
    </div>
    ${colorLinesHtml(m, i)}
    ${ordHtml(m, i)}
    ${packDetailHtml(m)}
    ${sizeSpecHtml(m, i)}`;
}

/** 按分数的料：胶袋正配 / 胶袋非配 / 纸盒正配 / 纸盒非配各一张「色组 × 尺码」件数表（就是颜色与数量里的），标题写件数、箱数 */
function packDetailHtml(m) {
  const d = state.se.doc, c = state.se.calc;
  if (m.basis !== "pack" || !d.sizes.length) return "";
  const list = c.packings.map((p, k) => ({ p, k })).filter(({ p }) => p.total > 0);
  if (!list.length) return "";
  const n = (v) => fmtInt(Number(v) || 0);
  return `<div class="mat-sec">分数明细</div>${list.map(({ p }) => {
    const rows = d.colors.map((col) => {
      const q = p.qty[col.idx] || {};
      return [`VAR.${col.idx} ${esc(col.name || "")}`, d.sizes.map((s) => n(q[s])), n(d.sizes.reduce((t, s) => t + (Number(q[s]) || 0), 0))];
    });
    const sum = ["合计", d.sizes.map((s) => n(d.colors.reduce((t, col) => t + (Number((p.qty[col.idx] || {})[s]) || 0), 0))), n(p.total)];
    return `<div class="pk-sub"><b>${esc(p.name)}</b><span>${n(p.total)} 件 · ${n(p.boxes)} 箱</span></div>
      <div class="spec-qty">${sizeGridHtml(d.sizes.map((s) => [s, ""]), [...rows, sum])}</div>`;
  }).join("")}`;
}

/**
 * 按尺码订货的：一张尺码横排表，第一行每码一个规格（拉链按衣长分长度），单位填在「规格」旁边；采购订单、总表里数字和单位连着写（30cm）。
 * 下面每码订多少：按色组的每个色组一行，其余一行（全部 / 胶袋 / 纸盒订单），合计就是订料数
 */
function sizeSpecHtml(m, i) {
  const d = state.se.doc, p = `materials.${i}`;
  if (!m.bySize || !d.sizes.length) return "";
  const specs = m.sizeSpecs || {};
  const spec = [`规格<input class="in cin spec-unit" value="${vOf(m.sizeSpecUnit)}" placeholder="cm" aria-label="规格单位" ${textAttr(`${p}.sizeSpecUnit`, "specUnit")}>`,
    d.sizes.map((s) => `<input class="in cin" value="${vOf(specs[s])}" placeholder="—" aria-label="${esc(s)} 规格" autocomplete="off" ${seAttr(`${p}.sizeSpecs.${s}`)}>`), ""];
  const rows = m.lines.map((l, j) => [l.colorIdx ? `VAR.${l.colorIdx}` : esc(ERP_CALC.BASIS[m.basis]),
    d.sizes.map((s) => `<span data-c="${p}.lines.${j}.bySize.${esc(s)}" data-f="q" data-m="${i}"></span>`),
    `<span data-c="${p}.lines.${j}.orderMat" data-f="q" data-m="${i}"></span>`]);
  return `<div class="mat-sec">每码规格 · 订料数</div>
    <div class="spec-qty">${sizeGridHtml(d.sizes.map((s) => [s, ""]), [spec, ...rows])}</div>`;
}

/** 工费：供应商、单位、数量（胶袋 / 纸盒订单数，自动）、单价、总价 */
function laborBodyHtml(m, i) {
  const p = `materials.${i}`, lp = `${p}.lines.0`;
  return `<div class="mat-grid g-labor">
      ${fld("品类", m.label, textAttr(`${p}.label`), "")}
      <label><span>服装工厂</span><div class="in calc" title="跟款式里的服装工厂一样">${esc(state.se.doc.factory || "—")}</div></label>
      ${fld("单位", m.unit, textAttr(`${p}.unit`, "unit"), "套")}
      ${m.netUse === 1 ? "" : fld("每件用量", m.netUse, numAttr(`${p}.netUse`), "1")}
      <label><span>数量（${esc(ERP_CALC.BASIS[m.basis])}）</span><div class="in calc" data-c="${lp}.orderMat" data-f="int"></div></label>
      ${fld("单价", m.lines[0] ? to2(m.lines[0].price) : null, `${numAttr(`${lp}.price`)} ${FIX2}`, "0")}
      <label><span>总价</span><div class="in calc" data-c="${lp}.orderAmount" data-f="money"></div></label>
    </div>`;
}

/** 按钮：左 上移 / 下移；中 复制、批量添加、追加（一直有，有缺口时标「需追加」）；右 删除、保存（存上就收起） */
function matBodyHtml(m, i) {
  const labor = m.kind === "labor";
  const inner = labor ? laborBodyHtml(m, i) : m.kind === "fabric" ? fabricBodyHtml(m, i) : accessoryBodyHtml(m, i);
  const b = (cls, onclick, html) => `<button type="button" class="act-btn ${cls}" onclick="${onclick}">${html}</button>`;
  return `<div class="mat-body">${inner}${matPicHtml(m.id)}
    <div class="mat-acts">
      <span class="ma-g">${b("ghost", `A.seMatMove(${i},-1)`, `${icon("up")}上移`)}${b("ghost", `A.seMatMove(${i},1)`, `${icon("down")}下移`)}</span>
      <span class="ma-g">${b("o-blue", `A.seMatDup(${i})`, `${icon("copy")}复制`)}${labor ? "" : b("o-teal", `A.seMatBatch(${i})`, `${icon("plus")}批量添加`)}${
        labor ? "" : spAppendable(m, i) ? b("o-amber need", `A.seMatAppend(${i})`, `${icon("cart")}追加<span class="need-dot">需追加</span>`)
          : b("ghost", `A.seMatAppend(${i})`, `${icon("cart")}追加`)}</span>
      <span class="ma-g">${b("o-red", `A.seMatRemove(${i})`, `${icon("trash")}删除`)}${b("solid", "A.seMatSave()", `${icon("check")}保存`)}</span>
    </div></div>`;
}

/** 物料图：一条最多 6 张，只在展开修改时看得到，点开放大 */
const matPicHtml = (mid) => `<div class="mat-pic" id="mat-imgs-${esc(mid)}"><span class="mat-pic-l">图片</span><div class="mat-pics">${imgTilesHtml(mid)}</div></div>`;

function vStyleMaterials() {
  const se = state.se, d = se.doc;
  const add = (key, label) => `<button class="link-btn ed" onclick="A.seMatAdd('${key}')">＋ ${label}</button>`;
  const section = (title, kind, adds) => {
    const items = d.materials.map((m, i) => ({ m, i })).filter((x) => x.m.kind === kind);
    // 电脑上一张带表头的表：哪个数是什么看表头，不用每行都写「订料金额」
    const head = `<div class="mat-head" aria-hidden="true"><span>名称</span><span>${kind === "fabric" ? "使用部位" : kind === "labor" ? "品类" : `品类 · ${PART_LABEL[kind]}`}</span><span>${kind === "labor" ? "服装工厂" : "供应商"}</span>
      <span>数量按</span><span class="r">${kind === "labor" ? "数量" : "订料数"}</span><span class="r">单价</span><span class="r">${kind === "labor" ? "总价" : "订料金额"}</span><span></span></div>`;
    const gen = items.some(({ m }) => spPicked(m)) ? `<button type="button" class="btn mini ghost danger" onclick="A.seMatRemovePicked('${kind}')">删除</button>
      <button type="button" class="btn mini" onclick="A.sePoGen('${kind}')">生成采购合同</button>` : "";
    return `<section class="group mat-kind k-${kind}" id="se-mat-${kind}"><div class="group-title">${title}${items.length ? ` · ${items.length}` : ""}<span class="right">${gen}${adds}</span></div>
      ${items.length ? `<div class="card mat-tbl">${head}${items.map(({ m, i }) => `<div class="mat-card ${se.openMat === i ? "open" : ""}" id="mat-${i}">
          ${matSummaryHtml(m, i)}${se.openMat === i ? matBodyHtml(m, i) : ""}</div>`).join("")}</div>` : ""}</section>`;
  };
  return section("面料", "fabric", add("fabric", "面料"))
    + section("车缝辅料", "sewing", add("sewing", "辅料"))
    + section("包装辅料", "packing", add("packing", "包装"))
    + section("印绣花", "print", add("print", "印绣花"))
    + section("工费", "labor", add("labor-bag", "胶袋工费") + add("labor-box", "纸盒工费"))
    + `<div class="btn-row ed" style="padding:0 0 10px"><button class="btn ghost" onclick="A.seMatImport()">${icon("copy")}从别的货号复制物料</button></div>`;
}

function refreshMaterials(i) {
  seTouch();
  render();
  if (i !== undefined) {
    const el = $("mat-" + i);
    if (el && el.scrollIntoView) el.scrollIntoView({ block: "nearest" });
  }
}

/** 复制出来的物料把图也带过来：新物料先存上，服务器再照着复制。from = 从哪个货号，pairs = [[原物料 id, 新物料 id]] */
async function copyMatImages(from, pairs) {
  const se = state.se;
  try {
    if (!(await seFlush())) return toast(`物料图没复制过来：${(se.err && se.err.msg) || "还有修改没保存上"}`);
    const { materialImages } = await api("POST", `/styles/${se.id}/materials/images`, { from, pairs });
    const cur = state.se && state.se.id === se.id ? state.se : se; // 存的时候可能重新拉了一份
    for (const [, to] of pairs) {
      setImgs(cur, to, materialImages[to] || []);
      if (cur === state.se) repaintImages(to);
    }
  } catch (e) { toast((e && e.error) || "物料图没复制过来"); }
}

Object.assign(A, {
  /** 改了面料名称：门幅、克重还空着就带上次同名面料填的 */
  seFabSpec(i) {
    const m = state.se.doc.materials[i];
    const hit = m && ((state.lookups.suggest || {}).fabricSpec || {})[String(m.name || "").trim()];
    if (!hit || (m.width != null && m.gsm != null)) return;
    if (m.width == null) m.width = hit[0];
    if (m.gsm == null) m.gsm = hit[1];
    seTouch();
    render();
  },
  seMatOpen(i) {
    const se = state.se;
    se.openMat = se.openMat === i ? null : i;
    render();
  },

  /** 保存：等存上再收起卡片，存不上不收、说原因 */
  seMatSave() {
    return guard("se-mat-save", async () => {
      const se = state.se;
      if (!(await seFlush())) return toast((se.err && se.err.msg) || "还没保存上");
      se.openMat = null;
      render();
      sePrune();
    });
  },

  /** 素色 | 印花：只换颜色下拉 */
  seMatPrint(i, on) {
    const se = state.se;
    (se.matPrint || (se.matPrint = {}))[se.doc.materials[i].id] = on;
    render();
  },

  /** key：fabric / sewing / packing / print / labor-bag / labor-box */
  seMatAdd(key) {
    const d = state.se.doc;
    const [kind, pack] = key.split("-");
    d.materials.push(newMaterial(kind, d.colors, pack));
    state.se.openMat = d.materials.length - 1;
    refreshMaterials(state.se.openMat);
  },

  /** 单价、供应商改完（离开输入框）：同一个订单里别的货号有同一种物料（名称、改之前的供应商、单位一样；单价还要颜色一样）就问一声 */
  async seMatSync(el) {
    const old = el.dataset.old;
    el.dataset.old = el.value;
    const mm = /^materials\.(\d+)\.(?:supplier|lines\.(\d+)\.price)$/.exec(el.dataset.p || "");
    if (old === undefined || old === el.value || !mm) return;
    const se = state.se, m = se.doc.materials[mm[1]];
    const price = mm[2] !== undefined, l = price ? m.lines[mm[2]] : null;
    const r = parseInput(el);
    if (!m || !r.ok || !String(m.name || m.label || "").trim()) return;
    const body = { kind: m.kind, name: m.name, label: m.label, unit: m.unit, supplier: price ? m.supplier : old, color: l ? l.color : "",
      field: price ? "price" : "supplier", value: price ? r.v : String(r.v || "").trim() };
    let hit;
    try { hit = await api("POST", `/styles/${se.id}/materials/sync`, { ...body, dryRun: true }); } catch (e) { return; }
    if (!hit.styles.length) return;
    while (modalState) await new Promise((r) => setTimeout(r, 200)); // 上一个还没答：排着，不顶掉
    if (state.se !== se) return;
    const what = price ? `单价也一起改成 ${body.value === null ? "空" : priceText(body.value)}` : `供应商也一起改成「${body.value || "空"}」`;
    modal({
      title: "别的货号一起改？",
      body: `${hit.styles.map((s) => s.artNo).join("、")} 也有「${m.name || m.label}」${l && l.color ? `（${l.color}）` : ""}，${what}？`,
      okText: "一起改",
      onOk: async () => { const x = await api("POST", `/styles/${se.id}/materials/sync`, body); toast(`已改 ${x.count} 个货号`); },
    });
  },

  /** 改数量依据：会改变物料行的结构，要整页重画 */
  seMatSet(i, key, value) {
    const d = state.se.doc, m = d.materials[i];
    if (key === "basis" && value !== m.basis && inPo(m)) { render(); return toast("这条物料已经进了采购合同，先在采购合同里去掉再改数量按"); }
    if (key === "basis" && value !== m.basis) {
      const tpl = m.lines[0] || emptyLine(null);
      // 领料批次只留在第一行（不然每个色组各算一遍）；从按色组改成一行时各色组的批次合在一起，不丢
      m.lines = value === "color"
        ? d.colors.map((c, k) => ({ ...tpl, colorIdx: c.idx, batches: k ? [] : [...ERP_CALC.batchesOf(tpl)] }))
        : [{ ...tpl, colorIdx: null, batches: m.lines.flatMap((l) => ERP_CALC.batchesOf(l)) }];
      if (m.kind !== "sewing") Object.assign(m, costFlags(value));
    }
    m[key] = value;
    refreshMaterials(i);
  },

  /** 改了品类、名称：条形码、尺码贴一定按尺码订；胶袋条形码默认按分数 */
  seMatLabel(i) {
    const m = state.se.doc.materials[i];
    if (!m) return;
    const pack = ERP_CALC.packByDefault(m) && m.basis !== "pack" && !inPo(m);
    if (!pack && (m.bySize || !ERP_CALC.mustBySize(m))) return;
    m.bySize = true;
    if (pack) return A.seMatSet(i, "basis", "pack");
    refreshMaterials(i);
  },

  seMatFlag(i, key) {
    const m = state.se.doc.materials[i];
    m[key] = !m[key];
    refreshMaterials(i);
  },

  /** 四舍五入：没动过时按单位定（公斤、米留两位小数，个、套取整），点一下就记成跟现在相反的 */
  seMatRound(i) {
    const m = state.se.doc.materials[i];
    m.roundQty = !ERP_CALC.roundsToInt(m);
    refreshMaterials(i);
  },

  /** 某个颜色用不用这条物料 */
  seMatLine(i, colorIdx) {
    const m = state.se.doc.materials[i];
    const j = m.lines.findIndex((l) => l.colorIdx === colorIdx);
    if (j >= 0 && inPo({ lines: [m.lines[j]] }) && !lineOk) {
      return modal({ title: `VAR.${colorIdx} 不用「${matTitle(m)}」？`, danger: true, okText: "不用了",
        body: "这一行已经进了采购合同，它的入库、出库、库存会一起清掉。",
        onOk: () => { lineOk = true; try { A.seMatLine(i, colorIdx); } finally { lineOk = false; } } });
    }
    if (j >= 0) {
      m.lines.splice(j, 1);
    } else {
      // 照第一行起：辅料颜色多半一样就带上，面料每色不同要自己填
      const l = m.lines[0] ? freshLine(m.lines[0], colorIdx) : emptyLine(colorIdx, m.part);
      if (m.kind === "fabric") l.color = "";
      m.lines.push(l);
      m.lines.sort((a, b) => a.colorIdx - b.colorIdx);
    }
    refreshMaterials(i);
    if (j >= 0) sePrune();
  },

  seMatMove(i, dir) {
    const list = state.se.doc.materials;
    const kind = list[i].kind;
    // 在同一类里上下移
    let j = i + dir;
    while (j >= 0 && j < list.length && list[j].kind !== kind) j += dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    state.se.openMat = j;
    refreshMaterials(j);
  },

  seMatDup(i) {
    const list = state.se.doc.materials;
    const copy = { ...list[i], id: newId(), sizeSpecs: { ...list[i].sizeSpecs }, lines: list[i].lines.map((l) => freshLine(l, l.colorIdx)) };
    list.splice(i + 1, 0, copy);
    state.se.openMat = i + 1;
    refreshMaterials(i + 1);
    if (imgsOf(state.se, list[i].id).length) copyMatImages(state.se.id, [[list[i].id, copy.id]]);
  },

  seMatRemove(i) {
    const m = state.se.doc.materials[i];
    modal({ title: `删除「${matTitle(m)}」？`, danger: true, okText: "删除",
      body: inPo(m) ? "已经进了采购合同，它的入库、出库、库存会一起清掉。" : "",
      onOk: () => {
        state.se.doc.materials.splice(i, 1);
        state.se.openMat = null;
        refreshMaterials();
        sePrune();
      } });
  },

  /** 这一类勾了的一起删；已经进了采购合同的留着 */
  seMatRemovePicked(kind) {
    const d = state.se.doc;
    const picked = d.materials.filter((m) => m.kind === kind && spPicked(m));
    const del = picked.filter((m) => m.lines.every((l) => !l.poId));
    const kept = picked.length - del.length;
    if (!del.length) return toast("勾的都已经进了采购合同，删不了");
    modal({ title: `删除勾选的 ${del.length} 项？`, danger: true, okText: "删除",
      body: `${del.map(matTitle).join("、")}${kept ? `\n另有 ${kept} 项已经进了采购合同，不删。` : ""}`,
      onOk: () => {
        d.materials = d.materials.filter((m) => !del.includes(m));
        for (const m of del) delete state.se.poPick[m.id];
        state.se.openMat = null;
        refreshMaterials();
        sePrune();
      } });
  },

  /** 从同订单的另一个货号把勾的那几类物料复制过来（颜色按 VAR 编号对应） */
  async seMatImport() {
    const se = state.se;
    let list;
    try { list = (await api("GET", `/contracts/${se.doc.contractId}`)).styles.filter((s) => s.id !== se.id); }
    catch (e) { return toast((e && e.error) || "加载失败"); }
    if (!list.length) return toast("这个订单里没有别的货号");
    modal({
      title: "从哪个货号复制物料？",
      html: `<label class="m-field"><span>货号</span><select class="in" id="mi-src">${list.map((s) =>
        `<option value="${s.id}">${esc(s.artNo)} ${esc(s.modelNo || "")}</option>`).join("")}</select></label>
        <div class="m-field" role="group" aria-label="复制哪几类"><span>复制哪几类</span><div class="mi-kinds">${Object.entries(ERP_CALC.KINDS).map(([k, t]) =>
        `<label class="ex-opt"><input type="checkbox" name="mi-kind" value="${k}"><span>${t}</span></label>`).join("")}</div></div>`,
      okText: "复制",
      onOk: async () => {
        const kinds = [...$("mask").querySelectorAll("input[name=mi-kind]:checked")].map((x) => x.value);
        if (!kinds.length) { toast("先勾要复制哪几类"); return false; }
        const { style: src, materialImages } = await api("GET", `/styles/${$("mi-src").value}`);
        const list = src.materials.filter((m) => kinds.includes(m.kind));
        if (!list.length) { toast(`${src.artNo} 没有${kinds.map((k) => ERP_CALC.KINDS[k]).join("、")}`); return false; }
        const d = se.doc, pairs = [];
        for (const m of list) {
          const lines = m.basis === "color"
            ? d.colors.map((c) => { const l = m.lines.find((x) => x.colorIdx === c.idx); return l ? freshLine(l, c.idx) : emptyLine(c.idx, m.part); })
            : [freshLine(m.lines[0] || emptyLine(null), null)];
          const id = newId();
          d.materials.push({ ...m, id, lines });
          if (materialImages[m.id]) pairs.push([m.id, id]);
        }
        refreshMaterials();
        if (pairs.length) await copyMatImages(src.id, pairs);
        toast(`复制了 ${list.length} 条物料`);
      },
    });
  },
});
