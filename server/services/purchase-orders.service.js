"use strict";
// 采购订单（库里叫 purchase_orders）：在订单里勾物料行（可以跨货号，单选多选都行），生成面料/辅料采购订单。
// 明细（名称、门幅、颜色、单价、订料数、金额）都从货号的物料现算，物料改了采购订单跟着变；抬头和条款存在采购订单上。
const { badRequest, notFound } = require("../errors");
const { uid } = require("../utils/ids");
const V = require("../validation/fields");
const { DEFAULT_QUALITY, DEFAULT_PRINT_NOTE, DEFAULT_TEST_NOTE } = require("../domain/po-terms");

/** 物料行在页面和接口里的标识：物料 id + 色组号（不分色组的物料色组号为空） */
const lineKey = (materialId, colorIdx) => `${materialId}:${colorIdx == null ? "" : colorIdx}`;
const today = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); // 北京时间
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const zh = (a, b) => String(a || "").localeCompare(String(b || ""), "zh-CN", { numeric: true });
/** 每码规格：数字连着单位写（30cm）；没填是空 */
const specText = (m, size) => (m.sizeSpecs && m.sizeSpecs[size] ? `${m.sizeSpecs[size]}${m.sizeSpecUnit || ""}` : "");

/** 编号往后顺一个：ML026 → ML027（taken 里有的跳过）；结尾不是数字的不猜 */
function nextNo(prev, taken) {
  if (!prev) return taken("ML001") ? "" : "ML001";
  const m = /^(.*?)(\d+)$/.exec(prev);
  if (!m) return "";
  for (let n = Number(m[2]) + 1; n < Number(m[2]) + 1000; n++) {
    const no = m[1] + String(n).padStart(m[2].length, "0");
    if (!taken(no)) return no;
  }
  return "";
}

function date(value, label) {
  const s = V.text(value, label, { max: 10 });
  if (s && !DATE_RE.test(s)) throw badRequest(`${label}格式不对`);
  return s;
}

function createPurchaseOrdersService({ db, repos, styles: stylesService }) {
  const { purchaseOrders: pos, materials, contracts, oplog } = repos;

  function mustGet(id) {
    const o = pos.byId(id);
    if (!o) throw notFound("找不到这张采购订单");
    return o;
  }

  /** 订单里所有能采购的物料行（工费除外），带算好的订料数和金额；按尺码订货的带上 [尺码, 规格（数字连单位）, 数量]（导出时按码拆行） */
  function linesOf(contractId) {
    const out = [];
    for (const s of repos.styles.summariesByContract(contractId)) {
      const { doc, computed } = stylesService.context(s.id);
      doc.materials.forEach((m, i) => {
        if (m.kind === "labor") return;
        m.lines.forEach((l, j) => {
          const c = computed.materials[i].lines[j];
          const color = doc.colors.find((x) => x.idx === l.colorIdx);
          out.push({
            key: lineKey(m.id, l.colorIdx), styleId: doc.id, artNo: doc.artNo, factory: doc.factory, matIdx: i,
            colorIdx: l.colorIdx, colorName: color ? color.name : "",
            kind: m.kind, name: m.name || m.label, part: m.part, supplier: m.supplier, unit: m.unit, width: m.width, gsm: m.gsm,
            color: l.color, shade: l.shade, price: l.price, extraFee: c.extraFee,
            orderMat: c.orderMat, amount: c.orderMat * (Number(l.price) || 0) + c.extraFee,
            useMissing: m.netUse == null, poId: l.poId,
            bySize: c.bySize ? doc.sizes.map((size) => [size, specText(m, size), c.bySize[size]]) : null,
          });
        });
      });
    }
    return out;
  }

  /** 改物料行归属：add 的挂到这张、drop 的摘掉；动到的货号版本号 +1（开着的人保存时会提示，不会盖掉） */
  function assign(poId, add, drop) {
    const touched = new Set();
    for (const r of add) { materials.setLinePo(r.materialId, r.colorIdx, poId); touched.add(r.styleId); }
    for (const r of drop) { materials.setLinePo(r.materialId, r.colorIdx, null); touched.add(r.styleId); }
    for (const id of touched) repos.styles.bumpVersion(id);
  }

  function readFields(input, cur) {
    const pick = (k) => (input[k] !== undefined ? input[k] : cur[k]);
    return {
      poNo: V.text(pick("poNo"), "订单编号", { required: true, max: 50 }),
      supplier: V.text(pick("supplier"), "供应商", { max: 50 }),
      contact: V.text(pick("contact"), "负责人", { max: 20 }), // 页面上不填了（只留订单负责人），老数据原样留着
      delivery: date(pick("delivery"), "交期"),
      owner: V.text(pick("owner"), "订单负责人", { max: 20 }),
      orderDate: date(pick("orderDate"), "落单日期"),
      quality: V.text(pick("quality"), "品质要求", { max: 3000 }),
      printNote: V.text(pick("printNote"), "印花注意", { max: 1000 }),
      testNote: V.text(pick("testNote"), "检测指标", { max: 3000 }),
    };
  }

  /** 采购订单页：抬头 + 订单里全部可勾的物料行（标出各自在哪张采购订单） */
  function get(id) {
    const order = mustGet(id);
    const contract = contracts.byId(order.contractId);
    const nos = Object.fromEntries(pos.listByContract(order.contractId).map((p) => [p.id, p.poNo]));
    const lines = linesOf(order.contractId).map((l) => ({ ...l, poNo: l.poId ? nos[l.poId] || "" : "" }));
    return { order, contract, lines };
  }

  /** 按尺码订货的：每个尺码拆一行，规格（没填就写尺码）紧跟在名称后面（树脂拉链30cm）；附加费用算在第一行 */
  function splitBySize(l) {
    if (!l.bySize) return [l];
    const price = Number(l.price) || 0;
    // sizeIdx 是在这个货号尺码里的位置（排序用）；各码都是 0（单耗还没填）就照原样一行，附加费用不丢
    const rows = l.bySize.map(([size, spec, qty], sizeIdx) => ({ size, spec, qty, sizeIdx })).filter((x) => x.qty > 0);
    if (!rows.length) return [l];
    return rows.map(({ size, spec, qty, sizeIdx }, i) => ({
      ...l, name: `${l.name}${spec || size}`, baseName: l.name, sizeIdx, orderMat: qty, extraFee: i ? 0 : l.extraFee, amount: qty * price + (i ? 0 : l.extraFee),
    }));
  }

  /** 编号不能跟任何一张采购订单重（不管在哪个订单里） */
  function assertNoFree(poNo, exceptId) {
    const hit = pos.byNo(poNo, exceptId);
    if (hit) throw badRequest(`订单编号 ${poNo} 已经用过了（订单 ${hit.contractNo}），换一个`);
  }

  /**
   * 导出用：采购订单 + 它名下的物料行。同一货号同料同色（只是用在不同部位）合成一行、数量金额相加——工厂只管每种布每个颜色订多少；
   * 同料同色排一起，方便工厂配缸。
   */
  function exportContext(order, contract, lines) {
    const rows = [];
    const byKey = new Map();
    for (const l of lines.flatMap(splitBySize)) {
      if (l.poId !== order.id) continue;
      const key = JSON.stringify([l.kind, l.name, l.color, l.shade, l.artNo, l.factory, l.unit, l.price, l.width]);
      const hit = byKey.get(key);
      if (hit) {
        hit.orderMat += l.orderMat;
        hit.amount += l.amount;
        hit.extraFee = (Number(hit.extraFee) || 0) + (Number(l.extraFee) || 0);
        continue;
      }
      const row = { ...l };
      byKey.set(key, row);
      rows.push(row);
    }
    // 按尺码拆的行按物料本身的名称排，同料同色同款里按尺码顺序（不然 L、M、S、XL、XS 按字母排乱了）
    rows.sort((a, b) => zh(a.baseName || a.name, b.baseName || b.name) || zh(a.color, b.color) || zh(a.artNo, b.artNo)
      || a.matIdx - b.matIdx || (a.sizeIdx || 0) - (b.sizeIdx || 0));
    return { contract, order, lines: rows };
  }

  return {
    lineKey,

    /** 订单页：采购订单列表（件数、金额）、新建时默认的编号、还有没进采购订单的物料的供应商 */
    list(contractId) {
      if (!contracts.byId(contractId)) throw notFound("找不到这个订单");
      const lines = linesOf(contractId);
      const orders = pos.listByContract(contractId).map((o) => {
        const mine = lines.filter((l) => l.poId === o.id);
        return {
          id: o.id, poNo: o.poNo, supplier: o.supplier, delivery: o.delivery, lineCount: mine.length,
          qty: mine.reduce((t, l) => t + l.orderMat, 0), amount: mine.reduce((t, l) => t + l.amount, 0),
          units: [...new Set(mine.map((l) => l.unit).filter(Boolean))],
        };
      });
      const suppliers = new Map();
      for (const l of lines) {
        if (!l.supplier) continue;
        const s = suppliers.get(l.supplier) || { supplier: l.supplier, open: 0, total: 0 };
        s.total++;
        if (!l.poId) s.open++;
        suppliers.set(l.supplier, s);
      }
      const latest = pos.latest();
      return {
        orders,
        nextNo: nextNo(latest && latest.poNo, (no) => !!pos.byNo(no)),
        suppliers: [...suppliers.values()].sort((a, b) => b.open - a.open || zh(a.supplier, b.supplier)),
      };
    },

    get,

    /** 新建：这个供应商还没进采购订单的物料行默认都勾上；条款沿用上一次的 */
    create(contractId, input, user) {
      const contract = contracts.byId(contractId);
      if (!contract) throw notFound("找不到这个订单");
      const supplier = V.text(input.supplier, "供应商", { required: true, max: 50 });
      const poNo = V.text(input.poNo, "订单编号", { required: true, max: 50 });
      assertNoFree(poNo);
      const latest = pos.latest();
      const id = uid();
      db.tx(() => {
        pos.insert({
          id, contractId, poNo, supplier, contact: "", delivery: "",
          owner: contract.salesperson, orderDate: today(),
          quality: (latest && latest.quality) || DEFAULT_QUALITY, printNote: (latest && latest.printNote) || DEFAULT_PRINT_NOTE,
          testNote: (latest && latest.testNote) || DEFAULT_TEST_NOTE,
          createdBy: user.id,
        });
        const open = materials.lineRefsByContract(contractId).filter((r) => r.kind !== "labor" && !r.poId && r.supplier === supplier);
        assign(id, open, []);
        contracts.touch(contractId, user.id);
        oplog.add({ contractId, user, action: "新建采购订单", detail: `${poNo} ${supplier}` });
      });
      return pos.byId(id);
    },

    /**
     * 改抬头、条款；add / drop 是页面上这次勾上、取消的物料行（只改这些，别人在别处的改动不受影响）。
     * 勾上别的采购订单里的就挪过来；取消只摘本来在这张里的；物料行已经不在了（删了、色组重排了）就跳过。
     */
    update(id, input, user) {
      const cur = mustGet(id);
      const body = input || {};
      const fields = readFields(body, cur);
      // 只在改了编号时查重：上线前已经重了的老单子照样能改别的
      if (fields.poNo !== cur.poNo) assertNoFree(fields.poNo, id);
      const keys = (list) => new Set((Array.isArray(list) ? list : []).map(String));
      const add = keys(body.add);
      const drop = keys(body.drop);
      db.tx(() => {
        pos.update(id, fields);
        if (add.size || drop.size) {
          const refs = materials.lineRefsByContract(cur.contractId).filter((r) => r.kind !== "labor");
          const key = (r) => lineKey(r.materialId, r.colorIdx);
          assign(id, refs.filter((r) => add.has(key(r)) && r.poId !== id), refs.filter((r) => drop.has(key(r)) && r.poId === id));
        }
        contracts.touch(cur.contractId, user.id);
      });
      return get(id);
    },

    remove(id, user) {
      const cur = mustGet(id);
      db.tx(() => {
        pos.remove(id);
        contracts.touch(cur.contractId, user.id);
        oplog.add({ contractId: cur.contractId, user, action: "删除采购订单", detail: `${cur.poNo} ${cur.supplier}` });
      });
    },

    exportContext(id) {
      const order = mustGet(id);
      return exportContext(order, contracts.byId(order.contractId), linesOf(order.contractId));
    },

    /** 整个订单导出用：每张采购订单一份 */
    exportContexts(contractId) {
      const list = pos.listByContract(contractId);
      if (!list.length) return [];
      const contract = contracts.byId(contractId);
      const lines = linesOf(contractId);
      return list.map((o) => exportContext(o, contract, lines));
    },

    /**
     * 导入老表：按每行写的采购合同号找这个订单下同号的采购订单（不分大小写），没有就建一张，返回 { id }。
     * 编号所有订单里不能重：别的订单已经用了这个号就不挂，返回 { id: null, takenBy: 那个订单的季节 }
     */
    ensureByNo(contractId, rawNo, supplier, user) {
      const poNo = String(rawNo).trim().slice(0, 50);
      if (!poNo) return { id: null };
      const hit = pos.listByContract(contractId).find((p) => p.poNo.toLowerCase() === poNo.toLowerCase());
      if (hit) return { id: hit.id };
      const other = pos.byNo(poNo);
      if (other) return { id: null, takenBy: other.contractNo };
      const contract = contracts.byId(contractId);
      const id = uid();
      pos.insert({
        id, contractId, poNo, supplier, contact: "", delivery: "", owner: contract.salesperson,
        orderDate: "", quality: DEFAULT_QUALITY, printNote: DEFAULT_PRINT_NOTE, testNote: DEFAULT_TEST_NOTE, createdBy: user.id,
      });
      return { id };
    },
  };
}

module.exports = { createPurchaseOrdersService, nextNo };
