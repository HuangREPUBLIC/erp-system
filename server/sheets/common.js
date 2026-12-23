"use strict";
// 三张表共用的小工具：公司抬头、款式全称、按类别/色组取物料行。

const COMPANY = "天津锦利国际贸易有限公司";
/** 抬头的字间空格：面料表一个空格、唛头表两个空格（照原表） */
const spaced = (text, gap) => [...text].join(" ".repeat(gap));

/** 款式全称，原表是「款式号 + 三个空格 + 款式」 */
const modelTitle = (doc) => [doc.modelNo, doc.modelName].filter(Boolean).join("   ");

/**
 * 把某类物料展开成「物料 + 这一行 + 计算结果」的列表。
 * colorIdx 给了就只取该色组的行。
 */
function linesOf(doc, computed, kind, colorIdx) {
  const out = [];
  doc.materials.forEach((m, i) => {
    if (m.kind !== kind) return;
    m.lines.forEach((line, j) => {
      if (colorIdx !== undefined && line.colorIdx !== colorIdx) return;
      out.push({ m, line, calc: computed.materials[i].lines[j] });
    });
  });
  return out;
}

/** 一段文字在给定宽度的格子里大概要折几行（列宽单位 ≈ 一个数字宽，中文按 2 个算） */
function wrapLines(text, width, size = 10) {
  let w = 0;
  for (const ch of String(text)) w += (ch.charCodeAt(0) < 256 ? 0.95 : 1.9) * (size / 10);
  return Math.max(1, Math.ceil(w / (width * 0.95)));
}

/** 列字母 → 列号：A=1、Z=26、AA=27 … */
const colNo = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);

const sumValues = (obj) => Object.values(obj || {}).reduce((t, v) => t + (Number(v) || 0), 0);

module.exports = { COMPANY, spaced, modelTitle, linesOf, wrapLines, colNo, sumValues };
