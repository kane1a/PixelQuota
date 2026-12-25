// 版面檢查：真的開瀏覽器量，不看原始碼。先 npm run build。
// 查：水平捲軸、同列等高、觸控高度、最小字級、文字對比、浮層在視口內且不被裁切、浮層互斥。
//   node tests/layout-check.mjs                 只擋新增的（和 layout-baseline.json 比）
//   node tests/layout-check.mjs --all           列出全部
//   node tests/layout-check.mjs --update        違規變少後縮小基準（只減不增）
//   node tests/layout-check.mjs --accept "理由"  使用者同意後才可用
//   --file <PixelQuota.html>  --shots <資料夾>   指定檔案；存截圖供目視
// 查不到的：好不好看、圖片上的文字對比、互動是否順手，仍要看截圖。
// 離開碼：0 沒有新增；1 有新增；2 無法執行
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOLS = ['compress', 'watermark', 'redact', 'crop', 'remove-bg', 'vectorize'];
const SIZES = [['桌面', 1440, 1000, false], ['平板', 768, 1024, true], ['手機', 390, 844, true]];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** 在頁面裡量測，回傳 [規則, 元件, 說明] */
function measure({ touch, width }) {
  const out = [];
  const name = (e) => (e.id ? `#${e.id}` : `${e.tagName.toLowerCase()}${[...e.classList].filter((c) => !/^(?:active|open|is-)/.test(c)).slice(0, 2).map((c) => `.${c}`).join('')}`);
  const where = (e) => { const p = e.id ? null : e.parentElement?.closest('[id]'); return p ? `#${p.id} ${name(e)}` : name(e); };
  const visible = (e) => {
    const r = e.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false;
    for (let n = e; n; n = n.parentElement) { const s = getComputedStyle(n); if (n.hidden || s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) < 0.05) return false; }
    return !e.closest('.sr-only');
  };
  // 手機模式遇到過寬內容會自己放大 innerWidth，所以要跟設定的寬度比
  const extra = Math.max(document.documentElement.scrollWidth, innerWidth) - width;
  if (extra > 1) out.push(['水平捲軸', 'html', `多出 ${extra}px`]);
  // 頁面把橫向捲動關掉時不會有捲軸，內容會直接被切掉
  const held = (e) => { for (let n = e.parentElement; n && n !== document.body; n = n.parentElement) if (getComputedStyle(n).overflowX !== 'visible') return true; return false; };
  const wide = [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return (r.right > width + 1 || r.left < -1) && visible(e) && !held(e); });
  for (const e of wide.filter((x) => !wide.includes(x.parentElement)).slice(0, 5)) { const r = e.getBoundingClientRect(); out.push(['水平捲軸', where(e), `左 ${r.left.toFixed(0)} 右 ${r.right.toFixed(0)}，超出 ${width}px 畫面`]); }

  // 同列等高：分段按鈕以外框為準
  const box = (e) => { const t = e.closest('[role="group"],[role="radiogroup"],[role="tablist"],.segmented,.number-field,.stepper'); return t && t.getBoundingClientRect().height <= 60 ? t : e; };
  const controls = [...new Set([...document.querySelectorAll('.bar button,.bar input,.bar select,.settings-more button,.settings-more input,.settings-more select')]
    .filter((e) => visible(e) && !['range', 'checkbox', 'radio', 'file', 'color'].includes(e.type) && !e.closest('.position-grid,.color-picker-popover,[class*="swatch"],[class*="preset"]')).map(box))];
  const rows = new Map();
  for (const e of controls) {
    const row = e.closest('.settings-row,.bar,.more-section,.watermark-section,.settings-more') || e.parentElement;
    if (!rows.has(row)) rows.set(row, []); rows.get(row).push(e);
  }
  for (const list of rows.values()) for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i].getBoundingClientRect(), b = list[j].getBoundingClientRect();
    if (list[i].contains(list[j]) || list[j].contains(list[i])) continue;
    const share = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (share > Math.min(a.height, b.height) * 0.6 && Math.abs(a.height - b.height) > 1) out.push(['同列等高', `${where(list[i])} ↔ ${where(list[j])}`, `${Math.round(a.height)}px 與 ${Math.round(b.height)}px，應相同（預設 40px）`]);
  }
  if (touch) for (const e of controls) { const h = e.getBoundingClientRect().height; if (h < 39.5) out.push(['觸控高度', where(e), `${h.toFixed(0)}px，至少 40px`]); }

  // 字級與對比
  const rgb = (c) => { const m = c.match(/[\d.]+/g)?.map(Number); return m && /^rgba?\(/.test(c) ? [m[0], m[1], m[2], m[3] ?? 1] : null; };
  const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const back = (e) => {
    const layers = [], er = e.getBoundingClientRect(), cx = er.left + er.width / 2, cy = er.top + er.height / 2;
    // 分段按鈕的底色是滑動指示塊畫的，不在上層元素裡
    const slider = (n) => [...(n.parentElement?.children || [])].find((k) => { if (k === n || getComputedStyle(k).position !== 'absolute' || k.textContent.trim()) return false; const r = k.getBoundingClientRect(); return r.left <= cx && r.right >= cx && r.top <= cy && r.bottom >= cy && Number(getComputedStyle(k).opacity) > 0.9; });
    for (let n = e; n; n = n.parentElement) {
      const s = getComputedStyle(n); if (s.backgroundImage !== 'none') return null;
      const c = rgb(s.backgroundColor); if (!c) return null;
      if (c[3] > 0) { layers.push(c); if (c[3] === 1) break; }
      const k = slider(n), kc = k && rgb(getComputedStyle(k).backgroundColor);
      if (kc && kc[3] > 0) { layers.push(kc); if (kc[3] === 1) break; }
    }
    let base = [255, 255, 255]; for (const c of layers.reverse()) base = base.map((v, i) => c[i] * c[3] + v * (1 - c[3]));
    return base;
  };
  const min = touch ? 13 : 12, seen = new Set(), walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const e = n.parentElement; if (!n.textContent.trim() || seen.has(e) || /^(?:SCRIPT|STYLE|NOSCRIPT|OPTION)$/.test(e.tagName) || !visible(e)) continue;
    seen.add(e);
    const s = getComputedStyle(e), px = parseFloat(s.fontSize), text = n.textContent.trim().slice(0, 10);
    if (px < 1) continue; // 字級 0 是只留圖示的寫法
    if (px < min - 0.01) out.push(['最小字級', where(e), `${px}px「${text}」，至少 ${min}px`]);
    if (e.closest(':disabled,[aria-disabled="true"],.canvas-results,.comparison-stage')) continue;
    const fg = rgb(s.color), bg = back(e); if (!fg || !bg) continue;
    let fade = fg[3]; for (let p = e; p; p = p.parentElement) fade *= Number(getComputedStyle(p).opacity);
    const mix = fg.slice(0, 3).map((v, i) => v * fade + bg[i] * (1 - fade)), [hi, lo] = [lum(mix), lum(bg)].sort((a, b) => b - a), ratio = (hi + 0.05) / (lo + 0.05);
    const need = px >= 24 || (px >= 18.66 && Number(s.fontWeight) >= 700) ? 3 : 4.5;
    if (ratio < need - 0.005) out.push(['對比', where(e), `${ratio.toFixed(2)}:1「${text}」，至少 ${need}:1`]);
  }
  return out;
}

/** 找出目前開著的浮層，檢查是否完整可見 */
function measurePopovers(toggleIndex) {
  const list = [...document.querySelectorAll('.language-options,.color-picker-popover,[data-popover]')].filter((e) => !e.hidden && e.getBoundingClientRect().height > 2);
  const out = [], name = (e) => (e.id ? `#${e.id}` : `${e.closest('[id]') ? `#${e.closest('[id]').id} ` : ''}.${e.classList[0]}`);
  if (list.length > 1) out.push(['浮層互斥', list.map(name).join('、'), '開新的要先關掉其他浮層']);
  for (const e of list) {
    const r = e.getBoundingClientRect();
    if (r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) { out.push(['浮層超出視口', name(e), `左${r.left.toFixed(0)} 上${r.top.toFixed(0)} 右${r.right.toFixed(0)} 下${r.bottom.toFixed(0)}，視口 ${innerWidth}×${innerHeight}`]); continue; }
    const at = [[r.left + 6, r.top + 6], [r.right - 6, r.top + 6], [r.left + 6, r.bottom - 6], [r.right - 6, r.bottom - 6]];
    const hit = at.filter(([x, y]) => e.contains(document.elementFromPoint(x, y))).length;
    if (hit < 4) out.push(['浮層被裁切', name(e), `四個角只有 ${hit} 個點得到`]);
  }
  return { out, open: list.length, toggleIndex };
}

export async function check(file, shots) {
  const { default: puppeteer } = await import('puppeteer-core');
  const chrome = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find((p) => fs.existsSync(p));
  if (!chrome) throw new Error('找不到 Chrome，請設定 CHROME_PATH');
  if (!fs.existsSync(file)) throw new Error(`找不到 ${file}，先跑 npm run build`);
  const browser = await puppeteer.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox', '--allow-file-access-from-files'] });
  const found = [], errors = [], covered = { 畫面: 0, 浮層: 0 };
  try {
    for (const [label, width, height, touch] of SIZES) {
      const page = await browser.newPage();
      page.on('pageerror', (e) => errors.push(`${label} ${e.message}`));
      await page.setViewport({ width, height, deviceScaleFactor: 1, isMobile: touch, hasTouch: touch });
      // 固定從英文開場再切中文：結果不隨這台電腦的語言改變，也量得到切換語言後沒跟著更新的版面
      await page.evaluateOnNewDocument(() => { Object.defineProperty(navigator, 'language', { get: () => 'en-US' }); Object.defineProperty(navigator, 'languages', { get: () => ['en-US'] }); });
      await page.goto(pathToFileURL(file).href, { waitUntil: 'load' });
      await page.waitForFunction(() => !!window.PixelQuotaTest, { timeout: 15000 });
      await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}html{scroll-behavior:auto!important}' });
      if (await page.$('#languageOptions [data-locale="zh-TW"]')) await page.evaluate(() => { document.querySelector('#languageToggle').click(); document.querySelector('#languageOptions [data-locale="zh-TW"]').click(); });
      const push = (tool, rows) => { for (const [rule, el, what] of rows) found.push({ size: label, tool, rule, el, what }); };
      await wait(700); push('首頁', await page.evaluate(measure, { touch, width }));
      for (const tool of TOOLS) {
        await page.evaluate((t) => { document.querySelector('#clearBtn')?.click(); window.PixelQuotaTest.setToolMode(t); }, tool); await wait(80);
        await page.evaluate(async () => {
          const c = document.createElement('canvas'); c.width = 96; c.height = 64; const x = c.getContext('2d'); x.fillStyle = '#2f6b66'; x.fillRect(0, 0, 96, 64);
          const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9)); window.PixelQuotaTest.addFiles([new File([blob], 'a.jpg', { type: 'image/jpeg' })]);
        });
        await wait(250);
        await page.waitForFunction(() => !window.PixelQuotaTest.state?.busy, { timeout: 20000 }).catch(() => {});
        await page.evaluate(() => { const b = document.querySelector('#moreSettingsBtn'), p = document.querySelector('#moreSettings'); if (b && p?.hidden && b.offsetParent) b.click(); });
        await wait(120);
        push(tool, await page.evaluate(measure, { touch, width })); covered.畫面++;
        if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${label}-${tool}.png`), fullPage: true }); }
        const count = await page.evaluate(() => { window.__t = [...document.querySelectorAll('[aria-haspopup="listbox"],.color-picker-toggle')].filter((e) => e.offsetParent); return window.__t.length; });
        for (let i = 0; i < count; i++) {
          await page.evaluate((n) => { window.__t[n].scrollIntoView({ block: 'center' }); }, i); await wait(40);
          const at = await page.evaluate((n) => { const r = window.__t[n].getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }, i);
          await page.mouse.click(...at); await wait(80); // 用真的滑鼠點，才量得到「點外面會關」
          const r = await page.evaluate(measurePopovers, i); push(tool, r.out);
          if (r.open) covered.浮層++; else push(tool, [['浮層打不開', await page.evaluate((n) => `#${window.__t[n].id || window.__t[n].className}`, i), '點了按鈕卻沒有出現浮層']]);
        }
        await page.keyboard.press('Escape'); await page.evaluate(() => document.body.click());
      }
      await page.close();
    }
  } finally { await browser.close(); }
  if (errors.length) found.push(...errors.map((e) => ({ size: '-', tool: '-', rule: '頁面錯誤', el: e, what: '主控台不可有未處理錯誤' })));
  // 同一元件在多個工具重複出現只列一次
  const uniq = new Map(); for (const v of found) { const k = `${v.size}|${v.rule}|${v.el}`; if (!uniq.has(k)) uniq.set(k, { ...v, key: k }); }
  return { found: [...uniq.values()], covered };
}

async function main(argv) {
  const opt = (n) => { const i = argv.indexOf(n); return i < 0 ? undefined : argv[i + 1]; };
  const store = path.join(HERE, 'layout-baseline.json');
  const base = fs.existsSync(store) ? JSON.parse(fs.readFileSync(store, 'utf8')) : { accepted: [], items: [] };
  const { found, covered } = await check(path.resolve(opt('--file') || path.join(HERE, '../dist/PixelQuota.html')), opt('--shots'));
  const known = new Set(base.items), added = found.filter((v) => !known.has(v.key)), all = argv.includes('--all'), list = all ? found : added;
  const sum = (l) => Object.entries(l.reduce((t, v) => ({ ...t, [v.rule]: (t[v.rule] || 0) + 1 }), {})).map(([k, n]) => `${k} ${n}`).join('、');
  if (argv.includes('--accept')) {
    const why = opt('--accept'); if (!why || why.startsWith('--')) throw new Error('--accept 要附理由');
    base.accepted.push({ date: new Date().toLocaleDateString('sv'), reason: why, added: added.length }); base.items = found.map((v) => v.key).sort();
    fs.writeFileSync(store, `${JSON.stringify(base, null, 1)}\n`); console.log(`基準已寫入 ${found.length} 項（${sum(found)}）`); return 0;
  }
  if (argv.includes('--update')) {
    if (added.length) { console.log(`有 ${added.length} 項新增，先修正；--update 只縮小基準`); return 1; }
    const before = base.items.length; base.items = found.map((v) => v.key).sort(); fs.writeFileSync(store, `${JSON.stringify(base, null, 1)}
`); console.log(`基準 ${before} → ${found.length}`); return 0;
  }
  for (const v of list.slice(0, 60)) console.log(`  ${v.size}｜${v.tool}｜${v.rule}｜${v.el}｜${v.what}`);
  console.log(`${list.length ? `版面檢查：${all ? '全部' : '新增'} ${list.length} 項（${sum(list)}）` : `版面檢查通過；基準內 ${found.length} 項（${sum(found)}）`}；量了 ${covered.畫面} 個畫面、開了 ${covered.浮層} 次浮層`);
  return list.length && !all ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = await main(process.argv.slice(2)); } catch (e) { console.error(`版面檢查無法執行：${e.message}`); process.exitCode = 2; }
}
