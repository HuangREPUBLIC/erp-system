"use strict";
// 货号：新建、读整份数据（带计算结果）、整份保存（草稿 + 版本号核对）、复制、删除、操作记录。
const { badRequest, notFound, conflict, forbidden } = require("../errors");
const { uid } = require("../utils/ids");
const { validateStyleDoc } = require("../validation/style-doc");
const V = require("../validation/fields");
const { computeStyle } = require("../../shared/calc");
const { buildStyleSheets, CELL_STYLES } = require("../sheets");

const SAVE_LOG_MERGE_MS = 10 * 60 * 1000;

function createStylesService({ db, repos }) {
  const { styles, materials, contracts, packings, oplog } = repos;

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
      packings: styles.packings(id, base.contractId),
      materials: materials.listByStyle(id),
    };
  }

  function writeChildren(id, doc) {
    styles.replaceColors(id, doc.colors);
    styles.replacePackings(id, doc.packings);
    materials.replaceAll(id, doc.materials);
  }

  function assertArtNoFree(contractId, artNo, exceptId) {
    if (styles.artNoTaken(contractId, artNo, exceptId)) throw badRequest(`货号 ${artNo} 在这个合同里已经有了`);
  }

  /** 复制时起个不重名的货号：FA10131-副本、FA10131-副本2 … */
  function copyName(contractId, artNo) {
    for (let n = 1; ; n++) {
      const name = `${artNo}-副本${n === 1 ? "" : n}`;
      if (!styles.artNoTaken(contractId, name)) return name;
    }
  }

  const nameOf = (userId) => (userId && (repos.users.byId(userId) || {}).name) || "";

  /** 整份数据 + 计算结果 + 所属合同 + 提交/审核人姓名，货号页一次拿全 */
  function get(id) {
    const doc = loadDoc(id);
    return {
      style: doc,
      computed: computeStyle(doc),
      contract: contracts.byId(doc.contractId),
      people: { submittedBy: nameOf(doc.submittedBy), reviewedBy: nameOf(doc.reviewedBy) },
    };
  }

  /** 三张表的表格模型（网页预览用；导出 Excel 用的是同一份） */
  function sheets(id) {
    const doc = loadDoc(id);
    const ctx = { contract: contracts.byId(doc.contractId), doc, computed: computeStyle(doc) };
    return { styles: CELL_STYLES, sheets: buildStyleSheets(ctx).map((g) => g.toJSON()) };
  }

  return {
    mustGet,
    loadDoc,
    get,
    sheets,

    /** 合同页货号卡片：基本信息 + 件数、箱数、决算 */
    summaries(contractId) {
      return styles.summariesByContract(contractId).map((s) => {
        const doc = loadDoc(s.id);
        const c = computeStyle(doc);
        return {
          ...s, colorNames: doc.colors.map((x) => x.name).filter(Boolean),
          total: c.cut.total, boxes: c.totalBoxes, bagCost: c.costing.bagCost, boxCost: c.costing.boxCost,
        };
      });
    },

    create(contractId, input, user) {
      if (!contracts.byId(contractId)) throw notFound("找不到这个合同");
      const artNo = V.text(input.artNo, "货号", { required: true, max: 50 });
      assertArtNoFree(contractId, artNo);
      const id = uid();
      db.tx(() => {
        styles.insert({
          id, contractId, seq: styles.nextSeq(contractId), artNo, createdBy: user.id,
          modelNo: V.text(input.modelNo, "款式号", { max: 100 }),
          modelName: V.text(input.modelName, "款式", { max: 100 }),
        });
        contracts.touch(contractId);
        oplog.add({ contractId, styleId: id, user, action: "新建货号", detail: artNo });
      });
      return loadDoc(id);
    },

    save(id, input, user) {
      const cur = mustGet(id);
      if (cur.status !== "draft") throw conflict("只有草稿能修改；待审核的先撤回，已通过的请管理员撤回审核");
      if (Number(input.version) !== cur.version) {
        throw conflict("数据已被别人修改，请刷新后再改", { version: cur.version });
      }
      const doc = validateStyleDoc(input.doc, { packings: packings.listByContract(cur.contractId) });
      assertArtNoFree(cur.contractId, doc.artNo, id);
      db.tx(() => {
        // 版本号放在 UPDATE 条件里再核一次，两个人同时点保存也只会成功一个
        if (!styles.updateBase(id, doc, cur.version, user.id)) throw conflict("数据已被别人修改，请刷新后再改");
        writeChildren(id, doc);
        contracts.touch(cur.contractId);
        // 自动保存很频繁，同一个人 10 分钟内的连续保存在操作记录里只算一条
        const entry = { contractId: cur.contractId, styleId: id, user, action: "保存", detail: doc.artNo };
        if (!oplog.touchRecent(entry, SAVE_LOG_MERGE_MS)) oplog.add(entry);
      });
      return get(id);
    },

    /**
     * 按整份数据新建一个货号（导入老 Excel 用）。doc.packings 里的 packingId 要已经换成这个合同的分数 id。
     * 附加费用允许为负（老表里有），其余照常校验。
     */
    createFromDoc(contractId, input, user, action = "导入") {
      if (!contracts.byId(contractId)) throw notFound("找不到这个合同");
      const doc = validateStyleDoc(input, { packings: packings.listByContract(contractId) }, { allowNegativeFee: true });
      assertArtNoFree(contractId, doc.artNo);
      const id = uid();
      db.tx(() => {
        styles.insert({ ...doc, id, contractId, seq: styles.nextSeq(contractId), createdBy: user.id });
        writeChildren(id, doc);
        contracts.touch(contractId);
        oplog.add({ contractId, styleId: id, user, action, detail: doc.artNo });
      });
      return loadDoc(id);
    },

    copy(id, user) {
      const src = loadDoc(id);
      const newId = uid();
      const artNo = copyName(src.contractId, src.artNo);
      db.tx(() => {
        styles.insert({ ...src, id: newId, artNo, seq: styles.nextSeq(src.contractId), createdBy: user.id });
        writeChildren(newId, src);
        contracts.touch(src.contractId);
        oplog.add({ contractId: src.contractId, styleId: newId, user, action: "复制货号", detail: `从 ${src.artNo} 复制` });
      });
      return loadDoc(newId);
    },

    remove(id, user) {
      const cur = mustGet(id);
      if (cur.status !== "draft" && user.role !== "admin") throw forbidden("只有草稿能删；待审核、已通过的请管理员删");
      db.tx(() => {
        styles.remove(id);
        contracts.touch(cur.contractId);
        oplog.add({ contractId: cur.contractId, user, action: "删除货号", detail: cur.artNo });
      });
    },

    /** 最近改过的草稿，带件数 */
    recentDrafts(limit = 12) {
      return styles.listRecentDrafts(limit).map((s) => ({ ...s, total: computeStyle(loadDoc(s.id)).cut.total }));
    },

    log: (id) => {
      mustGet(id);
      return oplog.listByStyle(id);
    },
  };
}

module.exports = { createStylesService };
