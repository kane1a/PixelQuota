// 上面兩支檢查的自我測試：舊錯要抓得到，改正後要通過。執行：npm run check
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCss, judge, load } from './style-check.mjs';
import { checkStorage, checkNoStore, checkLocales, checkNative } from './source-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const { rules, added } = load(path.join(here, '..'), here);
const kinds = (css) => parseCss(css).map((d) => judge(d, rules)?.[0] ?? '');

test('樣式：src 沒有比基準多的違規', () => {
  assert.deepEqual(added.map((v) => `${v.file}:${v.line} ${v.decl}（${v.kind}：${v.hint}）`), []);
});

for (const [kind, bad, good] of [
  ['圓角', '.canvas{border-radius:18px}', '.canvas{border-radius:12px}'],
  ['圓角', '.tool-mode-switch{border-radius:999px}', '.tool-mode-switch{border-radius:8px}'],
  ['字級', '.badge{font-size:11px}', '.badge{font-size:12px}'],
  ['間距', '.brand{gap:9px}', '.brand{gap:8px}'],
  ['間距', '.button{padding:0 11px}', '.button{padding:0 12px}'],
  ['色碼', '.chip{background:#fff}', '.chip{background:var(--sheet)}'],
]) test(`樣式：${kind}抓得到「${bad}」，改正後通過`, () => {
  assert.deepEqual(kinds(bad), [kind]);
  assert.deepEqual(kinds(good), ['']);
});

test('儲存：v1.2.1 到 v1.5.0 的 localStorage 抓得到，清除舊資料與 AI 模型快取不算', () => {
  assert.equal(checkStorage('src/main.js', "localStorage.setItem('pixelquota_lang',locale)").length, 1);
  assert.equal(checkStorage('src/main.js', "indexedDB.open('fonts',1)").length, 1);
  assert.equal(checkStorage('src/main.js', "try { localStorage.removeItem('pixelquota_lang'); } catch {} // localStorage.setItem").length, 0);
  assert.equal(checkStorage('src/remove-bg.js', 'indexedDB.open(AI_CACHE_DB,1)').length, 0);
});

test('no-store：少帶會抓到，v1.6.1 的寫法通過', () => {
  assert.equal(checkNoStore('src/a.js', 'await fetch(new URL(wasm,import.meta.url))').length, 1);
  assert.equal(checkNoStore('src/a.js', "await fetch(new URL(wasm,import.meta.url),{cache:'no-store'})").length, 0);
  const sdk = "const u='https://cdn.jsdelivr.net/npm/@huggingface/transformers@3';";
  assert.equal(checkNoStore('src/remove-bg.js', sdk).length, 1);
  assert.equal(checkNoStore('src/remove-bg.js', `${sdk}env.fetch=(i,o={})=>sdkFetch.call(env,i,{...o,cache:'no-store'});`).length, 0);
});

test('五語：缺語系、缺鍵、變數不同、用到不存在的鍵都抓得到', () => {
  const all = (o) => Object.fromEntries(['en', 'zh-TW', 'zh-CN', 'ja', 'ko'].map((l) => [l, { a: '{count} x', ...o }]));
  assert.equal(checkLocales(all({})).length, 0);
  const noKo = all({}); delete noKo.ko; assert.equal(checkLocales(noKo).length, 1);
  const lost = all({}); lost.ja.a = ''; assert.equal(checkLocales(lost).length, 1);
  const slot = all({}); slot.ko.a = '{n} x'; assert.equal(checkLocales(slot).length, 1);
  assert.equal(checkLocales(all({}), [{ key: 'paths', file: 'src/main.js', line: 1 }]).length, 1);
});

test('控制項：原生色盤與拉桿抓得到', () => {
  assert.equal(checkNative('index.html', '<input type="color"><input type="range"><input type="number">').length, 2);
});
