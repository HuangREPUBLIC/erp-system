"use strict";
// 导入老 Excel：先预览（读出合同号、货号、提示），确认后再真正建合同和货号（一个事务：要么全进，要么全不进）。
// 预览结果按令牌暂存在内存里 30 分钟，确认时不用再传一遍大文件。
const { badRequest } = require("../errors");
const { uid } = require("../utils/ids");
const { computeStyle } = require("../../shared/calc");
const { readWorkbook } = require("./workbook-reader");
const { parseMasterSheet } = require("./master-sheet-parser");

const TTL = 30 * 60 * 1000;

function createImportService({ db, repos, styles: stylesService, contracts: contractsService, purchaseOrders }) {
  const pending = new Map();

  function sweep() {
    const now = Date.now();
    for (const [token, job] of pending) if (job.expires < now) pending.delete(token);
  }

  /** 解析出的分数按名字对到合同的分数上；名字对不上就按顺序对（包装和配比方式要一致） */
  function mapPackings(parsed, contractPackings, warn) {
    return parsed.map((p, i) => {
      const hit = contractPackings.find((cp) => cp.name === p.name)
        || (contractPackings[i] && contractPackings[i].pack === p.pack && contractPackings[i].mode === p.mode ? contractPackings[i] : null);
      if (!hit) {
        if (p.target || Object.keys(p.qty).length) warn(`合同里没有「${p.name}」这种分数，这部分数量没导入`);
        return null;
      }
      return { packingId: hit.id, target: p.target, qty: p.qty };
    }).filter(Boolean);
  }

  return {
    async preview(buffer, user) {
      sweep();
      const book = await readWorkbook(buffer);
      const { styles, warnings } = parseMasterSheet(book);
      if (!styles.length) throw badRequest("总表里没有找到任何货号");
      const contractNo = book.head.contractNo ? String(book.head.contractNo).trim() : "";
      const salesperson = book.head.salesperson ? String(book.head.salesperson).trim() : "";
      const existing = contractNo ? repos.contracts.byNo(contractNo) : null;
      const token = uid();
      pending.set(token, { userId: user.id, styles, warnings, contractNo, salesperson, expires: Date.now() + TTL });
      return {
        token, contractNo, salesperson, contractExists: !!existing, warnings,
        styles: styles.map((d) => {
          const c = computeStyle(d);
          return {
            artNo: d.artNo, modelNo: d.modelNo, modelName: d.modelName, colors: d.colors.map((x) => x.name),
            total: c.cut.total, materials: d.materials.length,
            exists: !!existing && repos.styles.artNoTaken(existing.id, d.artNo),
          };
        }),
      };
    },

    /** contractNo 可以在预览页改（文件里没读到合同号时必须填） */
    commit(token, input, user) {
      sweep();
      const job = pending.get(token);
      if (!job || job.userId !== user.id) throw badRequest("导入已过期，请重新上传文件");
      const contractNo = String((input && input.contractNo) || job.contractNo || "").trim();
      if (!contractNo) throw badRequest("文件里没读到合同号，请填写合同号");

      return db.tx(() => {
        const contract = repos.contracts.byNo(contractNo)
          || contractsService.create({ contractNo, salesperson: job.salesperson }, user);
        const contractPackings = repos.packings.listByContract(contract.id);
        const created = [];
        const skipped = [];
        const warnings = [];
        for (const doc of job.styles) {
          if (repos.styles.artNoTaken(contract.id, doc.artNo)) {
            skipped.push(doc.artNo);
            continue;
          }
          const packings = mapPackings(doc.packings, contractPackings, (m) => warnings.push(`${doc.artNo}：${m}`));
          // 老表每行写的采购合同号 → 这个合同下同号的采购合同（没有就建）
          const materials = doc.materials.map((m) => {
            const poId = m.purchaseNo && m.kind !== "labor" ? purchaseOrders.ensureByNo(contract.id, m.purchaseNo, m.supplier, user) : null;
            return { ...m, lines: m.lines.map((l) => ({ ...l, poId })) };
          });
          stylesService.createFromDoc(contract.id, { ...doc, packings, materials }, user);
          created.push(doc.artNo);
        }
        pending.delete(token);
        return { contractId: contract.id, created, skipped, warnings };
      });
    },
  };
}

module.exports = { createImportService };
