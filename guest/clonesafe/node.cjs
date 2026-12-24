"use strict";
// Snapreacher clone safety for Node (docs/spec.md §6). Preloaded into every
// agent process with NODE_OPTIONS=--require, so agent code needs no change.
//
// A fork copies process memory, so any RNG state held in userspace is copied
// too: V8's Math.random state, Node's cached randomUUID entropy, OpenSSL's DRBG
// behind crypto.randomBytes. Every sibling fork then draws the SAME "random"
// values. The guest kernel is fine: Virtax exposes vmgenid, and the kernel
// reseeds its CRNG when the VM is cloned.
//
// So this module holds no RNG state at all: every draw reads the kernel
// (/dev/urandom) at call time. There is nothing left in memory to copy.
//
// It also subscribes to guestd's clone notices. guestd sends one before it lets
// the clone's pending call be answered and waits for the ack, so a clone never
// sees its answer before its hooks ran. Code can join with
// process.on("snapreacher:cloned", (info) => ...).
//
// Not covered: randomness drawn inside OpenSSL itself (key generation, TLS
// handshakes) still comes from OpenSSL's in-memory DRBG; bench/clone-safety.sh
// measures it.

const fs = require("node:fs");
const net = require("node:net");
const crypto = require("node:crypto");
const { syncBuiltinESMExports } = require("node:module");

if (process.env.SNAPREACHER_CLONESAFE === "0" || globalThis.__snapreacherCloneSafe) return;

const SOCK = process.env.SNAPREACHER_CLONE_SOCK || "/run/snapreacher/clone.sock";
const urandom = fs.openSync("/dev/urandom", "r");

/** Fill bytes [off, off+len) of a Buffer from the kernel. */
function fill(buf, off = 0, len = buf.length - off) {
  let n = 0;
  while (n < len) n += fs.readSync(urandom, buf, off + n, len - n, null);
  return buf;
}

/** A Buffer view over any ArrayBuffer, view or typed array. */
function bytesOf(x) {
  if (Buffer.isBuffer(x)) return x;
  if (ArrayBuffer.isView(x)) return Buffer.from(x.buffer, x.byteOffset, x.byteLength);
  return Buffer.from(x); // ArrayBuffer / SharedArrayBuffer: shares memory
}

const orig = {
  random: Math.random,
  randomBytes: crypto.randomBytes,
  randomFillSync: crypto.randomFillSync,
  randomFill: crypto.randomFill,
  randomInt: crypto.randomInt,
  randomUUID: crypto.randomUUID,
};

// ---- Math.random: 53 bits from the kernel per call
const m8 = Buffer.allocUnsafe(8);
Math.random = function random() {
  fill(m8);
  return (m8.readUInt32BE(0) * 2 ** 21 + (m8.readUInt32BE(4) >>> 11)) / 2 ** 53;
};

// ---- crypto.randomBytes(size[, cb])
crypto.randomBytes = crypto.pseudoRandomBytes = function randomBytes(size, cb) {
  if (typeof size !== "number" || cb !== undefined && typeof cb !== "function") return orig.randomBytes(size, cb); // let Node throw
  const b = fill(Buffer.allocUnsafe(size));
  if (cb) {
    process.nextTick(cb, null, b);
    return;
  }
  return b;
};

// ---- crypto.randomFillSync(buf[, offset[, size]]): offset and size count elements, as in Node
function range(buf, offset, size) {
  const es = buf.BYTES_PER_ELEMENT || 1;
  const count = ArrayBuffer.isView(buf) ? buf.byteLength / es : buf.byteLength;
  offset = offset === undefined ? 0 : offset;
  size = size === undefined ? count - offset : size;
  return [offset * es, size * es];
}
crypto.randomFillSync = function randomFillSync(buf, offset, size) {
  orig.randomFillSync(buf, offset, size); // validates exactly like Node, then gets overwritten
  const [o, n] = range(buf, offset, size);
  fill(bytesOf(buf), o, n);
  return buf;
};

// ---- crypto.randomFill(buf[, offset[, size]], cb)
crypto.randomFill = function randomFill(buf, ...rest) {
  const cb = rest.pop();
  if (typeof cb !== "function") return orig.randomFill(buf, ...rest, cb);
  crypto.randomFillSync(buf, ...rest);
  process.nextTick(cb, null, buf);
};

// ---- crypto.randomInt([min, ]max[, cb]): uniform by rejection, like Node (range < 2^48)
const i6 = Buffer.allocUnsafe(6);
crypto.randomInt = function randomInt(min, max, cb) {
  if (max === undefined || typeof max === "function") {
    cb = max;
    max = min;
    min = 0;
  }
  orig.randomInt(min, max); // validates
  const range = max - min;
  const RAND_MAX = 2 ** 48 - 1;
  const limit = RAND_MAX - (RAND_MAX % range);
  let x;
  do x = fill(i6).readUIntBE(0, 6);
  while (x >= limit);
  const v = min + (x % range);
  if (typeof cb === "function") {
    process.nextTick(cb, null, v);
    return;
  }
  return v;
};

// ---- crypto.randomUUID(): v4 from 16 kernel bytes, no entropy cache
const hex = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
const u16 = Buffer.allocUnsafe(16);
function uuid4() {
  fill(u16);
  u16[6] = (u16[6] & 0x0f) | 0x40;
  u16[8] = (u16[8] & 0x3f) | 0x80;
  const h = (i) => hex[u16[i]];
  return `${h(0)}${h(1)}${h(2)}${h(3)}-${h(4)}${h(5)}-${h(6)}${h(7)}-${h(8)}${h(9)}-${h(10)}${h(11)}${h(12)}${h(13)}${h(14)}${h(15)}`;
}
crypto.randomUUID = function randomUUID(options) {
  if (options !== undefined) orig.randomUUID(options); // validates
  return uuid4();
};

// ---- Web Crypto: crypto.getRandomValues, globalThis.crypto.{getRandomValues,randomUUID}
const webProto = globalThis.crypto && Object.getPrototypeOf(globalThis.crypto);
if (webProto) {
  const gRV = webProto.getRandomValues;
  webProto.getRandomValues = function getRandomValues(ta) {
    gRV.call(this, ta); // validates (type, 65536-byte quota)
    fill(bytesOf(ta));
    return ta;
  };
  webProto.randomUUID = function randomUUID() {
    return uuid4();
  };
}
// crypto.getRandomValues is a getter that calls globalThis.crypto.getRandomValues, patched above.

syncBuiltinESMExports(); // so `import { randomUUID } from "node:crypto"` sees these too

// ---- clone notices from guestd
let generation = 0;
function subscribe(attempt = 0) {
  const s = net.connect(SOCK);
  s.unref();
  let buf = "";
  s.on("connect", () => s.write(JSON.stringify({ t: "sub", pid: process.pid, runtime: `node ${process.version}` }) + "\n"));
  s.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.t !== "cloned") continue;
      const t0 = process.hrtime.bigint();
      generation = msg.generation;
      try {
        process.emit("snapreacher:cloned", msg);
      } catch (e) {
        process.emitWarning(`snapreacher:cloned hook failed: ${e}`);
      }
      s.write(JSON.stringify({ t: "ack", pid: process.pid, generation, us: Number((process.hrtime.bigint() - t0) / 1000n) }) + "\n");
    }
  });
  s.on("error", () => {
    if (attempt < 20) setTimeout(() => subscribe(attempt + 1), 100).unref();
  });
}
subscribe();

globalThis.__snapreacherCloneSafe = { kernelBacked: true, get generation() { return generation; }, orig };
