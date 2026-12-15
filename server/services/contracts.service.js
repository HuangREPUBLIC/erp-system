"use strict";
// 订单（库里叫 contracts）：新建、改抬头（季节、客户、业务员）、删除。分数（包装管理）是所有订单共用的，在 settings.service。
const { badRequest, notFound, forbidden } = require("../errors");
const { uid } = require("../utils/ids");
const V = require("../validation/fields");

/** stylesService 用来给订单页的货号卡片算件数、箱数 */
function createContractsService({ db, repos, styles: stylesService }) {
  const { contracts, styles, oplog } = repos;

  function mustGet(id) {
    const c = contracts.byId(id);
    if (!c) throw notFound("找不到这个订单");
    return c;
  }

  function readFields(input, cur = {}) {
    const pick = (key) => (input[key] !== undefined ? input[key] : cur[key]);
    return {
      contractNo: V.text(pick("contractNo"), "季节", { required: true, max: 50 }),
      customer: V.text(pick("customer"), "客户", { max: 50 }),
      salesperson: V.text(pick("salesperson"), "业务员", { max: 20 }),
      prevTotal: V.number(pick("prevTotal"), "上季件数", { integer: true }),
    };
  }

  /**
   * 上一季：号开头两段年份各减 1（FW2728 → FW2627），号（不分大小写）以它开头的别的季节里取货号最多的；
   * total 跟订单详情里货号卡片的件数一样算。认不出、找不到是 null
   */
  function prevSeason(c) {
    const m = /^([A-Za-z]+)(\d{2})(\d{2})/.exec(c.contractNo.trim());
    if (!m) return null;
    const dec = (yy) => String((Number(yy) + 99) % 100).padStart(2, "0");
    const code = (m[1] + dec(m[2]) + dec(m[3])).toUpperCase();
    const [p] = contracts.list()
      .filter((x) => x.id !== c.id && x.contractNo.trim().toUpperCase().startsWith(code))
      .sort((a, b) => b.styleCount - a.styleCount);
    return p ? { id: p.id, contractNo: p.contractNo, total: stylesService.summaries(p.id).reduce((n, s) => n + s.total, 0) } : null;
  }

  function assertContractNoUnused(contractNo, exceptId) {
    const other = contracts.byNo(contractNo);
    if (other && other.id !== exceptId) throw badRequest(`季节 ${contractNo} 的订单已经有了`);
  }

  return {
    mustGet,
    list: (q) => contracts.list(q),

    detail(id) {
      const contract = mustGet(id);
      return { contract, styles: stylesService.summaries(id), prev: prevSeason(contract) };
    },

    create(input, user) {
      const fields = readFields(input);
      assertContractNoUnused(fields.contractNo);
      const id = uid();
      db.tx(() => {
        contracts.insert({ id, ...fields, createdBy: user.id });
        oplog.add({ contractId: id, user, action: "新建订单", detail: fields.contractNo });
      });
      return contracts.byId(id);
    },

    update(id, input, user) {
      const cur = mustGet(id);
      const fields = readFields(input, cur);
      assertContractNoUnused(fields.contractNo, id);
      contracts.update(id, fields, user.id);
      oplog.add({ contractId: id, user, action: "修改订单", detail: fields.contractNo });
      return contracts.byId(id);
    },

    remove(id, user) {
      const cur = mustGet(id);
      // 整个订单连货号一起删，影响太大：订单里还有货号时只让管理员删
      if (user.role !== "admin" && styles.countByContract(id) > 0) {
        throw forbidden("订单里还有货号，只有管理员能删整个订单");
      }
      contracts.remove(id);
      oplog.add({ user, action: "删除订单", detail: cur.contractNo });
    },
  };
}

module.exports = { createContractsService };
