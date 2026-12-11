"use strict";
// 货号：新建、读整份数据（带计算结果）、整份保存（版本号核对）、复制、删除、操作记录、最近改过的货号、款式图。
const { badRequest, notFound, conflict } = require("../errors");
const { uid } = require("../utils/ids");
const { validateStyleDoc } = require("../validation/style-doc");
const V = require("../validation/fields");
const { computeStyle } = require("../../shared/calc");
const { buildStyleSheets, CELL_STYLES } = require("../sheets");

const SAVE_LOG_MERGE_MS = 10 * 60 * 1000;
const MAX_IMAGES = 6;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // 前端压到最长边 1600、JPEG，一般几百 KB
const MAX_THUMB_BYTES = 512 * 1024; // 小图短边 240，一般十几 KB
const isJpeg = (b) => !!b && b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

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
    styles.replacePackings(id, doc.packings);
    materials.replaceAll(id, doc.materials);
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
          if (!root || root === l.poId) delete b.src;
          else b.src = root;
        }
      }
    }
  }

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
    };
  }

  /** 货号页一次拿全：再带上最后修改人 */
  function get(id) {
    const { contract, doc, computed, poNos, images: imgs } = context(id);
    return { style: doc, computed, contract, poNos, images: imgs, updatedByName: nameOf(doc.updatedBy) };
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
      return list.map((s) => {
        const doc = loadDoc(s.id);
        const c = computeStyle(doc);
        return {
          ...s, imageIds: imageIds.get(s.id), colorNames: doc.colors.map((x) => x.name).filter(Boolean),
          total: c.cut.total, boxes: c.totalBoxes, bagCost: c.costing.bagCost, boxCost: c.costing.boxCost,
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
      const alias = packings.aliases();
      for (const p of Array.isArray(input.doc && input.doc.packings) ? input.doc.packings : []) {
        if (p && alias.has(p.packingId)) p.packingId = alias.get(p.packingId);
      }
      const doc = validateStyleDoc(input.doc, { packings: packings.list() });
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
    createFromDoc(contractId, input, user) {
      if (!contracts.byId(contractId)) throw notFound("找不到这个订单");
      const doc = validateStyleDoc(input, { packings: packings.list() }, { allowNegativeFee: true });
      assertArtNoFree(contractId, doc.artNo);
      const id = uid();
      // 导入时物料行可以带这个订单的采购订单（import.service 按老表的采购合同号建好的）
      settleIds(id, doc.materials, true);
      settlePoIds(contractId, doc.materials);
      settleBatchSrc(doc.materials);
      db.tx(() => {
        styles.insert({ ...doc, id, contractId, seq: styles.nextSeq(contractId), createdBy: user.id });
        writeChildren(id, doc);
        contracts.touch(contractId, user.id);
        oplog.add({ contractId, styleId: id, user, action: "导入", detail: doc.artNo });
      });
      return id;
    },

    copy(id, user) {
      const src = loadDoc(id);
      const newId = uid();
      const artNo = copyName(src.contractId, src.artNo);
      settleIds(newId, src.materials, true);
      // 新货号的料还没采购、还没出库：不带采购订单，也不带出库批次
      for (const m of src.materials) for (const l of m.lines) { l.poId = null; l.batches = []; }
      db.tx(() => {
        styles.insert({ ...src, id: newId, artNo, seq: styles.nextSeq(src.contractId), createdBy: user.id });
        writeChildren(newId, src);
        images.copyAll(id, newId, uid);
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
