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

module.exports = { slipNo };
