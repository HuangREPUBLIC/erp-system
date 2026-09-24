"use strict";
// 把老 Excel「物料明细总表」解析成 StyleDoc：每个货号占 100 行（第 2、102、202… 行开始）。
// 录入格照原样取；订料单耗反算出损耗率、确认单耗/领料数跟默认规则一样的就留空，
// 这样导入后系统算出来的每个数都跟原表一致，以后改净单耗、数量也会跟着重算。
const { SIZES, FIRST_SIZE_COLUMN } = require("../../shared/sizes");
const { defaultLossRate, defaultConfirmUse, orderUseOf } = require("../../shared/calc");
const { DEFAULT_PACKINGS } = require("../domain/default-packings");

const BLOCK = 100;
const KIND_OF = { 面料: "fabric", 车缝辅料: "sewing", 包装辅料: "packing", 印绣花: "print", 胶袋工费: "labor", 纸盒工费: "labor" };
// 模板里 6 种分数在右半边的起始行（相对货号起始行）
const PACKING_OFFSETS = [4, 8, 12, 20, 24, 28];
const MATERIAL_ROWS = [10, 97]; // 物料从第 11 行到第 98 行（相对偏移 10..97），后面两行是决算
const BY_SIZE_ROWS = [51, 58]; // 右半边「主标/尺码号」按码订货的几行

const colNo = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const round6 = (x) => Math.round(x * 1e6) / 1e6;

function createReader(rows) {
  const cell = (r, col) => {
    const row = rows.get(r);
    return (row && row.get(typeof col === "string" ? colNo(col) : col)) || null;
  };
  const val = (r, col) => (cell(r, col) || {}).v ?? null;
  const formula = (r, col) => (cell(r, col) || {}).f || null;
  const num = (r, col) => {
    const v = val(r, col);
    if (typeof v === "number") return v;
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
    return null;
  };
  // 嵌入图片公式读出来是 "=DISPIMG(...)"，当空
  const str = (r, col) => {
    const v = val(r, col);
    if (v === null || v === 0) return "";
    const s = String(v).trim();
    return s.startsWith("=DISPIMG") ? "" : s;
  };
  return { val, formula, num, str };
}

function parseBlock(R, s, warnings) {
  const artNo = R.str(s, "C");
  const warn = (msg) => warnings.push(`${artNo}：${msg}`);
  const sizeCol = (size) => FIRST_SIZE_COLUMN + SIZES.indexOf(size);
  const sizeRow = (r) => {
    const out = {};
    for (const size of SIZES) {
      const v = R.num(r, sizeCol(size));
      if (v) out[size] = v;
    }
    return out;
  };

  // 色组：名称在 S 列第 7–10 行，配比在右半边第 1–4 行，加裁 = 出运数 − 订单数
  const raw = [1, 2, 3, 4].map((k) => ({
    idx: k,
    name: R.str(s + 5 + k, "S"),
    ratio: sizeRow(s + k - 1),
    extraCut: Math.round((R.num(s + 5 + k, "AA") || 0) - (R.num(s + 5 + k, "Z") || 0)),
  }));
  const usedIdx = raw.filter((c) => c.name || Object.keys(c.ratio).length).map((c) => c.idx);
  const colorCount = usedIdx.length ? Math.max(...usedIdx) : 0;
  const colors = raw.slice(0, colorCount);
  for (const c of colors) {
    if (!c.name && !Object.keys(c.ratio).length) warn(`VAR.${c.idx} 是空的`);
    if (c.extraCut < 0) {
      warn(`VAR.${c.idx} 出运数比订单数少，加裁数按 0 处理`);
      c.extraCut = 0;
    }
  }

  // 分数：正配取目标件数（第 5、6 行 R 列：胶袋正配、纸盒正配），非正配取右半边手填的每色每码
  const targets = { bag: R.num(s + 4, "R") || 0, box: R.num(s + 5, "R") || 0 };
  const packings = DEFAULT_PACKINGS.map((p, i) => {
    const qty = {};
    if (p.mode === "free") {
      for (const c of colors) {
        const row = sizeRow(s + PACKING_OFFSETS[i] + c.idx - 1);
        if (Object.keys(row).length) qty[c.idx] = row;
      }
    }
    return { ...p, target: p.mode === "ratio" ? targets[p.pack] : 0, qty };
  });

  const usedSizes = new Set();
  for (const c of colors) Object.keys(c.ratio).forEach((x) => usedSizes.add(x));
  for (const p of packings) for (const row of Object.values(p.qty)) Object.keys(row).forEach((x) => usedSizes.add(x));
  const sizes = SIZES.filter((x) => usedSizes.has(x));

  const basisQty = { all: R.num(s + 3, "Z"), bag: R.num(s + 4, "Z"), box: R.num(s + 5, "Z") };
  const materials = parseMaterials(R, s, colors, basisQty, warn);
  markBySize(R, s, sizes, materials, sizeCol);

  // 面料成分：洗标那行的「门幅」格里写的是成分文字（唛头表 FABRIC MATERIAL 引用它）
  let composition = "";
  for (let r = s + MATERIAL_ROWS[0]; r <= s + MATERIAL_ROWS[1]; r++) {
    const t = R.str(r, "T");
    if (t && R.num(r, "T") === null && /洗|成分/.test(R.str(r, "M"))) { composition = t; break; }
  }

  return {
    seq: R.num(s, "A"),
    category: R.str(s, "B"), artNo, modelNo: R.str(s, "D"), modelName: R.str(s, "E"),
    fabricDesc: R.str(s, "F"), factory: R.str(s, "G"),
    patternMaker: R.str(s, "J") === "板师" ? R.str(s, "O") : "",
    composition, sizes, colors, packings,
    materials: materials.map(({ rows: _rows, ...m }, i) => ({ ...m, seq: i + 1 })),
  };
}

/** 按什么数量算：R 列写着 VAR.n 就是按色组；否则看 Z 列公式引用了哪一行；公式读不到就按数值对 */
function basisOf(R, r, s, basisQty) {
  const m = /^VAR\.(\d)$/.exec(R.str(r, "R"));
  if (m) return { basis: "color", colorIdx: Number(m[1]) };
  const f = /^Z(\d+)$/.exec(R.formula(r, "Z") || "");
  if (f) {
    const off = Number(f[1]) - s;
    if (off === 3) return { basis: "all" };
    if (off === 4) return { basis: "bag" };
    if (off === 5) return { basis: "box" };
    if (off >= 6 && off <= 9) return { basis: "color", colorIdx: off - 5 };
  }
  const z = R.num(r, "Z");
  if (z !== null && z === basisQty.box && z !== basisQty.all) return { basis: "box" };
  if (z !== null && z === basisQty.bag && z !== basisQty.all) return { basis: "bag" };
  return { basis: "all" };
}

function parseMaterials(R, s, colors, basisQty, warn) {
  const groups = [];
  const byKey = new Map();
  for (let r = s + MATERIAL_ROWS[0]; r <= s + MATERIAL_ROWS[1]; r++) {
    const jLabel = R.str(r, "J");
    const name = R.str(r, "P");
    const price = R.num(r, "Q");
    if (!name && price === null && !R.num(r, "AE")) continue; // 模板里的空行（领料格是公式算出的 0）
    const kind = KIND_OF[jLabel];
    if (!kind) {
      warn(`第 ${r} 行的类别「${jLabel}」认不出来，这行没导入`);
      continue;
    }
    const { basis, colorIdx } = basisOf(R, r, s, basisQty);
    if (basis === "color" && colorIdx > colors.length) {
      warn(`第 ${r} 行用到了空的色组 VAR.${colorIdx}，这行没导入`);
      continue;
    }

    const common = {
      kind, purchaseNo: R.str(r, "K"), part: R.str(r, "N"), supplier: R.str(r, "O"), name, unit: R.str(r, "Y"),
      width: R.num(r, "T"), gsm: R.num(r, "U"), netUse: R.num(r, "V"), basis,
    };
    // 损耗率由订料单耗反算：面料 W = V×T×U/1000×(1+损耗)，其余 W = V×(1+损耗)
    const W = R.num(r, "W");
    const base = kind === "fabric" ? (common.netUse || 0) * (common.width || 0) * (common.gsm || 0) / 1000 : common.netUse || 0;
    let lossRate = base > 0 && W !== null ? round6(W / base - 1) : defaultLossRate(kind);
    if (lossRate < 0) {
      warn(`第 ${r} 行订料单耗比净单耗还小，损耗率按 0 处理`);
      lossRate = 0;
    }
    common.lossRate = lossRate;
    const X = R.num(r, "X");
    const dflt = defaultConfirmUse(common, orderUseOf(common));
    common.confirmUse = X !== null && Math.abs(X - dflt) > 1e-9 ? X : null;

    // 领料数：正好等于默认规则的值（面料/辅料 = 订料数 AC，包装/印花 = 用料数 AD）就留空，以后跟着数量自动变。
    // 按数值比而不看公式：WPS 的共享公式在子格子里读不到原公式。
    let picked = R.num(r, "AE");
    const defaultCol = kind === "packing" || kind === "print" ? "AD" : "AC";
    const dfltPicked = R.num(r, defaultCol);
    if (picked !== null && dfltPicked !== null && Math.abs(picked - dfltPicked) < 1e-9) picked = null;
    if (kind === "labor" && !picked) picked = null;

    const extraFee = R.num(r, "AG");
    if (extraFee !== null && extraFee < 0) {
      warn(`物料「${name || jLabel}」${colorIdx ? `VAR.${colorIdx} ` : ""}附加费用是负数（${extraFee}），手动保存时不允许，请核对改正`);
    }
    const line = {
      colorIdx: basis === "color" ? colorIdx : null, color: R.str(r, "S"), shade: R.str(r, "M"),
      price, bolts: R.num(r, "L"), picked, extraFee,
    };
    const inBag = R.str(r, "H") === "P";
    const inBox = R.str(r, "I") === "B";

    // 按色组的物料：共用信息一样的几行合成一条物料（面料的色系按色组不同，不算共用）
    const key = JSON.stringify([common, kind === "fabric" ? "" : line.shade]);
    let g = basis === "color" ? byKey.get(key) : null;
    if (!g || g.lines.some((l) => l.colorIdx === line.colorIdx)) {
      g = { ...common, label: "", inBagCost: false, inBoxCost: false, bySize: false, lines: [], rows: [] };
      groups.push(g);
      if (basis === "color") byKey.set(key, g);
    }
    g.lines.push(line);
    g.rows.push(r);
    g.inBagCost = g.inBagCost || inBag;
    g.inBoxCost = g.inBoxCost || inBox;
  }

  // 「品类/色系」：面料按色组存色系；其余几行一样就当品类
  for (const g of groups) {
    g.lines.sort((a, b) => (a.colorIdx || 0) - (b.colorIdx || 0));
    const shades = new Set(g.lines.map((l) => l.shade));
    if (g.kind !== "fabric" && shades.size === 1) {
      g.label = g.lines[0].shade;
      for (const l of g.lines) l.shade = "";
    }
  }
  return groups;
}

/** 按码订货的物料：右半边「主标/尺码号」行的公式是「某色订单数 × W某行」，引用到的就是 */
function markBySize(R, s, sizes, materials, sizeCol) {
  const refRows = new Set();
  for (let r = s + BY_SIZE_ROWS[0]; r <= s + BY_SIZE_ROWS[1]; r++) {
    for (const size of sizes) {
      const m = /\*W(\d+)$/.exec(R.formula(r, sizeCol(size)) || "");
      if (m) refRows.add(Number(m[1]));
    }
  }
  for (const g of materials) {
    if (g.basis !== "color") continue;
    g.bySize = refRows.size ? g.rows.some((r) => refRows.has(r)) : /主标|尺码/.test(g.label);
  }
}

/**
 * @param {{ header: Map, rows: Map }} book workbook-reader 读出的内容
 * @returns {{ styles: object[], warnings: string[] }}
 */
function parseMasterSheet({ header, rows }) {
  const warnings = [];
  // 尺码列跟模板对一下，不一样就提醒（仍按位置读）
  const mismatch = SIZES.filter((size, i) => {
    const h = header.get(FIRST_SIZE_COLUMN + i);
    return h && String(h.v) !== size;
  });
  if (mismatch.length) warnings.push(`总表的尺码列跟模板不一样（${mismatch.join("、")}），按位置读取，请核对`);

  const R = createReader(rows);
  const starts = [...new Set([...rows.keys()].map((r) => 2 + Math.floor((r - 2) / BLOCK) * BLOCK))].sort((a, b) => a - b);
  const styles = starts.filter((s) => R.str(s, "C")).map((s) => parseBlock(R, s, warnings));
  return { styles, warnings };
}

module.exports = { parseMasterSheet };
