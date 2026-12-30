// Minimal reader for MaxMind DB files that never loads the file into memory: the city databases are
// ~130 MB, too much for shared hosting. It keeps a small cache of 4 KB pages instead.
// Format: https://maxmind.github.io/MaxMind-DB/
import fs from 'node:fs';

const PAGE = 4096;
const MAX_PAGES = 1024; // 4 MB per database
const MARKER = Buffer.from('\xab\xcd\xefMaxMind.com', 'latin1');

export class Mmdb {
  #fd;
  #pages = new Map();

  constructor(file) {
    this.#fd = fs.openSync(file, 'r');
    this.size = fs.fstatSync(this.#fd).size;
    const tail = Buffer.alloc(Math.min(131072, this.size));
    fs.readSync(this.#fd, tail, 0, tail.length, this.size - tail.length);
    const at = tail.lastIndexOf(MARKER);
    if (at < 0) throw new Error('Not a MaxMind DB file');
    this.#base = this.size - tail.length + at + MARKER.length;
    this.meta = this.#decode(this.#base)[0];
    this.nodeBytes = this.meta.record_size / 4;
    this.treeBytes = this.meta.node_count * this.nodeBytes;
    this.#base = this.treeBytes + 16; // pointers count from the start of the data section
  }
  #base = 0;

  #bytes(offset, length) {
    const first = Math.floor(offset / PAGE);
    const start = offset - first * PAGE;
    if (start + length <= PAGE) return this.#page(first).subarray(start, start + length);
    const parts = [];
    for (let p = first, left = start + length; left > 0; p++, left -= PAGE) parts.push(this.#page(p));
    return Buffer.concat(parts).subarray(start, start + length);
  }

  #page(n) {
    let page = this.#pages.get(n);
    if (page) return page;
    page = Buffer.alloc(PAGE);
    fs.readSync(this.#fd, page, 0, PAGE, n * PAGE);
    if (this.#pages.size >= MAX_PAGES) this.#pages.delete(this.#pages.keys().next().value);
    this.#pages.set(n, page);
    return page;
  }

  #child(node, bit) {
    const b = this.#bytes(node * this.nodeBytes, this.nodeBytes);
    if (this.nodeBytes === 6) return b.readUIntBE(bit * 3, 3);
    if (this.nodeBytes === 8) return b.readUInt32BE(bit * 4);
    return bit ? ((b[3] & 0x0f) << 24) | b.readUIntBE(4, 3) : ((b[3] & 0xf0) << 20) | b.readUIntBE(0, 3);
  }

  /** address: array of 4 or 16 bytes. Returns the record, or null. */
  get(address) {
    let node = 0;
    if (this.meta.ip_version === 6 && address.length === 4) for (let i = 0; i < 96 && node < this.meta.node_count; i++) node = this.#child(node, 0);
    if (this.meta.ip_version === 4 && address.length === 16) return null;
    for (let i = 0; i < address.length * 8 && node < this.meta.node_count; i++) node = this.#child(node, (address[i >> 3] >> (7 - (i & 7))) & 1);
    if (node <= this.meta.node_count) return null;
    return this.#decode(node - this.meta.node_count + this.treeBytes)[0];
  }

  /** Decode the value at a file offset. Returns [value, next offset]. */
  #decode(at) {
    const control = this.#bytes(at++, 1)[0];
    let type = control >> 5;
    if (type === 1) {
      const n = (control >> 3) & 3;
      const b = this.#bytes(at, n + 1);
      const v = control & 7;
      const target = n === 0 ? (v << 8) + b[0] : n === 1 ? (v << 16) + b.readUInt16BE(0) + 2048 : n === 2 ? v * 0x1000000 + b.readUIntBE(0, 3) + 526336 : b.readUInt32BE(0);
      return [this.#decode(this.#base + target)[0], at + n + 1];
    }
    if (type === 0) type = 7 + this.#bytes(at++, 1)[0];
    let size = control & 31;
    if (size > 28) {
      const n = size - 28;
      size = this.#bytes(at, n).readUIntBE(0, n) + [29, 285, 65821][n - 1];
      at += n;
    }
    if (type === 7 || type === 11) {
      const out = type === 7 ? {} : [];
      for (let i = 0; i < size; i++) {
        let key = i;
        if (type === 7) [key, at] = this.#decode(at);
        [out[key], at] = this.#decode(at);
      }
      return [out, at];
    }
    if (type === 14) return [size === 1, at];
    const b = this.#bytes(at, size);
    at += size;
    if (type === 2) return [b.toString('utf8'), at];
    if (type === 3) return [b.readDoubleBE(0), at];
    if (type === 15) return [b.readFloatBE(0), at];
    if (type === 4) return [Buffer.from(b), at];
    if (type === 8) return [size === 4 ? b.readInt32BE(0) : size ? b.readUIntBE(0, size) : 0, at];
    if (size <= 6) return [size ? b.readUIntBE(0, size) : 0, at];
    return [BigInt(`0x${b.toString('hex')}`), at];
  }
}
