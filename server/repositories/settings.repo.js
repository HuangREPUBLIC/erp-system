"use strict";
// 系统设置（码型尺码等），按 key 存 JSON；以及录入时下拉提示用的「词库」：从已经录过的数据里取，用得多的排前面。
const { KINDS } = require("../../shared/calc");

const LIMIT = 300;
const KEEP_MAX = 3000; // 词库最多留这么多（下拉在前端按打的字筛）
const KEEP = "suggest.keep";
// 各类物料分开提示（面料名称和辅料名称混在一起没法挑）
const BY_KIND = { name: "m.name", part: "m.part", label: "m.label", supplier: "m.supplier", color: "l.color" };
const DEFAULTS = {
  unit: ["公斤", "米", "码", "个", "套", "张", "条", "对"],
  specUnit: ["cm", "mm", "寸"],
  shade: ["白", "浅", "中", "深"],
};

function createSettingsRepo(db) {
  /** SELECT v [, kind] … → 按出现次数、最近录入排好的去重列表 */
  const top = (sql, ...args) =>
    db.prepare(`SELECT v, COUNT(*) AS n, MAX(r) AS last FROM (${sql}) WHERE v <> '' GROUP BY v ORDER BY n DESC, last DESC LIMIT ${LIMIT}`)
      .all(...args).map((x) => x.v);

  /** 同上，按物料类别分开：{ fabric: [...], sewing: [...] … } */
  const topByKind = (sql) => {
    const out = {};
    const rows = db.prepare(`SELECT kind, v, COUNT(*) AS n, MAX(r) AS last FROM (${sql}) WHERE v <> ''
                             GROUP BY kind, v ORDER BY n DESC, last DESC`).all();
    for (const x of rows) {
      const list = out[x.kind] || (out[x.kind] = []);
      if (list.length < LIMIT) list.push(x.v);
    }
    return out;
  };

  const get = (key) => {
    const r = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
    return r ? JSON.parse(r.value) : null;
  };
  const set = (key, value) => {
    db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .run(key, JSON.stringify(value), Date.now());
  };

  /**
   * 词库只增不减：用过的词存一份在 settings（KEEP），货号、订单删了，下拉里照样有。
   * 现在库里有的排前面，以前用过、现在没了的接在后面。words 是另外要并进来的（从备份找回用）
   */
  const keep = (out, words = {}) => {
    const kept = get(KEEP) || {};
    let changed = false;
    for (const [k, list] of Object.entries(out)) {
      if (!Array.isArray(list)) continue;
      const old = new Set(kept[k] || []);
      const merged = [...new Set([...list, ...(words[k] || []), ...old])].slice(0, KEEP_MAX); // 词库只增不减：不按下拉的 LIMIT 截，留够多
      if (merged.some((v) => !old.has(v))) changed = true;
      out[k] = kept[k] = merged;
    }
    if (changed) set(KEEP, kept);
    return out;
  };

  const pairs = () => get("color_pairs") || [];

  return {
    get,
    set,
    keep,
    pairs,

    /**
     * 货号存的色组（中文 + 意大利文）记进颜色对照表：没有的中文加在最前面；中文已经有了、对的是别的意大利文，不动（以对照表为准）；
     * 对得上的排到同一个意大利文的最前面（下次挑这个意大利文先带它）
     */
    notePairs(colors) {
      const list = pairs();
      let changed = false;
      const seen = new Set(); // 同一个意大利文在一个货号里用了几个中文：只排第一个，不然每次保存都来回换
      for (const { nameZh: zh, name: it } of colors) {
        if (!zh || !it || zh === it) continue;
        const at = list.findIndex((x) => x.zh === zh);
        if (at < 0) { list.unshift({ zh, it }); changed = true; seen.add(it); continue; }
        if (list[at].it !== it || seen.has(it)) continue;
        seen.add(it);
        if (list.findIndex((x) => x.it === it) === at) continue;
        list.unshift(...list.splice(at, 1));
        changed = true;
      }
      if (changed) set("color_pairs", list);
    },

    /** 数据有没有变：货号、合同、采购合同最近一次修改的时间（下拉提示据此决定要不要重算） */
    dataVersion: () => JSON.stringify(db.prepare(`SELECT (SELECT MAX(updated_at) FROM styles) AS s, (SELECT MAX(updated_at) FROM contracts) AS c,
                                                    (SELECT MAX(updated_at) FROM purchase_orders) AS p, (SELECT COUNT(*) FROM styles) AS n, (SELECT MAX(updated_at) FROM settings) AS k`).get()),

    /** 下拉提示；save = false 只读现在库里的（不存词库，读备份用） */
    suggestions(save = true) {
      const out = {
        category: top("SELECT category AS v, rowid AS r FROM styles"),
        modelName: top("SELECT model_name AS v, rowid AS r FROM styles"),
        fabricDesc: top("SELECT fabric_desc AS v, rowid AS r FROM styles"),
        factory: top("SELECT factory AS v, rowid AS r FROM styles"),
        patternMaker: top("SELECT pattern_maker AS v, rowid AS r FROM styles"),
        composition: top("SELECT composition AS v, rowid AS r FROM styles"),
        compositionReal: top("SELECT composition_real AS v, rowid AS r FROM styles"),
        colorName: top("SELECT name AS v, rowid AS r FROM style_colors"),
        unit: top("SELECT unit AS v, rowid AS r FROM materials"),
        specUnit: top("SELECT size_spec_unit AS v, rowid AS r FROM materials"),
        shade: top("SELECT shade AS v, rowid AS r FROM material_lines"),
        customer: top("SELECT customer AS v, rowid AS r FROM contracts"),
        salesperson: top("SELECT salesperson AS v, rowid AS r FROM styles UNION ALL SELECT salesperson, rowid FROM contracts"),
        // 门幅、克重随用随存：用过的进下拉；fabricSpec = 面料名称 → 最近一次填的 [门幅, 克重]，新填同名面料时带入
        width: top("SELECT width AS v, rowid AS r FROM materials WHERE kind = 'fabric' AND width IS NOT NULL").map(String),
        gsm: top("SELECT gsm AS v, rowid AS r FROM materials WHERE kind = 'fabric' AND gsm IS NOT NULL").map(String),
        supplier: top("SELECT supplier AS v, rowid AS r FROM materials UNION ALL SELECT supplier, rowid FROM purchase_orders"),
      };
      for (const [field, col] of Object.entries(BY_KIND)) {
        // 面料颜色里没有 # 的是印花，只在本季节用（货号页另给），不进颜色词库；面料名称不受影响
        const byKind = topByKind(`SELECT m.kind AS kind, ${col} AS v, l.rowid AS r FROM material_lines l JOIN materials m ON m.id = l.material_id
                                  ${field === "color" ? "WHERE NOT (m.kind = 'fabric' AND l.color NOT LIKE '%#%' AND l.color NOT LIKE '%＃%')" : ""}`);
        for (const kind of Object.keys(KINDS)) out[`${field}.${kind}`] = byKind[kind] || [];
      }
      out.fabricSpec = Object.fromEntries(db.prepare(`SELECT name, width, gsm FROM materials WHERE kind = 'fabric' AND name <> ''
        AND (width IS NOT NULL OR gsm IS NOT NULL) ORDER BY rowid`).all().map((x) => [x.name, [x.width, x.gsm]]));
      if (save) keep(out);
      for (const [field, list] of Object.entries(DEFAULTS)) out[field] = [...new Set([...out[field], ...list])];
      return out;
    },
  };
}

module.exports = { createSettingsRepo };
