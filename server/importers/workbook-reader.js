"use strict";
// 读老 Excel：只取「物料明细总表」里有货号的行，和第一张「面料表」抬头里的合同号、业务员。
// 原文件 10 多 MB、500 多张表，所以先用 JSZip 只挑出要用的几个部件、按「索引 → 共享字符串 → 工作表」
// 的顺序重新打包，再交给 exceljs 流式读：exceljs 流式读取遇到工作表排在 workbook.xml 前面的文件
// （比如 exceljs 自己写出的文件）会出错，重排之后就稳了，也不用去解析另外几百张表。
const { Readable } = require("stream");
const JSZip = require("jszip");
const unzipper = require("unzipper");
const ExcelJS = require("exceljs");
const { badRequest } = require("../errors");

const MASTER = "物料明细总表";
const MAX_COL = 70; // A..BR

/** 单元格的值：公式取计算结果，富文本拼成文字，错误值当空 */
function plain(v) {
  if (v === null || v === undefined) return null;
  if (typeof v !== "object" || v instanceof Date) return v;
  if ("formula" in v || "sharedFormula" in v) return plain(v.result);
  if (Array.isArray(v.richText)) return v.richText.map((t) => t.text).join("");
  if ("text" in v) return v.text;
  return null;
}

const formulaOf = (v) => (v && typeof v === "object" && typeof v.formula === "string" && v.formula ? v.formula : null);

/** 一行 → Map(列号 → { v: 值, f: 公式 }) */
function cellsOf(row, maxCol = MAX_COL) {
  const out = new Map();
  for (let c = 1; c <= maxCol; c++) {
    const raw = row.getCell(c).value;
    if (raw === null || raw === undefined) continue;
    out.set(c, { v: plain(raw), f: formulaOf(raw) });
  }
  return out;
}

const decodeXml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => String.fromCodePoint(parseInt(n, x ? 16 : 10))).replace(/&amp;/g, "&")
  .replace(/_x000D_/g, "");

/** 共享字符串表：<si> 里所有 <t> 拼起来（去掉注音 <rPh>） */
function sharedStrings(xml) {
  if (!xml) return [];
  return [...xml.toString("utf8").matchAll(/<si(?:\/>|>([\s\S]*?)<\/si>)/g)].map((m) =>
    [...(m[1] || "").replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((t) => decodeXml(t[1])).join(""));
}

/**
 * 直接从工作表 XML 读出每行的值（行号 → 列号 → { v }），不经过 exceljs：
 * 李娜那种表两张几十 MB 的 XML，exceljs 读要吃掉 1GB 多内存。公式取缓存的结果
 */
function sheetRows(buf, sst, maxCol = 80) {
  const xml = buf.toString("utf8");
  const rows = new Map();
  for (const m of xml.matchAll(/<row\b[^>]*?\br="(\d+)"[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    if (!m[2]) continue;
    const cells = new Map();
    for (const c of m[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = /\br="([A-Z]+)\d+"/.exec(c[1]);
      if (!ref || !c[2]) continue;
      const col = colNum(ref[1]);
      if (col > maxCol) continue;
      const type = (/\bt="(\w+)"/.exec(c[1]) || [])[1];
      const raw = (/<v>([\s\S]*?)<\/v>/.exec(c[2]) || [])[1];
      let v;
      if (type === "inlineStr") v = [...c[2].matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((t) => decodeXml(t[1])).join("");
      else if (raw === undefined) continue;
      else if (type === "s") v = sst[Number(raw)];
      else if (type === "str") v = decodeXml(raw);
      else if (type === "b") v = raw === "1";
      else if (type === "e") continue;
      else if (type === "d") v = raw;
      else v = Number(raw);
      if (v === undefined || v === "") continue;
      cells.set(col, { v, f: null });
    }
    if (cells.size) rows.set(Number(m[1]), cells);
  }
  return rows;
}
const colNum = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);

/** 从 workbook.xml + rels 里找出工作表名 → 部件路径 */
async function sheetPaths(get) {
  const wbXml = (await get("xl/workbook.xml")).toString("utf8");
  const relsXml = (await get("xl/_rels/workbook.xml.rels")).toString("utf8");
  const targets = new Map();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[0]);
    const target = /\bTarget="([^"]+)"/.exec(m[0]);
    if (id && target) targets.set(id[1], target[1].replace(/^\/?xl\//, ""));
  }
  const out = [];
  for (const m of wbXml.matchAll(/<sheet\b[^>]*>/g)) {
    const name = /\bname="([^"]*)"/.exec(m[0]);
    const rid = /\br:id="([^"]+)"/.exec(m[0]);
    if (name && rid && targets.has(rid[1])) out.push({ name: decodeXml(name[1]), path: `xl/${targets.get(rid[1])}` });
  }
  return out;
}

/**
 * 找总表那张：名字正好是「物料明细总表」最好；不然名字里带「物料明细总表」「明细总表」「总表」的（空格不算，
 * 比如「物料明细总表 (2)」「FW2728物料明细总表」）；整个文件只有一张表就是它。都没有返回 null
 */
function findMaster(sheets) {
  const bare = (n) => n.replace(/\s+/g, "");
  return sheets.find((x) => x.name === MASTER)
    || ["物料明细总表", "明细总表", "总表"].map((k) => sheets.find((x) => bare(x.name).includes(k))).find(Boolean)
    || (sheets.length === 1 ? sheets[0] : null);
}

/**
 * WPS「嵌入单元格的图片」：格子里是 =DISPIMG("ID_xxx",1)，图在 xl/cellimages.xml（ID → rId）+ 它的 rels（rId → media 文件）。
 * 返回 Map(ID → 读原图的函数)；读不出来的读出 null
 */
async function cellPictures(get, ids) {
  const out = new Map();
  if (!ids.size) return out;
  const xml = await get("xl/cellimages.xml").catch(() => null); // shortcut: 整个 cellimages.xml 读进内存，几百张图也就几百 KB
  const rels = await get("xl/_rels/cellimages.xml.rels").catch(() => null);
  if (!xml || !rels) return out;
  const target = new Map();
  for (const m of rels.toString("utf8").matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[0]);
    const t = /\bTarget="([^"]+)"/.exec(m[0]);
    if (id && t) target.set(id[1], `xl/${t[1].replace(/^\/?xl\//, "")}`);
  }
  for (const m of xml.toString("utf8").matchAll(/<etc:cellImage>([\s\S]*?)<\/etc:cellImage>/g)) {
    const name = (/\bname="([^"]+)"/.exec(m[1]) || [])[1];
    const rid = (/r:embed="([^"]+)"/.exec(m[1]) || [])[1];
    if (!ids.has(name) || out.has(name) || !target.has(rid)) continue;
    out.set(name, () => get(target.get(rid)).catch(() => null));
  }
  return out;
}

const MAX_PIC_BYTES = 30 * 1024 * 1024; // 一张图解压后超过这个的不读（正常的单元格图片几 MB）
const BLOCK = 100; // 每个货号占 100 行，从第 2 行开始

/** 某一行在 XML 里的起点（字节位置）；没有这一行返回 -1 */
const rowStart = (xml, r, from = 0) => xml.indexOf(`<row r="${r}"`, from);

/** 货号块第一行（rowXml）的 C 格有没有值（空模板位置是空的，或公式算出的 0） */
function blockUsed(rowXml, s) {
  const m = new RegExp(`<c r="C${s}"([^>]*?)(?:/>|>([\\s\\S]*?)</c>)`).exec(rowXml);
  if (!m || !m[2]) return false;
  const v = /<v>([\s\S]*?)<\/v>/.exec(m[2]);
  if (/<is>/.test(m[2])) return true;
  if (!v) return false;
  return /\bt="s"/.test(m[1]) ? true : v[1] !== "" && v[1] !== "0";
}

/**
 * 总表 XML 瘦身：原表 2 万多行绝大部分是空模板（每格都有公式），直接交给 exceljs 解析要吃掉 1GB 内存。
 * 这里按 100 行一块切开，只留表头行和有货号的块，其余整块丢掉。
 * 直接在字节上切（原表这张 XML 有 60MB，转成字符串要再多占一两百 MB）。
 */
function trimMasterXml(xml) {
  const open = xml.indexOf("<sheetData");
  const close = xml.lastIndexOf("</sheetData>");
  if (open < 0 || close < 0) return xml;
  const bodyStart = xml.indexOf(">", open) + 1;
  const parts = [xml.subarray(0, bodyStart)];
  const header = rowStart(xml, 1, bodyStart);
  const first = rowStart(xml, 2, bodyStart);
  if (header >= 0) parts.push(xml.subarray(header, first >= 0 ? first : close));
  for (let s = 2, start = first; start >= 0; s += BLOCK) {
    const next = rowStart(xml, s + BLOCK, start);
    const end = next >= 0 ? next : close;
    const firstRowEnd = xml.indexOf("</row>", start);
    if (blockUsed(xml.toString("utf8", start, firstRowEnd < 0 ? end : firstRowEnd), s)) parts.push(xml.subarray(start, end));
    start = next;
  }
  parts.push(Buffer.from("</sheetData></worksheet>"));
  return Buffer.concat(parts);
}

/**
 * 只留要读的部件，按 exceljs 流式读取需要的顺序重新打包。
 * 传文件路径时只解压要用的几个部件（李娜那种表 200 多 MB，几乎全是图片，整个读进内存服务器吃不消）
 */
async function slimWorkbook(input) {
  let dir;
  try {
    dir = typeof input === "string" ? await unzipper.Open.file(input) : await unzipper.Open.buffer(input);
  } catch {
    throw badRequest("文件打不开，请确认是 .xlsx 格式的 Excel");
  }
  const entries = new Map(dir.files.map((f) => [f.path, f]));
  const get = async (p) => {
    if (!entries.has(p)) return null;
    try {
      return await entries.get(p).buffer();
    } catch {
      throw badRequest("文件内容读不出来，可能文件不完整，请重新保存后再导入");
    }
  };
  if (!entries.has("xl/workbook.xml") || !entries.has("xl/_rels/workbook.xml.rels")) {
    throw badRequest("文件打不开，请确认是 .xlsx 格式的 Excel");
  }
  const sheets = await sheetPaths(get);
  // 图片一张一张读（读一张压一张），太大的条目不解压
  const getPic = (p) => (entries.has(p) && entries.get(p).uncompressedSize > MAX_PIC_BYTES ? null : get(p));
  const pictures = (ids) => cellPictures(getPic, ids);
  const master = findMaster(sheets);
  // 另一种表：「分数表」+「面辅料明细」两张（每个物料一行）
  const fen = !master && sheets.find((x) => x.name.includes("分数"));
  const mx = !master && sheets.find((x) => x.name.includes("面辅料"));
  if (!master && !(fen && mx)) {
    const names = sheets.slice(0, 8).map((x) => `「${x.name}」`).join("、") + (sheets.length > 8 ? ` 等 ${sheets.length} 张` : "");
    throw badRequest(`文件里找不到「${MASTER}」（这个文件里的表：${names}）。把总表那张改名叫「${MASTER}」再导入`);
  }
  if (!master) {
    const sst = sharedStrings(await get("xl/sharedStrings.xml"));
    return { lina: { fen: sheetRows(await get(fen.path), sst), mx: sheetRows(await get(mx.path), sst) }, pictures };
  }
  const fabric = sheets.find((x) => /面料表$/.test(x.name));
  const parts = [master, fabric].filter(Boolean);

  const keep = ["[Content_Types].xml", "_rels/.rels", "xl/_rels/workbook.xml.rels", "xl/workbook.xml", "xl/sharedStrings.xml", ...parts.map((x) => x.path)];
  const slim = new JSZip();
  for (const p of keep) {
    if (!entries.has(p)) continue;
    // shortcut: 只有特别大的总表（照模板 100 行一块、两万多行空模板）才切；别人改过行数的表都不大，整张读
    const big = p === master.path && entries.get(p).uncompressedSize > 20 * 1024 * 1024;
    slim.file(p, big ? trimMasterXml(await get(p)) : await get(p));
  }
  return {
    buffer: await slim.generateAsync({ type: "nodebuffer", compression: "STORE" }),
    fabricName: fabric && fabric.name, masterName: master.name, pictures,
  };
}

/**
 * @returns {{ header: Map, rows: Map<number, Map>, head: { contractNo, salesperson } }}
 */
async function readWorkbook(input) {
  const slim = await slimWorkbook(input);
  if (slim.lina) return { header: new Map(), rows: new Map(), head: {}, lina: slim.lina, pictures: slim.pictures };
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from(slim.buffer), {
    sharedStrings: "cache", worksheets: "emit", styles: "ignore", hyperlinks: "ignore", entries: "ignore",
  });
  let header = null;
  const head = {};
  const rows = new Map();
  try {
    for await (const ws of reader) {
      if (ws.name === slim.masterName) {
        // 有货号的行开始读，一直读到货号格变成 0 / 空字符串（空模板位置的公式算出来的）；
        // 货号格没有东西的行算上一个货号的（照导入模板手填的只有第一行有货号）
        let artCol = 3;
        let lastCol = MAX_COL;
        let used = false;
        for await (const row of ws) {
          if (row.number === 1) {
            header = cellsOf(row, MAX_COL + 60); // 表头多读几列：系统导出的表里非标准尺码接在后面
            for (const [c, x] of header) if (String(x.v ?? "").replace(/\s+/g, "") === "货号") { artCol = c; break; }
            lastCol = Math.max(MAX_COL, ...header.keys()); // 别人插了列，尺码会挪到 BR 后面
            continue;
          }
          const art = plain(row.getCell(artCol).value);
          if (art === "" || art === 0) used = false;
          else if (art !== null) used = true;
          if (used) rows.set(row.number, cellsOf(row, lastCol));
        }
      } else if (ws.name === slim.fabricName) {
        for await (const row of ws) {
          if (row.number === 3) head.contractNo = plain(row.getCell(2).value);
          if (row.number === 4) head.salesperson = plain(row.getCell(2).value);
        }
      }
    }
  } catch (e) {
    console.warn("[import] 读取失败", e.message);
    throw badRequest("文件内容读不出来，请确认是这种格式的表");
  }
  return { header: header || new Map(), rows, head, pictures: slim.pictures };
}

module.exports = { readWorkbook, trimMasterXml, findMaster };
