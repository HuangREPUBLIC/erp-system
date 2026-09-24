"use strict";
// 整份货号数据（StyleDoc）的校验与整理：不合格抛 400，提示指明是哪个色组/哪条物料；合格的整理成干净的结构再存。
const { badRequest } = require("../errors");
const { SIZES, sortSizes } = require("../../shared/sizes");
const V = require("./fields");

const KINDS = ["fabric", "sewing", "packing", "print", "labor"];
const BASIS = ["color", "all", "bag", "box"];
const MAX_COLORS = 4;
const MAX_MATERIALS = 300;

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
    photoId: typeof d.photoId === "string" && d.photoId ? d.photoId : null,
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

/** 按合同的分数方案逐个取数；前端没传的分数按空处理，不认识的分数 id 忽略 */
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
    return { packingId: cp.id, target, qty };
  });
}

function readLine(l, colorIdx, tag, opts) {
  return {
    colorIdx,
    color: V.text(l.color, `${tag} 颜色`, { max: 100 }),
    shade: V.text(l.shade, `${tag} 色系`, { max: 20 }),
    price: V.number(l.price, `${tag} 单价`),
    bolts: V.number(l.bolts, `${tag} 实发匹数`),
    picked: V.number(l.picked, `${tag} 领料数`),
    // 附加费用业务上不会是负数；只有导入老表时原样保留（导入预览里会提示改正）
    extraFee: V.number(l.extraFee, `${tag} 附加费用`, { min: opts.allowNegativeFee ? -1e9 : 0 }),
  };
}

function readMaterial(m, i, colorIdxs, opts) {
  const tag = `物料「${(m && (m.name || m.label)) || i + 1}」`;
  const kind = V.oneOf(m.kind, KINDS, `${tag}类别`);
  const basis = V.oneOf(m.basis, BASIS, `${tag}数量依据`);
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
    seq: i + 1,
    kind,
    purchaseNo: V.text(m.purchaseNo, `${tag}采购合同号`, { max: 50 }),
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
    bySize: !!m.bySize && basis === "color",
    photoId: typeof m.photoId === "string" && m.photoId ? m.photoId : null,
    lines,
  };
}

/**
 * 校验并整理整份货号数据。
 * @param {object} input 前端传来的 StyleDoc
 * @param {{ packings: object[] }} ctx 该合同的分数方案
 * @param {{ allowNegativeFee?: boolean }} opts 导入老表时放宽附加费用不能为负
 */
function validateStyleDoc(input, ctx, opts = {}) {
  const d = input || {};
  const sizesIn = Array.isArray(d.sizes) ? d.sizes : [];
  for (const s of sizesIn) if (!SIZES.includes(s)) throw badRequest(`不认识的尺码：${s}`);
  const sizes = sortSizes(sizesIn);
  const colors = readColors(d.colors, sizes);
  const materialsIn = Array.isArray(d.materials) ? d.materials : [];
  if (materialsIn.length > MAX_MATERIALS) throw badRequest(`物料最多 ${MAX_MATERIALS} 条`);
  const colorIdxs = new Set(colors.map((c) => c.idx));
  return {
    ...readBase(d),
    sizes,
    colors,
    packings: readPackings(d.packings, ctx.packings, colors, sizes),
    materials: materialsIn.map((m, i) => readMaterial(m || {}, i, colorIdxs, opts)),
  };
}

module.exports = { validateStyleDoc, KINDS, BASIS, MAX_COLORS };
