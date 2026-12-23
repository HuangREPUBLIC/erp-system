"use strict";
// 设置（谁都能改）：码型和尺码；包装管理（各种分数，所有订单共用一套）；录入页要的下拉提示（词库）一次拿全；
// 基础信息（颜色、面料、辅料、工厂）：就是把录过的值（跟下拉同一份）抽出来，能手动加、改名、删，手动加的记在设置 masters 里；
// 在基础信息里删 = 下拉里也不再列出（记进 suggest_hidden，跟下拉里点 × 一样），货号里填了的不动，手打一次又回来。
const { badRequest, conflict } = require("../errors");
const { uid } = require("../utils/ids");
const V = require("../validation/fields");
const { sizeName } = require("../validation/style-doc");
const { SIZE_GROUPS } = require("../../shared/sizes");
const { KINDS } = require("../../shared/calc");

const MAX_GROUPS = 20;
const MAX_PER_GROUP = 60;
const MAX_PACKINGS = 12;
const MAX_HIDDEN = 1000; // 每个下拉最多记这么多删掉的值，再多就把最早删的放回来
const MAX_MASTERS = 2000;

const KIND_KEYS = Object.keys(KINDS);
const FACTORY_TYPES = ["面料厂", "辅料厂", "印绣花厂", "服装工厂"];
// 每种工厂进哪些下拉；所有工厂都进采购合同的供应商下拉（supplier）
const FACTORY_KEYS = { 面料厂: ["supplier.fabric"], 辅料厂: ["supplier.sewing", "supplier.packing"], 印绣花厂: ["supplier.print"], 服装工厂: ["supplier.labor", "factory"] };
// 基础信息每一类对应哪些下拉：color 物料颜色、colorName 色组颜色、fabric 面料、trim 辅料（车缝、包装）、factory 工厂
const TYPE_KEYS = {
  color: KIND_KEYS.map((k) => `color.${k}`),
  colorName: ["colorName"],
  fabric: ["name.fabric"],
  trim: ["name.sewing", "name.packing"],
  factory: ["supplier", ...KIND_KEYS.map((k) => `supplier.${k}`), "factory"],
};
const TYPE_LABEL = { color: "物料颜色", colorName: "色组颜色", fabric: "面料", trim: "辅料", factory: "工厂" };
const typeOfKey = (key) => Object.keys(TYPE_KEYS).find((t) => TYPE_KEYS[t].includes(key));
const zh = (a, b) => String(a).localeCompare(String(b), "zh-CN", { numeric: true });
const recordKeys = (type, r) => (type === "factory" ? ["supplier", ...r.types.flatMap((t) => FACTORY_KEYS[t])] : TYPE_KEYS[type]);

/** 基础信息一条：名称；工厂再带类型 */
function readMaster(type, b) {
  const name = V.text(b && b.name, "名称", { required: true, max: 100 });
  if (type !== "factory") return { name };
  return { name, types: Array.isArray(b.types) ? FACTORY_TYPES.filter((t) => b.types.includes(t)) : [], contact: V.text(b.contact, "负责人", { max: 30 }), terms: [1, 2, 3].includes(Number(b.terms)) ? Number(b.terms) : 1 };
}
/** 要改、要删的是哪个名字（原样比对，库里的值可能带空格，不 trim） */
function readName(b) {
  const name = typeof (b && b.name) === "string" ? b.name : "";
  if (!name.trim() || name.length > 200) throw badRequest("选项不对");
  return name;
}

function readPacking(p, i) {
  return {
    id: (p && p.id) || null,
    seq: i + 1,
    name: V.text(p && p.name, "分数名称", { required: true, max: 30 }),
    code: V.text(p && p.code, "分数代码", { max: 10 }),
    pack: V.oneOf(p && p.pack, ["bag", "box"], "包装方式"),
    mode: V.oneOf(p && p.mode, ["ratio", "free"], "配比方式"),
  };
}

function createSettingsService({ db, repos }) {
  const { settings, packings, oplog } = repos;
  const sizeGroups = () => settings.get("size_groups") || SIZE_GROUPS;
  // 下拉提示要扫几张表：数据没变就用上次算的（每打开一个货号页都要拿一次）
  let cache = { version: null, suggest: null };
  const suggestAll = () => {
    const version = settings.dataVersion();
    if (cache.version !== version) cache = { version, suggest: settings.suggestions() };
    return cache.suggest;
  };
  /** 从下拉里删掉的值：{ 下拉名: [值…] } */
  const suggestHidden = () => settings.get("suggest_hidden") || {};
  /** 基础信息里手动加的、改过的：{ color: [{ name }], colorName, fabric, trim, factory: [{ name, types }] } */
  const masters = () => {
    const all = settings.get("masters") || {};
    // 以前叫「加工厂」，现在叫「服装工厂」（跟 daka-system 一样）
    if (all.factory) all.factory = all.factory.map((r) => ({ ...r, types: (r.types || []).map((x) => (x === "加工厂" ? "服装工厂" : x)) }));
    return all;
  };

  /** 每个下拉：录过的去掉删掉的，再补上基础信息里手动加的 */
  function visible(hidden = suggestHidden()) {
    const suggest = {};
    for (const [key, list] of Object.entries(suggestAll())) {
      const gone = new Set(hidden[key] || []);
      suggest[key] = Array.isArray(list) ? list.filter((v) => !gone.has(v)) : list; // fabricSpec 是对照表，不是下拉
    }
    // 颜色对照表：意大利文进色组颜色下拉，中文进各类物料的颜色下拉
    const add = (key, v) => { if (!suggest[key].includes(v) && !(hidden[key] || []).includes(v)) suggest[key].push(v); };
    for (const p of settings.pairs()) {
      add("colorName", p.it);
      for (const k of KIND_KEYS) add(`color.${k}`, p.zh);
    }
    const all = masters();
    for (const type of Object.keys(TYPE_KEYS)) {
      for (const r of all[type] || []) {
        for (const key of recordKeys(type, r)) {
          if (!suggest[key].includes(r.name) && !(hidden[key] || []).includes(r.name)) suggest[key].push(r.name);
        }
      }
    }
    return suggest;
  }

  /** 基础信息一页的内容：名称排好；物料颜色、辅料标出录在哪类物料里，工厂带类型 */
  function masterRows(type) {
    const suggest = visible(), raw = suggestAll();
    const keys = TYPE_KEYS[type];
    const names = [...new Set(keys.flatMap((k) => suggest[k]))].sort(zh);
    if (type === "color" || type === "trim") return names.map((name) => ({ name, kinds: keys.filter((k) => raw[k].includes(name)).map((k) => k.split(".")[1]) }));
    if (type !== "factory") return names.map((name) => ({ name }));
    const own = new Map((masters().factory || []).map((r) => [r.name, r]));
    // 没改过的：类型照录在哪（面料供应商 → 面料厂，服装工厂、工费 → 服装工厂…）
    return names.map((name) => ({ contact: "", terms: 1, ...(own.get(name) || { name, types: FACTORY_TYPES.filter((t) => FACTORY_KEYS[t].some((k) => raw[k].includes(name))) }) }));
  }

  /** 基础信息里删掉 / 改名（hide=true）、加回来（false）：这一类的下拉一起（keys 不给 = 这一类全部） */
  function setHidden(type, name, hide, keys = TYPE_KEYS[type]) {
    const all = suggestHidden();
    for (const key of keys) {
      const list = (all[key] || []).filter((v) => v !== name);
      if (hide) list.push(name);
      if (list.length) all[key] = list.slice(-MAX_HIDDEN); else delete all[key];
    }
    settings.set("suggest_hidden", all);
  }

  const checkType = (type) => { if (!Object.prototype.hasOwnProperty.call(TYPE_KEYS, type)) throw badRequest("没有这一类"); };

  return {
    sizeGroups,

    /** hidden 也给前端：有人又手打了删掉的值，前端让它回到下拉里 */
    lookups() {
      const hidden = suggestHidden();
      return { sizeGroups: sizeGroups(), suggest: visible(hidden), hidden, colorPairs: settings.pairs() };
    },

    colorPairs: () => settings.pairs(),

    /** 颜色对照表加一对、改一对（from = 原来的中文）：中文只能出现一次，一个意大利文可以对几个中文；新加的排最前面 */
    saveColorPair(body, user) {
      const zh = V.text(body && body.zh, "中文颜色", { required: true, max: 50 });
      const it = V.text(body && body.it, "意大利颜色", { required: true, max: 50 });
      const from = body && body.from != null ? readName({ name: body.from }) : null;
      const list = settings.pairs();
      if (zh !== from && list.some((x) => x.zh === zh)) throw badRequest(`「${zh}」已经有了`);
      const at = from === null ? -1 : list.findIndex((x) => x.zh === from);
      if (at >= 0) list[at] = { zh, it }; else list.unshift({ zh, it });
      if (list.length > MAX_MASTERS) throw badRequest("颜色太多了");
      db.tx(() => {
        settings.set("color_pairs", list);
        oplog.add({ user, action: at >= 0 ? "修改基础信息" : "添加基础信息", detail: `颜色：${at >= 0 && from !== zh ? `${from} → ` : ""}${zh} / ${it}` });
      });
      return list;
    },

    removeColorPair(body, user) {
      const zh = readName({ name: body && body.zh });
      const list = settings.pairs();
      const gone = list.find((x) => x.zh === zh);
      if (!gone) return list;
      db.tx(() => {
        settings.set("color_pairs", list.filter((x) => x !== gone));
        oplog.add({ user, action: "删除基础信息", detail: `颜色：${zh} / ${gone.it}` });
      });
      return settings.pairs();
    },

    /** 从下拉里删掉一个值（hidden=true）或让它回来（false）；货号、订单里已经填了的不动 */
    setSuggestHidden(body, user) {
      const key = V.text(body && body.key, "下拉", { required: true, max: 40 });
      if (!Object.prototype.hasOwnProperty.call(suggestAll(), key)) throw badRequest("没有这个下拉");
      // 原样比对（库里的值可能带空格），不 trim
      const value = typeof (body && body.value) === "string" ? body.value : "";
      if (!value.trim() || value.length > 200) throw badRequest("选项不对");
      const hide = !!body.hidden;
      // 只记下拉里真有的值，免得乱传的值把这条设置越撑越大
      if (hide && !suggestAll()[key].includes(value) && !visible()[key].includes(value)) return { ok: true };
      const type = typeOfKey(key);
      // 手打回来的：基础信息那一类的下拉一起回来（在基础信息里删的是整类一起删的）
      if (!hide && type) {
        setHidden(type, value, false);
        return { ok: true };
      }
      const all = suggestHidden();
      const list = (all[key] || []).filter((v) => v !== value);
      if (hide) list.push(value);
      if (list.length) all[key] = list.slice(-MAX_HIDDEN); else delete all[key];
      settings.set("suggest_hidden", all);
      if (hide) oplog.add({ user, action: "从下拉删除", detail: `${key}：${value}` });
      return { ok: true };
    },

    masterRows(type) {
      checkType(type);
      return masterRows(type);
    },

    /** 基础信息加一条或改一条（from = 改的是哪条）：改名的老名字不再列出，货号里填了的不动 */
    saveMaster(type, body, user) {
      checkType(type);
      const rec = readMaster(type, body || {});
      const from = body && body.from ? readName(body.from) : null;
      if (rec.name !== from && masterRows(type).some((r) => r.name === rec.name)) throw badRequest(`「${rec.name}」已经有了`);
      const all = masters();
      const list = (all[type] || []).filter((r) => r.name !== from && r.name !== rec.name);
      if (list.length >= MAX_MASTERS) throw badRequest(`${TYPE_LABEL[type]}太多了`);
      all[type] = [...list, rec];
      const renamed = from !== null && from !== rec.name;
      db.tx(() => {
        settings.set("masters", all);
        if (renamed) setHidden(type, from, true);
        setHidden(type, rec.name, false);
        // 工厂没勾的类型：那几类的供应商下拉里也不列（录过的也一样）
        if (type === "factory") setHidden(type, rec.name, true, FACTORY_TYPES.filter((t) => !rec.types.includes(t)).flatMap((t) => FACTORY_KEYS[t]));
        oplog.add({ user, action: from === null ? "添加基础信息" : "修改基础信息", detail: `${TYPE_LABEL[type]}：${renamed ? `${from} → ` : ""}${rec.name}` });
      });
      return masterRows(type);
    },

    /** 基础信息删一条：以后下拉里不列，货号里填了的不动 */
    removeMaster(type, body, user) {
      checkType(type);
      const name = readName(body);
      if (!masterRows(type).some((r) => r.name === name)) return masterRows(type);
      const all = masters();
      all[type] = (all[type] || []).filter((r) => r.name !== name);
      db.tx(() => {
        settings.set("masters", all);
        setHidden(type, name, true);
        oplog.add({ user, action: "删除基础信息", detail: `${TYPE_LABEL[type]}：${name}` });
      });
      return masterRows(type);
    },

    /** 工厂管理里填的负责人（合同抬头用，没填 = ""）、辅料条款第几套（没选 = 1） */
    factoryInfo: (name) => {
      const r = (masters().factory || []).find((x) => x.name === name) || {};
      return { contact: r.contact || "", terms: r.terms || 1 };
    },

    packings: () => packings.listWithUsage(),

    /**
     * 包装管理整体替换：带 id 的更新、不带的新增、没提到的删除（各货号在删掉的分数里填的数量一起删）。
     * from：打开修改时有哪几种（id）；跟现在的不一样就是别人（或导入）刚加减过，不存，不然会把刚加的连数量一起删掉
     */
    setPackings(list, user, from) {
      if (!Array.isArray(list) || list.length === 0) throw badRequest("至少要有一种分数");
      if (list.length > MAX_PACKINGS) throw badRequest(`分数最多 ${MAX_PACKINGS} 种`);
      const next = list.map(readPacking);
      const existing = new Map(packings.list().map((p) => [p.id, p]));
      if (Array.isArray(from) && (from.length !== existing.size || from.some((id) => !existing.has(id)))) throw conflict("包装管理刚被别人改过，请重新打开再改");
      db.tx(() => {
        for (const p of next) {
          if (p.id && existing.has(p.id)) {
            packings.update(p);
            existing.delete(p.id);
          } else {
            packings.insert({ ...p, id: uid() });
          }
        }
        for (const gone of existing.keys()) packings.remove(gone);
        oplog.add({ user, action: "修改包装管理", detail: next.map((p) => p.name).join("、") });
      });
      return packings.listWithUsage();
    },

    /** 整体替换码型；已经用在货号里的尺码删了也不影响那个货号（货号里存的是尺码名） */
    setSizeGroups(list, user) {
      if (!Array.isArray(list) || !list.length) throw badRequest("至少要有一个码型");
      if (list.length > MAX_GROUPS) throw badRequest(`码型最多 ${MAX_GROUPS} 个`);
      const names = new Set();
      const seen = new Set();
      const groups = list.map((g) => {
        const name = V.text(g && g.name, "码型名称", { required: true, max: 10 });
        if (names.has(name)) throw badRequest(`码型「${name}」重复了`);
        names.add(name);
        const sizes = (Array.isArray(g.sizes) ? g.sizes : []).map(sizeName);
        if (sizes.length > MAX_PER_GROUP) throw badRequest(`「${name}」的尺码太多了`);
        for (const s of sizes) {
          if (seen.has(s)) throw badRequest(`尺码「${s}」重复了`);
          seen.add(s);
        }
        return { name, sizes };
      });
      settings.set("size_groups", groups);
      oplog.add({ user, action: "修改码型", detail: groups.map((g) => `${g.name}(${g.sizes.length})`).join("、") });
      return groups;
    },
  };
}

module.exports = { createSettingsService };
