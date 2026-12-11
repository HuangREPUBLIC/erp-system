"use strict";
// 整份货号数据（StyleDoc）的校验与整理：不合格抛 400，提示指明是哪个色组/哪条物料；合格的整理成干净的结构再存。
const { badRequest } = require("../errors");
const V = require("./fields");
const { KINDS, BASIS, MAX_COLORS, batchesOf } = require("../../shared/calc");

const MAX_MATERIALS = 300;
const MAX_SIZES = 60;
const MAX_BATCHES = 60;
const ID_RE = /^[\w-]{1,40}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 尺码名：码型可以自己加，所以不限定在标准 27 个里；不能有小数点（前端按「.」拆数据路径）和引号、尖括号这类符号 */
function sizeName(value) {
  const s = V.text(value, "尺码", { required: true, max: 12 });
  if (s.includes(".")) throw badRequest(`尺码「${s}」里不能有小数点`);
  if (/["'<>&`]/.test(s) || s.startsWith("__")) throw badRequest(`尺码「${s}」里有不能用的符号`);
  return s;
}

/** 顺序以前端排好的为准，只去重 */
function readSizes(list) {
  const out = [];
  for (const v of Array.isArray(list) ? list : []) {
    const s = sizeName(v);
    if (!out.includes(s)) out.push(s);
  }
  if (out.length > MAX_SIZES) throw badRequest(`尺码最多 ${MAX_SIZES} 个`);
  return out;
}

/** {尺码: 件数}：只留本货号用的尺码，0 和空的不存 */
function sizeMap(obj, sizes, label) {
  const out = {};
  for (const s of sizes) {
    const v = V.number(obj && obj[s], `${label} ${s}`, { integer: true, max: 1e7 });
    if (v) out[s] = v;
  }
  return out;
}

function readBase(d) {
  return {
    category: V.text(d.category, "类别", { max: 100 }),
    artNo: V.text(d.artNo, "货号", { required: true, max: 50 }),
    modelNo: V.text(d.modelNo, "款式号", { max: 100 }),
    modelName: V.text(d.modelName, "款式", { max: 100 }),
    fabricDesc: V.text(d.fabricDesc, "面料描述", { max: 100 }),
    factory: V.text(d.factory, "排产工厂", { max: 50 }),
    patternMaker: V.text(d.patternMaker, "板师", { max: 20 }),
    composition: V.text(d.composition, "面料成分", { max: 200 }),
  };
}

function readColors(list, sizes) {
  const colors = Array.isArray(list) ? list : [];
  if (colors.length > MAX_COLORS) throw badRequest(`色组最多 ${MAX_COLORS} 个`);
  return colors.map((c, i) => {
    // 色组编号必须是 1、2、3… 连续的：物料按编号对应色组，前端删色组时负责重排
    if (Number(c.idx) !== i + 1) throw badRequest("色组编号不连续，请刷新后再改");
    const tag = `VAR.${i + 1}`;
    return {
      idx: i + 1,
      name: V.text(c.name, `${tag} 颜色`, { max: 50 }),
      ratio: sizeMap(c.ratio, sizes, `${tag} 配比`),
      extraCut: V.number(c.extraCut, `${tag} 加裁数`, { integer: true, max: 1e7 }) || 0,
    };
  });
}

/** 入库数、出运数：只收改过的格子（0 也算改过，空着 = 照上一行带入） */
function overrideMap(obj, sizes, label) {
  const out = {};
  for (const s of sizes) {
    const v = V.number(obj && obj[s], `${label} ${s}`, { integer: true, max: 1e7 });
    if (v !== null) out[s] = v;
  }
  return out;
}

/**
 * 按合同的分数方案逐个取数；前端没传的分数按空处理，不认识的分数 id 忽略。
 * used：这个货号用不用这种分数（没用的不存、页面和订单表都不显示）；没传时有数量就算用到（导入老表、老数据）。
 */
function readPackings(list, contractPackings, colors, sizes) {
  const byId = new Map((Array.isArray(list) ? list : []).map((p) => [p.packingId, p]));
  return contractPackings.map((cp) => {
    const p = byId.get(cp.id) || {};
    const qty = {};
    if (cp.mode === "free") {
      for (const c of colors) {
        const row = sizeMap(p.qty && p.qty[c.idx], sizes, `${cp.name} VAR.${c.idx}`);
        if (Object.keys(row).length) qty[c.idx] = row;
      }
    }
    const target = cp.mode === "ratio" ? V.number(p.target, `${cp.name} 目标件数`, { integer: true, max: 1e8 }) || 0 : 0;
    // 有数量就算用到：新页面取消勾选时会把数清掉，旧页面（不认识 used）填了数也不会丢
    const used = !!p.used || target > 0 || Object.keys(qty).length > 0;
    if (!used) return { packingId: cp.id, used, target: 0, qty: {}, inQty: {}, shipQty: {} };
    const inQty = {}, shipQty = {};
    for (const c of colors) {
      const a = overrideMap(p.inQty && p.inQty[c.idx], sizes, `${cp.name} VAR.${c.idx} 入库数`);
      const b = overrideMap(p.shipQty && p.shipQty[c.idx], sizes, `${cp.name} VAR.${c.idx} 出运数`);
      if (Object.keys(a).length) inQty[c.idx] = a;
      if (Object.keys(b).length) shipQty[c.idx] = b;
    }
    return { packingId: cp.id, used, target, qty, inQty, shipQty };
  });
}

/** 出库（以前叫领料）批次：日期、来源、匹数、出库数、附加费用（少量出库的差价）；什么都没填的一批不存 */
function readBatches(list, tag, opts) {
  if (list.length > MAX_BATCHES) throw badRequest(`${tag} 出库最多 ${MAX_BATCHES} 批`);
  return list.map((b, k) => {
    const t = `${tag} 第 ${k + 1} 批`;
    const date = V.text(b && b.date, `${t}日期`, { max: 10 });
    if (date && !DATE_RE.test(date)) throw badRequest(`${t}日期格式不对`);
    const out = {
      date,
      bolts: V.number(b && b.bolts, `${t}匹数`),
      picked: V.number(b && b.picked, `${t}出库数`),
      // 附加费用业务上不会是负数；只有导入老表时原样保留（导入预览里会提示改正）
      extraFee: V.number(b && b.extraFee, `${t}附加费用`, { min: opts.allowNegativeFee ? -1e9 : 0 }),
    };
    // 出库来源：从哪张采购订单的库存出（没选 = 这条物料自己的采购订单）；是不是真有这张单由 service 核对
    if (b && typeof b.src === "string" && ID_RE.test(b.src)) out.src = b.src;
    // 照入库带入、还没人核对过的出库（未校正）；po 是照哪张采购订单的入库带的，ref 是带入时的数（改过以后页面上显示差多少）
    if (b && b.auto === true) out.auto = true;
    // 采购出库页改过数、还没点「保存」的
    if (b && b.open === true) out.open = true;
    if (b && typeof b.po === "string" && ID_RE.test(b.po)) out.po = b.po;
    if (b && typeof b.ref === "number" && Number.isFinite(b.ref)) out.ref = b.ref;
    return out;
  }).filter((b) => b.date || b.bolts !== null || b.picked !== null || b.extraFee !== null || b.src);
}

function readLine(l, colorIdx, tag, opts) {
  return {
    colorIdx,
    // 属于哪张采购订单：只在订单页的采购订单里改，这里原样带回；service 再核对是不是这个订单的。
    // 没带这个字段（旧页面）记成 undefined，service 照库里原来的留着
    poId: l.poId === undefined ? undefined : typeof l.poId === "string" && ID_RE.test(l.poId) ? l.poId : null,
    color: V.text(l.color, `${tag} 颜色`, { max: 100 }),
    shade: V.text(l.shade, `${tag} 色系`, { max: 20 }),
    price: V.number(l.price, `${tag} 单价`),
    // 旧页面、导入老表只有一个领料数 / 匹数 / 附加费用：当成一批
    batches: readBatches(batchesOf(l), tag, opts),
  };
}

/** 按尺码订货的物料每个尺码的规格（拉链长度）：只留这个货号的尺码，空的不存 */
function readSpecs(obj, sizes, tag) {
  const out = {};
  for (const s of sizes) {
    const v = V.text(obj && obj[s], `${tag} ${s} 规格`, { max: 20 });
    if (v) out[s] = v;
  }
  return out;
}

function readMaterial(m, i, colorIdxs, sizes, opts) {
  const tag = `物料「${(m && (m.name || m.label)) || i + 1}」`;
  const kind = V.oneOf(m.kind, Object.keys(KINDS), `${tag}类别`);
  const basis = V.oneOf(m.basis, Object.keys(BASIS), `${tag}数量依据`);
  const linesIn = Array.isArray(m.lines) ? m.lines : [];
  let lines;
  if (basis === "color") {
    const seen = new Set();
    lines = linesIn.map((l) => {
      const idx = Number(l.colorIdx);
      if (!colorIdxs.has(idx)) throw badRequest(`${tag}用到了不存在的色组 VAR.${l.colorIdx}`);
      if (seen.has(idx)) throw badRequest(`${tag}的 VAR.${idx} 重复了`);
      seen.add(idx);
      return readLine(l, idx, `${tag} VAR.${idx}`, opts);
    }).sort((a, b) => a.colorIdx - b.colorIdx);
  } else {
    // 不按色组算的物料只有一行
    lines = [readLine(linesIn[0] || {}, null, tag, opts)];
  }
  return {
    // 物料 id 尽量保持不变（采购合同按 id 认物料）；能不能沿用由 service 判断
    id: typeof m.id === "string" && ID_RE.test(m.id) ? m.id : null,
    seq: i + 1,
    kind,
    label: V.text(m.label, `${tag}品类`, { max: 50 }),
    part: V.text(m.part, `${tag}使用部位`, { max: 200 }),
    supplier: V.text(m.supplier, `${tag}供应商`, { max: 50 }),
    name: V.text(m.name, `${tag}名称`, { max: 200 }),
    unit: V.text(m.unit, `${tag}单位`, { max: 10 }),
    width: V.number(m.width, `${tag}门幅`, { max: 100 }),
    gsm: V.number(m.gsm, `${tag}克重`, { max: 10000 }),
    netUse: V.number(m.netUse, `${tag}净单耗`, { max: 1e6 }),
    lossRate: V.number(m.lossRate, `${tag}损耗率`, { max: 10 }) || 0,
    confirmUse: V.number(m.confirmUse, `${tag}确认单耗`, { max: 1e6 }),
    basis,
    inBagCost: !!m.inBagCost,
    inBoxCost: !!m.inBoxCost,
    bySize: !!m.bySize && kind !== "labor" && kind !== "fabric", // 面料按公斤订，不按尺码
    sizeSpecs: readSpecs(m.sizeSpecs, sizes, tag),
    sizeSpecUnit: V.text(m.sizeSpecUnit, `${tag}规格单位`, { max: 10 }),
    // 四舍五入开关：没动过（null）按单位定，见 shared/calc
    roundQty: m.roundQty === null || m.roundQty === undefined ? null : !!m.roundQty,
    lines,
  };
}

/**
 * 校验并整理整份货号数据。
 * @param {object} input 前端传来的 StyleDoc
 * @param {{ packings: object[] }} ctx 包装管理里的分数
 * @param {{ allowNegativeFee?: boolean }} opts 导入老表时放宽附加费用不能为负
 */
function validateStyleDoc(input, ctx, opts = {}) {
  const d = input || {};
  const sizes = readSizes(d.sizes);
  const colors = readColors(d.colors, sizes);
  const materialsIn = Array.isArray(d.materials) ? d.materials : [];
  if (materialsIn.length > MAX_MATERIALS) throw badRequest(`物料最多 ${MAX_MATERIALS} 条`);
  const colorIdxs = new Set(colors.map((c) => c.idx));
  return {
    ...readBase(d),
    sizes,
    colors,
    packings: readPackings(d.packings, ctx.packings, colors, sizes),
    materials: materialsIn.map((m, i) => readMaterial(m || {}, i, colorIdxs, sizes, opts)),
  };
}

module.exports = { validateStyleDoc, sizeName };
