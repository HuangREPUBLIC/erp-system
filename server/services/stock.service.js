"use strict";
// 库存管理：库存只认采购入库和出库。
//   一条库存 = 一张采购订单（合同号，追加单 ML001A 算在原单 ML001 下）里的一种料（类别 + 名称 + 颜色 + 单位）；
//   库存 = 入库实收 − 出库（货号「出库与成本」里各批的出库数，来源默认是物料行自己的采购订单，可以改成别张的库存）± 盘点；
//   金额 = 库存 × 入库均价。没挂采购订单的出库不进库存（采购出库页照样列出来）。
//   入库照采购订单带入、出库照入库带入（auto），有人核对改过的是「已校正」；两边都带上所在订单的季节、业务员。
// 盘点：填盘点后的实际数，记改前改后（stock_fixes，item_key 是 [原单 id, 类别, 名称, 颜色, 单位]；以前按物料汇总的老记录不再算）。
const { badRequest, notFound } = require("../errors");
const V = require("../validation/fields");
const { KINDS } = require("../../shared/calc");
const { gsmText, today } = require("./purchase-orders.service");

const KIND_ORDER = Object.keys(KINDS).filter((k) => k !== "labor");
const norm = (v) => String(v == null ? "" : v).trim();
const zh = (a, b) => String(a || "").localeCompare(String(b || ""), "zh-CN", { numeric: true });
const round2 = (v) => Math.round(Math.round(v * 1e6) / 1e4) / 100;
const keyOf = (rootId, kind, name, color, unit) => JSON.stringify([rootId, kind, norm(name), norm(color), norm(unit)]);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 采购出库页传来的「哪一批」 */
function readRef(r) {
  const materialId = r && typeof r.materialId === "string" ? r.materialId : "";
  const colorIdx = r && r.colorIdx !== null && r.colorIdx !== undefined && r.colorIdx !== "" ? Number(r.colorIdx) : null;
  const batch = Number(r && r.batch);
  if (!materialId || (colorIdx !== null && !Number.isInteger(colorIdx)) || !Number.isInteger(batch) || batch < 1) {
    throw badRequest("出库不对，刷新页面再试");
  }
  return { materialId, colorIdx, batch };
}

function createStockService({ db, repos }) {
  const { stock, purchaseOrders: pos, materials, oplog } = repos;

  /** 全部采购订单，和 id → 原单 id */
  function ordersIndex() {
    const orders = pos.listAll();
    const byId = new Map(orders.map((o) => [o.id, o]));
    const rootOf = (id) => {
      const o = id && byId.get(id);
      return o ? o.baseId || o.id : null;
    };
    return { orders, byId, rootOf };
  }

  /** 出库：每批一行（填了出库数的），来源换成原单 id */
  function outRows(rootOf) {
    const rows = [];
    for (const l of materials.batchLines()) {
      l.batches.forEach((b, i) => {
        if (b.picked === null || b.picked === undefined) return;
        rows.push({
          contractId: l.contractId, contractNo: l.contractNo, salesperson: l.salesperson || "", customer: l.customer || "",
          styleId: l.styleId, artNo: l.artNo, factory: norm(l.factory), materialId: l.materialId, colorIdx: l.colorIdx,
          kind: l.kind, name: norm(l.name), color: norm(l.color), unit: norm(l.unit), linePrice: l.price,
          gsm: gsmText([l.gsm]), matSupplier: norm(l.supplier),
          batch: i + 1, date: b.date || "", qty: b.picked, srcId: rootOf(b.src || b.po || l.poId),
          checked: !b.auto, ref: typeof b.ref === "number" ? b.ref : null,
        });
      });
    }
    return rows;
  }

  function build() {
    const { orders, byId, rootOf } = ordersIndex();
    const items = new Map();
    const itemOf = (root, kind, name, color, unit) => {
      const key = keyOf(root, kind, name, color, unit);
      if (!items.has(key)) {
        const o = byId.get(root);
        items.set(key, {
          key, poId: root, poNo: o.poNo, contractId: o.contractId, contractNo: o.contractNo, salesperson: o.salesperson || "", supplier: o.supplier,
          kind, name: norm(name), color: norm(color), unit: norm(unit),
          inQty: 0, inValue: 0, outQty: 0, fixQty: 0, ins: [], outs: [], fixes: [],
        });
      }
      return items.get(key);
    };
    for (const o of orders) {
      for (const r of o.received) {
        if (!r.qty) continue;
        const it = itemOf(rootOf(o.id), r.kind, r.name, r.color, r.unit);
        it.inQty += r.qty;
        it.inValue += r.qty * (Number(r.price) || 0);
        it.ins.push({
          poId: o.id, poNo: o.poNo, date: o.receivedOn, qty: r.qty, price: r.price, amount: round2(r.qty * (Number(r.price) || 0)), checked: !!r.checked,
        });
      }
    }
    const outs = outRows(rootOf);
    for (const x of outs) {
      if (!x.srcId) continue;
      const it = itemOf(x.srcId, x.kind, x.name, x.color, x.unit);
      it.outQty += x.qty;
      it.outs.push({
        date: x.date, contractId: x.contractId, contractNo: x.contractNo, salesperson: x.salesperson, styleId: x.styleId, artNo: x.artNo,
        factory: x.factory, batch: x.batch, qty: x.qty, checked: x.checked,
      });
    }
    for (const f of stock.fixes()) {
      let k;
      try { k = JSON.parse(f.key); } catch { continue; }
      if (!Array.isArray(k) || k.length !== 5 || !byId.has(k[0])) continue;
      const it = itemOf(...k);
      it.fixQty += f.after - f.before;
      it.fixes.push(f);
    }
    const list = [...items.values()].map(({ inValue, fixQty, ...it }) => {
      const price = it.inQty > 0 ? inValue / it.inQty : null;
      const qty = round2(it.inQty - it.outQty + fixQty);
      return {
        ...it, inQty: round2(it.inQty), outQty: round2(it.outQty), qty, price, amount: price === null ? null : round2(qty * price),
        unchecked: it.ins.some((x) => !x.checked) || it.outs.some((x) => !x.checked),
      };
    }).sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || zh(a.name, b.name) || zh(a.color, b.color)
      || zh(a.unit, b.unit) || zh(a.contractNo, b.contractNo) || zh(a.poNo, b.poNo));
    return { list, outs, byId };
  }

  const list = () => build().list;

  return {
    list,

    /** 库存提示用：库存大于 0 的（物料页、采购订单页、出库选来源），再带上全部原单的编号（出库来源显示单号） */
    available() {
      const { list: items, byId } = build();
      return {
        items: items.filter((it) => it.qty > 1e-9)
          .map(({ key, poId, poNo, contractNo, kind, name, color, unit, qty, price }) => ({ key, poId, poNo, contractNo, kind, name, color, unit, qty, price })),
        orders: [...byId.values()].filter((o) => !o.baseId).map((o) => ({ id: o.id, poNo: o.poNo, contractNo: o.contractNo })),
      };
    },

    /**
     * 采购出库：每批一行，带来源采购订单号、单价（来源库存的入库均价，没入库的用物料行单价）、金额。
     * 页面按日期 + 工厂合成一张出库单
     */
    outbound() {
      const { list: items, outs, byId } = build();
      const priceOf = new Map(items.map((it) => [it.key, it.price]));
      return outs.map((x) => {
        const p = x.srcId ? priceOf.get(keyOf(x.srcId, x.kind, x.name, x.color, x.unit)) : null;
        const price = p !== null && p !== undefined ? p : x.linePrice;
        const src = x.srcId ? byId.get(x.srcId) : null;
        return {
          ...x, srcNo: src ? src.poNo : "", supplier: src ? src.supplier : x.matSupplier, price,
          amount: price === null || price === undefined ? null : round2(x.qty * price),
        };
      });
    },

    /**
     * 采购出库台账（照参考表：出库日期、合同号、业务员、采购工厂、采购品名、颜色、克重、出库数量、单位、采购单价、采购金额、出库工厂）：
     * 按出库日期排；contractId 给了只要这个季节的
     */
    outboundLedger(contractId) {
      return this.outbound().filter((x) => !contractId || x.contractId === contractId)
        .map((x) => ({ date: x.date, no: x.srcNo, salesperson: x.salesperson, supplier: x.supplier, name: x.name, color: x.color,
          gsm: x.gsm, qty: x.qty, unit: x.unit, price: x.price, factory: x.factory }))
        .sort((a, b) => (!a.date) - (!b.date) || a.date.localeCompare(b.date) || a.no.localeCompare(b.no, "zh-CN", { numeric: true }));
    },

    /**
     * 采购出库页改一批出库：qty = 出库数（改了就是已校正），checked = 点「未校正 / 已校正」。
     * ref = { materialId, colorIdx, batch（第几批，从 1 起） }；动到的货号版本号 +1（开着那个货号的人保存时会提示刷新）
     */
    setOut(input, user) {
      const body = input || {};
      if (Array.isArray(body.refs)) { // 一张出库单「全部校正」：只改校正，不改数
        const refs = body.refs.map(readRef);
        db.tx(() => {
          const touched = new Set();
          for (const ref of refs) {
            const cur = materials.lineBatches(ref.materialId, ref.colorIdx);
            if (!cur || !cur.batches[ref.batch - 1]) continue;
            materials.setLineBatches(ref.materialId, ref.colorIdx, cur.batches.map((x, i) => {
              if (i !== ref.batch - 1) return x;
              const { auto: _a, ...rest } = x;
              return body.checked === false ? { ...rest, auto: true } : rest;
            }));
            touched.add(cur.styleId);
          }
          for (const id of touched) repos.styles.bumpVersion(id);
        });
        return this.outbound();
      }
      const ref = readRef(body);
      const cur = materials.lineBatches(ref.materialId, ref.colorIdx);
      const b = cur && cur.batches[ref.batch - 1];
      if (!b) throw notFound("找不到这批出库，刷新页面再试");
      const next = { ...b };
      if (body.qty !== undefined) {
        next.picked = V.number(body.qty, "出库数", { max: 1e9 });
        delete next.auto;
      }
      if (body.checked !== undefined) {
        if (body.checked) delete next.auto;
        else next.auto = true;
      }
      db.tx(() => {
        materials.setLineBatches(ref.materialId, ref.colorIdx, cur.batches.map((x, i) => (i === ref.batch - 1 ? next : x)));
        repos.styles.bumpVersion(cur.styleId);
        if (body.qty !== undefined) oplog.add({ styleId: cur.styleId, user, action: "改出库数", detail: `第 ${ref.batch} 批：${b.picked ?? "空"} → ${next.picked ?? "空"}` });
      });
      return this.outbound();
    },

    /** 采购出库页改一张出库单的日期：refs 是这张单里的各批 */
    setOutDate(input, user) {
      const body = input || {};
      const date = V.text(body.date, "出库日期", { max: 10 });
      if (date && !DATE_RE.test(date)) throw badRequest("出库日期格式不对");
      if (date > today()) throw badRequest("出库日期不能晚于今天");
      const refs = (Array.isArray(body.refs) ? body.refs : []).map(readRef);
      if (!refs.length) throw badRequest("没有要改的出库");
      db.tx(() => {
        const touched = new Set();
        for (const ref of refs) {
          const cur = materials.lineBatches(ref.materialId, ref.colorIdx);
          if (!cur || !cur.batches[ref.batch - 1]) continue;
          materials.setLineBatches(ref.materialId, ref.colorIdx, cur.batches.map((x, i) => (i === ref.batch - 1 ? { ...x, date } : x)));
          touched.add(cur.styleId);
        }
        for (const id of touched) repos.styles.bumpVersion(id);
        oplog.add({ user, action: "改出库日期", detail: `${refs.length} 批 → ${date || "空"}` });
      });
      return this.outbound();
    },

    /** 盘点：填实际数（欠的是负数），在现在的库存上记一笔改前 → 改后 */
    fix(input, user) {
      const body = input || {};
      const cur = list().find((it) => it.key === body.key);
      if (!cur) throw notFound("找不到这条库存，刷新页面再试");
      const after = V.number(body.qty, "实际数量", { min: -1e9, max: 1e9 });
      if (after === null) throw badRequest("请填实际数量");
      if (Math.abs(after - cur.qty) < 5e-4) return list(); // 跟现在一样（或连点了两下）不记
      db.tx(() => {
        stock.addFix({ key: cur.key, before: cur.qty, after, userId: user.id });
        oplog.add({ user, action: "盘点", detail: `${cur.poNo} ${[cur.name, cur.color].filter(Boolean).join(" ")}：${cur.qty} → ${after} ${cur.unit}` });
      });
      return list();
    },
  };
}

module.exports = { createStockService };
