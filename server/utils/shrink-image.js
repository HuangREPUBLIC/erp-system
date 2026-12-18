"use strict";
// 导入时表里嵌的图：跟前端上传一样压成 JPEG（最长边 side）+ 小图（短边 240）。透明的底铺白。
const sharp = require("sharp");

const THUMB_SIDE = 240;

/** @returns {Promise<{ data: Buffer, thumb: Buffer, width: number, height: number }>} */
async function shrinkImage(buf, side, quality) {
  const { data, info } = await sharp(buf, { failOn: "none", limitInputPixels: 40e6 })
    .rotate()
    .flatten({ background: "#ffffff" })
    .resize(side, side, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });
  const thumb = await sharp(data).resize(THUMB_SIDE, THUMB_SIDE, { fit: "outside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
  return { data, thumb, width: info.width, height: info.height };
}

module.exports = { shrinkImage };
