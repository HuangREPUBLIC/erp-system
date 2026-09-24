#!/usr/bin/env python3
"""开发用：从原 FW2728 Excel 导出测试核对数据（Excel 自己算出来的结果）。

用法：python3 scripts/dev/make_fixtures.py <原Excel路径>
输出：test/fixtures/fw2728-expected.json
      { "物料明细总表": {"R2C1": 1, ...}, "2-货号-面料表": {...}, ... }
只取总表前 201 行（两个有数据的货号）和这两款的三张表；嵌入图片公式（DISPIMG）跳过。
"""
import json
import os
import sys

import openpyxl

SHEETS = [
    ("物料明细总表", 201, 70),
    ("2-货号-面料表", 30, 12),
    ("2-货号-订单表", 71, 11),
    ("2-货号-唛头表", 36, 14),
    ("102-货号-面料表", 30, 12),
    ("102-货号-订单表", 71, 11),
    ("102-货号-唛头表", 36, 14),
]


def main(src):
    wb = openpyxl.load_workbook(src, data_only=True)
    out = {}
    for name, max_row, max_col in SHEETS:
        ws = wb[name]
        cells = {}
        for row in ws.iter_rows(min_row=1, max_row=max_row, max_col=max_col):
            for c in row:
                v = c.value
                if v is None or (isinstance(v, str) and "DISPIMG" in v):
                    continue
                cells[f"R{c.row}C{c.column}"] = v
        out[name] = cells
    dst = os.path.join(os.path.dirname(__file__), "..", "..", "test", "fixtures", "fw2728-expected.json")
    with open(dst, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=0)
    print("写入", os.path.abspath(dst), {k: len(v) for k, v in out.items()})


if __name__ == "__main__":
    main(sys.argv[1])
