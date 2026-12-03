// Lecteur xlsx minimal sans dépendance : zip (répertoire central + inflateRaw) puis XML des feuilles.
// readXlsx(buffer) → { sheets: [{ name, rows: (string|number|null)[][] }] }
const zlib = require('node:zlib');

function unzip(buf) {
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('Not a zip file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    files.set(name, () => (method === 0 ? raw : zlib.inflateRawSync(raw)));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const colIndex = (ref) => { let n = 0; for (const ch of ref.match(/^[A-Z]+/)[0]) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

function readXlsx(buf) {
  const files = unzip(buf);
  const text = (name) => (files.has(name) ? files.get(name)().toString('utf8') : '');
  const shared = [];
  for (const si of text('xl/sharedStrings.xml').match(/<si>[\s\S]*?<\/si>/g) ?? [])
    shared.push(decode((si.match(/<t[^>]*>[\s\S]*?<\/t>/g) ?? []).map((t) => t.replace(/<[^>]+>/g, '')).join('')));
  const rels = new Map();
  for (const m of text('xl/_rels/workbook.xml.rels').matchAll(/<Relationship [^>]*?Id="([^"]+)"[^>]*?Target="([^"]+)"/g)) rels.set(m[1], m[2]);
  for (const m of text('xl/_rels/workbook.xml.rels').matchAll(/<Relationship [^>]*?Target="([^"]+)"[^>]*?Id="([^"]+)"/g)) rels.set(m[2], m[1]);
  const sheets = [];
  for (const m of text('xl/workbook.xml').matchAll(/<sheet [^>]*?name="([^"]+)"[^>]*?r:id="([^"]+)"/g)) {
    const target = rels.get(m[2]).replace(/^\/?xl\//, '');
    const xml = text('xl/' + target);
    const rows = [];
    for (const row of xml.match(/<row[\s\S]*?<\/row>|<row[^>]*\/>/g) ?? []) {
      const r = Number(row.match(/ r="(\d+)"/)?.[1] ?? rows.length + 1) - 1;
      const cells = [];
      for (const c of row.match(/<c [^>]*?(\/>|>[\s\S]*?<\/c>)/g) ?? []) {
        const ref = c.match(/ r="([A-Z]+)\d+"/)?.[1];
        const type = c.match(/ t="([^"]+)"/)?.[1];
        const v = c.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        let value = null;
        if (type === 's' && v !== undefined) value = shared[Number(v)];
        else if (type === 'inlineStr') value = decode((c.match(/<t[^>]*>([\s\S]*?)<\/t>/) ?? [])[1] ?? '');
        else if (type === 'str' && v !== undefined) value = decode(v);
        else if (v !== undefined) value = Number(v);
        cells[ref ? colIndex(ref) : cells.length] = value;
      }
      rows[r] = cells;
    }
    sheets.push({ name: decode(m[1]), rows });
  }
  return { sheets };
}

// Numéro de série Excel (calendrier 1900) → 'YYYY-MM-DD' (UTC)
const excelDate = (serial) => new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000).toISOString().slice(0, 10);

module.exports = { unzip, readXlsx, excelDate };
