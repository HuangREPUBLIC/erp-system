"use strict";
// 唛头表上印的两个标志（noidinotte、PAP 20 纸箱回收标），图放在 public/img；导出读文件，网页预览直接用 src。
const fs = require("fs");
const path = require("path");

const IMG_DIR = path.resolve(__dirname, "..", "..", "public", "img");
const LOGOS = {
  noidinotte: { id: "logo:noidinotte.jpg", src: "/img/noidinotte.jpg", width: 676, height: 397 },
  pap: { id: "logo:pap20.jpg", src: "/img/pap20.jpg", width: 436, height: 523 },
};

/** 标志图的字节；不是标志返回 undefined（交给款式图那边读） */
function logoData(id) {
  if (!String(id).startsWith("logo:")) return undefined;
  const file = path.join(IMG_DIR, path.basename(id.slice(5)));
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}

module.exports = { LOGOS, logoData };
