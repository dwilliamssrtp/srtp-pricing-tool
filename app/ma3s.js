/* =====================================================================
   ma3s.js — read and write Keyence MD-X .MA3S marking-job files in the
   browser. No dependencies; no network.

   The format was reverse-engineered on 2026-12-03 from nine SRTP
   production jobs. The PowerShell twin of this file lives at
   KeyenceConnect\scripts\Ma3sLib.ps1 and carries the long-form notes;
   both were checked to round-trip all nine byte-for-byte.

   A .MA3S is:
       [ 76-byte record ][ 96x96 24-bit BMP thumbnail, 27702 B ][ ZIP ]
   and the ZIP always begins at byte 27778.

   Leading record, little-endian uint32:
       0x00 magic 0x000B3000            0x1C PROJECT.MPJ size   *patch*
       0x04 thumbnail offset, 0x4C      0x20 0
       0x08 thumbnail size, 27702       0x24 markcond lib size  *patch*
       0x0C size of the ZIP   *patch*   0x28 logo .MHL size, 0 if none *patch*
       0x10 1
       0x14 0xA3010000
       0x18 11

   PROJECT.MPJ is a chunk tree. Bytes 0x00..0x23 are a 36-byte header
   chunk, 0x24..0x27 are four bytes that are not a chunk, and the tree
   starts at 0x28.

       chunk = id(4) + size(uint32 LE) + body
       SIZE INCLUDES THE 8-BYTE HEADER
       a chunk is a container when its body parses exactly as chunks

       00050100  root
         00040000  job header
           0D070000  job title                  <- string
         01050100  global settings
         00070100  one marking object, repeated
           0D070000  that object's text         <- string
         00080100  per-object marking condition

   string body = 0x0000, uint16 length, UTF-16LE text, 0x0000, zero pad
       length = (characters + 1) * 2        includes the terminator
       body   = 4 + roundUp4(length)
       size   = 12 + roundUp4(length)

   The logo is NOT a property of a text object. It is its own marking
   object whose text is the literal %T<APILogo>.
   ===================================================================== */

export const ZIP_AT   = 27778;
export const MPJ_NAME = "Project\\PROJECT.MPJ";
export const LIB_NAME = "markcond\\MarkingConditionNavi.lib";

/* The marker expands these itself, per mark. They are why the production
   jobs need no data pushed into them for date or sequence. */
export const CODES = {
  date:      "%4Y%02M%02D%02h01",
  counterFt: "%05C0C FT",
  counterM:  "%05C0C M"
};

const td = new TextDecoder("utf-16le");

/* ------------------------------------------------------------ deflate */

async function inflateRaw(bytes) {
  if (typeof DecompressionStream !== "function")
    throw new Error("This browser cannot decompress ZIP data (no DecompressionStream). Use Chrome or Edge.");
  const ds = new DecompressionStream("deflate-raw");
  const ab = await new Response(new Blob([bytes]).stream().pipeThrough(ds)).arrayBuffer();
  return new Uint8Array(ab);
}

async function deflateRaw(bytes) {
  if (typeof CompressionStream !== "function")
    throw new Error("This browser cannot compress ZIP data (no CompressionStream). Use Chrome or Edge.");
  const cs = new CompressionStream("deflate-raw");
  const ab = await new Response(new Blob([bytes]).stream().pipeThrough(cs)).arrayBuffer();
  return new Uint8Array(ab);
}

/* -------------------------------------------------------------- crc32 */

let CRCTAB = null;
function crc32(bytes) {
  if (!CRCTAB) {
    CRCTAB = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      CRCTAB[i] = c >>> 0;
    }
  }
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) crc = CRCTAB[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

/* ----------------------------------------------------------- zip read */

async function readZip(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  /* Find the end-of-central-directory record from the back. */
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("No ZIP end-of-central-directory record — this is not a .MA3S I can read.");
  const count  = dv.getUint16(eocd + 10, true);
  let   off    = dv.getUint32(eocd + 16, true);
  const out = [];
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(off, true) !== 0x02014b50) throw new Error("Damaged ZIP central directory.");
    const method  = dv.getUint16(off + 10, true);
    const csize   = dv.getUint32(off + 20, true);
    const usize   = dv.getUint32(off + 24, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen= dv.getUint16(off + 30, true);
    const cmtLen  = dv.getUint16(off + 32, true);
    const lho     = dv.getUint32(off + 42, true);
    const name    = new TextDecoder().decode(buf.subarray(off + 46, off + 46 + nameLen));
    /* Walk the local header to find where the data actually starts. */
    const lNameLen  = dv.getUint16(lho + 26, true);
    const lExtraLen = dv.getUint16(lho + 28, true);
    const dataAt    = lho + 30 + lNameLen + lExtraLen;
    const raw       = buf.subarray(dataAt, dataAt + csize);
    let bytes;
    if (method === 0)      bytes = new Uint8Array(raw);
    else if (method === 8) bytes = await inflateRaw(raw);
    else throw new Error(`ZIP member "${name}" uses compression method ${method}, which I cannot read.`);
    if (bytes.length !== usize)
      throw new Error(`ZIP member "${name}" unpacked to ${bytes.length} bytes, not the ${usize} the directory claims.`);
    out.push({ name, bytes });
    off += 46 + nameLen + extraLen + cmtLen;
  }
  return out;
}

/* ---------------------------------------------------------- zip write */

async function writeZip(members) {
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const local = [], central = [];
  let offset = 0;
  for (const m of members) {
    const name = new TextEncoder().encode(m.name);
    const comp = await deflateRaw(m.bytes);
    const crc  = crc32(m.bytes);

    const lh = new Uint8Array(30 + name.length);
    const ld = new DataView(lh.buffer);
    ld.setUint32(0, 0x04034b50, true);
    ld.setUint16(4, 20, true);          // version needed
    ld.setUint16(6, 0x0800, true);      // flags: UTF-8 names, as Keyence writes
    ld.setUint16(8, 8, true);           // deflate
    ld.setUint16(10, dosTime, true);
    ld.setUint16(12, dosDate, true);
    ld.setUint32(14, crc, true);
    ld.setUint32(18, comp.length, true);
    ld.setUint32(22, m.bytes.length, true);
    ld.setUint16(26, name.length, true);
    ld.setUint16(28, 0, true);
    lh.set(name, 30);
    local.push(lh, comp);

    const ch = new Uint8Array(46 + name.length);
    const cd = new DataView(ch.buffer);
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, 8, true);
    cd.setUint16(12, dosTime, true);
    cd.setUint16(14, dosDate, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, comp.length, true);
    cd.setUint32(24, m.bytes.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    ch.set(name, 46);
    central.push(ch);

    offset += lh.length + comp.length;
  }
  const cdBytes = concat(central);
  const eocd = new Uint8Array(22);
  const ed = new DataView(eocd.buffer);
  ed.setUint32(0, 0x06054b50, true);
  ed.setUint16(8, members.length, true);
  ed.setUint16(10, members.length, true);
  ed.setUint32(12, cdBytes.length, true);
  ed.setUint32(16, offset, true);
  return concat([...local, cdBytes, eocd]);
}

function concat(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/* --------------------------------------------------------- chunk tree */

function fits(b, s, e) {
  if (e - s < 8) return false;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = s;
  while (o < e) {
    if (o + 8 > e) return false;
    const sz = dv.getUint32(o + 4, true);
    if (sz < 8 || o + sz > e) return false;
    o += sz;
  }
  return o === e;
}

function parseChunks(b, s, e) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out = [];
  let o = s;
  while (o < e) {
    const sz = dv.getUint32(o + 4, true);
    const id = Array.from(b.subarray(o, o + 4))
                 .map(x => x.toString(16).padStart(2, "0").toUpperCase()).join("");
    const bs = o + 8, be = o + sz;
    if (fits(b, bs, be)) out.push({ id, children: parseChunks(b, bs, be), body: null });
    else                 out.push({ id, children: null, body: new Uint8Array(b.subarray(bs, be)) });
    o += sz;
  }
  return out;
}

function serializeChunks(nodes) {
  const parts = [];
  for (const n of nodes) {
    const body = n.children ? serializeChunks(n.children) : n.body;
    const head = new Uint8Array(8);
    for (let i = 0; i < 4; i++) head[i] = parseInt(n.id.substr(i * 2, 2), 16);
    new DataView(head.buffer).setUint32(4, body.length + 8, true);
    parts.push(head, body);
  }
  return concat(parts);
}

const child  = (n, id) => (n && n.children ? n.children.find(c => c.id === id) || null : null);
const kids   = (n, id) => (n && n.children ? n.children.filter(c => c.id === id) : []);

/* ------------------------------------------------------- string leaves */

export function getString(node) {
  if (!node || !node.body || node.body.length < 4) return "";
  const len = new DataView(node.body.buffer, node.body.byteOffset).getUint16(2, true);
  if (len <= 2) return "";
  const n = Math.min(len - 2, node.body.length - 4);
  return td.decode(node.body.subarray(4, 4 + n));
}

export function setString(node, text) {
  /* The marker's own line break is CR. A textarea gives CRLF or LF. */
  text = String(text == null ? "" : text).replace(/\r\n/g, "\r").replace(/\n/g, "\r");
  const len = (text.length + 1) * 2;
  const buf = Math.ceil(len / 4) * 4;
  const body = new Uint8Array(4 + buf);
  if (node.body && node.body.length >= 2) { body[0] = node.body[0]; body[1] = node.body[1]; }
  new DataView(body.buffer).setUint16(2, len, true);
  for (let i = 0; i < text.length; i++)
    new DataView(body.buffer).setUint16(4 + i * 2, text.charCodeAt(i), true);
  node.body = body;
  return node;
}

/* ------------------------------------------------------------- public */

/* Parse a .MA3S ArrayBuffer into something editable. */
export async function readMa3s(arrayBuffer) {
  const raw = new Uint8Array(arrayBuffer);
  if (raw.length <= ZIP_AT) throw new Error("Too short to be a .MA3S file.");
  if (!(raw[ZIP_AT] === 0x50 && raw[ZIP_AT + 1] === 0x4B))
    throw new Error(`No ZIP signature at byte ${ZIP_AT}. Either this is not a .MA3S, or it is a format revision this tool does not know.`);

  const lead    = new Uint8Array(raw.subarray(0, ZIP_AT));
  const members = await readZip(new Uint8Array(raw.subarray(ZIP_AT)));

  const mpjMember = members.find(m => m.name === MPJ_NAME);
  if (!mpjMember) throw new Error("No Project\\PROJECT.MPJ inside the file.");
  if (!members.some(m => m.name === LIB_NAME))
    throw new Error("No markcond\\MarkingConditionNavi.lib inside the file.");

  const mpj = mpjMember.bytes;
  const preamble = new Uint8Array(mpj.subarray(0, 0x28));
  const nodes = parseChunks(mpj, 0x28, mpj.length);
  const root = nodes.find(n => n.id === "00050100");
  if (!root) throw new Error("No 00050100 root chunk — PROJECT.MPJ is not in a layout this tool understands.");

  const titleNode = child(child(root, "00040000"), "0D070000");
  const textNodes = kids(root, "00070100")
        .map(o => child(o, "0D070000"))
        .filter(Boolean);
  if (!textNodes.length) throw new Error("This job has no text objects to edit.");

  const logo = members.find(m => /^Common\\Logo\\/.test(m.name)) || null;

  return {
    lead, members, preamble, nodes, titleNode, textNodes,
    mpjLength: mpj.length,
    rawMpj: mpj,
    logoName: logo ? logo.name.replace(/^.*\\/, "") : null,
    title: titleNode ? getString(titleNode) : "",
    texts: textNodes.map(getString)
  };
}

/* Write the job back out. Returns a Blob ready to download.

   Only the job title and the text of the chosen objects change. Laser
   power, speed, frequency, font, size, position, the logo and every
   marking condition are carried over from the loaded file untouched —
   this cannot invent a layout, and it does not resize one. */
export async function writeMa3s(job, { title, texts }) {
  if (job.titleNode && title != null) setString(job.titleNode, title);
  if (texts) texts.forEach((t, i) => { if (t != null && job.textNodes[i]) setString(job.textNodes[i], t); });

  const body = serializeChunks(job.nodes);
  const mpj  = concat([job.preamble, body]);

  /* Keyence writes the members in this order. Keep it. */
  const lib  = job.members.find(m => m.name === LIB_NAME);
  const logo = job.members.find(m => /^Common\\Logo\\/.test(m.name)) || null;
  const out  = [{ name: MPJ_NAME, bytes: mpj }];
  if (logo) out.push({ name: logo.name, bytes: logo.bytes });
  out.push({ name: LIB_NAME, bytes: lib.bytes });

  const zip  = await writeZip(out);
  const lead = new Uint8Array(job.lead);
  const dv   = new DataView(lead.buffer);
  dv.setUint32(0x0C, zip.length, true);
  dv.setUint32(0x1C, mpj.length, true);
  dv.setUint32(0x24, lib.bytes.length, true);
  dv.setUint32(0x28, logo ? logo.bytes.length : 0, true);

  return new Blob([lead, zip], { type: "application/octet-stream" });
}

/* Read a just-written Blob back and confirm the strings survived. Called
   on every download, because a silently malformed recipe that reaches a
   Class 4 laser is the failure worth spending a few milliseconds on. */
export async function verifyMa3s(blob, { title, texts }) {
  const back = await readMa3s(await blob.arrayBuffer());
  const norm = s => String(s == null ? "" : s).replace(/\r\n/g, "\r").replace(/\n/g, "\r");
  if (title != null && back.title !== norm(title))
    throw new Error("Verification failed: the job title did not survive the write.");
  if (texts) {
    for (let i = 0; i < texts.length; i++) {
      if (texts[i] == null) continue;
      if (back.texts[i] !== norm(texts[i]))
        throw new Error(`Verification failed: the text of object ${i + 1} did not survive the write.`);
    }
  }
  return back;
}
