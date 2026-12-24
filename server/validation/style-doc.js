"use strict";
// 整份货号数据（StyleDoc）的校验与整理：不合格抛 400，提示指明是哪个色组/哪条物料；合格的整理成干净的结构再存。
const { badRequest } = require("../errors");
const V = require("./fields");
const { KINDS, BASIS, MAX_COLORS, batchesOf, mustBySize } = require("../../shared/calc");

const MAX_MATERIALS = 300;
const MAX_SIZES = 60;
const MAX_BATCHES = 60;
const ID_RE = /^[\w-]{1,40}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 校验出错时记下出错的位置 field（跟前端 data-p 一样的路径，前端「去改」照它跳过去）：外层不覆盖，最里层的准 */
function at(field, fn) {
  try {
    return fn();
  } catch (e) {
    if (!(e.extra && e.extra.field)) e.extra = { ...e.extra, field };
    throw e;
  }
}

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
function sizeMap(obj, sizes, label, path) {
  const out = {};
  for (const s of sizes) {
    const v = at(`${path}.${s}`, () => V.number(obj && obj[s], `${label} ${s}`, { integer: true, max: 1e7 }));
    if (v) out[s] = v;
  }
  return out;
}

function readBase(d) {
  const t = (key, label, opts) => at(key, () => V.text(d[key], label, opts));
  return {
    category: t("category", "类别", { max: 100 }),
    artNo: t("artNo", "货号", { required: true, max: 50 }),
    modelNo: t("modelNo", "款式号", { max: 100 }),
    modelName: t("modelName", "款式", { max: 100 }),
    fabricDesc: t("fabricDesc", "面料描述", { max: 100 }),
    factory: t("factory", "服装工厂", { max: 50 }),
    patternMaker: t("patternMaker", "板师", { max: 20 }),
    composition: t("composition", "面料成分（唛头表用）", { max: 200 }),
    compositionReal: t("compositionReal", "面料成分（真实）", { max: 200 }),
    salesperson: t("salesperson", "业务员", { max: 20 }),
  };
}

function readColors(list, sizes) {
  const colors = Array.isArray(list) ? list : [];
  if (colors.length > MAX_COLORS) throw badRequest(`色组最多 ${MAX_COLORS} 个`);
  return colors.map((c, i) => at(`colors.${i}`, () => {
    // 色组编号必须是 1、2、3… 连续的：物料按编号对应色组，前端删色组时负责重排
    if (Number(c.idx) !== i + 1) throw badRequest("色组编号不连续，请刷新后再改");
    const tag = `VAR.${i + 1}`;
    return {
      idx: i + 1,
      name: at(`colors.${i}.name`, () => V.text(c.name, `${tag} 意大利颜色`, { max: 50 })),
      nameZh: at(`colors.${i}.nameZh`, () => V.text(c.nameZh, `${tag} 中文颜色`, { max: 50 })),
      ratio: sizeMap(c.ratio, sizes, `${tag} 配比`, `colors.${i}.ratio`),
    };
  }));
}

/** 实裁数、出运数：只收改过的格子（0 也算改过，空着 = 照上一行带入） */
function overrideMap(obj, sizes, label, path) {
  const out = {};
  for (const s of sizes) {
    const v = at(`${path}.${s}`, () => V.number(obj && obj[s], `${label} ${s}`, { integer: true, max: 1e7 }));
    if (v !== null) out[s] = v;
  }
  return out;
}

/**
 * 按合同的分数方案逐个取数；前端没传的分数按空处理，不认识的分数 id 忽略。
 * used：这个货号用不用这种分数（没用的不存、页面和订单表都不显示）；没传时有数量就算用到（导入老表、老数据）。
 */
function readPackings(list, contractPackings, colors, sizes) {
  const arr = Array.isArray(list) ? list : [];
  // 出错位置按前端传来的数组下标（packings.k），跟页面的 data-p 一致
  const kOf = new Map(arr.map((p, k) => [p.packingId, k]));
  return contractPackings.map((cp) => {
    const k = kOf.get(cp.id);
    const p = arr[k] || {}, pp = `packings.${k}`;
    const qty = {};
    if (cp.mode === "free") {
      for (const c of colors) {
        const row = sizeMap(p.qty && p.qty[c.idx], sizes, `${cp.name} VAR.${c.idx}`, `${pp}.qty.${c.idx}`);
        if (Object.keys(row).length) qty[c.idx] = row;
      }
    }
    const target = cp.mode === "ratio" ? at(`${pp}.target`, () => V.number(p.target, `${cp.name} 目标件数`, { integer: true, max: 1e8 })) || 0 : 0;
    // 有数量就算用到：新页面取消勾选时会把数清掉，旧页面（不认识 used）填了数也不会丢
    const used = !!p.used || target > 0 || Object.keys(qty).length > 0;
    if (!used) return { packingId: cp.id, used, target: 0, qty: {}, inQty: {}, shipQty: {} };
    const inQty = {}, shipQty = {};
    for (const c of colors) {
      const a = overrideMap(p.inQty && p.inQty[c.idx], sizes, `${cp.name} VAR.${c.idx} 实裁数`, `${pp}.inQty.${c.idx}`);
      const b = overrideMap(p.shipQty && p.shipQty[c.idx], sizes, `${cp.name} VAR.${c.idx} 出运数`, `${pp}.shipQty.${c.idx}`);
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
    const ret = !!(b && b.ret === true); // 退库（服装工厂退回仓库）：出库数记负的
    const date = V.text(b && b.date, `${t}日期`, { max: 10 });
    if (date && !DATE_RE.test(date)) throw badRequest(`${t}日期格式不对`);
    const out = {
      date,
      bolts: V.number(b && b.bolts, `${t}匹数`),
      picked: V.number(b && b.picked, `${t}出库数`, ret ? { min: -1e9 } : undefined),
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
    // 第几批入库带的（第一批不写）：存货号时不能丢，不然第二批的出库会被当成第一批
    if (b && Number.isInteger(b.rb) && b.rb > 0) out.rb = b.rb;
    // 使用库存（确认使用）：src 是库存所在原单，price 是库存单价
    if (b && b.use === true) out.use = true;
    if (ret) { out.ret = true; out.no = V.text(b.no, `${t}退库单号`, { max: 80 }); }
    // 这批里冲掉的（退回供应商了），成本要减
    if (b && typeof b.cut === "number" && b.cut > 0 && b.cut < 1e9) out.cut = b.cut;
    if (b && typeof b.off === "number" && b.off > 0 && b.off < 1e9) out.off = b.off;
    // 出库工厂（采购出库页改的；没写 = 货号的服装工厂）；man = 采购出库页自己加的第几批（同一批入库再出一次，号尾 -2、-3…）
    const factory = V.text(b && b.factory, `${t}出库工厂`, { max: 50 });
    if (factory) out.factory = factory;
    if (b && Number.isInteger(b.man) && b.man > 1) out.man = b.man;
    const price = V.number(b && b.price, `${t}单价`);
    if (price !== null) out.price = price;
    // 按码出库 [[尺码, 规格, 数], …]
    if (b && Array.isArray(b.sizes)) {
      if (b.sizes.length > MAX_SIZES) throw badRequest(`${t}尺码最多 ${MAX_SIZES} 个`);
      out.sizes = b.sizes.map((x) => {
        const r = Array.isArray(x) ? x : [];
        return [V.text(r[0], `${t}尺码`, { required: true, max: 20 }), V.text(r[1], `${t}规格`, { max: 30 }), V.number(r[2], `${t}出库数`, ret ? { min: -1e9 } : undefined) || 0];
      });
    }
    return out;
  }).filter((b) => b.date || b.bolts !== null || b.picked !== null || b.extraFee !== null || b.src);
}

function readLine(l, colorIdx, tag, opts, part, p) {
  return {
    colorIdx,
    // 属于哪张采购订单：只在订单页的采购订单里改，这里原样带回；service 再核对是不是这个订单的。
    // 没带这个字段（旧页面）记成 undefined，service 照库里原来的留着
    poId: l.poId === undefined ? undefined : typeof l.poId === "string" && ID_RE.test(l.poId) ? l.poId : null,
    // 使用部位按行填；旧页面只有物料上的一个，当成每行都是它
    part: at(`${p}.part`, () => V.text(l.part === undefined ? part : l.part, `${tag} 使用部位`, { max: 200 })),
    color: at(`${p}.color`, () => V.text(l.color, `${tag} 颜色`, { max: 100 })),
    shade: at(`${p}.shade`, () => V.text(l.shade, `${tag} 色系`, { max: 20 })),
    price: at(`${p}.price`, () => V.number(l.price, `${tag} 单价`)),
    // 附加费用（采购时供应商另收的，可以是负数：让价）和备注（说明是什么费），跟单价一起进采购合同、成本
    fee: at(`${p}.fee`, () => V.number(l.fee, `${tag} 附加费用`, { min: -1e9 })),
    feeNote: at(`${p}.feeNote`, () => V.text(l.feeNote, `${tag} 附加费用备注`, { max: 200 })),
    // 旧页面、导入老表只有一个领料数 / 匹数 / 附加费用：当成一批。出库批次货号页上不录了，出错位置只到 batches
    batches: at(`${p}.batches`, () => readBatches(batchesOf(l), tag, opts)),
  };
}

/** 按尺码订货的物料每个尺码的规格（拉链长度）：只留这个货号的尺码，空的不存 */
function readSpecs(obj, sizes, tag, path) {
  const out = {};
  for (const s of sizes) {
    const v = at(`${path}.${s}`, () => V.text(obj && obj[s], `${tag} ${s} 规格`, { max: 20 }));
    if (v) out[s] = v;
  }
  return out;
}

function readMaterial(m, i, colorIdxs, sizes, opts) {
  const p = `materials.${i}`;
  const tag = `物料「${(m && (m.name || m.label)) || i + 1}」`;
  const kind = V.oneOf(m.kind, Object.keys(KINDS), `${tag}类别`);
  const basis = V.oneOf(m.basis, Object.keys(BASIS), `${tag}数量依据`);
  const linesIn = Array.isArray(m.lines) ? m.lines : [];
  let lines;
  if (basis === "color") {
    const seen = new Set();
    lines = linesIn.map((l, j) => at(`${p}.lines.${j}`, () => {
      const idx = Number(l.colorIdx);
      if (!colorIdxs.has(idx)) throw badRequest(`${tag}用到了不存在的色组 VAR.${l.colorIdx}`);
      if (seen.has(idx)) throw badRequest(`${tag}的 VAR.${idx} 重复了`);
      seen.add(idx);
      return readLine(l, idx, `${tag} VAR.${idx}`, opts, m.part, `${p}.lines.${j}`);
    })).sort((a, b) => a.colorIdx - b.colorIdx);
  } else {
    // 不按色组算的物料只有一行
    lines = [readLine(linesIn[0] || {}, null, tag, opts, m.part, `${p}.lines.0`)];
  }
  return {
    // 物料 id 尽量保持不变（采购合同按 id 认物料）；能不能沿用由 service 判断
    id: typeof m.id === "string" && ID_RE.test(m.id) ? m.id : null,
    seq: i + 1,
    kind,
    label: at(`${p}.label`, () => V.text(m.label, `${tag}品类`, { max: 50 })),
    // 兼容：各行部位去重连起来（没有行时留物料上原来的）
    part: lines.length ? [...new Set(lines.map((l) => l.part).filter(Boolean))].join("、") : at(`${p}.part`, () => V.text(m.part, `${tag}使用部位`, { max: 200 })),
    supplier: at(`${p}.supplier`, () => V.text(m.supplier, `${tag}供应商`, { max: 50 })),
    name: at(`${p}.name`, () => V.text(m.name, `${tag}名称`, { max: 200 })),
    unit: at(`${p}.unit`, () => V.text(m.unit, `${tag}单位`, { max: 10 })),
    width: at(`${p}.width`, () => V.number(m.width, `${tag}门幅`, { max: 100 })),
    gsm: at(`${p}.gsm`, () => V.number(m.gsm, `${tag}克重`, { max: 10000 })),
    netUse: at(`${p}.netUse`, () => V.number(m.netUse, `${tag}净单耗`, { max: 1e6 })),
    lossRate: at(`${p}.lossRate`, () => V.number(m.lossRate, `${tag}损耗率`, { max: 10 })) || 0,
    confirmUse: at(`${p}.confirmUse`, () => V.number(m.confirmUse, `${tag}确认单耗`, { max: 1e6 })),
    basis,
    inBagCost: !!m.inBagCost,
    inBoxCost: !!m.inBoxCost,
    bySize: (!!m.bySize || mustBySize(m)) && kind !== "labor" && kind !== "fabric", // 面料按公斤订，不按尺码
    sizeSpecs: readSpecs(m.sizeSpecs, sizes, tag, `${p}.sizeSpecs`),
    sizeSpecUnit: at(`${p}.sizeSpecUnit`, () => V.text(m.sizeSpecUnit, `${tag}规格单位`, { max: 10 })),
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
  const sizes = at("sizes", () => readSizes(d.sizes));
  const colors = at("colors", () => readColors(d.colors, sizes));
  const materialsIn = Array.isArray(d.materials) ? d.materials : [];
  const colorIdxs = new Set(colors.map((c) => c.idx));
  return {
    ...readBase(d),
    sizes,
    colors,
    packings: readPackings(d.packings, ctx.packings, colors, sizes),
    materials: at("materials", () => {
      if (materialsIn.length > MAX_MATERIALS) throw badRequest(`物料最多 ${MAX_MATERIALS} 条`);
      return materialsIn.map((m, i) => at(`materials.${i}`, () => readMaterial(m || {}, i, colorIdxs, sizes, opts)));
    }),
  };
}

module.exports = { validateStyleDoc, sizeName };
