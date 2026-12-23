// 樣式檢查：圓角、字級、間距、色碼。只讀原始碼，不改畫面。
// 主檔在 G:/Hermes Design/_tools/style-check/，各專案放一份副本，規則寫在旁邊的 style-rules.json。
//   node style-check.mjs                 只擋新增的違規（和 style-baseline.json 比）
//   node style-check.mjs --all           列出全部違規，含基準內的
//   node style-check.mjs --update        違規變少後，把基準縮小（只減不增）
//   node style-check.mjs --accept "理由"  使用者同意後，把目前的違規收進基準
// 單一例外：在該宣告後面加 /* style-ok: 理由 */
// 離開碼：0 沒有新增；1 有新增；2 設定或檔案有問題
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SPACING = /^(?:gap|row-gap|column-gap|padding(?:-[a-z-]+)?|margin(?:-[a-z-]+)?)$/;
const RADIUS = /^border-(?:[a-z]+-){0,2}radius$/;
const COLOR = /^(?:color|background(?:-color|-image)?|border(?:-[a-z]+)*|outline(?:-color)?|fill|stroke|box-shadow|text-shadow|caret-color|accent-color|text-decoration(?:-color)?|filter)$/;
const kebab = (s) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const squash = (s) => s.replace(/\s+/g, ' ').trim();

/** 拿掉 name(...)，含巢狀括號 */
function stripFn(value, names) {
  const re = new RegExp(`(?<![\\w-])(?:${names})\\(`, 'gi');
  let out = '', at = 0, m;
  while ((m = re.exec(value))) {
    if (m.index < at) continue;
    let depth = 1, i = re.lastIndex;
    while (i < value.length && depth) { if (value[i] === '(') depth++; else if (value[i] === ')') depth--; i++; }
    out += `${value.slice(at, m.index)} `;
    at = i; re.lastIndex = i;
  }
  return out + value.slice(at);
}

/** 逐字讀 CSS，回傳每個宣告；註解與字串不會誤判 */
export function parseCss(css) {
  const decls = [], stack = [], marks = [];
  let start = 0, buf = '', line = 1, startLine = 1, paren = 0;
  const reset = (i) => { buf = ''; start = i; startLine = 0; };
  const emit = (i) => {
    const m = /^\s*([\w-]+)\s*:\s*([\s\S]+)$/.exec(buf);
    if (m && stack.length) decls.push({ prop: m[1].toLowerCase(), value: squash(m[2]), selector: stack.join(' › '), line: startLine || line, start });
    reset(i + 1);
  };
  startLine = 0;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '\n') line++;
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2), stop = end < 0 ? css.length : end + 2, text = css.slice(i, stop);
      if (/style-ok:\s*[^\s*]/.test(text)) marks.push(i);
      line += (text.match(/\n/g) || []).length; i = stop - 1; continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1; while (j < css.length && css[j] !== c) j += css[j] === '\\' ? 2 : 1;
      buf += css.slice(i, j + 1); i = j; continue;
    }
    if (!startLine && /\S/.test(c)) { startLine = line; start = i; }
    if (c === '(') paren++;
    if (c === ')') paren = Math.max(0, paren - 1);
    if (paren) { buf += c; continue; }
    if (c === '{') { stack.push(squash(buf)); reset(i + 1); }
    else if (c === '}') { emit(i); stack.pop(); }
    else if (c === ';') emit(i);
    else buf += c;
  }
  for (const at of marks) { const d = decls.filter((x) => x.start <= at).pop(); if (d) d.exempt = true; }
  return decls;
}

/** 抓 JSX 的 style={{…}} 與 fill/stroke/color 屬性 */
export function parseJsx(src) {
  const decls = [], lineAt = (i) => src.slice(0, i).split('\n').length;
  for (const m of src.matchAll(/style=\{\{/g)) {
    let i = m.index + m[0].length, depth = 2; const from = i;
    while (i < src.length && depth) { if (src[i] === '{') depth++; else if (src[i] === '}') depth--; i++; }
    const body = src.slice(from, i - 2), exempt = /style-ok:\s*[^\s*]/.test(body);
    for (const p of body.matchAll(/(?:^|[,{\s])([a-zA-Z]+)\s*:\s*('[^']*'|"[^"]*"|`[^`]*`|-?[\d.]+(?=\s*(?:[,}]|$)))/g)) {
      const raw = p[2], value = /^['"`]/.test(raw) ? raw.slice(1, -1) : `${raw}px`;
      decls.push({ prop: kebab(p[1]), value: squash(value), selector: 'style={{}}', line: lineAt(from + p.index), exempt });
    }
  }
  for (const m of src.matchAll(/\s(fill|stroke|color)=["'](#[0-9a-fA-F]{3,8})["']/g))
    decls.push({ prop: m[1], value: m[2], selector: `${m[1]}=`, line: lineAt(m.index + 1) });
  return decls;
}

const near = (n, list) => list.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a));
const pixels = (v) => [...stripFn(v, 'calc|clamp|min|max|env|var').matchAll(/(?<![\w.#-])(-?\d*\.?\d+)(px|rem)\b/g)].map((m) => Math.abs(Number(m[1]) * (m[2] === 'rem' ? 16 : 1)));

/** 單一宣告的違規說明；沒有違規回傳 null。訊息一律附上允許值 */
export function judge({ prop, value, selector }, rules) {
  if (prop.startsWith('--')) return null;
  if (rules.radius && RADIUS.test(prop)) {
    const { allow, percent = [], when = [] } = rules.radius;
    const ok = (n) => allow.includes(n) || when.some((w) => w.value === n && new RegExp(w.selector, 'i').test(selector));
    const bad = pixels(value).filter((n) => !ok(n));
    for (const m of value.matchAll(/([\d.]+)%/g)) if (!percent.includes(Number(m[1])) && Number(m[1])) bad.push(`${m[1]}%`);
    if (bad.length) return ['圓角', `只用 ${rules.radius.hint}`];
  }
  if (rules.fontSize && (prop === 'font-size' || prop === 'font')) {
    const { min, scale, freeAbove, small } = rules.fontSize;
    const list = prop === 'font' ? pixels(value.split('/')[0]) : pixels(value);
    const bad = list.filter((n) => (n < min ? !(small && n >= small.min && new RegExp(small.selector, 'i').test(selector)) : n <= freeAbove && !scale.includes(n)));
    if (bad.length) return ['字級', `只用 ${rules.fontSize.hint}（最接近 ${near(Math.max(bad[0], min), scale)}px）`];
  }
  if (rules.spacing && SPACING.test(prop)) {
    const bad = pixels(value).filter((n) => !rules.spacing.allow.includes(n));
    if (bad.length) return ['間距', `只用 ${rules.spacing.allow.join('、')}px（最接近 ${near(bad[0], rules.spacing.allow)}px）`];
  }
  if (rules.color && COLOR.test(prop)) {
    const raw = value.replace(/url\([^)]*\)/gi, ' '), v = stripFn(raw, 'var');
    const fn = /(?<![\w-])(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch)\(\s*[\d.]/i.test(raw);
    if (/#[0-9a-fA-F]{3,8}\b/.test(v) || fn || /(?<![\w-])(?:white|black)(?![\w-])/i.test(v)) return ['色碼', `改用變數：${rules.color.hint}`];
  }
  return null;
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!/^(?:node_modules|dist|\..*)$/.test(e.name)) walk(p, out); } else out.push(p);
  }
  return out;
}

export function scan(root, rules) {
  const found = [], skip = (rules.exclude || []).map((x) => new RegExp(x));
  const files = rules.dirs.flatMap((d) => walk(path.join(root, d))).filter((f) => /\.(?:css|tsx|jsx)$/.test(f)).sort();
  if (!files.length) throw new Error(`找不到可檢查的檔案：${rules.dirs.join('、')}`);
  for (const file of files) {
    const rel = path.relative(root, file).replace(/\\/g, '/');
    if (skip.some((r) => r.test(rel))) continue;
    const text = fs.readFileSync(file, 'utf8');
    for (const d of file.endsWith('.css') ? parseCss(text) : parseJsx(text)) {
      const bad = d.exempt ? null : judge(d, rules);
      if (bad) found.push({ file: rel, line: d.line, kind: bad[0], hint: bad[1], selector: d.selector, decl: `${d.prop}: ${d.value}` });
    }
  }
  return { found, files: files.length };
}

const keyOf = (v) => `${v.file}|${v.selector}|${v.decl}`;
export function tally(found) { const t = {}; for (const v of found) t[keyOf(v)] = (t[keyOf(v)] || 0) + 1; return t; }
export function fresh(found, baseline) {
  const left = { ...baseline };
  return found.filter((v) => { const k = keyOf(v); if (left[k] > 0) { left[k]--; return false; } return true; });
}
const kinds = (found) => ['圓角', '字級', '間距', '色碼'].map((k) => `${k} ${found.filter((v) => v.kind === k).length}`).join('、');
const show = (v) => `  ${v.file}:${v.line}｜${v.selector.slice(-60)}｜${v.decl.slice(0, 90)}\n      ${v.kind}：${v.hint}`;

export function load(root, dir = HERE) {
  const rules = JSON.parse(fs.readFileSync(path.join(dir, 'style-rules.json'), 'utf8'));
  const file = path.join(dir, 'style-baseline.json');
  const baseline = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { accepted: [], items: {} };
  const { found, files } = scan(root, rules);
  return { rules, baseline, file, found, files, added: fresh(found, baseline.items) };
}

function main(argv) {
  const opt = (n) => { const i = argv.indexOf(n); return i < 0 ? undefined : argv[i + 1]; };
  const dir = opt('--rules') || HERE, root = path.resolve(opt('--root') || path.join(dir, '..'));
  const { baseline, file, found, files, added } = load(root, dir);
  const base = Object.values(baseline.items).reduce((a, b) => a + b, 0);
  const save = (items) => fs.writeFileSync(file, `${JSON.stringify({ ...baseline, items: Object.fromEntries(Object.entries(items).sort()) }, null, 1)}\n`);
  if (argv.includes('--all')) { for (const v of found) console.log(show(v)); console.log(`全部違規 ${found.length}（${kinds(found)}），檢查 ${files} 個檔案`); return 0; }
  if (argv.includes('--accept')) {
    const why = opt('--accept'); if (!why || why.startsWith('--')) throw new Error('--accept 要附理由');
    baseline.accepted.push({ date: new Date().toLocaleDateString('sv'), reason: why, added: added.length });
    save(tally(found)); console.log(`基準已寫入 ${found.length} 項（${kinds(found)}）`); return 0;
  }
  if (argv.includes('--update')) {
    if (added.length) { console.log(`有 ${added.length} 項新增違規，先修正；--update 只縮小基準`); return 1; }
    save(tally(found)); console.log(`基準 ${base} → ${found.length}`); return 0;
  }
  if (added.length) {
    console.log(`樣式檢查：新增 ${added.length} 項違規（${kinds(added)}）`);
    for (const v of added.slice(0, 40)) console.log(show(v));
    if (added.length > 40) console.log(`  …另有 ${added.length - 40} 項`);
    return 1;
  }
  console.log(`樣式檢查通過：沒有新增違規；基準內剩 ${found.length} 項（${kinds(found)}）${found.length < base ? '，可跑 --update 縮小基準' : ''}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(`樣式檢查無法執行：${e.message}`); process.exitCode = 2; }
}
