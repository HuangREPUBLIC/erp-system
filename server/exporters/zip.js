"use strict";
// xlsx 就是一个 zip。exceljs 自带的打包是纯 JS 写的，整季导出一半时间花在这一步，照片本来就压过还再压一遍：
// 换成 Node 自带的压缩，照片原样放进去。接口照 exceljs/lib/utils/zip-stream 的 ZipWriter（pipe / append / finalize）。
// shortcut: 没做 ZIP64，单个文件或整个包超过 4GB、部件超过 65535 个就不行；整季导出现在几十 MB、几千个部件
const { EventEmitter } = require("node:events");
const zlib = require("node:zlib");

const STORED = /\.(jpe?g|png|gif)$/i;

class ZipWriter extends EventEmitter {
  constructor() {
    super();
    this.chunks = [];
    this.central = [];
    this.at = 0;
    this.count = 0;
  }
  pipe(dest) { this.dest = dest; }
  push(...bufs) { for (const b of bufs) { this.chunks.push(b); this.at += b.length; } }

  append(data, { name, base64 }) {
    const raw = typeof data === "string" ? Buffer.from(data, base64 ? "base64" : "utf8") : data;
    const store = STORED.test(name);
    const body = store ? raw : zlib.deflateRawSync(raw, { level: 5 });
    const file = Buffer.from(name);
    const h = Buffer.alloc(30); // 本地文件头
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);                // 解压要的版本 2.0
    h.writeUInt16LE(0x0800, 6);            // 文件名是 UTF-8
    h.writeUInt16LE(store ? 0 : 8, 8);     // 0 = 原样，8 = deflate
    h.writeUInt16LE(0, 10);
    h.writeUInt16LE(0x21, 12);             // 1980-01-01，跟 Excel 自己存的一样
    h.writeUInt32LE(zlib.crc32(raw), 14);
    h.writeUInt32LE(body.length, 18);
    h.writeUInt32LE(raw.length, 22);
    h.writeUInt16LE(file.length, 26);
    const c = Buffer.alloc(46); // 目录里的一条：前面几项跟文件头一样
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    h.copy(c, 6, 4, 28);
    c.writeUInt32LE(this.at, 42);
    this.central.push(c, file);
    this.count++;
    this.push(h, file, body);
  }

  finalize() {
    const start = this.at;
    this.push(...this.central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.count, 8);
    end.writeUInt16LE(this.count, 10);
    end.writeUInt32LE(this.at - start, 12);
    end.writeUInt32LE(start, 16);
    this.push(end);
    this.dest.end(Buffer.concat(this.chunks, this.at));
    this.emit("finish");
  }
}

module.exports = { ZipWriter };
