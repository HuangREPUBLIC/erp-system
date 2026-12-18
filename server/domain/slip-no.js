"use strict";

/**
 * 单号 = 字 + 季节 + 合同号：采购合同「采」、入库「入」、出库「出」（采FW2728ML007、入FW2728ML007、出FW2728ML007）。
 * 季节去掉结尾的「订单」两个字；入库 / 出库后面再接批次 A、B…
 */
function slipNo(kind, contractNo, poNo) {
  return `${kind}${String(contractNo || "").trim().replace(/订单$/, "")}${String(poNo || "").trim()}`;
}

/** 分批入库第 k 批（从 0 起）的号尾：第一批就是 A，k = 1 → B…；不带尾巴的号是主单（各批合计）。出库单号也接同样的尾巴 */
const batchSuffix = (k) => String.fromCharCode(65 + (k || 0));
/** 主单号接第 k 批的号尾；追加单（号尾本来就是字母 ML007A）中间加一道 -，不然 入…ML007A 跟原单第一批撞号 */
const withBatch = (no, k) => (no ? `${no}${/[A-Za-z]$/.test(no) ? "-" : ""}${batchSuffix(k)}` : "");
/** 第 k 批的入库单号 = 主单号 + 号尾；还没排号是空。退库那批字头是「退」（退FW2728ML007C） */
const rcNo = (o, k) => {
  const no = withBatch(o.receiptNo, k);
  return o.receipts && o.receipts[k] && o.receipts[k].ret ? no.replace(/^入/, "退") : no;
};

module.exports = { slipNo, batchSuffix, withBatch, rcNo };
