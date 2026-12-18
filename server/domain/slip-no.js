"use strict";

/**
 * 入库单号、出库单号：季节 + 合同号字头 + 4 位流水（FW2627ML0001）。taken 是这个季节已经用过的号，接着最大的往后排；
 * 合同号开头没有字母的就是 季节 + 流水
 */
function slipNo(contractNo, poNo, taken) {
  const head = `${String(contractNo || "").trim()}${(/^[A-Za-z]+/.exec(String(poNo || "").trim()) || [""])[0].toUpperCase()}`;
  let max = 0;
  for (const no of taken) {
    if (no && no.startsWith(head) && /^\d{4,}$/.test(no.slice(head.length))) max = Math.max(max, Number(no.slice(head.length)));
  }
  return head + String(max + 1).padStart(4, "0");
}

/** 分批入库第 k 批（从 0 起）的号尾：第一批就是 A，k = 1 → B…；不带尾巴的号是主单（各批合计）。出库单号也接同样的尾巴 */
const batchSuffix = (k) => String.fromCharCode(65 + (k || 0));
/** 第 k 批的入库单号 = 主单号 + 号尾；还没排号是空 */
const rcNo = (o, k) => (o.receiptNo ? o.receiptNo + batchSuffix(k) : "");

module.exports = { slipNo, batchSuffix, rcNo };
