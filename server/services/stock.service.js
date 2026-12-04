"use strict";
// 库存管理（余料进销存）：各货号「领料与成本」里填了领料数的物料，余欠 = 领料数 − 用料数，
// 按物料（类别 + 名称 + 颜色 + 单位）把所有订单的加起来，正的是余料、负的是欠料。
// 盘点后可以手动修正成实际数：记下改前改后，结余 = 各货号余欠合计 + 历次（改后 − 改前），以后货号里的余欠变了结余跟着变。
const { badRequest, notFound } = require("../errors");
const V = require("../validation/fields");
const { computeStyle, KINDS } = require("../../shared/calc");

const KIND_ORDER = Object.keys(KINDS).filter((k) => k !== "labor");
const norm = (v) => String(v == null ? "" : v).trim();
const keyOf = (kind, name, color, unit) => JSON.stringify([kind, norm(name), norm(color), norm(unit)]);
const zh = (a, b) => String(a || "").localeCompare(String(b || ""), "zh-CN", { numeric: true });

function createStockService({ db, repos, styles: stylesService }) {
  const { stock, contracts, oplog } = repos;

  function list() {
    const items = new Map();
    const itemOf = (key) => {
      if (!items.has(key)) {
        const [kind, name, color, unit] = JSON.parse(key);
        items.set(key, { key, kind, name, color, unit, suppliers: [], sources: [], fixes: [], computed: 0, fixed: 0 });
      }
      return items.get(key);
    };
    for (const c of contracts.list()) {
      for (const s of repos.styles.summariesByContract(c.id)) {
        const doc = stylesService.loadDoc(s.id);
        const computed = computeStyle(doc);
        doc.materials.forEach((m, i) => {
          if (m.kind === "labor") return;
          m.lines.forEach((l, j) => {
            const cl = computed.materials[i].lines[j];
            if (cl.pickedDefault) return; // 领料数还没填的不算（默认值是估的）
            const it = itemOf(keyOf(m.kind, m.name || m.label, l.color, m.unit));
            if (m.supplier && !it.suppliers.includes(m.supplier)) it.suppliers.push(m.supplier);
            it.computed += cl.surplus;
            const color = doc.colors.find((x) => x.idx === l.colorIdx);
            it.sources.push({
              contractId: c.id, contractNo: c.contractNo, styleId: doc.id, artNo: doc.artNo,
              colorIdx: l.colorIdx, colorName: color ? color.name : "", basis: m.basis,
              picked: cl.picked, useMat: cl.useMat, surplus: cl.surplus,
              useMissing: m.netUse == null && m.confirmUse == null, // 单耗没填，用料是 0，领多少都算成余料
            });
          });
        });
      }
    }
    for (const f of stock.fixes()) {
      const it = itemOf(f.key);
      it.fixed += f.after - f.before;
      it.fixes.push(f);
    }
    return [...items.values()]
      .map(({ fixed, ...it }) => ({ ...it, qty: it.computed + fixed }))
      .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || zh(a.name, b.name) || zh(a.color, b.color));
  }

  return {
    list,

    /** 修正成实际数（欠的是负数）：在现在的结余上记一笔改前 → 改后 */
    fix(input, user) {
      const body = input || {};
      const cur = list().find((it) => it.key === body.key);
      if (!cur) throw notFound("找不到这个物料，刷新页面再试");
      const after = V.number(body.qty, "实际数量", { min: -1e9, max: 1e9 });
      if (after === null) throw badRequest("请填实际数量");
      if (Math.abs(after - cur.qty) < 5e-4) return list(); // 跟现在一样（或连点了两下）不记
      db.tx(() => {
        stock.addFix({ key: cur.key, before: cur.qty, after, userId: user.id });
        oplog.add({ user, action: "修正库存", detail: `${[cur.name, cur.color].filter(Boolean).join(" ")}：${+cur.qty.toFixed(3)} → ${after} ${cur.unit}` });
      });
      return list();
    },
  };
}

module.exports = { createStockService };
