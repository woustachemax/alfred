// What Alfred can do. Every file tool is locked to the workspace folder the
// owner picked in the dashboard; nothing outside it can be read or changed.
const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
const config = require('./config');

const MEMORY_PATH = path.join(config.DATA_DIR, 'memory.json');
const ACTIVITY_PATH = path.join(config.DATA_DIR, 'activity.json');

function workspace() {
  const dir = config.get().workspace;
  fs.mkdirSync(dir, { recursive: true });
  return fs.realpathSync(dir);
}

// Resolve a user/model-supplied path inside the workspace, refusing escapes
// (../, absolute paths elsewhere, symlinks pointing out).
function inside(p) {
  const root = workspace();
  const full = path.resolve(root, String(p || '.').replace(/^[/\\]+/, ''));
  let check = full;
  while (!fs.existsSync(check)) check = path.dirname(check);
  const real = path.join(fs.realpathSync(check), path.relative(check, full));
  if (real !== root && !real.startsWith(root + path.sep)) throw new Error(`"${p}" is outside the folder Alfred is allowed to use.`);
  return real;
}

const rel = full => path.relative(workspace(), full) || '.';

// Small models often lose the folder part of a path ("UPI Payments.xlsx" vs
// "Accounts/UPI Payments.xlsx"). If the exact path doesn't exist, use the one
// file anywhere in the workspace with the same name.
function locate(p) {
  const full = inside(p);
  if (fs.existsSync(full)) return full;
  const want = path.basename(full).toLowerCase();
  const hits = [];
  const walk = (dir, depth) => {
    if (depth > 4 || hits.length > 1) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f, depth + 1);
      else if (e.name.toLowerCase() === want) hits.push(f);
    }
  };
  walk(workspace(), 0);
  return hits.length === 1 ? hits[0] : full;
}

// ---------- activity log (shown in the dashboard) ----------

let activity = [];
try { activity = JSON.parse(fs.readFileSync(ACTIVITY_PATH, 'utf8')); } catch {}
function logActivity(entry) {
  activity.push({ at: new Date().toISOString(), ...entry });
  activity = activity.slice(-300);
  fs.writeFile(ACTIVITY_PATH, JSON.stringify(activity, null, 2), () => {});
}
const recentActivity = (n = 60) => activity.slice(-n).reverse();

// ---------- memory ----------

function memories() {
  try { return JSON.parse(fs.readFileSync(MEMORY_PATH, 'utf8')); } catch { return []; }
}
function saveMemories(list) {
  fs.writeFileSync(MEMORY_PATH, JSON.stringify(list.slice(-100), null, 2));
}

// ---------- spreadsheets ----------

const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

async function openBook(full) {
  const wb = new ExcelJS.Workbook();
  if (!fs.existsSync(full)) return wb;
  if (full.endsWith('.csv')) await wb.csv.readFile(full);
  else await wb.xlsx.readFile(full);
  return wb;
}

async function saveBook(wb, full) {
  fs.mkdirSync(path.dirname(full), { recursive: true });
  if (full.endsWith('.csv')) await wb.csv.writeFile(full);
  else await wb.xlsx.writeFile(full);
}

function cellText(v) {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') return v.result ?? v.text ?? (v.richText ? v.richText.map(r => r.text).join('') : JSON.stringify(v));
  return v;
}

function sheetFor(wb, name, create) {
  let ws = name ? wb.getWorksheet(name) : wb.worksheets[0];
  if (!ws && create) ws = wb.addWorksheet(name || 'Sheet1');
  return ws;
}

function headersOf(ws) {
  if (!ws || ws.rowCount === 0) return [];
  const row = ws.getRow(1);
  const out = [];
  for (let c = 1; c <= row.cellCount; c++) out.push(String(cellText(row.getCell(c).value)));
  return out;
}

// Reference numbers, phone numbers, IDs: keep as text so Excel doesn't mangle them.
const TEXT_COLUMN = /ref|utr|txn|transaction|\bid\b|upi|phone|mobile|account|a\/c|ifsc|pin|gst|pan|invoice|bill no|number/i;
function cellValue(header, v) {
  if (v == null || v === '') return null;
  if (TEXT_COLUMN.test(header) && !/amount|amt|total/i.test(header)) return String(v);
  if (typeof v === 'string') {
    const t = v.trim().replace(/^(₹|rs\.?|inr)\s*/i, '');
    if (/^-?[\d,]+(\.\d+)?$/.test(t)) return Number(t.replace(/,/g, ''));
  }
  return v;
}

const toNum = v => {
  if (typeof v === 'number') return v;
  const t = String(v ?? '').replace(/^(₹|rs\.?|inr)\s*/i, '').replace(/,/g, '').trim();
  return t && !isNaN(t) ? Number(t) : null;
};

async function loadRows(file, sheet) {
  const full = locate(file);
  if (!fs.existsSync(full)) throw new Error(`${file} doesn't exist yet.`);
  const wb = await openBook(full);
  const ws = sheetFor(wb, sheet);
  if (!ws) throw new Error(`No sheet called "${sheet}". Sheets: ${wb.worksheets.map(w => w.name).join(', ')}`);
  const headers = headersOf(ws);
  const rows = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    rows.push(Object.fromEntries(headers.map((h, i) => [h, cellText(row.getCell(i + 1).value)])));
  }
  return { headers, rows };
}
const findCol = (headers, name) => headers.find(h => norm(h) === norm(name)) || headers.find(h => norm(h).includes(norm(name)) || norm(name).includes(norm(h)));

// ---------- tool definitions ----------

const TOOLS = {
  list_files: {
    description: 'List files and folders in the workspace (or a sub-folder of it).',
    parameters: { type: 'object', properties: { folder: { type: 'string', description: 'Sub-folder, or empty for the top' } } },
    async run({ folder }) {
      const dir = inside(folder || '.');
      return fs.readdirSync(dir, { withFileTypes: true })
        .filter(e => !e.name.startsWith('.') && !e.name.startsWith('~$'))
        .map(e => (e.isDirectory() ? `${e.name}/` : e.name));
    }
  },

  read_spreadsheet: {
    description: 'Read an Excel (.xlsx) or .csv file: its sheet names, column headers, row count and the last rows. Use this before adding rows to an existing sheet so you use its exact column names.',
    parameters: {
      type: 'object',
      properties: {
        file: { type: 'string' },
        sheet: { type: 'string', description: 'Sheet name; empty for the first sheet' },
        last: { type: 'number', description: 'How many of the last rows to return (default 20)' }
      },
      required: ['file']
    },
    async run({ file, sheet, last = 20 }) {
      const full = locate(file);
      if (!fs.existsSync(full)) return { error: `${file} doesn't exist yet.` };
      const wb = await openBook(full);
      const ws = sheetFor(wb, sheet);
      if (!ws) return { error: `No sheet called "${sheet}". Sheets: ${wb.worksheets.map(w => w.name).join(', ')}` };
      const headers = headersOf(ws);
      const rows = [];
      const start = Math.max(2, ws.rowCount - Math.min(Number(last) || 20, 100) + 1);
      for (let r = start; r <= ws.rowCount; r++) {
        const row = ws.getRow(r);
        rows.push(Object.fromEntries(headers.map((h, i) => [h, cellText(row.getCell(i + 1).value)])));
      }
      return { sheets: wb.worksheets.map(w => w.name), sheet: ws.name, headers, dataRows: Math.max(0, ws.rowCount - 1), lastRows: rows };
    }
  },

  add_rows: {
    description: 'Add rows to the bottom of an Excel (.xlsx) or .csv sheet. Creates the file/sheet (with a header row) if it does not exist. Each row is an object whose keys are column names; keys are matched to existing headers ignoring case and spaces, unknown keys become new columns.',
    parameters: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'e.g. payments.xlsx or accounts/december.xlsx' },
        sheet: { type: 'string', description: 'Sheet name; empty for the first sheet' },
        rows: { type: 'array', items: { type: 'object' } }
      },
      required: ['file', 'rows']
    },
    async run({ file, sheet, rows }, ctx) {
      if (!Array.isArray(rows) || !rows.length) return { error: 'No rows given.' };
      if (!/\.(xlsx|csv)$/i.test(file)) file += '.xlsx';
      const full = locate(file);
      const existed = fs.existsSync(full);
      const wb = await openBook(full);
      const ws = sheetFor(wb, sheet, true);
      const headers = headersOf(ws);
      const added = [];
      for (const row of rows) {
        for (const key of Object.keys(row)) {
          if (!headers.some(h => norm(h) === norm(key))) { headers.push(key); added.push(key); }
        }
      }
      if (!existed) {
        const rank = h => [/date|day|when/i, /to|name|party|payee|customer|vendor|item/i, /amount|amt|price|total|qty/i, /ref|utr|upi|id/i, /by/i, /note|remark|desc/i]
          .findIndex(re => re.test(h)) >>> 0;
        headers.sort((x, y) => rank(x) - rank(y));
      }
      const headerRow = ws.getRow(1);
      headers.forEach((h, i) => (headerRow.getCell(i + 1).value = h));
      headerRow.font = { bold: true };
      headerRow.commit();
      for (const row of rows) {
        const byNorm = Object.fromEntries(Object.entries(row).map(([k, v]) => [norm(k), v]));
        ws.addRow(headers.map(h => cellValue(h, byNorm[norm(h)])));
      }
      await saveBook(wb, full);
      const amountCol = headers.find(h => /amount|amt|total|price|₹/i.test(h));
      const amountAdded = amountCol ? rows.reduce((t, r) => {
        const k = Object.keys(r).find(x => norm(x) === norm(amountCol));
        return t + (toNum(k ? r[k] : null) || 0);
      }, 0) : undefined;
      ctx.log({ tool: 'add_rows', file: rel(full), summary: `Added ${rows.length} row(s) to ${rel(full)}${sheet ? ` › ${sheet}` : ''}${amountAdded ? ` (₹${amountAdded.toLocaleString('en-IN')})` : ''}` });
      return {
        ok: true, file: rel(full), created: !existed, rowsAdded: rows.length, totalRowsNow: ws.rowCount - 1,
        ...(amountCol ? { amountAddedExact: `₹${amountAdded.toLocaleString('en-IN')}` } : {}),
        newColumns: existed ? added : []
      };
    }
  },

  calculate: {
    description: 'Do exact maths on a spreadsheet: total, count, average, max or min of a column, optionally grouped by another column and/or only for rows where a column contains some text or a date column is within a range. ALWAYS use this for totals and "who/what the most" questions instead of adding numbers yourself.',
    parameters: {
      type: 'object',
      properties: {
        file: { type: 'string' },
        sheet: { type: 'string' },
        column: { type: 'string', description: 'Number column, e.g. Amount' },
        group_by: { type: 'string', description: 'Optional column to group by, e.g. Paid To' },
        where_column: { type: 'string', description: 'Optional column to filter on' },
        where_contains: { type: 'string', description: 'Keep rows whose where_column contains this text (case-insensitive)' },
        date_column: { type: 'string', description: 'Optional date column for a date range' },
        from_date: { type: 'string', description: 'YYYY-MM-DD, inclusive' },
        to_date: { type: 'string', description: 'YYYY-MM-DD, inclusive' }
      },
      required: ['file', 'column']
    },
    async run(a) {
      const { headers, rows } = await loadRows(a.file, a.sheet);
      const col = findCol(headers, a.column);
      if (!col) return { error: `No column like "${a.column}". Columns: ${headers.join(', ')}` };
      let picked = rows;
      if (a.where_column && a.where_contains) {
        const wc = findCol(headers, a.where_column);
        if (!wc) return { error: `No column like "${a.where_column}". Columns: ${headers.join(', ')}` };
        picked = picked.filter(r => String(r[wc]).toLowerCase().includes(String(a.where_contains).toLowerCase()));
      }
      if (a.date_column && (a.from_date || a.to_date)) {
        const dc = findCol(headers, a.date_column);
        if (!dc) return { error: `No column like "${a.date_column}". Columns: ${headers.join(', ')}` };
        picked = picked.filter(r => {
          const d = String(r[dc]).slice(0, 10);
          return (!a.from_date || d >= a.from_date) && (!a.to_date || d <= a.to_date);
        });
      }
      const stats = list => {
        const nums = list.map(r => toNum(r[col])).filter(n => n != null);
        const total = nums.reduce((x, y) => x + y, 0);
        return { total: Math.round(total * 100) / 100, count: nums.length, average: nums.length ? Math.round(total / nums.length * 100) / 100 : 0, max: nums.length ? Math.max(...nums) : null, min: nums.length ? Math.min(...nums) : null };
      };
      const out = { column: col, rowsMatched: picked.length, ...stats(picked) };
      out.totalText = `₹${out.total.toLocaleString('en-IN')}`;
      if (a.group_by) {
        const gc = findCol(headers, a.group_by);
        if (!gc) return { error: `No column like "${a.group_by}". Columns: ${headers.join(', ')}` };
        const groups = {};
        for (const r of picked) (groups[r[gc] || '(blank)'] = groups[r[gc] || '(blank)'] || []).push(r);
        const g = Object.entries(groups).map(([k, list]) => ({ name: k, ...stats(list) })).sort((x, y) => y.total - x.total);
        const rs = n => `₹${n.toLocaleString('en-IN')}`;
        out.highestTotal = `${g[0].name} (${rs(g[0].total)})`;
        out.lowestTotal = `${g[g.length - 1].name} (${rs(g[g.length - 1].total)})`;
        out.byGroupHighestFirst = g.slice(0, 30).map(x => `${x.name}: ${rs(x.total)} in ${x.count}`);
      }
      return out;
    }
  },

  read_text_file: {
    description: 'Read a text file (.txt, .md, .json, etc.) from the workspace.',
    parameters: { type: 'object', properties: { file: { type: 'string' } }, required: ['file'] },
    async run({ file }) {
      const full = locate(file);
      const text = fs.readFileSync(full, 'utf8');
      return text.length > 12000 ? text.slice(0, 12000) + '\n…(cut off)' : text;
    }
  },

  write_text_file: {
    description: 'Create, overwrite or append to a text file (.txt, .md) in the workspace, e.g. notes, lists, drafts.',
    parameters: {
      type: 'object',
      properties: { file: { type: 'string' }, content: { type: 'string' }, append: { type: 'boolean', description: 'Add to the end instead of replacing' } },
      required: ['file', 'content']
    },
    async run({ file, content, append }, ctx) {
      const full = inside(file);
      if (/\.(xlsx|xls|csv|docx|pdf)$/i.test(full)) return { error: 'Use add_rows for spreadsheets.' };
      fs.mkdirSync(path.dirname(full), { recursive: true });
      if (append) fs.appendFileSync(full, (content.startsWith('\n') ? '' : '\n') + content);
      else fs.writeFileSync(full, content);
      ctx.log({ tool: 'write_text_file', file: rel(full), summary: `${append ? 'Appended to' : 'Wrote'} ${rel(full)}` });
      return { ok: true, file: rel(full) };
    }
  },

  remember: {
    description: 'Save a lasting fact or preference so you remember it in every future chat (e.g. "payments go in Accounts/UPI 2026.xlsx", "Ramesh is our supplier").',
    parameters: { type: 'object', properties: { fact: { type: 'string' } }, required: ['fact'] },
    async run({ fact }, ctx) {
      saveMemories([...memories(), { fact: String(fact).slice(0, 300), by: ctx.sender.name, at: new Date().toISOString() }]);
      ctx.log({ tool: 'remember', summary: `Remembered: ${fact}` });
      return { ok: true };
    }
  }
};

function toolSpecs() {
  return Object.entries(TOOLS).map(([name, t]) => ({ type: 'function', function: { name, description: t.description, parameters: t.parameters } }));
}

// Models sometimes send arrays/objects as JSON text, or numbers as strings.
function coerce(args, schema) {
  const out = { ...(args || {}) };
  for (const [k, spec] of Object.entries(schema.properties || {})) {
    let v = out[k];
    if (typeof v !== 'string') continue;
    if (spec.type === 'array' || spec.type === 'object') { try { v = JSON.parse(v); } catch {} }
    if (spec.type === 'number' && v.trim() !== '' && !isNaN(v)) v = Number(v);
    if (spec.type === 'boolean') v = v === 'true';
    out[k] = v;
  }
  if (out.rows && !Array.isArray(out.rows) && typeof out.rows === 'object') out.rows = [out.rows];
  return out;
}

async function runTool(name, args, ctx) {
  const t = TOOLS[name];
  if (!t) return { error: `No tool called ${name}.` };
  try {
    return await t.run(coerce(args, t.parameters), ctx);
  } catch (err) {
    return { error: err.message };
  }
}

const WRITE_TOOLS = ['add_rows', 'write_text_file', 'remember'];

module.exports = { WRITE_TOOLS, toolSpecs, runTool, memories, saveMemories, logActivity, recentActivity, workspace };
