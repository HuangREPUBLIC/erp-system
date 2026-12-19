"use strict";
// 货号：新建、读整份数据（带计算结果）、整份保存（版本号核对）、复制、删除、操作记录、最近改过的货号、款式图。
const { badRequest, notFound, conflict } = require("../errors");
const { uid } = require("../utils/ids");
const { validateStyleDoc } = require("../validation/style-doc");
const V = require("../validation/fields");
const { computeStyle, todoList } = require("../../shared/calc");
const { buildStyleSheets, CELL_STYLES } = require("../sheets");

const SAVE_LOG_MERGE_MS = 10 * 60 * 1000;
const MAX_IMAGES = 6;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // 前端压到最长边 1600、JPEG，一般几百 KB
const MAX_THUMB_BYTES = 512 * 1024; // 小图短边 240，一般十几 KB
const isJpeg = (b) => !!b && b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
const lineKey = (materialId, colorIdx) => `${materialId}:${colorIdx == null ? "" : colorIdx}`; // 跟采购合同里的一样
const round2 = (v) => Math.round(Math.round(v * 1e6) / 1e4) / 100;

// 工费就是这个货号的服装工厂做，不另选：保存、导入、批量改都把工费的供应商写成服装工厂
function laborAtFactory(doc) {
  for (const m of doc.materials) if (m.kind === "labor") m.supplier = doc.factory;
  return doc;
}

function createStylesService({ db, repos }) {
  const { styles, materials, contracts, packings, images, oplog } = repos;

  function mustGet(id) {
    const s = styles.byId(id);
    if (!s) throw notFound("找不到这个货号");
    return s;
  }

  /** 读出整份 StyleDoc（主表 + 色组 + 各分数数量 + 物料） */
  function loadDoc(id) {
    const base = mustGet(id);
    return {
      ...base,
      colors: styles.colors(id),
      packings: styles.packings(id),
      materials: materials.listByStyle(id),
    };
  }

  function writeChildren(id, doc) {
    styles.replaceColors(id, doc.colors);
    repos.settings.notePairs(doc.colors); // 新的中文 ↔ 意大利文记进颜色对照表
    styles.replacePackings(id, doc.packings);
    materials.replaceAll(id, doc.materials);
    images.pruneMaterialImages(id); // 删掉的物料，图也删
  }

  /** 物料 id：沿用这个货号原来的、或前端新起的（别的货号没用过）；其余重新给。fresh=true（复制、导入）一律新给 */
  function settleIds(styleId, list, fresh = false) {
    const mine = new Set(fresh ? [] : materials.idsByStyle(styleId));
    const seen = new Set();
    for (const m of list) {
      const keep = !fresh && m.id && !seen.has(m.id) && (mine.has(m.id) || !materials.idTaken(m.id));
      if (!keep) m.id = uid();
      seen.add(m.id);
    }
  }

  /**
   * 物料行挂的采购合同必须是这个合同的（删掉的、别的合同的当没挂）。
   * 旧页面发来的物料行没有 poId（undefined）：沿用库里同一行的——先按物料 id 找，找不到再按同一位置、同类同名的物料找。
   */
  function settlePoIds(contractId, list, styleId) {
    const valid = new Set(repos.purchaseOrders.listByContract(contractId).map((p) => p.id));
    const old = styleId && list.some((m) => m.lines.some((l) => l.poId === undefined)) ? materials.listByStyle(styleId) : [];
    list.forEach((m, i) => {
      const prev = old.find((x) => x.id === m.id) || (old[i] && old[i].kind === m.kind && old[i].name === m.name ? old[i] : null);
      for (const l of m.lines) {
        if (l.poId === undefined) l.poId = ((prev && prev.lines.find((x) => x.colorIdx === l.colorIdx)) || {}).poId || null;
        if (l.poId && !valid.has(l.poId)) l.poId = null;
      }
    });
  }

  /**
   * 出库来源：只认还在的采购订单，追加单换成原单；跟物料行自己的采购订单一样的不记（没选 = 自己的）。
   * 来源可以是别的订单的（用以前季节剩的料）
   */
  function settleBatchSrc(list) {
    const orders = repos.purchaseOrders.listAll();
    const rootOf = new Map(orders.map((o) => [o.id, o.baseId || o.id]));
    for (const m of list) {
      for (const l of m.lines) {
        for (const b of l.batches) {
          if (!b.src) continue;
          const root = rootOf.get(b.src);
          // 使用库存的那批从 src 那张单的库存扣：跟自己的单一样、单子不在了也留着（删了就成了从自己的单扣）
          if (b.use) { if (root) b.src = root; continue; }
          if (!root || root === l.poId) delete b.src;
          else b.src = root;
        }
      }
    }
  }

  /**
   * 一次改同一个订单里的好几个货号（订单页批量加物料、同步同名物料的单价 / 供应商）：
   * 每个货号读出整份数据 → change(doc) 返回操作记录的说明（返回空 = 这个货号不用改）→ 照常校验 → 一个事务里全存，版本号 +1。
   * 开着这些货号的页面再保存会提示「别人刚改过」，不会把这次改的盖掉。
   */
  function updateMany(contractId, ids, change, user, action) {
    const ctx = { packings: packings.list() };
    const work = [];
    for (const id of ids) {
      const cur = mustGet(id);
      if (cur.contractId !== contractId) throw badRequest("货号不是这个订单的");
      const raw = loadDoc(id);
      const detail = change(raw);
      if (!detail) continue;
      const doc = laborAtFactory(validateStyleDoc(raw, ctx, { allowNegativeFee: true })); // 不改附加费用，老表导入的负数照存
      settlePoIds(contractId, doc.materials, id);
      settleIds(id, doc.materials);
      settleBatchSrc(doc.materials);
      work.push({ id, cur, doc, detail });
    }
    db.tx(() => {
      for (const w of work) {
        if (!styles.updateBase(w.id, w.doc, w.cur.version, user.id)) throw conflict("数据已被别人修改，请刷新后再改");
        writeChildren(w.id, w.doc);
        oplog.add({ contractId, styleId: w.id, user, action, detail: w.detail });
      }
      if (work.length) contracts.touch(contractId, user.id);
    });
    return work.length;
  }

  /** 同一种物料：类别 + 名称（没名称用品类）+ 供应商 + 单位 */
  const matKey = (m) => [m.kind, String(m.name || m.label || "").trim(), String(m.supplier || "").trim(), String(m.unit || "").trim()].join("\n");
  const lineColor = (l) => String((l && l.color) || "").trim();

  /** 采购订单 id → 编号（总表「采购合同号」列、货号页物料上的标签） */
  const poNosOf = (contractId) => Object.fromEntries(repos.purchaseOrders.listByContract(contractId).map((p) => [p.id, p.poNo]));

  function assertArtNoFree(contractId, artNo, exceptId) {
    if (styles.artNoTaken(contractId, artNo, exceptId)) throw badRequest(`货号 ${artNo} 在这个订单里已经有了`);
  }

  /** 复制时起个不重名的货号：FA10131-副本、FA10131-副本2 … */
  function copyName(contractId, artNo) {
    for (let n = 1; ; n++) {
      const name = `${artNo}-副本${n === 1 ? "" : n}`;
      if (!styles.artNoTaken(contractId, name)) return name;
    }
  }

  const nameOf = (userId) => (userId && (repos.users.byId(userId) || {}).name) || "";

  /** 所属订单 + 整份数据 + 计算结果 + 款式图（只有宽高，不带图）：货号页、三张表预览、导出都用这一份 */
  function context(id) {
    const doc = loadDoc(id);
    return {
      contract: contracts.byId(doc.contractId), doc, computed: computeStyle(doc), poNos: poNosOf(doc.contractId),
      images: images.listByStyle(id),
      materialImages: images.materialImages(id),
    };
  }

  /**
   * 已采购 { 物料行 key: { qty, sizes: {尺码: 数} } }：只列所在采购合同链最后一张已锁住（追加过）的，
   * 值 = 链上各张锁住的明细里这一行相加；没列的页面上照订料数算
   */
  function boughtOf(doc) {
    const chains = new Map();
    const out = {};
    for (const m of doc.materials) {
      for (const l of m.lines) {
        if (!l.poId) continue;
        if (!chains.has(l.poId)) chains.set(l.poId, repos.purchaseOrders.chain(l.poId));
        const chain = chains.get(l.poId);
        if (!(chain[chain.length - 1] || {}).frozen) continue;
        const key = lineKey(m.id, l.colorIdx);
        let qty = 0;
        const sizes = m.bySize ? Object.fromEntries(doc.sizes.map((s) => [s, 0])) : {}; // 按码的每码都有数，没买的是 0
        for (const f of chain.flatMap((o) => o.frozen || [])) {
          if (f.key !== key) continue;
          qty += Number(f.orderMat) || 0;
          for (const [size, , q] of f.bySize || []) sizes[size] = round2((sizes[size] || 0) + (Number(q) || 0));
        }
        out[key] = { qty: round2(qty), sizes };
      }
    }
    return out;
  }

  /** 货号页一次拿全：再带上最后修改人、已采购、本季节印花面料用过的颜色 */
  function get(id) {
    const { contract, doc, computed, poNos, images: imgs, materialImages } = context(id);
    return {
      style: doc, computed, contract, poNos, images: imgs, materialImages, updatedByName: nameOf(doc.updatedBy),
      bought: boughtOf(doc), printColors: materials.printColors(doc.contractId), // 本季节面料颜色里没有 # 的（印花）
    };
  }

  /** 图片宽高（前端压缩时量好的），导出时按原比例摆 */
  function side(v, label) {
    const n = V.number(v, label, { min: 1, max: 20000, integer: true });
    if (!n) throw badRequest(`缺少${label}`);
    return n;
  }

  return {
    mustGet,
    loadDoc,
    context,
    get,

    /** 三张表的表格模型（网页预览用；导出 Excel 用的是同一份） */
    sheets: (id) => ({ styles: CELL_STYLES, sheets: buildStyleSheets(context(id)).map((g) => g.toJSON()) }),

    /** 合同页货号卡片：基本信息 + 件数、箱数、决算 */
    summaries(contractId) {
      const list = styles.summariesByContract(contractId);
      const imageIds = images.idsByStyles(list.map((s) => s.id));
      const contract = contracts.byId(contractId);
      return list.map((s) => {
        const doc = loadDoc(s.id);
        const c = computeStyle(doc);
        return {
          ...s, salesperson: s.salesperson || (contract && contract.salesperson) || "", imageIds: imageIds.get(s.id), colorNames: doc.colors.map((x) => x.name).filter(Boolean),
          colors: doc.colors.map((x) => ({ idx: x.idx, name: x.name })),
          total: c.cut.total, boxes: c.totalBoxes, bagCost: c.costing.bagCost, boxCost: c.costing.boxCost, todo: todoList(doc, c).length,
        };
      });
    },

    create(contractId, input, user) {
      if (!contracts.byId(contractId)) throw notFound("找不到这个订单");
      const artNo = V.text(input.artNo, "货号", { required: true, max: 50 });
      assertArtNoFree(contractId, artNo);
      const id = uid();
      db.tx(() => {
        styles.insert({
          id, contractId, seq: styles.nextSeq(contractId), artNo, createdBy: user.id,
          salesperson: V.text(input.salesperson, "业务员", { max: 20 }) || contracts.byId(contractId).salesperson,
          modelNo: V.text(input.modelNo, "款式号", { max: 100 }),
          modelName: V.text(input.modelName, "款式", { max: 100 }),
        });
        contracts.touch(contractId, user.id);
        oplog.add({ contractId, styleId: id, user, action: "新建货号", detail: artNo });
      });
      return loadDoc(id);
    },

    save(id, input, user) {
      const cur = mustGet(id);
      if (Number(input.version) !== cur.version) {
        throw conflict("数据已被别人修改，请刷新后再改", { version: cur.version });
      }
      const raw = (input && input.doc) || {};
      for (const k of ["salesperson", "compositionReal"]) if (raw[k] === undefined) raw[k] = cur[k]; // 旧页面没这两项，沿用库里的
      const alias = packings.aliases();
      for (const p of Array.isArray(input.doc && input.doc.packings) ? input.doc.packings : []) {
        if (p && alias.has(p.packingId)) p.packingId = alias.get(p.packingId);
      }
      // 出库批次货号页上不改，原样带回来：老表导入的负附加费用不挡保存（在采购出库页改）
      const doc = laborAtFactory(validateStyleDoc(input.doc, { packings: packings.list() }, { allowNegativeFee: true }));
      assertArtNoFree(cur.contractId, doc.artNo, id);
      settlePoIds(cur.contractId, doc.materials, id); // 先按原来的物料 id 认旧页面没带的采购合同
      settleIds(id, doc.materials);
      settleBatchSrc(doc.materials);
      db.tx(() => {
        // 版本号放在 UPDATE 条件里再核一次，两个人同时点保存也只会成功一个
        if (!styles.updateBase(id, doc, cur.version, user.id)) throw conflict("数据已被别人修改，请刷新后再改");
        writeChildren(id, doc);
        contracts.touch(cur.contractId, user.id);
        // 自动保存很频繁，同一个人 10 分钟内的连续保存在操作记录里只算一条
        const entry = { contractId: cur.contractId, styleId: id, user, action: "保存", detail: doc.artNo };
        if (!oplog.touchRecent(entry, SAVE_LOG_MERGE_MS)) oplog.add(entry);
      });
      return get(id);
    },

    /**
     * 按整份数据新建一个货号（导入老 Excel 用）。doc.packings 里的 packingId 要已经换成包装管理里的分数 id。
     * 附加费用允许为负（老表里有），其余照常校验。
     */
    /** pics（导入时带的图，已压缩）：{ style: [图], materials: [图或 null，跟 input.materials 一一对应] } */
    createFromDoc(contractId, input, user, pics) {
      if (!contracts.byId(contractId)) throw notFound("找不到这个订单");
      const doc = laborAtFactory(validateStyleDoc(input, { packings: packings.list() }, { allowNegativeFee: true }));
      assertArtNoFree(contractId, doc.artNo);
      const id = uid();
      // 导入时物料行可以带这个订单的采购订单（import.service 按老表的采购合同号建好的）
      settleIds(id, doc.materials, true);
      settlePoIds(contractId, doc.materials);
      settleBatchSrc(doc.materials);
      db.tx(() => {
        styles.insert({ ...doc, id, contractId, seq: styles.nextSeq(contractId), createdBy: user.id });
        writeChildren(id, doc);
        if (pics) {
          for (const p of pics.style.slice(0, MAX_IMAGES)) images.insert({ id: uid(), styleId: id, ...p, createdBy: user.id });
          pics.materials.forEach((p, i) => p && images.insert({ id: uid(), styleId: id, materialId: doc.materials[i].id, ...p, createdBy: user.id }));
        }
        contracts.touch(contractId, user.id);
        oplog.add({ contractId, styleId: id, user, action: "导入", detail: doc.artNo });
      });
      return id;
    },

    copy(id, user) {
      const src = loadDoc(id);
      const newId = uid();
      const artNo = copyName(src.contractId, src.artNo);
      const oldIds = src.materials.map((m) => m.id);
      settleIds(newId, src.materials, true);
      // 新货号的料还没采购、还没出库：不带采购订单，也不带出库批次；也还没实裁、出运
      for (const m of src.materials) for (const l of m.lines) { l.poId = null; l.batches = []; l.fee = null; l.feeNote = ""; }
      for (const p of src.packings) { p.inQty = {}; p.shipQty = {}; }
      db.tx(() => {
        styles.insert({ ...src, id: newId, artNo, seq: styles.nextSeq(src.contractId), createdBy: user.id });
        writeChildren(newId, src);
        images.copyAll(id, newId, uid, new Map(oldIds.map((o, i) => [o, src.materials[i].id])));
        contracts.touch(src.contractId, user.id);
        oplog.add({ contractId: src.contractId, styleId: newId, user, action: "复制货号", detail: `从 ${src.artNo} 复制` });
      });
      return loadDoc(newId);
    },

    remove(id, user) {
      const cur = mustGet(id);
      db.tx(() => {
        styles.remove(id);
        contracts.touch(cur.contractId, user.id);
        oplog.add({ contractId: cur.contractId, user, action: "删除货号", detail: cur.artNo });
      });
    },

    /**
     * 物料卡片「批量添加」：物料填一次，加到勾的每个货号；按色组的物料每个货号勾用到的色组、填颜色，单耗、使用部位按货号填（部位没填用物料的）。
     * input = { material: {kind, label, part, supplier, name, unit, width, gsm, lossRate, basis, price, ...}, targets: [{styleId, part, netUse, color, lines: [{colorIdx, color}]}] }
     */
    addMaterial(contractId, input, user) {
      if (!contracts.byId(contractId)) throw notFound("找不到这个订单");
      const tpl = (input && input.material) || {};
      const targets = Array.isArray(input && input.targets) ? input.targets : [];
      if (!targets.length) throw badRequest("先勾要加到哪些货号");
      const byId = new Map(targets.map((t) => [t && t.styleId, t]));
      const title = String(tpl.name || tpl.label || "").trim();
      if (!title) throw badRequest("物料要填名称");
      const price = V.number(tpl.price, "单价");
      const pick = ({ kind, label, part, supplier, name, unit, width, gsm, lossRate, confirmUse, basis, inBagCost, inBoxCost, roundQty }) =>
        ({ kind, label, part, supplier, name, unit, width, gsm, lossRate, confirmUse, basis, inBagCost, inBoxCost, roundQty });
      const count = updateMany(contractId, [...byId.keys()], (doc) => {
        const t = byId.get(doc.id);
        const part = String(t.part || "").trim() || tpl.part; // 每个货号填的使用部位写到它每一行
        const lines = tpl.basis === "color"
          ? (Array.isArray(t.lines) ? t.lines : []).map((l) => ({ colorIdx: l.colorIdx, part, color: l.color, shade: "", price, batches: [] }))
          : [{ colorIdx: null, part, color: t.color || "", shade: "", price, batches: [] }];
        if (!lines.length) throw badRequest(`${doc.artNo} 至少勾一个色组`);
        doc.materials.push({ ...pick(tpl), part, id: null, netUse: t.netUse, bySize: false, sizeSpecs: {}, sizeSpecUnit: "", lines });
        return title;
      }, user, "批量加物料");
      return { count };
    },

    /**
     * 货号里改了某条物料的单价或供应商：同一个订单里别的货号有同一种物料（类别、名称、改之前的供应商、单位都一样）的，问一声一起改。
     * 单价按物料颜色对：只改颜色一样的那几行。dryRun 只返回会改到哪些货号。
     */
    syncMaterial(styleId, input, user) {
      const cur = mustGet(styleId);
      const field = V.oneOf(input.field, ["price", "supplier"], "改什么");
      const value = field === "price" ? V.number(input.value, "单价") : V.text(input.value, "供应商", { max: 50 });
      const key = matKey(input);
      if (!String(input.name || input.label || "").trim()) return input.dryRun ? { styles: [] } : { count: 0 };
      const color = lineColor(input);
      const apply = (doc) => {
        let changed = false;
        for (const m of doc.materials) {
          if (matKey(m) !== key) continue;
          if (field === "supplier") {
            if (m.supplier !== value) { m.supplier = value; changed = true; }
          } else {
            for (const l of m.lines) if (lineColor(l) === color && l.price !== value) { l.price = value; changed = true; }
          }
        }
        return changed;
      };
      const others = styles.summariesByContract(cur.contractId).filter((s) => s.id !== styleId);
      if (input.dryRun) return { styles: others.filter((s) => apply(loadDoc(s.id))).map((s) => ({ id: s.id, artNo: s.artNo })) };
      const what = field === "price" ? `单价 ${value === null ? "清空" : value}` : `供应商 ${value || "清空"}`;
      const name = String(input.name || input.label).trim();
      return { count: updateMany(cur.contractId, others.map((s) => s.id), (doc) => apply(doc) && `${name}${color ? `（${color}）` : ""}${what}，跟着 ${cur.artNo} 改`, user, "同步物料") };
    },

    /** 最近改过的货号，带件数（首页「接着录」） */
    recent(limit = 6) {
      const list = styles.listRecent(limit);
      const imageIds = images.idsByStyles(list.map((s) => s.id));
      return list.map((s) => ({ ...s, imageIds: imageIds.get(s.id), total: computeStyle(loadDoc(s.id)).cut.total }));
    },

    log: (id) => {
      mustGet(id);
      return oplog.listByStyle(id);
    },

    /** 加一张款式图：只收 JPEG（前端统一压成 JPEG，Excel 也认）；thumb 是前端顺手做的小图，老页面不带 */
    addImage(id, buffer, size, user, thumb) {
      const cur = mustGet(id);
      if (!buffer || !buffer.length) throw badRequest("没收到图片");
      if (buffer.length > MAX_IMAGE_BYTES) throw badRequest("图片太大了");
      if (!isJpeg(buffer)) throw badRequest("只能传 JPG 图片");
      if (thumb && (thumb.length > MAX_THUMB_BYTES || !isJpeg(thumb))) throw badRequest("小图不对，请刷新页面再传");
      const width = side(size.width, "图片宽度");
      const height = side(size.height, "图片高度");
      const imageId = uid();
      db.tx(() => {
        if (images.count(id) >= MAX_IMAGES) throw badRequest(`款式图最多 ${MAX_IMAGES} 张`);
        images.insert({ id: imageId, styleId: id, width, height, data: buffer, thumb: thumb || null, createdBy: user.id });
        contracts.touch(cur.contractId, user.id);
        oplog.add({ contractId: cur.contractId, styleId: id, user, action: "加款式图", detail: cur.artNo });
      });
      return { id: imageId, width, height };
    },

    /** 物料图：一条物料一张，再传就换掉。物料要先存上（新加还没保存的物料前端会先保存） */
    setMaterialImage(id, materialId, buffer, size, user, thumb) {
      const cur = mustGet(id);
      if (!materials.idsByStyle(id).includes(materialId)) throw notFound("找不到这条物料，先保存再加图");
      if (!buffer || !buffer.length) throw badRequest("没收到图片");
      if (buffer.length > MAX_IMAGE_BYTES) throw badRequest("图片太大了");
      if (!isJpeg(buffer)) throw badRequest("只能传 JPG 图片");
      if (thumb && (thumb.length > MAX_THUMB_BYTES || !isJpeg(thumb))) throw badRequest("小图不对，请刷新页面再传");
      const width = side(size.width, "图片宽度");
      const height = side(size.height, "图片高度");
      const imageId = uid();
      db.tx(() => {
        images.removeMaterialImage(id, materialId);
        images.insert({ id: imageId, styleId: id, materialId, width, height, data: buffer, thumb: thumb || null, createdBy: user.id });
        contracts.touch(cur.contractId, user.id);
        oplog.add({ contractId: cur.contractId, styleId: id, user, action: "加物料图", detail: cur.artNo });
      });
      return { id: imageId, width, height };
    },

    removeMaterialImage(id, materialId, user) {
      const cur = mustGet(id);
      db.tx(() => {
        images.removeMaterialImage(id, materialId);
        contracts.touch(cur.contractId, user.id);
        oplog.add({ contractId: cur.contractId, styleId: id, user, action: "删物料图", detail: cur.artNo });
      });
    },

    removeImage(id, imageId, user) {
      const cur = mustGet(id);
      if (images.styleOf(imageId) !== id) throw notFound("找不到这张图片");
      db.tx(() => {
        images.remove(imageId);
        contracts.touch(cur.contractId, user.id);
        oplog.add({ contractId: cur.contractId, styleId: id, user, action: "删款式图", detail: cur.artNo });
      });
    },

    imageData: (imageId) => images.data(imageId),
    imageThumb: (imageId) => images.thumb(imageId),
  };
}

module.exports = { createStylesService };
