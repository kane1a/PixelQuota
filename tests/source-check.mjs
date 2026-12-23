// 原始碼檢查：儲存 API、no-store、五語齊全、原生色盤與拉桿。只讀，不改檔。
//   node tests/source-check.mjs                 只擋新增的違規（和 source-baseline.json 比）
//   node tests/source-check.mjs --all           列出全部，含基準內的
//   node tests/source-check.mjs --accept "理由"  使用者同意後才可用，把目前的違規收進基準
// 離開碼：0 沒有新增；1 有新增；2 無法執行
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOCALES = ['en', 'zh-TW', 'zh-CN', 'ja', 'ko'];
// AI 模型是 AGENTS.md 第 8 節唯一准許存在使用者裝置上的東西
const AI_MODEL_FILE = 'src/remove-bg.js', AI_CACHE = /AI_CACHE_DB/;

const lineAt = (s, i) => s.slice(0, i).split('\n').length;
/** 把註解換成等長空白，行號不變；字串裡的 // 不動 */
export function stripComments(src) {
  return src.replace(/("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|(?<![:\\/])\/\/[^\n]*/g, (m, str) => str ?? m.replace(/[^\n]/g, ' '));
}
function callArgs(src, open) {
  let depth = 1, i = open + 1;
  while (i < src.length && depth) { if (src[i] === '(') depth++; else if (src[i] === ')') depth--; i++; }
  return src.slice(open + 1, i - 1);
}

export function checkStorage(file, raw) {
  const src = stripComments(raw), out = [];
  const add = (m, what) => out.push({ file, line: lineAt(src, m.index), kind: '儲存', what, hint: '不可存在使用者裝置上，改放記憶體；只有 AI 模型快取例外' });
  for (const m of src.matchAll(/\b(localStorage|sessionStorage)\b(?!\s*\.\s*(?:removeItem|clear)\b)[.\w]*/g)) add(m, m[0]);
  for (const m of src.matchAll(/\bindexedDB\s*\.\s*open\b[^;\n]{0,40}/g)) if (!(file === AI_MODEL_FILE && AI_CACHE.test(m[0]))) add(m, m[0]);
  for (const m of src.matchAll(/\bcaches\s*\.\s*(?:open|match|has|keys)\b|\bserviceWorker\s*\.\s*register\b|\bdocument\s*\.\s*cookie\s*=(?!=)|\bstorage\s*\.\s*(?:persist|getDirectory)\b/g))
    if (!(file === AI_MODEL_FILE && m[0] === 'storage.persist')) add(m, m[0]);
  return out;
}

export function checkNoStore(file, raw) {
  const src = stripComments(raw), out = [], noStore = /cache\s*:\s*['"`]no-store['"`]/;
  const hint = "加上 { cache: 'no-store' }";
  for (const m of src.matchAll(/(?<![\w$])fetch(?:\.call)?\s*\(/gi)) {
    const args = callArgs(src, m.index + m[0].length - 1);
    if (!noStore.test(args)) out.push({ file, line: lineAt(src, m.index), kind: 'no-store', what: `fetch(${args.slice(0, 50)})`, hint });
  }
  const sdk = /@huggingface\/transformers|transformers(?:@|\.min|\.web)/.exec(src);
  if (sdk && !/\.fetch\s*=[\s\S]{0,200}?no-store/.test(src))
    out.push({ file, line: lineAt(src, sdk.index), kind: 'no-store', what: 'transformers 下載沒有接管 env.fetch', hint: "設定 env.fetch，並帶入 { cache: 'no-store' }" });
  return out;
}

const slots = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
export function checkLocales(strings, usedKeys = []) {
  const out = [], file = 'src/i18n.js', add = (what, hint) => out.push({ file, line: 0, kind: '五語', what, hint });
  for (const l of LOCALES) if (!strings[l]) add(`缺整個語系 ${l}`, `五種語系都要有：${LOCALES.join('、')}`);
  const all = new Set(LOCALES.flatMap((l) => Object.keys(strings[l] || {})));
  for (const key of all) {
    const missing = LOCALES.filter((l) => strings[l] && !String(strings[l][key] ?? '').trim());
    if (missing.length && missing.length < LOCALES.length) add(`${key} 缺 ${missing.join('、')}`, '補齊五種語系');
    const base = slots(strings.en?.[key]);
    const off = LOCALES.filter((l) => strings[l]?.[key] && slots(strings[l][key]) !== base);
    if (strings.en?.[key] && off.length) add(`${key} 的 {變數} 和 en 不同：${off.join('、')}`, `應為 ${base || '沒有變數'}`);
  }
  for (const { key, file: f, line } of usedKeys) if (!all.has(key)) out.push({ file: f, line, kind: '五語', what: `用到不存在的鍵 ${key}`, hint: '在 src/i18n.js 五種語系都加上' });
  return out;
}

export function checkNative(file, raw) {
  return [...raw.matchAll(/type\s*=\s*\\?["'](color|range)\\?["']/g)].map((m) => {
    const id = /\bid=["']([\w-]+)["']/.exec(raw.slice(raw.lastIndexOf('<', m.index), m.index + 200))?.[1] || '';
    return { file, line: lineAt(raw, m.index), kind: '控制項', what: `type="${m[1]}" ${id}`.trim(), hint: m[1] === 'color' ? '用自製色盤 src/color-picker.js' : '不用拉桿，改成可直接輸入的數值欄位' };
  });
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); e.isDirectory() ? walk(p, out) : out.push(p); }
  return out;
}

export async function scan(root) {
  const files = [...walk(path.join(root, 'src')).filter((f) => /\.m?js$/.test(f)), path.join(root, 'index.html')], out = [], used = [];
  for (const f of files) {
    const file = path.relative(root, f).replace(/\\/g, '/'), raw = fs.readFileSync(f, 'utf8');
    if (file === 'index.html') for (const m of raw.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) used.push({ key: m[1], file, line: lineAt(raw, m.index) });
    else {
      out.push(...checkStorage(file, raw), ...checkNoStore(file, raw));
      for (const m of stripComments(raw).matchAll(/(?<![\w$.])t\(\s*'([\w]+)'\s*\)/g)) used.push({ key: m[1], file, line: lineAt(raw, m.index) });
    }
    out.push(...checkNative(file, raw));
  }
  const { strings } = await import(`${pathToFileURL(path.join(root, 'src/i18n.js')).href}?v=${Date.now()}`);
  out.push(...checkLocales(strings, used));
  return { found: out, files: files.length, keys: Object.keys(strings.en).length };
}

const keyOf = (v) => `${v.file}|${v.kind}|${v.what}`;
export function fresh(found, items) {
  const left = { ...items };
  return found.filter((v) => { const k = keyOf(v); if (left[k] > 0) { left[k]--; return false; } return true; });
}
const show = (v) => `  ${v.file}${v.line ? `:${v.line}` : ''}｜${v.kind}｜${v.what}\n      ${v.hint}`;

async function main(argv) {
  const i = argv.indexOf('--root'), root = path.resolve(i < 0 ? path.join(HERE, '..') : argv[i + 1]);
  const file = path.join(HERE, 'source-baseline.json');
  const base = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { accepted: [], items: {} };
  const { found, files, keys } = await scan(root);
  const all = argv.includes('--all'), list = all ? found : fresh(found, base.items);
  const a = argv.indexOf('--accept');
  if (a >= 0) {
    const why = argv[a + 1]; if (!why || why.startsWith('--')) throw new Error('--accept 要附理由');
    const items = {}; for (const v of found) items[keyOf(v)] = (items[keyOf(v)] || 0) + 1;
    base.accepted.push({ date: new Date().toLocaleDateString('sv'), reason: why, added: list.length });
    fs.writeFileSync(file, `${JSON.stringify({ ...base, items }, null, 1)}\n`);
    console.log(`基準已寫入 ${found.length} 項`); return 0;
  }
  for (const v of list.slice(0, 40)) console.log(show(v));
  if (list.length > 40) console.log(`  …另有 ${list.length - 40} 項`);
  console.log(list.length ? `原始碼檢查：${all ? '全部' : '新增'} ${list.length} 項違規` : `原始碼檢查通過：${files} 個檔案、${keys} 個文案鍵 × 5 語；基準內 ${found.length} 項`);
  return list.length && !all ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = await main(process.argv.slice(2)); } catch (e) { console.error(`原始碼檢查無法執行：${e.message}`); process.exitCode = 2; }
}
