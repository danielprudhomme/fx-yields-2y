// Daily 2-year government bond yields for 8 currencies, from free official sources.
// Usage: node fetch-yields.cjs [--out=<dir>] [--nzd=<xlsx file or dir>] [--backfill=<json>] [--ea=<csv path>]
//   <out>/yields2y.json  { USD: [['YYYY-MM-DD', yield %], …], … } by observation (closing) date, UTC.
//                        Each run merges into the previous file: fresh values replace old ones, and a currency whose
//                        source fails keeps its previous series.
//   <out>/yields2y.csv   YYYY.MM.DD;USD;EUR;GBP;AUD;NZD;CAD;JPY;CHF, one row per calendar day, last value observed on or
//                        before that day (carried at most MAX_AGE days, otherwise empty). A row is only known the next day.
//   raw/                 downloaded files (the 40 MB Bank of England archive is only downloaded again after 30 days).
// Sources: USD FRED DGS2 · EUR Bundesbank (2-year Bund, Svensson) · GBP Bank of England (nominal spot curve, 2 years)
//          CAD Bank of Canada Valet (2-year benchmark) · AUD RBA F2 (since 2013-09) · JPY Ministry of Finance
//          CHF SNB rendeiduebd (published monthly) · NZD RBNZ B2 daily close file, downloaded by hand into manual/
//          (the RBNZ site blocks automated downloads).
// --backfill: TradingView-style json { CUR: [[epoch s, close]] } used before the first official value (local use only).
// Exit code 1 when a source fails or when a checked currency's last value is older than its MAX_AGE.
const fs = require('node:fs');
const path = require('node:path');
const { unzip, readXlsx, excelDate } = require('./xlsx.cjs');

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const OUT = arg('out', __dirname);
const RAW = path.join(__dirname, 'raw');
const BACKFILL = arg('backfill', null);
const EA_CSV = arg('ea', null);
const START = '2006-01-01';
const CURRENCIES = ['USD', 'EUR', 'GBP', 'AUD', 'NZD', 'CAD', 'JPY', 'CHF'];
// JPY and CHF are published but not checked for staleness (CHF is monthly)
const CHECKED = ['USD', 'EUR', 'GBP', 'AUD', 'NZD', 'CAD'];
// Days a value is carried in the csv and accepted as fresh: AUD (RBA F2) and NZD (manual upload) are weekly
const MAX_AGE = { AUD: 10, NZD: 10 };
const maxAge = (currency) => MAX_AGE[currency] ?? 7;
const UA = 'fx-yields-2y/1.0';
fs.mkdirSync(RAW, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });

async function download(name, url, maxAgeDays = 0) {
  const file = path.join(RAW, name);
  if (maxAgeDays > 0 && fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < maxAgeDays * 86400000) return fs.readFileSync(file);
  const response = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(180000) });
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status} for ${url}`);
  const buf = Buffer.from(await response.arrayBuffer());
  fs.writeFileSync(file, buf);
  return buf;
}

const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const MONTHS = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
const num = (s) => { const v = Number(String(s ?? '').trim()); return String(s ?? '').trim() !== '' && isFinite(v) ? v : null; };

const sources = {
  async USD() {
    const text = (await download('fred-dgs2.csv', 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS2')).toString('utf8');
    return text.split(/\r?\n/).slice(1).map((l) => l.split(',')).filter(([d, v]) => /^\d{4}-\d\d-\d\d$/.test(d) && num(v) !== null).map(([d, v]) => [d, num(v)]);
  },
  async EUR() {
    const text = (await download('bundesbank-2y.csv', 'https://api.statistiken.bundesbank.de/rest/download/BBSIS/D.I.ZST.ZI.EUR.S1311.B.A604.R02XX.R.A.A._Z._Z.A?format=csv&lang=en')).toString('utf8');
    return text.split(/\r?\n/).map((l) => l.split(',')).filter(([d, v]) => /^\d{4}-\d\d-\d\d$/.test(d) && num(v) !== null).map(([d, v]) => [d, num(v)]);
  },
  async GBP() {
    const take = (zip) => {
      const out = [];
      for (const [name, read] of unzip(zip)) {
        if (!/Nominal daily/i.test(name)) continue;
        // Archives ending before 2005 are not needed (and have a different layout)
        const years = name.match(/(\d{4}) to (\d{4}|present)/);
        if (years && years[2] !== 'present' && Number(years[2]) < 2005) continue;
        const sheet = readXlsx(read()).sheets.find((s) => /spot curve/i.test(s.name) && !/short end/i.test(s.name));
        if (!sheet) throw new Error(`GBP: no spot curve sheet in ${name}`);
        const header = sheet.rows.find((r) => r && String(r[0]).trim() === 'years:');
        const col = header.findIndex((v, i) => i > 0 && Math.abs(Number(v) - 2) < 1e-6);
        if (col < 0) throw new Error(`GBP: no 2-year column in ${name}`);
        for (const r of sheet.rows) if (r && r[0] > 30000 && r[0] < 70000 && num(r[col]) !== null) out.push([excelDate(r[0]), num(r[col])]);
      }
      return out;
    };
    const HISTORY = 'https://www.bankofengland.co.uk/-/media/boe/files/statistics/yield-curves/glcnominalddata.zip';
    const latest = take(await download('boe-latest.zip', 'https://www.bankofengland.co.uk/-/media/boe/files/statistics/yield-curves/latest-yield-curve-data.zip'));
    let history = take(await download('boe-nominal-history.zip', HISTORY, 30));
    // The latest file only holds the current month: when the cached archive does not reach it, download the archive again
    const gapDays = (later, earlier) => (Date.parse(later) - Date.parse(earlier)) / 86400000;
    const lastOf = (rows) => rows.reduce((m, [d]) => (d > m ? d : m), '');
    const firstOf = (rows) => rows.reduce((m, [d]) => (d < m ? d : m), '9999-12-31');
    if (latest.length && gapDays(firstOf(latest), lastOf(history)) > 5) {
      console.log(`GBP: archive ends ${lastOf(history)}, latest file starts ${firstOf(latest)}: downloading the archive again`);
      history = take(await download('boe-nominal-history.zip', HISTORY));
      if (gapDays(firstOf(latest), lastOf(history)) > 5) throw new Error(`GBP: gap between archive (${lastOf(history)}) and latest file (${firstOf(latest)})`);
    }
    return [...history, ...latest];
  },
  async CAD() {
    const json = JSON.parse((await download('boc-2y.json', `https://www.bankofcanada.ca/valet/observations/BD.CDN.2YR.DQ.YLD/json?start_date=${START}`)).toString('utf8'));
    return json.observations.filter((o) => num(o['BD.CDN.2YR.DQ.YLD']?.v) !== null).map((o) => [o.d, num(o['BD.CDN.2YR.DQ.YLD'].v)]);
  },
  async AUD() {
    const text = (await download('rba-f2.csv', 'https://www.rba.gov.au/statistics/tables/csv/f2-data.csv')).toString('utf8');
    const header = text.split(/\r?\n/).find((l) => l.startsWith('Series ID'))?.split(',') ?? [];
    const col = header.indexOf('FCMYGBAG2D');
    if (col < 0) throw new Error('AUD: series FCMYGBAG2D not found in RBA F2');
    return text.split(/\r?\n/).map((l) => l.split(',')).filter((c) => /^\d\d-[A-Z][a-z]{2}-\d{4}$/.test(c[0]) && num(c[col]) !== null)
      .map((c) => { const [d, m, y] = c[0].split('-'); return [iso(y, MONTHS[m], d), num(c[col])]; });
  },
  // NZD: --nzd=<file or dir> (default manual/). Among the .xlsx files, the one whose data goes furthest is used, whatever its
  // name or file time (a git checkout gives every file the same time)
  async NZD() {
    const source = arg('nzd', path.join(__dirname, 'manual'));
    if (!fs.existsSync(source)) throw new Error(`no RBNZ file: put the B2 daily close .xlsx in ${source}`);
    const files = fs.statSync(source).isDirectory()
      ? fs.readdirSync(source).filter((f) => /\.xlsx$/i.test(f) && !f.startsWith('~$')).sort().map((f) => path.join(source, f))
      : [source];
    if (!files.length) throw new Error(`no .xlsx RBNZ file in ${source}`);
    let best = null;
    const errors = [];
    for (const file of files) {
      try {
        const rows = readNzd(file);
        const last = rows.reduce((m, [d]) => (d > m ? d : m), '');
        if (!best || last > best.last) best = { file, rows, last };
      } catch (error) { errors.push(error.message); }
    }
    for (const message of errors) console.error(`NZD: file skipped: ${message}`);
    if (!best) throw new Error('no readable RBNZ file');
    console.log(`NZD: read ${path.basename(best.file)} (up to ${best.last})`);
    return best.rows;
  },
  async JPY() {
    const out = [];
    for (const [name, url] of [['mof-jgb-history.csv', 'https://www.mof.go.jp/english/policy/jgbs/reference/interest_rate/historical/jgbcme_all.csv'],
      ['mof-jgb-current.csv', 'https://www.mof.go.jp/english/policy/jgbs/reference/interest_rate/jgbcme.csv']]) {
      const lines = (await download(name, url)).toString('latin1').split(/\r?\n/).map((l) => l.split(','));
      const col = lines.find((c) => c[0] === 'Date')?.indexOf('2Y') ?? -1;
      if (col < 0) throw new Error(`JPY: no 2Y column in ${name}`);
      for (const c of lines) if (/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(c[0]) && num(c[col]) !== null) { const [y, m, d] = c[0].split('/'); out.push([iso(y, m, d), num(c[col])]); }
    }
    return out;
  },
  async CHF() {
    const text = (await download('snb-2y.csv', 'https://data.snb.ch/api/cube/rendeiduebd/data/csv/en?dimSel=D0(CHF),D1(2J)&fromDate=2000-01-01')).toString('utf8');
    return text.split(/\r?\n/).map((l) => l.split(';').map((s) => s.replace(/^﻿?"|"$/g, ''))).filter((c) => /^\d{4}-\d\d-\d\d$/.test(c[0]) && num(c[3]) !== null).map((c) => [c[0], num(c[3])]);
  },
};

// RBNZ workbook: column whose header (first rows) contains "government" and "2 year". The RBNZ writes 0 on some days without
// a quote (2019-08-26, 2021-03-01 in the file of August 2025): not a yield, dropped
function readNzd(file) {
  const out = [], seen = [];
  for (const sheet of readXlsx(fs.readFileSync(file)).sheets) {
    const head = sheet.rows.slice(0, 15);
    const width = Math.max(0, ...head.map((r) => (r ? r.length : 0)));
    let col = -1;
    for (let c = 1; c < width && col < 0; c++) {
      const text = head.map((r) => (r && typeof r[c] === 'string' ? r[c] : '')).join(' ');
      if (text.trim()) seen.push(`${sheet.name}[${c}]: ${text.replace(/\s+/g, ' ').slice(0, 90)}`);
      if (/(government|govt)/i.test(text) && /\b2[- ]?(year|yr)/i.test(text) && !/(swap|bill|inflation|indexed)/i.test(text)) col = c;
    }
    if (col < 0) continue;
    for (const r of sheet.rows) {
      const value = r ? num(r[col]) : null;
      if (value === null || value === 0) continue;
      let d = null;
      if (typeof r[0] === 'number' && r[0] > 30000 && r[0] < 70000) d = excelDate(r[0]);
      else if (typeof r[0] === 'string') {
        const m = r[0].trim().match(/^(\d{1,2})[/-]([A-Za-z]{3}|\d{1,2})[/-](\d{4})$/);
        if (m) d = iso(m[3], MONTHS[m[2]] ?? Number(m[2]), m[1]);
      }
      if (d) out.push([d, value]);
    }
    if (out.length) break;
  }
  if (!out.length) throw new Error(`no 2-year government bond column found in ${path.basename(file)}; headers seen:\n  ${seen.slice(0, 40).join('\n  ')}`);
  return out;
}

// TradingView (TVC:xx02Y D1): the timestamp is the session open, the observation date is that of t + 12 h in UTC
function backfillOf(currency) {
  if (!BACKFILL) return [];
  const series = JSON.parse(fs.readFileSync(BACKFILL, 'utf8'))[currency] ?? [];
  return series.map(([t, c]) => [new Date((t + 43200) * 1000).toISOString().slice(0, 10), c]);
}

// One row per line, so that daily commits stay small diffs
function writeJson(file, data) {
  const body = CURRENCIES.map((c) => `"${c}": [\n${data[c].map(([d, v]) => `["${d}",${v}]`).join(',\n')}\n]`).join(',\n');
  fs.writeFileSync(file + '.tmp', `{\n${body}\n}\n`);
  fs.renameSync(file + '.tmp', file);
}

(async () => {
  const jsonFile = path.join(OUT, 'yields2y.json');
  const previous = fs.existsSync(jsonFile) ? JSON.parse(fs.readFileSync(jsonFile, 'utf8')) : {};
  const data = {};
  const problems = [];
  for (const currency of CURRENCIES) {
    const byDate = new Map((previous[currency] ?? []).filter(([d]) => d >= START));
    const before = byDate.size;
    let fresh = [];
    try { fresh = await sources[currency](); } catch (error) {
      problems.push(`${currency} download failed`);
      console.error(`${currency}: download failed, keeping ${before} previous days: ${error.message}`);
    }
    let changed = 0;
    for (const [d, v] of fresh) if (d >= START && byDate.get(d) !== v) { byDate.set(d, v); changed++; }
    // Backfill before the first official observation
    const first = [...byDate.keys()].sort()[0] ?? '9999-12-31';
    let filled = 0;
    for (const [d, v] of backfillOf(currency)) if (d >= START && d < first && !byDate.has(d)) { byDate.set(d, v); filled++; }
    data[currency] = [...byDate].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const last = data[currency].at(-1);
    const ageDays = last ? Math.floor((Date.now() - Date.parse(`${last[0]}T00:00:00Z`)) / 86400000) : Infinity;
    const stale = CHECKED.includes(currency) && ageDays > maxAge(currency);
    if (stale) problems.push(`${currency} stale (${last ? `${ageDays} days` : 'no data'})`);
    console.log(`${currency}: ${data[currency].length} days, ${data[currency][0]?.[0] ?? '-'} → ${last?.[0] ?? '-'} (${last?.[1] ?? '-'} %), ` +
      `${changed} new or revised${filled ? `, ${filled} from backfill` : ''}${stale ? `, STALE: last value ${last ? `${ageDays} days old` : 'missing'}` : ''}`);
  }
  writeJson(jsonFile, data);

  // Daily grid for the EA: last value observed at most MAX_AGE days before the date
  const index = Object.fromEntries(CURRENCIES.map((c) => [c, new Map(data[c])]));
  const lastSeen = Object.fromEntries(CURRENCIES.map((c) => [c, null]));
  const end = CURRENCIES.map((c) => data[c].at(-1)?.[0] ?? START).sort().at(-1);
  const lines = [];
  for (let t = Date.parse(`${START}T00:00:00Z`); t <= Date.parse(`${end}T00:00:00Z`); t += 86400000) {
    const day = new Date(t).toISOString().slice(0, 10);
    const cells = CURRENCIES.map((c) => {
      if (index[c].has(day)) lastSeen[c] = [t, index[c].get(day)];
      return lastSeen[c] && t - lastSeen[c][0] <= maxAge(c) * 86400000 ? String(+lastSeen[c][1].toFixed(4)) : '';
    });
    lines.push([day.replace(/-/g, '.'), ...cells].join(';'));
  }
  const csv = lines.join('\r\n') + '\r\n';
  for (const file of [path.join(OUT, 'yields2y.csv'), EA_CSV].filter(Boolean)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', csv);
    fs.renameSync(file + '.tmp', file);
  }
  if (EA_CSV) console.log(`EA file written: ${EA_CSV}`);
  console.log(`${lines.length} daily rows up to ${end}${problems.length ? `; problems: ${problems.join(', ')}` : ''}`);
  process.exitCode = problems.length ? 1 : 0;
})();
