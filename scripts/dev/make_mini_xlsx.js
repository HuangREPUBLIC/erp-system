"use strict";
// 开发用：从原 FW2728 Excel 抽出导入测试用的迷你样本（保留公式和计算结果，不含图片）。
// 用法：node scripts/dev/make_mini_xlsx.js <原Excel路径>
// 输出：test/fixtures/fw2728-mini.xlsx（物料明细总表前 201 行 + 2-货号-面料表前 4 行）
const path = require("path");
const ExcelJS = require("exceljs");

const KEEP = { "物料明细总表": 201, "2-货号-面料表": 4 };

async function main(src) {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(src, { sharedStrings: "cache", worksheets: "emit", styles: "ignore", hyperlinks: "ignore" });
  const out = new ExcelJS.Workbook();
  for await (const ws of reader) {
    const maxRow = KEEP[ws.name];
    if (!maxRow) continue;
    const target = out.addWorksheet(ws.name);
    for await (const row of ws) {
      if (row.number > maxRow) break;
      row.eachCell({ includeEmpty: false }, (cell, col) => {
        let v = cell.value;
        // 共享公式的子格子读出来公式是空串，写回去就只留结果
        if (v && typeof v === "object" && "formula" in v && !v.formula) v = v.result;
        target.getCell(row.number, col).value = v;
      });
    }
  }
  const dst = path.join(__dirname, "..", "..", "test", "fixtures", "fw2728-mini.xlsx");
  await out.xlsx.writeFile(dst);
  console.log("写入", dst);
}

main(process.argv[2]).catch((e) => {
  console.error(e);
  process.exit(1);
});
