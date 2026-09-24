"use strict";
// 合同：新建（自动带默认分数方案）、改抬头、删除、改分数方案。
const { badRequest, notFound, conflict, forbidden } = require("../errors");
const { uid } = require("../utils/ids");
const V = require("../validation/fields");

// 跟 Excel 订单表的「分数（1）…（6）」顺序一致
const DEFAULT_PACKINGS = [
  { name: "意大利胶袋正配AB", code: "AB", pack: "bag", mode: "ratio" },
  { name: "意大利胶袋非正配PB", code: "PB", pack: "bag", mode: "free" },
  { name: "希腊胶袋非正配PB", code: "PB", pack: "bag", mode: "free" },
  { name: "意大利纸盒正配AS", code: "AS", pack: "box", mode: "ratio" },
  { name: "意大利纸盒非正配PS", code: "PS", pack: "box", mode: "free" },
  { name: "希腊纸盒非正配PS", code: "PS", pack: "box", mode: "free" },
];
const MAX_PACKINGS = 12;

/** stylesService 用来给合同页的货号卡片算件数、箱数 */
function createContractsService({ db, repos, styles: stylesService }) {
  const { contracts, packings, styles, oplog } = repos;

  function mustGet(id) {
    const c = contracts.byId(id);
    if (!c) throw notFound("找不到这个合同");
    return c;
  }

  function readFields(input, cur = {}) {
    const pick = (key) => (input[key] !== undefined ? input[key] : cur[key]);
    return {
      contractNo: V.text(pick("contractNo"), "合同号", { required: true, max: 50 }),
      customer: V.text(pick("customer"), "客户", { max: 50 }),
      salesperson: V.text(pick("salesperson"), "业务员", { max: 20 }),
      remark: V.text(pick("remark"), "备注", { max: 500 }),
    };
  }

  function assertContractNoUnused(contractNo, exceptId) {
    const other = contracts.byNo(contractNo);
    if (other && other.id !== exceptId) throw badRequest(`合同号 ${contractNo} 已经存在`);
  }

  function readPacking(p, i) {
    return {
      id: p.id || null,
      seq: i + 1,
      name: V.text(p.name, "分数名称", { required: true, max: 30 }),
      code: V.text(p.code, "分数代码", { max: 10 }),
      pack: V.oneOf(p.pack, ["bag", "box"], "包装方式"),
      mode: V.oneOf(p.mode, ["ratio", "free"], "配比方式"),
    };
  }

  return {
    DEFAULT_PACKINGS,
    mustGet,
    list: (q) => contracts.list(q),

    detail(id) {
      const contract = mustGet(id);
      return {
        contract,
        packings: packings.listByContract(id),
        styles: stylesService.summaries(id),
        packingsLocked: styles.countNonDraft(id) > 0,
      };
    },

    create(input, user) {
      const fields = readFields(input);
      assertContractNoUnused(fields.contractNo);
      const id = uid();
      db.tx(() => {
        contracts.insert({ id, ...fields, createdBy: user.id });
        DEFAULT_PACKINGS.forEach((p, i) => packings.insert({ id: uid(), contractId: id, seq: i + 1, ...p }));
        oplog.add({ contractId: id, user, action: "新建合同", detail: fields.contractNo });
      });
      return contracts.byId(id);
    },

    update(id, input, user) {
      const cur = mustGet(id);
      const fields = readFields(input, cur);
      assertContractNoUnused(fields.contractNo, id);
      contracts.update(id, fields);
      oplog.add({ contractId: id, user, action: "修改合同", detail: fields.contractNo });
      return contracts.byId(id);
    },

    remove(id, user) {
      const cur = mustGet(id);
      if (user.role !== "admin" && styles.countNonDraft(id) > 0) {
        throw forbidden("合同里有待审核或已通过的货号，只有管理员能删");
      }
      contracts.remove(id);
      oplog.add({ user, action: "删除合同", detail: cur.contractNo });
    },

    /** 整体替换分数方案：带 id 的更新、不带的新增、没提到的删除 */
    setPackings(id, list, user) {
      mustGet(id);
      if (styles.countNonDraft(id) > 0) {
        throw conflict("合同里有待审核或已通过的货号，分数方案不能改（先撤回审核）");
      }
      if (!Array.isArray(list) || list.length === 0) throw badRequest("至少要有一种分数");
      if (list.length > MAX_PACKINGS) throw badRequest(`分数最多 ${MAX_PACKINGS} 种`);
      const next = list.map(readPacking);
      const existing = new Map(packings.listByContract(id).map((p) => [p.id, p]));
      db.tx(() => {
        for (const p of next) {
          if (p.id && existing.has(p.id)) {
            packings.update(p);
            existing.delete(p.id);
          } else {
            packings.insert({ ...p, id: uid(), contractId: id });
          }
        }
        for (const gone of existing.keys()) packings.remove(gone);
        contracts.touch(id);
        oplog.add({ contractId: id, user, action: "修改分数方案", detail: next.map((p) => p.name).join("、") });
      });
      return packings.listByContract(id);
    },
  };
}

module.exports = { createContractsService, DEFAULT_PACKINGS };
