"use strict";
// 把老 Excel「物料明细总表」解析成 StyleDoc：一个货号一块（模板每块 100 行，别人的表行数可以不一样，按货号变了分块）。
// 列按第 1 行表头的文字找（别人删列、加列、挪列都认），没有表头照模板的位置。
// 录入格照原样取；订料单耗反算出损耗率、确认单耗/领料数跟默认规则一样的就留空，
// 这样导入后系统算出来的每个数都跟原表一致，以后改净单耗、数量也会跟着重算。
const { SIZES, FIRST_SIZE_COLUMN } = require("../../shared/sizes");
const { colNo } = require("../sheets/common");
const ZH_COL = 299; // 色组的中文颜色：老模板没有这一格，李娜表导入时放在用不到的列（S 列是意大利颜色）
const { defaultLossRate, defaultConfirmUse, orderUseOf, byLength, mustBySize, packByDefault } = require("../../shared/calc");
const { computeQuantities } = require("../../shared/calc/quantities");
const { DEFAULT_PACKINGS } = require("../domain/default-packings");

const BLOCK = 100;
const KIND_OF = { 面料: "fabric", 车缝辅料: "sewing", 包装辅料: "packing", 印绣花: "print", 胶袋工费: "labor", 纸盒工费: "labor" };
// 模板里 6 种分数在右半边的起始行（相对货号起始行）
const PACKING_OFFSETS = [4, 8, 12, 20, 24, 28];
const MATERIAL_ROWS = [10, 97]; // 物料从第 11 行到第 98 行（相对偏移 10..97），后面两行是决算
const BY_SIZE_ROWS = [51, 58]; // 右半边「主标/尺码号」按码订货的几行

// 模板各列的表头（同名的「色组」左边一个是物料的、右边一个是分数的，按出现顺序认）
const HEADERS = {
  A: "序号", B: "类别", C: "货号", D: "款式号", E: "款式", F: "面料描述", G: "排产工厂", H: "胶袋决算", I: "纸盒决算",
  J: "标签", K: "采购合同号", L: "面料实发匹数", M: "面料色系/面料类别/物料品类", N: "使用部位", O: "供应商",
  P: "物料名称", Q: "物料单价", R: "色组", S: "物料颜色", T: "面料门幅", U: "面料克重", V: "净单耗", W: "订料单耗",
  X: "确认单耗", Y: "单位", Z: "订单数", AA: "出运数", AC: "订料数", AD: "用料数", AE: "领料数", AG: "附加费用",
  AM: "色组", AN: "颜色", AO: "后缀",
};
const bare = (v) => String(v ?? "").replace(/\s+/g, "");
/** 表头上的尺码 → 系统里的写法：「3 换行 98cm」只留 3 */
const sizeText = (v) => bare(String(v ?? "").replace(/\n[^\S\n]*\d+\s*cm\s*$/i, ""));
/** 标准 27 码以外的，像不像尺码：6、7、S/M、54\4XL… */
const looksLikeSize = (t) => /^(\d{1,2}(\\\d*X*[SML])?|\d*X*[SML]\+?(\/\d*X*[SML])?)$/i.test(t);
const letterOf = (n) => { let s = ""; for (; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

/** 表头 → { cols: 模板列字母 → 实际列号（没有这列是 null）, sizes: 尺码 → 列号, own: 有没有标准码以外的尺码, dups: 同一个尺码又写一列的 [列号, 第一列], extra: 认不出的 [字, 列号] }；表头里没有「货号」返回 null（照模板位置） */
function headerLayout(header) {
  const cells = [...header].sort((a, b) => a[0] - b[0]).map(([c, x]) => [c, bare(x.v)]);
  if (!cells.some(([, t]) => t === "货号")) return null;
  const cols = new Map(Object.entries(HEADERS).map(([letter, text]) => {
    const hit = cells.find(([, t]) => t === text);
    return [letter, hit ? hit[0] : null];
  }));
  // 两个「色组」：「物料颜色」左边的是物料的，右边的是分数的
  const color = cols.get("S");
  const groups = cells.filter(([, t]) => t === "色组").map(([c]) => c);
  cols.set("R", color ? groups.find((c) => c < color) ?? null : groups[0] ?? null);
  cols.set("AM", color ? groups.find((c) => c > color) ?? null : groups[1] ?? null);
  // 模板没有的「规格」列（胶袋、纸盒尺寸之类）：接在物料名称后面，跟按尺码订的写法一样
  const spec = cells.find(([, t]) => t === "规格");
  cols.set("规格", spec ? spec[0] : null);
  // 尺码在「后缀」后面，到「合计」为止；「箱数」不算
  const sizes = new Map();
  const extra = [], dups = [];
  let own = false;
  for (const [c, t0] of cells) {
    if (cols.get("AO") === null || c <= cols.get("AO") || t0 === "箱数" || !t0) continue;
    if (t0 === "合计") break;
    const t = sizeText(header.get(c).v), std = SIZES.includes(t);
    if (!std && !looksLikeSize(t)) { extra.push([t0, c]); continue; }
    if (sizes.has(t)) { dups.push([c, sizes.get(t)]); continue; }
    sizes.set(t, c);
    if (!std) own = true;
  }
  const missing = ["C", "J", "O", "P", "Q", "R", "S", "V", "Y", "AM", "AO"].filter((l) => !cols.get(l)).map((l) => HEADERS[l]);
  return { cols, sizes, own, dups, extra, missing };
}

const round6 = (x) => Math.round(x * 1e6) / 1e6;
/** 物料最后一行：读到「胶袋决算」那行前面（本系统导出时物料多会把一个货号撑过 100 行）；找不到按模板的第 98 行，不超过下一个货号 */
function materialEnd(R, s, stop) {
  for (let r = s + MATERIAL_ROWS[0]; r < stop; r++) if (R.str(r, "J") === "胶袋决算") return r - 1;
  return Math.min(s + MATERIAL_ROWS[1], stop - 1);
}

function createReader(rows, layout, all = SIZES, sizeOrder = null) {
  const colOf = (col) => (typeof col !== "string" ? col : layout ? layout.cols.get(col) : /^[A-Z]+$/.test(col) ? colNo(col) : null);
  const cell = (r, col) => {
    const row = rows.get(r);
    const c = colOf(col);
    return (row && c && row.get(c)) || null;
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
  /** 这一行里所有嵌入图片的 ID（=DISPIMG("ID_xxx",1)），按列从左到右 */
  const pics = (r) => [...(rows.get(r) || new Map())].sort((a, b) => a[0] - b[0])
    .map(([, c]) => (/DISPIMG\(\s*"(ID_[0-9A-Za-z]+)"/.exec(`${c.f || ""} ${c.v ?? ""}`) || [])[1]).filter(Boolean);
  return {
    val, formula, num, str, pics,
    has: (col) => !!colOf(col),
    letter: (col) => letterOf(colOf(col)),
    sizeCol: (size) => (layout && layout.sizes.size ? layout.sizes.get(size) : FIRST_SIZE_COLUMN + all.indexOf(size)),
    all: layout && layout.own ? [...layout.sizes.keys()] : all, // 认的尺码：标准 27 码 + 李娜表里多出来的；总表表头有别的尺码（6、7…）照表头的顺序
    own: !!layout && layout.own,
    orderOf: (art) => (sizeOrder && sizeOrder.get(art)) || null,
  };
}

function parseBlock(R, s, stop, warnings) {
  const artNo = R.str(s, "C");
  const warn = (msg) => warnings.push(`${artNo}：${msg}`);
  // 系统导出的总表里超过 4 个色组的货号，表头多出「5组订单」等行，跟老模板的位置对不上，读了数会错
  if (/^\d+组订单$/.test(R.str(s + 10, "J"))) {
    warn("色组超过 4 个，跟老表格式对不上，这个货号没导入");
    return null;
  }
  const sizeCol = R.sizeCol;
  // 件数要整数：公式算出来的 33.000000000000007 直接取整，真有小数的取整并提示
  const whole = (r, col, what) => {
    const v = R.num(r, col) || 0, n = Math.round(v);
    if (Math.abs(n - v) > 1e-6) warn(`第 ${r} 行${what}是 ${v}，按 ${n} 导入`);
    return n;
  };
  const sizeRow = (r) => {
    const out = {};
    for (const size of R.all) {
      if (!sizeCol(size)) continue;
      const v = whole(r, sizeCol(size), ` ${size} 码`);
      if (v) out[size] = v;
    }
    return out;
  };

  // 色组：名称在 S 列第 7–10 行，配比在右半边第 1–4 行，加裁 = 出运数 − 订单数
  const raw = [1, 2, 3, 4].map((k) => ({
    idx: k,
    name: R.str(s + 5 + k, "S"),
    nameZh: R.str(s + 5 + k, ZH_COL),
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
  const targets = { bag: whole(s + 4, "R", "正配件数"), box: whole(s + 5, "R", "正配件数") };
  // 右半边 AO 是分数名、AM 是「VAR.n：」：按名字找 VAR.1 那行（本系统导出的分数顺序、个数会变），找不到按模板的位置
  const packingRow = new Map();
  for (let r = s; r < stop; r++) if (R.str(r, "AM") === "VAR.1：" && !packingRow.has(R.str(r, "AO"))) packingRow.set(R.str(r, "AO"), r);
  // 模板的那个位置写着别的（系统导出的表没有希腊这两种时，那里是「…总数」）：这种分数表里没有
  const byPlace = (r) => { const label = R.str(r, "AO"); return /总数$/.test(label) || DEFAULT_PACKINGS.some((x) => x.name === label) ? null : r; };
  const packings = DEFAULT_PACKINGS.map((p, i) => {
    const qty = {};
    const first = p.mode === "free" ? packingRow.get(p.name) ?? byPlace(s + PACKING_OFFSETS[i]) : null;
    if (first !== null) {
      for (const c of colors) {
        const row = sizeRow(first + c.idx - 1);
        if (Object.keys(row).length) qty[c.idx] = row;
      }
    }
    return { ...p, target: p.mode === "ratio" ? targets[p.pack] : 0, qty };
  });

  const usedSizes = new Set();
  for (const c of colors) Object.keys(c.ratio).forEach((x) => usedSizes.add(x));
  for (const p of packings) for (const row of Object.values(p.qty)) Object.keys(row).forEach((x) => usedSizes.add(x));
  const sizes = (R.orderOf(artNo) || R.all).filter((x) => usedSizes.has(x)); // 李娜表照分数表上的顺序
  // 系统导出的总表把 27 码以外的接在后面：都是数字开头的（8、10、12…）按大小排回来
  if (R.own && sizes.every((x) => /^\d/.test(x))) sizes.sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
  extraCutToCut({ sizes, colors, packings });

  const basisQty = { all: R.num(s + 3, "Z"), bag: R.num(s + 4, "Z"), box: R.num(s + 5, "Z"), pack: computeQuantities({ sizes, colors, packings }).basis.pack.order };
  const materials = parseMaterials(R, s, stop, colors, basisQty, warn);
  markBySize(R, s, sizes, materials, sizeCol);

  // 面料成分：洗标那行的「门幅」格里写的是成分文字（唛头表 FABRIC MATERIAL 引用它）
  let composition = "";
  for (let r = s + MATERIAL_ROWS[0], end = materialEnd(R, s, stop); r <= end; r++) {
    const t = R.str(r, "T");
    if (t && R.num(r, "T") === null && /洗|成分/.test(R.str(r, "M"))) { composition = t; break; }
  }

  return {
    seq: R.num(s, "A"),
    category: R.str(s, "B"), artNo, modelNo: R.str(s, "D"), modelName: R.str(s, "E"),
    fabricDesc: R.str(s, "F"), factory: R.str(s, "G"),
    patternMaker: R.str(s, "J") === "板师" ? R.str(s, "O") : "",
    composition, sizes, colors, packings,
    pics: [...new Set(R.pics(s))], // 货号第一行（板师那行）的图是款式图
    materials: materials.map(({ rows, handFilled: _h, ...m }, i) => ({ ...m, seq: i + 1, pics: [...new Set(rows.flatMap(R.pics))] })),
  };
}

/**
 * 老表的加裁（每色一个数 = 出运数 − 订单数）系统里不单列了，放进「实裁」：跟 Excel 一样算在胶袋上，
 * 第一种有这色件数的胶袋分数（没有就第一种有件数的分数），按各码件数比例分，取整差的几件给小数最大的码；出运数、用料、决算跟老表一样。
 */
function extraCutToCut(doc) {
  const q = computeQuantities(doc);
  const total = (row) => doc.sizes.reduce((t, s) => t + row[s], 0);
  for (const c of doc.colors) {
    const extra = c.extraCut || 0;
    delete c.extraCut;
    const has = (p) => total(p.qty[c.idx]) > 0;
    let k = q.packings.findIndex((p) => p.pack === "bag" && has(p));
    if (k < 0) k = q.packings.findIndex(has);
    if (extra <= 0 || k < 0) continue;
    const row = q.packings[k].qty[c.idx], sum = total(row);
    const parts = doc.sizes.map((s) => ({ s, x: (extra * row[s]) / sum, n: Math.floor((extra * row[s]) / sum) }));
    let left = extra - parts.reduce((t, p) => t + p.n, 0);
    for (const x of [...parts].sort((a, b) => b.x - b.n - (a.x - a.n))) if (left > 0) { x.n++; left--; }
    const pk = doc.packings[k];
    pk.inQty = { ...pk.inQty, [c.idx]: Object.fromEntries(parts.filter((x) => x.n).map((x) => [x.s, row[x.s] + x.n])) };
  }
  return doc;
}

/** 按什么数量算：R 列写着 VAR.n 就是按色组；否则看 Z 列公式引用了哪一行；公式读不到就按数值对 */
function basisOf(R, r, s, basisQty) {
  const m = /^VAR\.(\d)$/.exec(R.str(r, "R"));
  if (m) return { basis: "color", colorIdx: Number(m[1]) };
  const f = R.has("Z") && new RegExp(`^${R.letter("Z")}(\\d+)$`).exec(R.formula(r, "Z") || "");
  if (f) {
    const off = Number(f[1]) - s;
    if (off === 3) return { basis: "all" };
    if (off === 4) return { basis: "bag" };
    if (off === 5) return { basis: "box" };
    if (off >= 6 && off <= 9) return { basis: "color", colorIdx: off - 5 };
  }
  const z = R.num(r, "Z");
  const bag = R.str(r, "H") === "P", box = R.str(r, "I") === "B"; // 只有纸盒（或只有胶袋）的货号跟全部一样多，看 P/B 标记
  if (z !== null && z === basisQty.box && (z !== basisQty.all || (box && !bag))) return { basis: "box" };
  if (z !== null && z === basisQty.bag && (z !== basisQty.all || (bag && !box))) return { basis: "bag" };
  if (z && z === basisQty.pack && z !== basisQty.all) return { basis: "pack" }; // 卡扣、图片吊牌：按箱数
  // 照导入模板手填的表没有公式和订单数：看类别（胶袋/纸盒工费）和 P/B 标记
  if (z === null) {
    if (R.str(r, "J") === "胶袋工费" || (bag && !box)) return { basis: "bag" };
    if (R.str(r, "J") === "纸盒工费" || (box && !bag)) return { basis: "box" };
  }
  return { basis: "all" };
}

function parseMaterials(R, s, stop, colors, basisQty, warn) {
  const groups = [];
  const byKey = new Map();
  for (let r = s + MATERIAL_ROWS[0], end = materialEnd(R, s, stop); r <= end; r++) {
    const jLabel = R.str(r, "J");
    // 这几格系统不收负数，一格负的会让整个文件都导不进：空着，提示一句
    const pos = (col, what) => {
      const v = R.num(r, col);
      if (v === null || v >= 0) return v;
      warn(`第 ${r} 行${what}是 ${v}，不能是负数，这格没导入`);
      return null;
    };
    const spec = R.str(r, "规格");
    const name = spec && !R.str(r, "P").includes(spec) ? R.str(r, "P") + spec : R.str(r, "P");
    const price = pos("Q", "单价");
    // 没有印绣花的货号，原表写一行「无」「*****」占位
    if (name === "无" && !R.str(r, "M") && !price && !R.num(r, "AE") && !R.num(r, "AG")) continue;
    if (!name && price === null && !R.num(r, "AE")) continue; // 模板里的空行（领料格是公式算出的 0）
    const kind = KIND_OF[jLabel];
    if (!kind) {
      warn(`第 ${r} 行的类别「${jLabel}」认不出来，这行没导入`);
      continue;
    }
    let { basis, colorIdx } = basisOf(R, r, s, basisQty);
    const inBag = R.str(r, "H") === "P";
    const inBox = R.str(r, "I") === "B";
    // 只有胶袋（或只有纸盒）的货号，胶袋订单数 = 全部，按数认会认成全部：工费看 P/B 标记
    if (kind === "labor" && basis === "all" && inBag !== inBox) basis = inBag ? "bag" : "box";
    if (basis === "color" && colorIdx > colors.length) {
      warn(`第 ${r} 行用到了空的色组 VAR.${colorIdx}，这行没导入`);
      continue;
    }

    // 损耗率由订料单耗反算：面料 W = V×T×U/1000×(1+损耗)，其余（含按米、码订的面料）W = V×(1+损耗)
    const W = R.num(r, "W");
    // 照导入模板手填的行没有公式算出的订料单耗、订单数；工费每件用量没填就是 1（每件一份工钱）
    const handFilled = W === null && R.num(r, "Z") === null;
    const V = pos("V", "净单耗");
    const common = {
      kind, purchaseNo: R.str(r, "K"), part: R.str(r, "N"), supplier: R.str(r, "O"), name, unit: R.str(r, "Y"),
      width: pos("T", "门幅"), gsm: pos("U", "克重"), netUse: V === null && handFilled && kind === "labor" ? 1 : V, basis,
    };
    const base = orderUseOf({ ...common, lossRate: 0 });
    let lossRate = base > 0 && W ? round6(W / base - 1) : defaultLossRate(kind);
    // 按米、码订的，老表的订料单耗可能也乘了门幅 × 克重 ÷ 1000（公斤的公式）：反算出来不像损耗（0–30%）就按乘过的算
    if (byLength(common) && base > 0 && W && (lossRate < 0 || lossRate > 0.3)) {
      const old = round6((W * 1000) / (base * common.width * common.gsm) - 1);
      if (old >= 0 && old <= 0.3) lossRate = old;
    }
    if (lossRate < 0) {
      warn(`第 ${r} 行订料单耗比净单耗还小，损耗率按 0 处理`);
      lossRate = 0;
    }
    common.lossRate = lossRate;
    const X = pos("X", "确认单耗");
    if (kind === "fabric") {
      const dflt = defaultConfirmUse(common, orderUseOf(common));
      common.confirmUse = X !== null && Math.abs(X - dflt) > 1e-9 ? X : null;
    } else { // 只有面料有确认单耗；别的每件用量没填、表里有确认单耗就拿它反算（车缝辅料默认 = 每件用量 × 1.1）
      common.confirmUse = null;
      if (common.netUse === null && X !== null) common.netUse = round6(kind === "sewing" ? X / 1.1 : X);
    }

    // 领料数：正好等于默认规则的值（面料/辅料 = 订料数 AC，包装/印花 = 用料数 AD）就留空，以后跟着数量自动变。
    // 按数值比而不看公式：WPS 的共享公式在子格子里读不到原公式。
    let picked = pos("AE", "领料数");
    const defaultCol = kind === "packing" || kind === "print" ? "AD" : "AC";
    const dfltPicked = R.num(r, defaultCol);
    if (picked !== null && dfltPicked !== null && Math.abs(picked - dfltPicked) < 1e-9) picked = null;
    if (kind === "labor" && !picked) picked = null;

    const line = {
      colorIdx: basis === "color" ? colorIdx : null, color: R.str(r, "S"), shade: R.str(r, "M"),
      price, bolts: pos("L", "实发匹数"), picked, fee: R.num(r, "AG"), feeNote: "", // 附加费用记在物料行（单价后面），不进出库批次
    };

    // 按色组的物料：共用信息一样的几行合成一条物料（面料的色系按色组不同，不算共用）
    const key = JSON.stringify([common, kind === "fabric" ? "" : line.shade]);
    let g = basis === "color" ? byKey.get(key) : null;
    if (!g || g.lines.some((l) => l.colorIdx === line.colorIdx)) {
      g = { ...common, label: "", inBagCost: false, inBoxCost: false, bySize: false, lines: [], rows: [], handFilled: true };
      groups.push(g);
      if (basis === "color") byKey.set(key, g);
    }
    g.lines.push(line);
    g.rows.push(r);
    g.inBagCost = g.inBagCost || inBag;
    g.inBoxCost = g.inBoxCost || inBox;
    g.handFilled = g.handFilled && handFilled;
  }

  // 「品类/色系」：面料按色组存色系；其余几行一样就当品类。
  // 照模板手填、包装/印花/工费 P/B 都没标的：按数量依据算进胶袋/纸盒决算（老表里没标的是故意不算，照原样）
  for (const g of groups) {
    // 删掉了「胶袋决算 / 纸盒决算」两列的表也一样（P/B 标记没地方写）
    if ((g.handFilled || !R.has("H")) && ["packing", "print", "labor"].includes(g.kind) && !g.inBagCost && !g.inBoxCost) {
      g.inBagCost = g.basis !== "box";
      g.inBoxCost = g.basis !== "bag";
    }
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
  const ref = R.has("W") && new RegExp(`\\*${R.letter("W")}(\\d+)$`);
  for (let r = s + BY_SIZE_ROWS[0]; ref && r <= s + BY_SIZE_ROWS[1]; r++) {
    for (const size of sizes) {
      const m = ref.exec(R.formula(r, sizeCol(size)) || "");
      if (m) refRows.add(Number(m[1]));
    }
  }
  for (const g of materials) {
    if (g.basis !== "color" && packByDefault(g)) Object.assign(g, { basis: "pack", bySize: true, inBagCost: true, inBoxCost: true });
    else if (mustBySize(g)) g.bySize = true;
    else if (g.basis === "color") g.bySize = refRows.size ? g.rows.some((r) => refRows.has(r)) : /主标|尺码/.test(g.label);
  }
}

/**
 * @param {{ header: Map, rows: Map }} book workbook-reader 读出的内容
 * @returns {{ styles: object[], warnings: string[] }}
 */
function parseMasterSheet({ header, rows, sizes: extra = [], sizeOrder = null }) {
  const warnings = [];
  const layout = headerLayout(header);
  if (layout && layout.missing.length) warnings.push(`总表第 1 行找不到这几列：${layout.missing.join("、")}（表头要跟模板写得一样），这几项没导入`);
  // 「3」和「3 换行 98cm」两列都有：第一列空着的格用另一列的
  for (const [c, to] of layout ? layout.dups : []) {
    for (const row of rows.values()) if (row.has(c) && Number(row.get(c).v) && !(row.has(to) && Number(row.get(to).v))) row.set(to, row.get(c));
  }
  // 认不出、又真填了数的尺码列才提示
  const lost = layout ? layout.extra.filter(([, c]) => [...rows.values()].some((row) => row.has(c) && Number(row.get(c).v) > 0)).map(([t]) => t) : [];
  if (lost.length) warnings.push(`总表里有认不出的尺码（${lost.join("、")}），这些尺码的配比和数量没导入，导入后请在系统里补上`);
  const R = createReader(rows, layout, [...SIZES, ...extra], sizeOrder);
  // 货号换了（或「标签」是「板师」）就是下一个货号；货号格空着的行算上一个货号的（照导入模板手填的只有第一行有货号）
  const starts = [];
  let cur = null;
  for (const r of [...rows.keys()].filter((r) => r > 1).sort((a, b) => a - b)) {
    const art = R.str(r, "C");
    if (art && (art !== cur || R.str(r, "J") === "板师")) starts.push(r);
    if (art) cur = art;
  }
  const last = Math.max(0, ...rows.keys()) + 1;
  const styles = starts.map((s, i) => parseBlock(R, s, Math.min(starts[i + 1] || last, s + BLOCK * 20), warnings)).filter(Boolean);
  return { styles, warnings };
}

module.exports = { parseMasterSheet, extraCutToCut, headerLayout, looksLikeSize, ZH_COL };
