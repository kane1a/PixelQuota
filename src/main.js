import './app.css';
import { zipSync } from 'fflate';
import { compressImage, detectEncoderSupport } from './compress.js';
import { browserImageSource, isImageFile, requiresImagePreparation } from './image-reader.js';
import { applyWatermarks, renderWatermarkPreview, clearWatermarkCache } from './watermark.js';
import { applyRedactions, renderRedactPreview,paintRedactRegion, clearRedactCache } from './redact.js';
import { CROP_PRESETS, applyCrop, renderCropPreview, clearCropCache, defaultCropRect } from './crop.js';
import { BACKGROUND_REMOVAL_ENGINE, removeBackgroundDemo, renderBackgroundRemovalPreview, renderBackgroundRemovalInspection, clearBackgroundRemovalCache, loadBackgroundAIModel, getBackgroundAIState, probeBackgroundAICache, hasBackgroundAIMatte } from './remove-bg.js';
import { vectorizeImage, vectorOptionsKey } from './vectorize.js';
import { createColorPicker } from './color-picker.js';
import { createOverlayManager } from './overlay-manager.js';
import { setupPositionPicker } from './position-picker.js';
import { createNumericControls } from './numeric-controls.js';
import { strings, detectLocale } from './i18n.js';

const $ = id => document.getElementById(id);
const overlayManager = createOverlayManager(document);
let numericControls = null;
const positionPickers = [];
const state = {
  files:[], results:[], errors:[], previews:[], processKeys:[], resultOptions:[],
  locale:detectLocale(), busy:false, outputFormat:'auto', resizeMode:'limit', compressionMode:'limit',
  customMode:false, pageMode:'default', pagePresetKb:null, lastSkipped:0,
  selectedIndex:null, selectionManual:false, comparePosition:50, toolMode:'compress', watermarkPosition:'mc', watermarkImagePosition:'mc', watermarkTextAlign:'center',
  watermarkImageFile:null, watermarkImagePreviewUrl:null, liveWatermarkPreviewIndex:null, liveWatermarkPreviewMeta:null, watermarkPreviewToken:0, watermarkPanel:'text',
  redactMode:'pixelate', redactStrength:45, redactColor:'#111827', redactRegions:[], redactHistory:[], redactSelected:null, redactPreviewIndex:null, redactPreviewMeta:null, redactPreviewToken:0, redactView:'edit',
  cropPlatform:'instagram', cropPreset:'ig-tall', cropRects:[], cropSourceMeta:[],
  bgAiThreshold:50, bgAiFeather:18, bgPreviewIndex:null, bgPreviewMeta:null, bgPreviewToken:0, bgEngine:'ai',
  outputGeneration:0, activeRun:null,
  vectorPreset:'auto'
};
const cfg = window.PIXELQUOTA_CONFIG || {};

function t(key) { return strings[state.locale]?.[key] || strings.en[key] || key; }
function template(key, vars={}) { return t(key).replace(/\{(\w+)\}/g,(_,name)=>String(vars[name] ?? `{${name}}`)); }
function formatBytes(bytes) { if (bytes < 1000) return `${bytes} B`; if (bytes < 1e6) return `${(bytes/1000).toFixed(bytes<100000 ? 1 : 0)} KB`; return `${(bytes/1e6).toFixed(2)} MB`; }
function formatLimit(kb) { return kb>=1000 && kb%1000===0 ? `${kb/1000} MB` : `${kb} KB`; }
function escapeHtml(s='') { return String(s).replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c])); }
function toast(msg) { const el=$('toast'); el.textContent=msg; el.classList.add('show'); clearTimeout(toast.timer); toast.timer=setTimeout(()=>el.classList.remove('show'),2600); }
function safeUrl(blob) { return URL.createObjectURL(blob); }
function targetKb() { return Math.max(5, Number($('targetKb').value || 200)); }
function formatName(type) { return type==='image/png'?'PNG':type==='image/webp'?'WebP':type==='image/jpeg'?'JPG':type==='image/avif'?'AVIF':type==='image/bmp'?'BMP':'Auto'; }
function setHeroLines(line1,line2) { $('heroTitle').textContent=[line1,line2].filter(Boolean).join(' '); }
function setDocumentMeta(title,description){
  document.title=title;
  const meta=document.querySelector('meta[name="description"]');if(meta)meta.setAttribute('content',description);
  const ogTitle=document.querySelector('meta[property="og:title"]');if(ogTitle)ogTitle.setAttribute('content',title);
  const ogDescription=document.querySelector('meta[property="og:description"]');if(ogDescription)ogDescription.setAttribute('content',description);
}
function sourceDimensionsText(width,height){return width&&height?`${t('sourceDimensions')}: ${Math.round(width)}×${Math.round(height)}`:t('sourceDimensions');}

function initPageMode() {
  const path=location.pathname.toLowerCase();
  const match=path.match(/compress-image-to-(\d+)(kb|mb)/);
  if (match) {
    state.pageMode='preset';
    state.pagePresetKb=Number(match[1])*(match[2]==='mb'?1000:1);
    $('targetKb').value=state.pagePresetKb;
    state.customMode=false;
  }
  if (path.includes('heic-to-jpg')) {
    state.pageMode='heic';
    state.outputFormat='image/jpeg';
  }
}

function applyRouteMeta() {
  if (state.pageMode==='preset') {
    const limit=formatLimit(state.pagePresetKb);
    setDocumentMeta(template('presetPageTitle',{limit}),template('presetPageDescription',{limit}));
    return;
  }
  if (state.pageMode==='heic') {
    setDocumentMeta(t('heicPageTitle'),t('heicPageDescription'));
    return;
  }
  setDocumentMeta(t('pageTitle'),t('pageDescription'));
}

function applyPageCopy() {
  applyRouteMeta();
  const tool={watermark:'watermark',redact:'redact',crop:'crop','remove-bg':'bg',vectorize:'vector'}[state.toolMode];
  if (tool) { setHeroLines(t(tool+'HeroTitle'),''); $('heroSub').textContent=t(tool+'HeroSub'); return; }
  if (state.pageMode==='preset') { const limit=formatLimit(state.pagePresetKb); setHeroLines(template('presetHeroLine1',{limit}),''); $('heroSub').textContent=template('presetHeroSub',{limit}); return; }
  if (state.pageMode==='heic') { setHeroLines(t('heicHeroLine1'),''); $('heroSub').textContent=t('heicHeroSub'); return; }
  setHeroLines(t('heroTitle'),''); $('heroSub').textContent=t('heroSub');
}

function syncLanguageMenu(){
  const value={en:'EN','zh-TW':'繁中','zh-CN':'简中',ja:'日本語',ko:'한국어'}[state.locale]||'EN';
  if($('languageValue'))$('languageValue').textContent=value;
  document.querySelectorAll('#languageOptions [data-locale]').forEach(button=>{
    const active=button.dataset.locale===state.locale;
    button.classList.toggle('active',active);
    button.setAttribute('aria-selected',String(active));
  });
}
function hideLanguageMenu(){
  const options=$('languageOptions'),toggle=$('languageToggle');if(!options||!toggle)return;
  options.hidden=true;toggle.setAttribute('aria-expanded','false');
}
function showLanguageMenu(){
  const options=$('languageOptions'),toggle=$('languageToggle');if(!options||!toggle)return;
  options.hidden=false;toggle.setAttribute('aria-expanded','true');
}
function closeLanguageMenu(options={}){
  if(overlayManager.isOpen('language'))overlayManager.close('language',options);else hideLanguageMenu();
}
function toggleLanguageMenu(force){
  const options=$('languageOptions');if(!options)return;
  const open=typeof force==='boolean'?force:options.hidden;
  if(open)overlayManager.open('language');else overlayManager.close('language');
  if(open)document.querySelector('#languageOptions [aria-selected="true"]')?.focus();
}
function initLanguageOverlay(){
  overlayManager.register('language',{trigger:$('languageToggle'),popover:$('languageOptions'),open:showLanguageMenu,close:hideLanguageMenu});
}

function applyLocale(locale) {
  state.locale = strings[locale] ? locale : 'en';
  document.documentElement.lang=state.locale;
  document.querySelectorAll('[data-i18n]').forEach(el=>{const value=t(el.dataset.i18n);if(value)el.textContent=value;});
  document.querySelectorAll('[data-i18n-placeholder]').forEach(el=>{el.placeholder=t(el.dataset.i18nPlaceholder);});
  document.querySelectorAll('[data-i18n-aria-label]').forEach(el=>{el.setAttribute('aria-label',t(el.dataset.i18nAriaLabel));});
  syncLanguageMenu();
  numericControls?.refreshLabels();
  updateToolModeUI(); applyPageCopy(); updateGate(); updateQueue();
  if (state.files.length) renderCards();
}

function updateGate() {
  const kb=targetKb(); $('gateBadge').textContent=`≤ ${formatLimit(kb)}`;
  $('gateBadge').hidden=state.toolMode!=='compress'||state.compressionMode==='convert';
  const presets=[...document.querySelectorAll('#presetRow [data-kb]')];
  const hasMatch=presets.some(b=>Number(b.dataset.kb)===kb);
  presets.forEach(b=>b.classList.toggle('active',!state.customMode && Number(b.dataset.kb)===kb));
  const custom=document.querySelector('#presetRow [data-custom]'); if(custom) custom.classList.toggle('active',state.customMode || !hasMatch);
}


function updateQueue() {
  const count=state.files.length;
  $('processBtn').disabled=!count||state.busy; if($('clearBtn'))$('clearBtn').hidden=!count;
  const text=count?`${count} ${t('filesQueued')}`:t('queueEmpty');
  document.querySelectorAll('#queueText,#processQueueText').forEach(el=>el.textContent=text);
  syncDownloadAvailability();
}

function inputOptions() {
  return {
    targetKb:targetKb(), outputFormat:state.outputFormat, resizeMode:state.resizeMode, compressionMode:state.compressionMode,
    maxWidth:Number($('maxWidth').value||0), maxHeight:Number($('maxHeight').value||0),
    stripMetadata:$('stripMetadata').checked
  };
}
function settingsKey(opts) { return JSON.stringify({compressionMode:opts.compressionMode,targetKb:opts.compressionMode==='convert'?null:opts.targetKb,outputFormat:opts.outputFormat,resizeMode:opts.resizeMode,maxWidth:opts.maxWidth,maxHeight:opts.maxHeight,stripMetadata:!!opts.stripMetadata}); }

function vectorOptions(){return{preset:'auto'};}
function vectorSettingsKey(opts=vectorOptions()){return vectorOptionsKey(opts);}
function updateVectorStats(result=null){
  const vector=result?.operation==='vectorize'?result:null;
  if(!$('vectorPathStat'))return;
  $('vectorPathStat').textContent=vector?String(vector.pathCount):'—';
  $('vectorNodeStat').textContent=vector?String(vector.nodeCount):'—';
  $('vectorSimilarityStat').textContent=vector?`${vector.similarity}%`:'—';
  $('vectorSizeStat').textContent=vector?formatBytes(vector.blob.size):'—';
  $('vectorPathRaw').textContent=vector?template('vectorStatColors',{count:vector.layerInfo?.inkColors??vector.autoPalette?.length??vector.pathCount}):t('vectorStatWaiting');
  $('vectorNodeRaw').textContent=vector?template('vectorStatCurves',{curves:vector.curveCount??0,lines:vector.lineCount??0}):t('vectorStatWaiting');
  const summary=$('vectorAutoSummary');
  if(summary){
    const label=summary.querySelector('span'),title=summary.querySelector('b'),note=summary.querySelector('small');
    label.textContent=t('vectorAutoLabel');
    if(vector){
      const li=vector.layerInfo,parts=[];
      if(li){
        parts.push(template('vectorLayers',{count:li.layers}));
        if(li.gradients)parts.push(template('vectorGradients',{count:li.gradients}));
        if(li.hairlines)parts.push(template('vectorHairlines',{count:li.hairlines}));
        if(li.grain)parts.push(template('vectorGrain',{count:li.grain}));
        parts.push(li.background==='transparent'?t('vectorBgTransparent'):template('vectorBgColor',{color:li.background}));
      }
      const ink=li?(li.inkColors??li.layers):0;
      title.textContent=li?(li.gradients?t('vectorKindGradient'):ink<=1?t('vectorKindMono'):t('vectorKindMulti')):t('vectorKindComplex');
      note.textContent=parts.join(' · ');
    }else{title.textContent=t('vectorWaiting');note.textContent='';}
  }
}

let staleCardsFrame=0,autoProcessTimer=0;
function currentResultKey(index=state.selectedIndex??0){
  if(!state.files[index])return null;
  if(state.toolMode==='watermark')return watermarkSettingsKey(watermarkOptions());
  if(state.toolMode==='remove-bg')return backgroundSettingsKey(backgroundOptions());
  if(state.toolMode==='vectorize')return vectorSettingsKey(vectorOptions());
  if(state.toolMode==='crop')return cropSettingsKey(index);
  if(state.toolMode==='redact')return redactSettingsKey(index);
  return settingsKey(inputOptions());
}
function resultIsCurrent(index=state.selectedIndex??0){
  return !!state.results[index]&&state.processKeys[index]===currentResultKey(index);
}
function syncDownloadAvailability(){
  const zip=$('downloadAllBtn'),current=$('downloadCurrentBtn');if(!zip||!current)return;
  const hasFiles=state.files.length>0,hasBatch=state.files.length>1;
  const backgroundReady=state.toolMode!=='remove-bg'||getBackgroundAIState().ready;
  zip.hidden=!hasBatch;zip.disabled=!hasBatch||state.busy||!backgroundReady;
  current.hidden=!hasFiles;current.disabled=!hasFiles||state.busy||!backgroundReady;
  const add=$('addMoreBtn');if(add){add.hidden=true;add.disabled=state.busy;}
  const summary=$('batchSummary');
  if(summary){
    summary.hidden=!hasBatch;
    const completed=state.results.filter(Boolean).length+state.errors.filter(Boolean).length;
    const passed=state.results.filter(r=>r&&(r.metTarget||r.operation!=='compress')).length;
    const total=state.files.length;
    $('batchSummaryTotal').textContent=hasBatch?`${completed}/${total}`:'';
    $('resultsSummary').textContent=completed?`${completed}/${total} ${t('filesQueued')}`:t('queuedTitle');
    const ok=$('batchMeter')?.querySelector('.batch-meter-ok'),over=$('batchMeter')?.querySelector('.batch-meter-over'),wait=$('batchMeter')?.querySelector('.batch-meter-wait');
    if(ok)ok.style.width=`${total?Math.min(100,passed/total*100):0}%`;
    if(over)over.style.width=`${total?Math.min(100,(completed-passed)/total*100):0}%`;
    if(wait)wait.style.width=`${total?Math.min(100,(total-completed)/total*100):0}%`;
  }
}
function scheduleAutoProcess(){
  if(!state.files.length||!['compress','vectorize','redact'].includes(state.toolMode))return;
  if(state.toolMode==='redact'&&!state.files.some((_,i)=>redactRegionsFor(i).length))return;
  clearTimeout(autoProcessTimer);
  autoProcessTimer=setTimeout(()=>{autoProcessTimer=0;if(!state.busy&&state.files.length){state.autoRun=true;processAll.fromAuto=true;const run=processAll();processAll.fromAuto=false;return run;}},state.toolMode==='redact'?700:300);
}
// Any in-flight processAll() run started before a bump must not commit its results.
function bumpOutputGeneration(){state.outputGeneration=(state.outputGeneration||0)+1;}
function invalidateAllOutputs(){
  let changed=false;
  for(let i=0;i<state.files.length;i++){
    const result=state.results[i];
    if(result?.previewUrl)URL.revokeObjectURL(result.previewUrl);
    if(result||state.errors[i]||state.processKeys[i]||state.resultOptions[i]){
      state.results[i]=null;state.errors[i]=null;state.processKeys[i]=null;state.resultOptions[i]=null;changed=true;
    }
  }
  bumpOutputGeneration();
  state.lastSkipped=0;syncDownloadAvailability();scheduleAutoProcess();
  document.querySelectorAll('#resultList [data-download-index]').forEach(button=>button.closest('.result-action')?.remove());
  if(changed&&!staleCardsFrame){
    staleCardsFrame=requestAnimationFrame(()=>{staleCardsFrame=0;renderCards();});
  }
  return changed;
}

function watermarkOptions() {
  return {
    text:$('watermarkText').value.trim(),
    color:$('watermarkColor').value||'#ffffff',
    opacity:Number($('watermarkOpacity').value||55)/100,
    size:Number($('watermarkSize').value||6)/100,
    position:state.watermarkPosition,
    textAlign:state.watermarkTextAlign,
    imageFile:state.watermarkImageFile,
    imageOpacity:Number($('watermarkImageOpacity').value||80)/100,
    imageSize:Math.min(.5,Number($('watermarkImageSize').value||20)/100),
    imagePosition:state.watermarkImagePosition
  };
}
function watermarkSettingsKey(opts){return JSON.stringify({mode:'watermark',text:opts.text,color:opts.color,opacity:opts.opacity,size:opts.size,position:opts.position,textAlign:opts.textAlign,image:opts.imageFile?[`${opts.imageFile.name}`,opts.imageFile.size,opts.imageFile.lastModified].join(':'):'',imageOpacity:opts.imageOpacity,imageSize:opts.imageSize,imagePosition:opts.imagePosition});}
let watermarkPreviewFrame=0,watermarkPreviewBusy=false,watermarkPreviewQueued=false;
function clearLiveWatermarkPreview(preserveCanvas=false){
  state.watermarkPreviewToken++;watermarkPreviewQueued=false;
  if(watermarkPreviewFrame)cancelAnimationFrame(watermarkPreviewFrame);watermarkPreviewFrame=0;
  state.liveWatermarkPreviewIndex=null;state.liveWatermarkPreviewMeta=null;
  if(!preserveCanvas){const canvas=$('watermarkLiveCanvas');if(canvas){canvas.width=1;canvas.height=1;}}
}
async function requestWatermarkPreviewFrame(){
  if(watermarkPreviewBusy||!watermarkPreviewQueued)return;
  watermarkPreviewQueued=false;watermarkPreviewBusy=true;
  const token=state.watermarkPreviewToken;
  await updateWatermarkLivePreview(token);
  watermarkPreviewBusy=false;
  if(watermarkPreviewQueued)scheduleWatermarkPreview(false);
}
function scheduleWatermarkPreview(bumpToken=true){
  if(state.toolMode!=='watermark'||!state.files.length)return;
  if(bumpToken)state.watermarkPreviewToken++;
  watermarkPreviewQueued=true;
  if(watermarkPreviewFrame)return;
  watermarkPreviewFrame=requestAnimationFrame(()=>{watermarkPreviewFrame=0;requestWatermarkPreviewFrame();});
}
function watermarkSettingsChanged(){
  invalidateAllOutputs();
  scheduleWatermarkPreview();
}
async function updateWatermarkLivePreview(token=state.watermarkPreviewToken){
  if(state.toolMode!=='watermark'||!state.files.length)return;
  const index=Number.isInteger(state.selectedIndex)?state.selectedIndex:0;
  const file=state.files[index];if(!file)return;
  try{
    const preview=await renderWatermarkPreview(file,watermarkOptions());
    if(token!==state.watermarkPreviewToken||state.toolMode!=='watermark')return;
    const canvas=$('watermarkLiveCanvas'),ctx=canvas.getContext('2d',{alpha:true});
    canvas.width=preview.width;canvas.height=preview.height;ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(preview.canvas,0,0);
    state.liveWatermarkPreviewIndex=index;state.liveWatermarkPreviewMeta={width:preview.width,height:preview.height,sourceWidth:preview.sourceWidth,sourceHeight:preview.sourceHeight,textMetrics:preview.textMetrics};
    renderComparison();
  }catch(error){
    if(token!==state.watermarkPreviewToken)return;
    console.warn('Watermark live preview failed:',error);
  }
}
function backgroundOptions(){return{engine:'ai',aiThreshold:state.bgAiThreshold/100,aiFeather:state.bgAiFeather/100};}
function backgroundSettingsKey(opts=backgroundOptions()){return JSON.stringify({mode:'remove-bg',engine:'ai',aiThreshold:opts.aiThreshold,aiFeather:opts.aiFeather});}
function syncBackgroundEngineUI(){
  const model=getBackgroundAIState();
  const status=model.ready?t('bgModelLoaded'):model.status==='loading'?t('bgModelLoading'):model.status==='error'?t('bgModelError'):model.cached?t('bgModelCached'):t('bgModelNotLoaded');
  const badge=$('bgEngineBadge');badge.textContent=status;badge.classList.toggle('ready',!!model.ready);
  $('bgAiModelPanel').hidden=!!model.ready;
  $('bgLoadModel').disabled=model.status==='loading';$('bgLoadModel').hidden=model.status==='loading'||(model.cached&&model.status!=='error');
  $('bgLoadModel').textContent=model.status==='loading'?t('bgModelLoadingShort'):model.cached?t('bgLoadCachedModel'):t('bgLoadModel');
  $('bgModelProgress').hidden=model.status!=='loading';
  const pct=Math.max(0,Math.min(100,Number(model.progress)||0));$('bgModelProgressBar').style.width=`${pct}%`;
  const hint=$('bgModelProgressText');
  if(model.status==='error'&&model.message){hint.hidden=false;hint.textContent=`${t('bgModelErrorDetail')} ${model.message}`;}
  else if(model.ready){hint.hidden=true;}
  else{hint.hidden=false;hint.textContent=t(model.cached?'bgModelCachedHint':'bgModelInitialHint');}
  syncDownloadAvailability();
}
async function loadBackgroundModelUI({silent=false}={}){
  try{
    await loadBackgroundAIModel(()=>syncBackgroundEngineUI());
    syncBackgroundEngineUI();if(!silent)toast(t('bgModelReadyToast'));scheduleBackgroundPreview();
  }catch(error){
    syncBackgroundEngineUI();const detail=String(error?.message||error||'Unknown error');$('bgModelProgressText').textContent=`${t('bgModelErrorDetail')} ${detail}`;toast(`${t('bgModelErrorDetail')} ${detail}`);console.warn('Background AI model failed:',error);
  }
}
async function initBackgroundAICacheState(){
  await probeBackgroundAICache();syncBackgroundEngineUI();autoLoadBackgroundModel();
}
// Auto-detect: if the model is already in this browser, load it silently; only show the download button when it is missing.
function autoLoadBackgroundModel(){
  if(state.toolMode!=='remove-bg')return;
  const model=getBackgroundAIState();
  if(model.ready||model.status==='loading'||!model.cached)return;
  loadBackgroundModelUI({silent:true});
}
let backgroundPreviewFrame=0,backgroundPreviewBusy=false,backgroundPreviewQueued=false,backgroundAiRefineTimer=0;
const backgroundInspector={token:0,zoom:1,panX:0,panY:0,pointer:null,baseWidth:0,baseHeight:0};
function setBackgroundBusy(active,text=''){
  const busy=$('backgroundBusy'),label=$('backgroundBusyText');if(!busy)return;
  busy.hidden=!active;if(label&&text)label.textContent=text;
}
function applyBackgroundInspectorTransform(){
  const canvas=$('backgroundInspectCanvas'),viewport=$('backgroundInspectViewport');if(!canvas||!viewport)return;
  const view=viewport.getBoundingClientRect(),baseWidth=backgroundInspector.baseWidth||canvas.clientWidth,baseHeight=backgroundInspector.baseHeight||canvas.clientHeight;
  const maxX=Math.max(0,(baseWidth*backgroundInspector.zoom-view.width)/2),maxY=Math.max(0,(baseHeight*backgroundInspector.zoom-view.height)/2);
  backgroundInspector.panX=Math.max(-maxX,Math.min(maxX,backgroundInspector.panX));backgroundInspector.panY=Math.max(-maxY,Math.min(maxY,backgroundInspector.panY));
  canvas.style.transform=`translate3d(${backgroundInspector.panX}px,${backgroundInspector.panY}px,0) scale(${backgroundInspector.zoom})`;
  viewport.classList.toggle('drag-ready',backgroundInspector.zoom>1);$('backgroundInspectZoomLabel').textContent=`${Math.round(backgroundInspector.zoom*100)}%`;
  document.querySelectorAll('[data-edge-zoom]').forEach(button=>button.classList.toggle('active',Number(button.dataset.edgeZoom)===backgroundInspector.zoom));
}
function setBackgroundInspectorZoom(value){
  const zoom=[1,2,4].includes(Number(value))?Number(value):1;backgroundInspector.zoom=zoom;
  if(zoom===1){backgroundInspector.panX=0;backgroundInspector.panY=0;}applyBackgroundInspectorTransform();
}
function closeBackgroundInspector({restoreFocus=true}={}){
  const modal=$('backgroundInspectModal');if(!modal||modal.hidden)return;
  backgroundInspector.token++;backgroundInspector.pointer=null;backgroundInspector.zoom=1;backgroundInspector.panX=0;backgroundInspector.panY=0;backgroundInspector.baseWidth=0;backgroundInspector.baseHeight=0;
  modal.hidden=true;document.body.classList.remove('edge-inspect-open');$('backgroundInspectViewport')?.classList.remove('dragging','drag-ready');
  if(restoreFocus&&!$('backgroundInspectBtn')?.hidden)$('backgroundInspectBtn').focus();
}
async function openBackgroundInspector(){
  const index=Number.isInteger(state.selectedIndex)?state.selectedIndex:0,file=state.files[index];
  if(state.toolMode!=='remove-bg'||!file||state.bgPreviewIndex!==index||!state.bgPreviewMeta)return;
  const modal=$('backgroundInspectModal'),canvas=$('backgroundInspectCanvas'),busy=$('backgroundInspectBusy');if(!modal||!canvas)return;
  const token=++backgroundInspector.token;backgroundInspector.zoom=1;backgroundInspector.panX=0;backgroundInspector.panY=0;backgroundInspector.baseWidth=0;backgroundInspector.baseHeight=0;
  modal.hidden=false;document.body.classList.add('edge-inspect-open');busy.hidden=false;canvas.width=1;canvas.height=1;canvas.style.transform='none';$('backgroundInspectDimensions').textContent=t('bgInspectBuilding');
  await new Promise(resolve=>requestAnimationFrame(()=>resolve()));
  try{
    const preview=await renderBackgroundRemovalInspection(file,backgroundOptions());
    if(token!==backgroundInspector.token||modal.hidden)return;
    canvas.width=preview.width;canvas.height=preview.height;const ctx=canvas.getContext('2d',{alpha:true});ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(preview.canvas,0,0);
    $('backgroundInspectDimensions').textContent=template('bgInspectDimensions',{width:preview.width,height:preview.height,sourceWidth:preview.sourceWidth,sourceHeight:preview.sourceHeight});busy.hidden=true;
    requestAnimationFrame(()=>{if(token!==backgroundInspector.token||modal.hidden)return;backgroundInspector.baseWidth=canvas.getBoundingClientRect().width;backgroundInspector.baseHeight=canvas.getBoundingClientRect().height;setBackgroundInspectorZoom(2);});
  }catch(error){
    if(token!==backgroundInspector.token)return;busy.hidden=true;toast(template('bgInspectError',{error:String(error?.message||error||'Unknown error')}));closeBackgroundInspector({restoreFocus:true});
  }
}
function onBackgroundInspectPointerDown(event){
  if(backgroundInspector.zoom<=1)return;
  const viewport=$('backgroundInspectViewport');backgroundInspector.pointer={id:event.pointerId,x:event.clientX,y:event.clientY,panX:backgroundInspector.panX,panY:backgroundInspector.panY};viewport.setPointerCapture?.(event.pointerId);viewport.classList.add('dragging');event.preventDefault();
}
function onBackgroundInspectPointerMove(event){
  const pointer=backgroundInspector.pointer;if(!pointer||pointer.id!==event.pointerId)return;
  backgroundInspector.panX=pointer.panX+(event.clientX-pointer.x);backgroundInspector.panY=pointer.panY+(event.clientY-pointer.y);applyBackgroundInspectorTransform();
}
function onBackgroundInspectPointerUp(event){
  if(!backgroundInspector.pointer||backgroundInspector.pointer.id!==event.pointerId)return;
  backgroundInspector.pointer=null;$('backgroundInspectViewport')?.classList.remove('dragging');
}
function clearBackgroundPreview(preserveCanvas=false){
  closeBackgroundInspector({restoreFocus:false});
  state.bgPreviewToken++;backgroundPreviewQueued=false;
  if(backgroundPreviewFrame)cancelAnimationFrame(backgroundPreviewFrame);backgroundPreviewFrame=0;
  if(backgroundAiRefineTimer)clearTimeout(backgroundAiRefineTimer);backgroundAiRefineTimer=0;setBackgroundBusy(false);
  state.bgPreviewIndex=null;state.bgPreviewMeta=null;
  if(!preserveCanvas){const canvas=$('backgroundPreviewCanvas');if(canvas){canvas.width=1;canvas.height=1;}}
}
async function requestBackgroundPreviewFrame(){
  if(backgroundPreviewBusy||!backgroundPreviewQueued)return;
  backgroundPreviewQueued=false;backgroundPreviewBusy=true;
  const token=state.bgPreviewToken;await updateBackgroundPreview(token);backgroundPreviewBusy=false;
  if(backgroundPreviewQueued)scheduleBackgroundPreview(false);
}
function scheduleBackgroundPreview(bumpToken=true){
  if(state.toolMode!=='remove-bg'||!state.files.length)return;
  if(state.bgEngine==='ai'&&!getBackgroundAIState().ready){renderComparison();return;}
  if(bumpToken)state.bgPreviewToken++;
  backgroundPreviewQueued=true;if(backgroundPreviewFrame)return;
  backgroundPreviewFrame=requestAnimationFrame(()=>{backgroundPreviewFrame=0;requestBackgroundPreviewFrame();});
}
async function updateBackgroundPreview(token=state.bgPreviewToken){
  if(state.toolMode!=='remove-bg'||!state.files.length)return;
  if(state.bgEngine==='ai'&&!getBackgroundAIState().ready)return;
  const index=Number.isInteger(state.selectedIndex)?state.selectedIndex:0,file=state.files[index];if(!file)return;
  if(state.bgEngine==='ai')setBackgroundBusy(true,t(hasBackgroundAIMatte(file)?'bgBusyRefine':'bgBusyAnalyze'));
  try{
    const stageBox=$('comparisonStage')?.getBoundingClientRect();const previewSide=Math.max(stageBox?.width||0,stageBox?.height||0)*(window.devicePixelRatio||1);
    const preview=await renderBackgroundRemovalPreview(file,{...backgroundOptions(),previewSide});
    if(token!==state.bgPreviewToken||state.toolMode!=='remove-bg'||index!==state.selectedIndex)return;
    const canvas=$('backgroundPreviewCanvas'),ctx=canvas.getContext('2d',{alpha:true});
    canvas.width=preview.width;canvas.height=preview.height;ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(preview.canvas,0,0);
    state.bgPreviewIndex=index;state.bgPreviewMeta={width:preview.width,height:preview.height,sourceWidth:preview.sourceWidth,sourceHeight:preview.sourceHeight,transparentRatio:preview.mask.transparentRatio??null,engine:state.bgEngine,rawMatteWidth:preview.mask.rawWidth??null,rawMatteHeight:preview.mask.rawHeight??null};
    renderComparison();
  }catch(error){
    if(token!==state.bgPreviewToken)return;
    const detail=String(error?.message||error||'Unknown error');
    console.warn('Background removal preview failed:',error);
    if(state.bgEngine==='ai')$('bgModelProgressText').textContent=`${t('bgPreviewFailed')} ${detail}`;
    toast(`${t('bgPreviewFailed')} ${detail}`);
  }finally{if(token===state.bgPreviewToken)setBackgroundBusy(false);}
}
function cropPreset(){return CROP_PRESETS[state.cropPreset]||CROP_PRESETS['ig-tall'];}
function ensureCropRect(index,width,height,reset=false){
  if(!Number.isInteger(index)||!width||!height)return null;
  state.cropSourceMeta[index]={width,height};
  if(reset||!state.cropRects[index]){
    const preset=cropPreset();
    state.cropRects[index]=defaultCropRect(width,height,preset.width,preset.height);
  }
  return state.cropRects[index];
}
function cropOptions(index=state.selectedIndex??0){
  const preset=cropPreset(),meta=state.cropSourceMeta[index];
  const rect=meta?ensureCropRect(index,meta.width,meta.height):state.cropRects[index]||null;
  return{preset:state.cropPreset,rect:rect?{...rect}:null,width:preset.width,height:preset.height};
}
function cropSettingsKey(value=state.selectedIndex??0){
  const opts=typeof value==='object'&&value?value:cropOptions(value);
  return JSON.stringify({mode:'crop',preset:opts.preset,rect:opts.rect});
}
const CROP_PLATFORM_DEFAULTS={instagram:'ig-tall',x:'x-header',youtube:'youtube-thumb',facebook:'facebook-cover',linkedin:'linkedin-cover',threads:'threads-portrait',tiktok:'tiktok-vertical',pinterest:'pinterest-pin'};
function setCropPlatform(platform){
  if(!CROP_PLATFORM_DEFAULTS[platform])return;
  const changed=state.cropPlatform!==platform;state.cropPlatform=platform;
  document.querySelectorAll('#cropPlatformButtons [data-crop-platform]').forEach(button=>button.classList.toggle('active',button.dataset.cropPlatform===platform));
  const presetButtons=[...document.querySelectorAll('#cropPresetGrid [data-crop-platform]')];presetButtons.forEach(button=>{button.hidden=button.dataset.cropPlatform!==platform;});
  $('cropPresetGrid').classList.toggle('single',presetButtons.filter(button=>button.dataset.cropPlatform===platform).length===1);
  const current=document.querySelector(`#cropPresetGrid [data-crop-preset="${state.cropPreset}"]`);
  if(changed||!current||current.dataset.cropPlatform!==platform)setCropPreset(CROP_PLATFORM_DEFAULTS[platform]);
}
function invalidateCropResult(index){
  bumpOutputGeneration();
  const result=state.results[index];if(result?.previewUrl)URL.revokeObjectURL(result.previewUrl);
  state.results[index]=null;state.errors[index]=null;state.processKeys[index]=null;state.resultOptions[index]=null;syncDownloadAvailability();
}
function setCropPreset(preset){
  if(!CROP_PRESETS[preset])return;
  const changed=state.cropPreset!==preset;state.cropPreset=preset;
  document.querySelectorAll('#cropPresetGrid [data-crop-preset]').forEach(button=>button.classList.toggle('active',button.dataset.cropPreset===preset));
  if(!changed)return;
  bumpOutputGeneration();
  state.cropRects=state.cropRects.map(()=>null);
  state.files.forEach((_,index)=>{if(state.results[index]?.operation==='crop'||state.processKeys[index]?.includes('"mode":"crop"'))invalidateCropResult(index);});
  if(state.files.length){renderCards();requestCropOverlayRender();}
}
function resetCropFrame(){
  const index=state.selectedIndex??0,meta=state.cropSourceMeta[index];if(!meta)return;
  ensureCropRect(index,meta.width,meta.height,true);invalidateCropResult(index);renderCard(index);updateResultsSummary();requestCropOverlayRender();
}
let cropOverlayFrame=0,cropPointer=null;
function clearCropEditor(preserveCanvas=false){
  cropPointer=null;
  if(cropOverlayFrame){cancelAnimationFrame(cropOverlayFrame);cropOverlayFrame=0;}
  if(!preserveCanvas){const canvas=$('cropOverlayCanvas');if(canvas){canvas.width=1;canvas.height=1;}}
}
function requestCropOverlayRender(){
  if(cropOverlayFrame)return;
  cropOverlayFrame=requestAnimationFrame(()=>{cropOverlayFrame=0;renderCropOverlay();});
}
function cropCanvasMetrics(canvas){
  const rect=canvas.getBoundingClientRect(),dpr=Math.min(2,window.devicePixelRatio||1);
  const width=Math.max(1,Math.round(rect.width)),height=Math.max(1,Math.round(rect.height));
  const pixelWidth=Math.max(1,Math.round(width*dpr)),pixelHeight=Math.max(1,Math.round(height*dpr));
  if(canvas.width!==pixelWidth)canvas.width=pixelWidth;if(canvas.height!==pixelHeight)canvas.height=pixelHeight;
  return{rect,width,height,dpr};
}
function renderCropOverlay(){
  const canvas=$('cropOverlayCanvas');if(!canvas||state.toolMode!=='crop'||!state.files.length||canvas.hidden)return;
  const index=state.selectedIndex??0,meta=state.cropSourceMeta[index];if(!meta)return;
  const crop=ensureCropRect(index,meta.width,meta.height),m=cropCanvasMetrics(canvas),ctx=canvas.getContext('2d',{alpha:true});
  ctx.setTransform(m.dpr,0,0,m.dpr,0,0);ctx.clearRect(0,0,m.width,m.height);
  const x=crop.x*m.width,y=crop.y*m.height,w=crop.w*m.width,h=crop.h*m.height;
  ctx.fillStyle='rgba(10,20,38,.48)';ctx.fillRect(0,0,m.width,m.height);ctx.clearRect(x,y,w,h);
  ctx.save();ctx.strokeStyle='rgba(255,255,255,.98)';ctx.lineWidth=2;ctx.strokeRect(x+1,y+1,Math.max(0,w-2),Math.max(0,h-2));
  ctx.strokeStyle='rgba(255,255,255,.52)';ctx.lineWidth=1;
  for(const f of [1/3,2/3]){ctx.beginPath();ctx.moveTo(x+w*f,y);ctx.lineTo(x+w*f,y+h);ctx.stroke();ctx.beginPath();ctx.moveTo(x,y+h*f);ctx.lineTo(x+w,y+h*f);ctx.stroke();}
  const handle=Math.max(8,Math.min(12,Math.min(m.width,m.height)*.025));ctx.fillStyle='#fff';ctx.strokeStyle='#1675ff';ctx.lineWidth=2;
  [[x,y],[x+w,y],[x,y+h],[x+w,y+h]].forEach(([hx,hy])=>{const px=Math.max(handle/2,Math.min(m.width-handle/2,hx)),py=Math.max(handle/2,Math.min(m.height-handle/2,hy));ctx.beginPath();ctx.roundRect(px-handle/2,py-handle/2,handle,handle,2);ctx.fill();ctx.stroke();});ctx.restore();
}
function cropPoint(event){
  const rect=$('cropOverlayCanvas').getBoundingClientRect();
  return{x:Math.max(0,Math.min(1,(event.clientX-rect.left)/Math.max(1,rect.width))),y:Math.max(0,Math.min(1,(event.clientY-rect.top)/Math.max(1,rect.height))),rect};
}
function cropHandle(point,crop){
  if(!crop)return null;const tx=16/Math.max(1,point.rect.width),ty=16/Math.max(1,point.rect.height);
  const corners={nw:[crop.x,crop.y],ne:[crop.x+crop.w,crop.y],sw:[crop.x,crop.y+crop.h],se:[crop.x+crop.w,crop.y+crop.h]};
  for(const [name,[x,y]] of Object.entries(corners)){const hx=Math.max(tx/2,Math.min(1-tx/2,x)),hy=Math.max(ty/2,Math.min(1-ty/2,y));if(Math.abs(point.x-hx)<=tx&&Math.abs(point.y-hy)<=ty)return name;}
  return null;
}
function cropContains(point,crop){return!!crop&&point.x>=crop.x&&point.x<=crop.x+crop.w&&point.y>=crop.y&&point.y<=crop.y+crop.h;}
function cropCursor(handle){return handle==='nw'||handle==='se'?'nwse-resize':'nesw-resize';}
function updateCropCursor(event){
  const canvas=$('cropOverlayCanvas');if(!canvas||state.toolMode!=='crop'||!state.files.length)return;
  if(cropPointer){canvas.style.cursor=cropPointer.action==='move'?'grabbing':cropCursor(cropPointer.handle);return;}
  const point=cropPoint(event),crop=state.cropRects[state.selectedIndex??0],handle=cropHandle(point,crop);
  canvas.style.cursor=handle?cropCursor(handle):cropContains(point,crop)?'grab':'default';
}
function resizeCropRect(pointer,point){
  const index=pointer.index,meta=state.cropSourceMeta[index],preset=cropPreset(),origin=pointer.origin,handle=pointer.handle;
  if(!meta)return origin;
  const normalizedRatio=(preset.width/preset.height)*(meta.height/meta.width);
  const anchorX=handle.includes('w')?origin.x+origin.w:origin.x,anchorY=handle.includes('n')?origin.y+origin.h:origin.y;
  const sx=handle.includes('w')?-1:1,sy=handle.includes('n')?-1:1;
  const rawW=Math.abs(point.x-anchorX),rawH=Math.abs(point.y-anchorY),wanted=(rawW+rawH*normalizedRatio)/2;
  const maxW=Math.min(sx>0?1-anchorX:anchorX,(sy>0?1-anchorY:anchorY)*normalizedRatio);
  const minW=Math.min(maxW,Math.max(.04,.04*normalizedRatio));
  const w=Math.max(minW,Math.min(maxW,wanted)),h=w/normalizedRatio;
  return{x:sx>0?anchorX:anchorX-w,y:sy>0?anchorY:anchorY-h,w,h};
}
function onCropPointerDown(event){
  if(state.toolMode!=='crop'||!state.files.length||state.busy)return;
  const canvas=$('cropOverlayCanvas'),index=state.selectedIndex??0,meta=state.cropSourceMeta[index];if(!meta)return;
  const crop=ensureCropRect(index,meta.width,meta.height),point=cropPoint(event),handle=cropHandle(point,crop);
  if(!handle&&!cropContains(point,crop))return;
  event.preventDefault();canvas.setPointerCapture?.(event.pointerId);
  cropPointer={action:handle?'resize':'move',handle,index,start:point,origin:{...crop},before:{...crop},pointerId:event.pointerId};
  canvas.style.cursor=handle?cropCursor(handle):'grabbing';
}
function onCropPointerMove(event){
  if(!cropPointer||event.pointerId!==cropPointer.pointerId){updateCropCursor(event);return;}
  event.preventDefault();const point=cropPoint(event),pointer=cropPointer;
  if(pointer.action==='move'){
    const dx=point.x-pointer.start.x,dy=point.y-pointer.start.y,o=pointer.origin;
    state.cropRects[pointer.index]={...o,x:Math.max(0,Math.min(1-o.w,o.x+dx)),y:Math.max(0,Math.min(1-o.h,o.y+dy))};
  }else state.cropRects[pointer.index]=resizeCropRect(pointer,point);
  requestCropOverlayRender();updateCropCursor(event);
}
function onCropPointerUp(event){
  if(!cropPointer||event.pointerId!==cropPointer.pointerId)return;
  const canvas=$('cropOverlayCanvas'),pointer=cropPointer;cropPointer=null;canvas.releasePointerCapture?.(event.pointerId);
  const changed=JSON.stringify(pointer.before)!==JSON.stringify(state.cropRects[pointer.index]);
  if(changed){invalidateCropResult(pointer.index);renderCard(pointer.index);updateResultsSummary();}
  requestCropOverlayRender();updateCropCursor(event);
}

function updateToolModeUI(){
  const isCompress=state.toolMode==='compress',isWatermark=state.toolMode==='watermark',isRedact=state.toolMode==='redact',isCrop=state.toolMode==='crop',isBackground=state.toolMode==='remove-bg',isVector=state.toolMode==='vectorize';
  $('compressSettings').hidden=!isCompress;$('watermarkSettings').hidden=!isWatermark;$('redactSettings').hidden=!isRedact;$('cropSettings').hidden=!isCrop;$('backgroundSettings').hidden=!isBackground;$('vectorSettings').hidden=!isVector;
  $('gateBadge').hidden=!isCompress||state.compressionMode==='convert';
  $('specLabel').textContent=isVector?'SVG Pro':t(isWatermark?'watermarkSettingsLabel':isRedact?'redactSettingsLabel':isCrop?'cropSettingsLabel':isBackground?'bgSettingsLabel':'outputSpec');
  document.querySelector('#processBtn b').textContent=isVector?t('vectorProcessButton'):t(isWatermark?'watermarkProcessButton':isRedact?'redactProcessButton':isCrop?'cropProcessButton':isBackground?'bgProcessButton':state.compressionMode==='convert'?'convertProcessButton':'processButton');
  document.querySelectorAll('#toolModeSwitch [data-tool-mode]').forEach(b=>b.classList.toggle('active',b.dataset.toolMode===state.toolMode));
  const activeMore=isCompress?'compressMoreSettings':isWatermark?'watermarkMoreSettings':isRedact?'redactMoreSettings':null;
  syncMoreSettings(activeMore);
  document.querySelectorAll('.more-tool-section').forEach(section=>section.hidden=section.id!==activeMore);
  if(isCompress)$('compressMoreSettings').hidden=false;
  if(isWatermark)$('watermarkMoreSettings').hidden=false;
  if(isRedact)$('redactMoreSettings').hidden=false;
  if(isCompress)syncCompressionModeUI();
  if(isBackground)autoLoadBackgroundModel();
  $('cropReset').hidden=!isCrop||!state.files.length;
  syncDownloadAvailability();
}
function syncMoreSettings(activeMore=state.toolMode==='compress'?'compressMoreSettings':state.toolMode==='watermark'?'watermarkMoreSettings':state.toolMode==='redact'?'redactMoreSettings':null){
  const more=$('moreSettings');if(!more)return;
  more.hidden=!activeMore||!state.files.length;
  $('app')?.classList.toggle('has-files',!!state.files.length);
  const cr=$('cropReset');if(cr)cr.hidden=state.toolMode!=='crop'||!state.files.length;
}
function syncCompressionModeUI(){
  const convert=state.compressionMode==='convert';
  document.querySelectorAll('#compressModeSwitch [data-compress-mode]').forEach(button=>button.classList.toggle('active',button.dataset.compressMode===state.compressionMode));
  $('compressTargetSettings').hidden=convert;$('gateBadge').hidden=state.toolMode!=='compress'||convert;
  if(state.toolMode==='compress')document.querySelector('#processBtn b').textContent=t(convert?'convertProcessButton':'processButton');
  syncDownloadAvailability();
}
function setCompressionMode(mode){
  if(!['limit','convert'].includes(mode)||state.compressionMode===mode)return;
  state.compressionMode=mode;invalidateAllOutputs();syncCompressionModeUI();updateQueue();renderComparison();
}
function initFormatCapabilities(){
  const avif=$('formatButtons')?.querySelector('[data-format-capability="avif"]');if(!avif)return;
  // Do not initialize the AVIF WASM encoder during default startup. The real
  // encoder is loaded and validated only when AVIF output is requested.
  const supported=typeof WebAssembly==='object';
  avif.disabled=!supported;avif.classList.toggle('unsupported',!supported);avif.title=supported?'':t('formatUnavailable');
}
function setToolMode(mode){
  if(!['compress','watermark','redact','crop','remove-bg','vectorize'].includes(mode)||state.toolMode===mode||state.busy)return;
  resetAll();clearWatermarkImage();state.toolMode=mode;state.redactSelected=null;updateToolModeUI();applyPageCopy();updateQueue();
}
function setWatermarkPanel(panel){
  if(!['text','image'].includes(panel))return;
  state.watermarkPanel=panel;
  document.querySelectorAll('#watermarkSubtoolSwitch [data-watermark-panel]').forEach(button=>{
    const active=button.dataset.watermarkPanel===panel;
    button.classList.toggle('active',active);button.setAttribute('aria-selected',String(active));
  });
  // Keep both watermark columns visible in the drawer. The tab buttons remain as a compact focus cue,
  // but switching them must not hide the other configuration surface.
  document.querySelectorAll('[data-watermark-panel-content]').forEach(section=>section.hidden=false);
  closeColorPicker();
}
function updateWatermarkStateIndicators(){
  const textActive=!!$('watermarkText')?.value.trim();
  $('textWatermarkState')?.classList.toggle('configured',textActive);
  $('imageWatermarkState')?.classList.toggle('configured',!!state.watermarkImageFile);
}
let watermarkColorPicker=null,redactColorPicker=null;
function setWatermarkColor(color){return watermarkColorPicker?.setColor(color,true)??false;}
function closeColorPicker(){watermarkColorPicker?.close();redactColorPicker?.close();}
function setWatermarkTextAlign(align){
  if(!['left','center','right'].includes(align)||state.watermarkTextAlign===align)return;
  state.watermarkTextAlign=align;
  document.querySelectorAll('#watermarkAlignButtons [data-align]').forEach(button=>button.classList.toggle('active',button.dataset.align===align));
  watermarkSettingsChanged();
}
function setWatermarkPosition(position){
  if(state.watermarkPosition===position)return;
  state.watermarkPosition=position;
  document.querySelectorAll('#watermarkPositions [data-position]').forEach(b=>b.classList.toggle('active',b.dataset.position===position));
  positionPickers.find(p=>p.popover.id==='watermarkPositions')?.syncSelected();
  watermarkSettingsChanged();
}
function setWatermarkImagePosition(position){
  if(state.watermarkImagePosition===position)return;
  state.watermarkImagePosition=position;
  document.querySelectorAll('#watermarkImagePositions [data-position]').forEach(b=>b.classList.toggle('active',b.dataset.position===position));
  positionPickers.find(p=>p.popover.id==='watermarkImagePositions')?.syncSelected();
  watermarkSettingsChanged();
}
function currentDateStamp(){
  const d=new Date();return `${d.getFullYear()}/${String(d.getMonth()+1).padStart(2,'0')}/${String(d.getDate()).padStart(2,'0')}`;
}
function applyWatermarkPreset(name){
  const key={bank:'watermarkPresetBankText',job:'watermarkPresetJobText',rent:'watermarkPresetRentText',card:'watermarkPresetCardText'}[name];if(!key)return;
  $('watermarkText').value=template(key,{date:currentDateStamp()});updateWatermarkStateIndicators();watermarkSettingsChanged();
}
let watermarkImageVersion=0;
function clearWatermarkImage(){
  watermarkImageVersion++;
  if(state.watermarkImageFile)clearWatermarkCache(state.watermarkImageFile);
  if(state.watermarkImagePreviewUrl)URL.revokeObjectURL(state.watermarkImagePreviewUrl);
  state.watermarkImageFile=null;state.watermarkImagePreviewUrl=null;
  if($('watermarkImageInput'))$('watermarkImageInput').value='';
  if($('watermarkImageInfo'))$('watermarkImageInfo').hidden=true;
  if($('watermarkImageThumb'))$('watermarkImageThumb').removeAttribute('src');
  if($('watermarkImageName'))$('watermarkImageName').textContent='';
  updateWatermarkStateIndicators();watermarkSettingsChanged();
}
async function setWatermarkImage(file){
  if(!isImageFile(file))return;
  const version=++watermarkImageVersion;
  try{
    const source=await browserImageSource(file);
    if(version!==watermarkImageVersion)return;
    if(state.watermarkImageFile)clearWatermarkCache(state.watermarkImageFile);
    if(state.watermarkImagePreviewUrl)URL.revokeObjectURL(state.watermarkImagePreviewUrl);
    state.watermarkImageFile=file;state.watermarkImagePreviewUrl=URL.createObjectURL(source);
    $('watermarkImageThumb').src=state.watermarkImagePreviewUrl;$('watermarkImageName').textContent=file.name;$('watermarkImageInfo').hidden=false;
    updateWatermarkStateIndicators();watermarkSettingsChanged();
  }catch(error){if(version===watermarkImageVersion)toast(errorReason(error));}
}

function redactRegionsFor(index){
  if(!state.redactRegions[index])state.redactRegions[index]=[];
  return state.redactRegions[index];
}
function redactHistoryFor(index){
  if(!state.redactHistory[index])state.redactHistory[index]={undo:[],redo:[]};
  return state.redactHistory[index];
}
function cloneRegions(regions){return regions.map(region=>({...region}));}
function redactSettingsKey(index){return JSON.stringify({mode:'redact',regions:redactRegionsFor(index)});}
function invalidateRedactResult(index){
  bumpOutputGeneration();
  const result=state.results[index];if(result?.previewUrl)URL.revokeObjectURL(result.previewUrl);
  state.results[index]=null;state.errors[index]=null;state.processKeys[index]=null;state.resultOptions[index]=null;state.redactView=state.redactView==='compare'?'edit':state.redactView;syncDownloadAvailability();scheduleAutoProcess();
}
function syncRedactViewSwitch(resultCurrent=false){
  const root=$('redactViewSwitch');if(!root)return;
  root.hidden=state.toolMode!=='redact'||!resultCurrent;
  root.querySelectorAll('[data-redact-view]').forEach(button=>{button.classList.toggle('active',button.dataset.redactView===state.redactView);button.disabled=button.dataset.redactView==='compare'&&!resultCurrent;});
}
function setRedactView(view){
  if(!['edit','compare'].includes(view))return;
  const index=state.selectedIndex??0,result=state.results[index],current=result?.operation==='redact'&&state.processKeys[index]===redactSettingsKey(index);
  if(view==='compare'&&!current)return;
  if(state.redactView===view){syncRedactViewSwitch(current);return;}
  state.redactView=view;syncRedactViewSwitch(current);renderComparison();
  if(view==='edit')scheduleRedactPreview(0,true,true);
}
function redactModeLabel(mode){
  return t(mode==='blur'?'redactBlur':mode==='block'?'redactBlock':'redactPixelate');
}
function renderRedactLayers(){
  const list=$('redactLayerList');if(!list)return;
  if(!state.files.length||state.selectedIndex===null){list.innerHTML=`<div class="redact-layer-empty">${escapeHtml(t('redactLayerEmpty'))}</div>`;return;}
  const regions=redactRegionsFor(state.selectedIndex);
  if(!regions.length){list.innerHTML=`<div class="redact-layer-empty">${escapeHtml(t('redactLayerEmpty'))}</div>`;return;}
  list.innerHTML=regions.map((region,i)=>{
    const selected=i===state.redactSelected,detail=region.mode==='block'?(region.color||'#111827').toUpperCase():`${Math.round(region.strength||45)}%`;
    const swatchStyle=region.mode==='block'?` style="--layer-color:${escapeHtml(region.color||'#111827')}"`:'';
    return `<div class="redact-layer-row${selected?' selected':''}" data-redact-layer-row="${i}"><button type="button" class="redact-layer-main" data-redact-layer-index="${i}" aria-pressed="${selected}"><span class="redact-layer-swatch ${region.mode}"${swatchStyle}></span><span class="redact-layer-copy"><b>${escapeHtml(t('redactLayer'))} ${i+1}</b><small><span data-redact-layer-type>${escapeHtml(redactModeLabel(region.mode))}</span> · <span data-redact-layer-detail>${escapeHtml(detail)}</span></small></span></button><button type="button" class="redact-layer-remove" data-redact-layer-delete="${i}" aria-label="${escapeHtml(t('deleteRegion'))}" title="${escapeHtml(t('deleteRegion'))}">×</button></div>`;
  }).join('');
}
function updateRedactLayerSelection(){
  document.querySelectorAll('#redactLayerList [data-redact-layer-row]').forEach(row=>{
    const index=Number(row.dataset.redactLayerRow),selected=index===state.redactSelected;
    row.classList.toggle('selected',selected);
    row.querySelector('[data-redact-layer-index]')?.setAttribute('aria-pressed',String(selected));
  });
}
function updateRedactLayerDetail(index){
  const row=document.querySelector(`#redactLayerList [data-redact-layer-row="${index}"]`),region=state.selectedIndex===null?null:redactRegionsFor(state.selectedIndex)[index];
  if(!row||!region)return;
  const type=row.querySelector('[data-redact-layer-type]'),detail=row.querySelector('[data-redact-layer-detail]'),swatch=row.querySelector('.redact-layer-swatch');
  if(type)type.textContent=redactModeLabel(region.mode);
  if(detail)detail.textContent=region.mode==='block'?(region.color||'#111827').toUpperCase():`${Math.round(region.strength||45)}%`;
  if(swatch){swatch.className=`redact-layer-swatch ${region.mode}`;swatch.style.setProperty('--layer-color',region.color||'#111827');}
}
function updateRedactActions(renderLayers=true){
  if(!state.files.length||state.selectedIndex===null){
    $('redactRegionCount').textContent='0';$('redactToolbarRegionCount').textContent='0';$('redactUndo').disabled=true;$('redactRedo').disabled=true;$('redactDelete').disabled=true;if(renderLayers)renderRedactLayers();else updateRedactLayerSelection();return;
  }
  const index=state.selectedIndex,regions=redactRegionsFor(index),history=redactHistoryFor(index);
  $('redactRegionCount').textContent=String(regions.length);$('redactToolbarRegionCount').textContent=String(regions.length);
  $('redactUndo').disabled=!history.undo.length;
  $('redactRedo').disabled=!history.redo.length;
  $('redactDelete').disabled=state.redactSelected===null||!regions[state.redactSelected];
  if(renderLayers)renderRedactLayers();else updateRedactLayerSelection();
}
function setRedactMode(mode){
  if(!['pixelate','blur','block'].includes(mode))return;
  state.redactMode=mode;
  document.querySelectorAll('#redactModeButtons [data-redact-mode]').forEach(button=>button.classList.toggle('active',button.dataset.redactMode===mode));
  $('redactStrengthWrap').hidden=mode==='block';$('redactColorWrap').hidden=mode!=='block';
}
let redactStrengthEdit=null;
function beginRedactStrengthEdit(){
  if(redactStrengthEdit||state.selectedIndex===null||state.redactSelected===null)return;
  const region=redactRegionsFor(state.selectedIndex)[state.redactSelected];
  if(!region||region.mode==='block')return;
  redactStrengthEdit={index:state.selectedIndex,before:cloneRegions(redactRegionsFor(state.selectedIndex))};
}
function setRedactStrength(value,applySelected=true){
  state.redactStrength=Math.max(1,Math.min(100,Number(value)||45));
  const input=$('redactStrength');input.value=String(state.redactStrength);$('redactStrengthValue').textContent=`${state.redactStrength}%`;syncRangeVisual(input);
  if(!applySelected||state.selectedIndex===null||state.redactSelected===null)return;
  const region=redactRegionsFor(state.selectedIndex)[state.redactSelected];
  if(!region||region.mode==='block'||region.strength===state.redactStrength)return;
  beginRedactStrengthEdit();region.strength=state.redactStrength;invalidateRedactResult(state.selectedIndex);updateRedactLayerDetail(state.redactSelected);
}
function finishRedactStrengthEdit(){
  if(!redactStrengthEdit)return;
  const edit=redactStrengthEdit;redactStrengthEdit=null;
  if(JSON.stringify(edit.before)!==JSON.stringify(redactRegionsFor(edit.index)))commitRedactHistory(edit.index,edit.before);
}
function syncRedactControlsFromRegion(region){
  if(!region)return;
  setRedactMode(region.mode||'pixelate');
  if(region.mode!=='block')setRedactStrength(region.strength||45,false);
  if(region.color){state.redactColor=region.color;redactColorPicker?.setColor(region.color,false);}
}
function currentRedactStyle(){
  return{mode:state.redactMode,strength:state.redactStrength,color:state.redactColor};
}
function commitRedactHistory(index,before){
  const history=redactHistoryFor(index);
  history.undo.push(cloneRegions(before));
  if(history.undo.length>60)history.undo.shift();
  history.redo=[];
  invalidateRedactResult(index);updateRedactActions();renderCard(index);updateResultsSummary();requestRedactOverlayRender();scheduleRedactPreview(0,true,true);
}
function undoRedact(){
  const index=state.selectedIndex??0,history=redactHistoryFor(index);
  if(!history.undo.length)return;
  history.redo.push(cloneRegions(redactRegionsFor(index)));
  state.redactRegions[index]=history.undo.pop();state.redactSelected=null;
  invalidateRedactResult(index);updateRedactActions();renderCard(index);updateResultsSummary();requestRedactOverlayRender();scheduleRedactPreview(0,true,true);
}
function redoRedact(){
  const index=state.selectedIndex??0,history=redactHistoryFor(index);
  if(!history.redo.length)return;
  history.undo.push(cloneRegions(redactRegionsFor(index)));
  state.redactRegions[index]=history.redo.pop();state.redactSelected=null;
  invalidateRedactResult(index);updateRedactActions();renderCard(index);updateResultsSummary();requestRedactOverlayRender();scheduleRedactPreview(0,true,true);
}
function deleteRedactRegion(){
  const index=state.selectedIndex??0,regions=redactRegionsFor(index),selected=state.redactSelected;
  if(selected===null||!regions[selected])return;
  const before=cloneRegions(regions);regions.splice(selected,1);state.redactSelected=null;commitRedactHistory(index,before);
}
function selectRedactLayer(layerIndex){
  if(state.selectedIndex===null)return;
  const regions=redactRegionsFor(state.selectedIndex);if(!regions[layerIndex])return;
  state.redactSelected=layerIndex;syncRedactControlsFromRegion(regions[layerIndex]);updateRedactActions(false);renderRedactOverlay();
}
function deleteRedactLayer(layerIndex){
  if(state.selectedIndex===null)return;
  const regions=redactRegionsFor(state.selectedIndex);if(!regions[layerIndex])return;
  state.redactSelected=layerIndex;deleteRedactRegion();
}
let redactPreviewTimer=0,redactPreviewBusy=false,redactPreviewQueued=false,redactPreviewForceAfterBusy=false;
function clearRedactPreview(preserveCanvas=false){
  state.redactPreviewToken++;redactPreviewQueued=false;redactPreviewForceAfterBusy=false;
  if(redactPreviewTimer)clearTimeout(redactPreviewTimer);redactPreviewTimer=0;
  state.redactPreviewIndex=null;state.redactPreviewMeta=null;state.redactSelected=null;redactPointer=null;redactStrengthEdit=null;
  const canvas=$('redactCanvas'),overlay=$('redactOverlayCanvas');
  if(!preserveCanvas&&canvas){canvas.width=1;canvas.height=1;}
  if(!preserveCanvas&&overlay){overlay.width=1;overlay.height=1;}
  if(overlay)overlay.style.cursor='crosshair';
}
async function requestRedactPreviewFrame(){
  if(redactPreviewBusy||!redactPreviewQueued)return;
  redactPreviewQueued=false;redactPreviewBusy=true;
  const token=state.redactPreviewToken;
  await updateRedactPreview(token);
  redactPreviewBusy=false;
  if(redactPreviewQueued){
    const force=redactPreviewForceAfterBusy;redactPreviewForceAfterBusy=false;
    scheduleRedactPreview(force?0:85,false,force);
  }
}
function scheduleRedactPreview(delay=85,bumpToken=true,force=false){
  if(state.toolMode!=='redact'||!state.files.length)return;
  if(bumpToken)state.redactPreviewToken++;
  redactPreviewQueued=true;
  if(force){
    redactPreviewForceAfterBusy=true;
    if(redactPreviewTimer){clearTimeout(redactPreviewTimer);redactPreviewTimer=0;}
    if(!redactPreviewBusy)redactPreviewTimer=setTimeout(()=>{redactPreviewTimer=0;redactPreviewForceAfterBusy=false;requestRedactPreviewFrame();},0);
    return;
  }
  if(redactPreviewBusy||redactPreviewTimer)return;
  redactPreviewTimer=setTimeout(()=>{redactPreviewTimer=0;requestRedactPreviewFrame();},delay);
}
function drawRedactSelection(canvas,index){
  const region=redactRegionsFor(index)[state.redactSelected];if(!region)return;
  const ctx=canvas.getContext('2d'),x=region.x*canvas.width,y=region.y*canvas.height,w=region.w*canvas.width,h=region.h*canvas.height;
  const handle=Math.max(10,Math.min(16,Math.round(Math.min(canvas.width,canvas.height)*.02)));
  ctx.save();ctx.strokeStyle='#1675ff';ctx.lineWidth=Math.max(2,canvas.width/500);ctx.setLineDash([8,5]);ctx.strokeRect(x,y,w,h);ctx.setLineDash([]);
  ctx.fillStyle='#fff';ctx.strokeStyle='#1675ff';ctx.lineWidth=Math.max(2,canvas.width/600);
  [[x,y],[x+w,y],[x,y+h],[x+w,y+h]].forEach(([hx,hy])=>{ctx.beginPath();ctx.rect(hx-handle/2,hy-handle/2,handle,handle);ctx.fill();ctx.stroke();});
  ctx.restore();
}
let redactOverlayFrame=0;
const redactClean={file:null,canvas:null,pending:null};
function ensureRedactClean(file){
  if(redactClean.file===file&&(redactClean.canvas||redactClean.pending))return redactClean.pending||Promise.resolve(redactClean.canvas);
  redactClean.file=file;redactClean.canvas=null;
  redactClean.pending=renderRedactPreview(file,[],1200).then(p=>{if(redactClean.file===file){redactClean.canvas=p.canvas;redactClean.pending=null;}return p.canvas;}).catch(()=>{if(redactClean.file===file)redactClean.pending=null;return null;});
  return redactClean.pending;
}
let redactLiveBase=null,redactLiveHold=false;
function buildRedactLiveBase(index,skip){
  const clean=redactClean.file===state.files[index]?redactClean.canvas:null;if(!clean)return null;
  const c=document.createElement('canvas');c.width=clean.width;c.height=clean.height;
  const ctx=c.getContext('2d',{alpha:true});ctx.drawImage(clean,0,0);
  redactRegionsFor(index).forEach((r,i)=>{if(i!==skip&&r.w>0&&r.h>0)paintRedactRegion(ctx,c,r);});
  return c;
}
function requestRedactOverlayRender(){
  if(redactOverlayFrame)return;
  redactOverlayFrame=requestAnimationFrame(()=>{redactOverlayFrame=0;renderRedactOverlay();});
}
function renderRedactOverlay(){
  const overlay=$('redactOverlayCanvas'),effect=$('redactCanvas');
  if(!overlay||!effect||state.toolMode!=='redact'||!state.files.length)return;
  const width=Math.max(1,effect.width||state.redactPreviewMeta?.width||1),height=Math.max(1,effect.height||state.redactPreviewMeta?.height||1);
  if(overlay.width!==width)overlay.width=width;if(overlay.height!==height)overlay.height=height;
  const ctx=overlay.getContext('2d',{alpha:true});ctx.clearRect(0,0,overlay.width,overlay.height);
  const index=state.selectedIndex??0;
  if((redactPointer||redactLiveHold)&&redactLiveBase){
    ctx.drawImage(redactLiveBase,0,0,overlay.width,overlay.height);
    const active=state.redactSelected===null?null:redactRegionsFor(index)[state.redactSelected];
    if(active&&active.w>0&&active.h>0)paintRedactRegion(ctx,overlay,active);
  }
  drawRedactSelection(overlay,index);
}
async function updateRedactPreview(token=state.redactPreviewToken){
  if(state.toolMode!=='redact'||!state.files.length)return;
  const index=Number.isInteger(state.selectedIndex)?state.selectedIndex:0,file=state.files[index];if(!file)return;
  try{
    ensureRedactClean(file);const preview=await renderRedactPreview(file,cloneRegions(redactRegionsFor(index)),1200);
    if(token!==state.redactPreviewToken||state.toolMode!=='redact'||index!==state.selectedIndex)return;
    const canvas=$('redactCanvas'),ctx=canvas.getContext('2d',{alpha:true});
    canvas.width=preview.width;canvas.height=preview.height;ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(preview.canvas,0,0);
    state.redactPreviewIndex=index;state.redactPreviewMeta={width:preview.width,height:preview.height,sourceWidth:preview.sourceWidth,sourceHeight:preview.sourceHeight};
    if(!redactPointer){redactLiveHold=false;redactLiveBase=null;}updateRedactActions(false);renderComparison();requestRedactOverlayRender();
  }catch(error){
    if(token!==state.redactPreviewToken)return;
    console.warn('Redact live preview failed:',error);
  }
}
function redactPoint(event){
  const rect=$('redactOverlayCanvas').getBoundingClientRect();
  return{x:Math.max(0,Math.min(1,(event.clientX-rect.left)/rect.width)),y:Math.max(0,Math.min(1,(event.clientY-rect.top)/rect.height)),rect};
}
function redactRegionFromPoints(a,b){
  return{x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),w:Math.abs(b.x-a.x),h:Math.abs(b.y-a.y),...currentRedactStyle()};
}
function redactHitRegion(point,regions){
  for(let i=regions.length-1;i>=0;i--){const r=regions[i];if(point.x>=r.x&&point.x<=r.x+r.w&&point.y>=r.y&&point.y<=r.y+r.h)return i;}
  return-1;
}
function redactHandle(point,region,rect){
  if(!region)return null;
  const tx=16/Math.max(1,rect.width),ty=16/Math.max(1,rect.height);
  const corners={nw:[region.x,region.y],ne:[region.x+region.w,region.y],sw:[region.x,region.y+region.h],se:[region.x+region.w,region.y+region.h]};
  for(const [name,[x,y]]of Object.entries(corners))if(Math.abs(point.x-x)<=tx&&Math.abs(point.y-y)<=ty)return name;
  return null;
}
function redactCursorForHandle(handle){return handle==='nw'||handle==='se'?'nwse-resize':'nesw-resize';}
function updateRedactCursor(event){
  const canvas=$('redactOverlayCanvas');if(!canvas||state.toolMode!=='redact'||!state.files.length)return;
  if(redactPointer){
    canvas.style.cursor=redactPointer.action==='resize'?redactCursorForHandle(redactPointer.handle):redactPointer.action==='move'?'grabbing':'crosshair';return;
  }
  const point=redactPoint(event),regions=redactRegionsFor(state.selectedIndex??0),selected=state.redactSelected===null?null:regions[state.redactSelected],handle=redactHandle(point,selected,point.rect);
  if(handle){canvas.style.cursor=redactCursorForHandle(handle);return;}
  canvas.style.cursor=redactHitRegion(point,regions)>=0?'grab':'crosshair';
}
let redactPointer=null;
function onRedactPointerDown(event){
  if(state.toolMode!=='redact'||!state.files.length)return;
  const overlay=$('redactOverlayCanvas');event.preventDefault();overlay.setPointerCapture?.(event.pointerId);
  const index=state.selectedIndex??0,regions=redactRegionsFor(index),point=redactPoint(event),before=cloneRegions(regions);
  const selectedRegion=state.redactSelected===null?null:regions[state.redactSelected],handle=redactHandle(point,selectedRegion,point.rect);
  if(handle&&selectedRegion){
    redactPointer={action:'resize',index,start:point,before,region:{...selectedRegion},handle,pointerId:event.pointerId};redactLiveBase=buildRedactLiveBase(index,state.redactSelected);
    overlay.style.cursor=redactCursorForHandle(handle);return;
  }
  const hit=redactHitRegion(point,regions);
  if(hit>=0){
    state.redactSelected=hit;syncRedactControlsFromRegion(regions[hit]);
    redactPointer={action:'move',index,start:point,before,region:{...regions[hit]},pointerId:event.pointerId};redactLiveBase=buildRedactLiveBase(index,hit);
    overlay.style.cursor='grabbing';updateRedactActions(false);requestRedactOverlayRender();return;
  }
  state.redactSelected=regions.length;
  regions.push(redactRegionFromPoints(point,point));
  redactLiveBase=buildRedactLiveBase(index,regions.length-1);redactPointer={action:'draw',index,start:point,before,pointerId:event.pointerId};
  overlay.style.cursor='crosshair';updateRedactActions();requestRedactOverlayRender();
}
function onRedactPointerMove(event){
  if(!redactPointer||event.pointerId!==redactPointer.pointerId){updateRedactCursor(event);return;}
  event.preventDefault();updateRedactCursor(event);
  const point=redactPoint(event),regions=redactRegionsFor(redactPointer.index),selected=state.redactSelected;
  if(selected===null||!regions[selected])return;
  if(redactPointer.action==='draw'){
    regions[selected]={...redactRegionFromPoints(redactPointer.start,point)};
  }else if(redactPointer.action==='move'){
    const origin=redactPointer.region,dx=point.x-redactPointer.start.x,dy=point.y-redactPointer.start.y;
    regions[selected]={...origin,x:Math.max(0,Math.min(1-origin.w,origin.x+dx)),y:Math.max(0,Math.min(1-origin.h,origin.y+dy))};
  }else if(redactPointer.action==='resize'){
    const origin=redactPointer.region,handle=redactPointer.handle;
    const anchorX=handle.includes('w')?origin.x+origin.w:origin.x,anchorY=handle.includes('n')?origin.y+origin.h:origin.y;
    const x=Math.max(0,Math.min(1,Math.min(point.x,anchorX))),y=Math.max(0,Math.min(1,Math.min(point.y,anchorY)));
    const maxX=Math.max(0,Math.min(1,Math.max(point.x,anchorX))),maxY=Math.max(0,Math.min(1,Math.max(point.y,anchorY)));
    regions[selected]={...origin,x,y,w:Math.max(.005,maxX-x),h:Math.max(.005,maxY-y)};
  }
  requestRedactOverlayRender();
}
function onRedactPointerUp(event){
  if(!redactPointer||event.pointerId!==redactPointer.pointerId)return;
  const overlay=$('redactOverlayCanvas'),pointer=redactPointer;redactPointer=null;redactLiveHold=!!redactLiveBase;overlay.releasePointerCapture?.(event.pointerId);
  const regions=redactRegionsFor(pointer.index),selected=state.redactSelected,region=selected===null?null:regions[selected];
  if(pointer.action==='draw'&&(!region||region.w<.008||region.h<.008)){
    state.redactRegions[pointer.index]=cloneRegions(pointer.before);state.redactSelected=null;updateRedactActions();requestRedactOverlayRender();scheduleRedactPreview(0,true,true);updateRedactCursor(event);return;
  }
  if(JSON.stringify(pointer.before)!==JSON.stringify(regions))commitRedactHistory(pointer.index,pointer.before);
  else{updateRedactActions(false);requestRedactOverlayRender();}
  updateRedactCursor(event);
}

function queueThumb(file,index) {
  if (requiresImagePreparation(file)&&!state.previews[index]) return '<div class="thumb placeholder"><span>…</span></div>';
  return `<div class="thumb"><img src="${state.previews[index]}" alt="" /></div>`;
}
function failureReason(result,opts) {
  const vars={limit:formatLimit(opts?.targetKb||targetKb()),width:result.outputWidth,height:result.outputHeight,format:formatName(result.outputType||opts?.outputFormat)};
  if (opts?.resizeMode==='exact') return template('failExact',vars);
  if ((result.outputType||opts?.outputFormat)==='image/png') return template('failPng',vars);
  return template('failLimit',vars);
}
function errorReason(error) {
  const message=String(error?.message||error||'');
  if(/encode_unsupported/.test(message))return t('formatUnavailableError');
  if(/^too_large:/.test(message))return t('failTooLarge');
  if(/ai_mask|background ai|model|onnx|transformers/i.test(message))return t('bgAiInferenceError');
  return /decode_failed|heic|decoder|image/i.test(message)?t('failDecode'):t('failUnknown');
}
function selectedClass(index) { return state.selectedIndex===index?' selected':''; }
function updateComparisonPosition(value=state.comparePosition) {
  state.comparePosition=Math.max(0,Math.min(100,Number(value)||0));
  const stage=$('comparisonStage'); if(stage) stage.style.setProperty('--compare-position',`${state.comparePosition}%`);
  const range=$('compareRange'); if(range&&Number(range.value)!==state.comparePosition) range.value=String(state.comparePosition);
}
function fitPreviewSurface(width,height){
  const panel=$('comparisonPanel'),stage=$('comparisonStage'),surface=$('previewSurface');
  width=Number(width)||0;height=Number(height)||0;
  if(!panel||!stage||!surface||width<=0||height<=0)return;
  const canvas=$('canvas');
  if(canvas){if(window.matchMedia('(max-width:760px)').matches&&state.files.length){const availableWidth=Math.max(1,canvas.clientWidth-2);canvas.style.height=`${Math.min(340,Math.max(1,Math.round(availableWidth*height/width)))}px`;}else canvas.style.removeProperty('height');}
  // The stage is the canvas. Only the image surface scales inside it, so switching
  // between portrait and landscape never shrinks or moves the comparison chrome.
  const stageStyle=getComputedStyle(stage);
  const padX=parseFloat(stageStyle.paddingLeft)+parseFloat(stageStyle.paddingRight);
  const padY=parseFloat(stageStyle.paddingTop)+parseFloat(stageStyle.paddingBottom);
  const maxSurfaceWidth=Math.max(1,stage.clientWidth-padX),maxSurfaceHeight=Math.max(1,stage.clientHeight-padY);
  const scale=Math.min(maxSurfaceWidth/width,maxSurfaceHeight/height);
  const displayWidth=Math.max(1,Math.round(width*scale)),displayHeight=Math.max(1,Math.round(height*scale));
  surface.style.width=`${displayWidth}px`;surface.style.height=`${displayHeight}px`;
  stage.style.width='100%';stage.style.height='100%';
  stage.dataset.orientation=height>width?'portrait':width>height?'landscape':'square';
}
function fitCurrentPreviewSurface(){
  if(!state.files.length)return;
  const index=state.selectedIndex??0,result=state.results[index];
  if(state.toolMode==='watermark'&&state.liveWatermarkPreviewMeta)return fitPreviewSurface(state.liveWatermarkPreviewMeta.width,state.liveWatermarkPreviewMeta.height);
  if(state.toolMode==='redact'&&state.redactPreviewMeta)return fitPreviewSurface(state.redactPreviewMeta.width,state.redactPreviewMeta.height);
  if(state.toolMode==='crop'&&state.cropSourceMeta[index])return fitPreviewSurface(state.cropSourceMeta[index].width,state.cropSourceMeta[index].height);
  if(state.toolMode==='remove-bg'&&state.bgPreviewMeta)return fitPreviewSurface(state.bgPreviewMeta.width,state.bgPreviewMeta.height);
  if(result?.outputWidth&&result?.outputHeight)return fitPreviewSurface(result.outputWidth,result.outputHeight);
  const original=$('compareOriginal');if(original?.naturalWidth&&original?.naturalHeight)fitPreviewSurface(original.naturalWidth,original.naturalHeight);
}
function chooseDefaultResult() {
  if(!state.files.length){state.selectedIndex=null;return;}
  if(Number.isInteger(state.selectedIndex)&&state.selectedIndex>=0&&state.selectedIndex<state.files.length){
    if(state.selectionManual||state.results[state.selectedIndex]?.metTarget)return;
  }
  const passed=state.results.findIndex(r=>r?.metTarget);
  if(passed>=0){state.selectedIndex=passed;return;}
  if(!Number.isInteger(state.selectedIndex)||state.selectedIndex<0||state.selectedIndex>=state.files.length)state.selectedIndex=0;
}
function setImageSource(image,url,alt=''){
  if(!image)return;
  image.alt=alt;
  if((image.getAttribute('src')||'')!==(url||''))image.src=url||'';
}
function syncCanvasNavigator(file,index){
  const total=state.files.length,batch=total>1;
  const label=$('canvasFileLabel'),number=$('canvasFileIndex'),name=$('canvasFileName'),modes=$('canvasFileModes');
  if(number)number.textContent=`${index+1} / ${Math.max(1,total)}`;
  if(name)name.textContent=file?.name||'—';
  if(modes)modes.textContent=state.toolMode==='watermark'?t('watermarkPreviewLabel'):state.toolMode==='redact'?(state.redactView==='compare'?`${t('original')} | ${t('redacted')}`:`${t('redactPreviewLabel')}`):state.toolMode==='vectorize'?`${t('original')} | SVG`:state.toolMode==='remove-bg'?`${t('original')} | ${t('bgPreviewTitle')}`:`${t('original')} | ${t('output')}`;
  if(label)label.hidden=!file;
  ['canvasPrevBtn','canvasNextBtn'].forEach(id=>{const button=$(id);if(button)button.hidden=!batch;});
}
function renderComparison() {
  const panel=$('comparisonPanel'); if(!panel)return;
  if(!state.files.length){panel.hidden=true;return;}
  chooseDefaultResult();
  const index=state.selectedIndex??0,file=state.files[index],result=state.results[index],error=state.errors[index];
  if(!file){panel.hidden=true;return;} panel.hidden=false;syncCanvasNavigator(file,index);
  const original=$('compareOriginal'),liveCanvas=$('watermarkLiveCanvas'),redactCanvas=$('redactCanvas'),redactOverlay=$('redactOverlayCanvas'),cropOverlay=$('cropOverlayCanvas'),backgroundCanvas=$('backgroundPreviewCanvas'),previewSurface=$('previewSurface'),redactLayersDock=$('redactLayersDock'),originalBadge=$('compareOriginalBadge'),output=$('compareOutput'),mask=$('compareOutputMask'),badge=$('compareOutputBadge'),divider=$('compareDivider'),range=$('compareRange'),failure=$('compareFailure'),unavailable=$('compareUnavailable');
  const comparisonHint=document.querySelector('.comparison-copy-actions>span'),redactViewSwitch=$('redactViewSwitch'),backgroundInspectBtn=$('backgroundInspectBtn');
  failure.hidden=true;$('compareFailureText').textContent='';unavailable.hidden=true;
  mask.hidden=true;badge.hidden=true;divider.hidden=true;range.hidden=true;originalBadge.hidden=false;liveCanvas.hidden=true;redactCanvas.hidden=true;redactOverlay.hidden=true;cropOverlay.hidden=true;backgroundCanvas.hidden=true;redactLayersDock.hidden=true;redactViewSwitch.hidden=true;backgroundInspectBtn.hidden=true;original.hidden=false;previewSurface.classList.toggle('checkerboard',state.toolMode==='remove-bg');previewSurface.classList.remove('bg-compare');
  $('compareFilename').textContent=file.name;$('compareOriginalSize').textContent=formatBytes(file.size);

  if(state.toolMode==='watermark'){
    document.querySelector('.comparison-copy p').textContent=t('watermarkPreviewLabel');$('comparisonTitle').textContent=t('watermarkLiveTitle');comparisonHint.textContent=t('watermarkLiveHint');originalBadge.hidden=true;
    const liveReady=state.liveWatermarkPreviewIndex===index&&state.liveWatermarkPreviewMeta;
    liveCanvas.hidden=!liveReady;original.hidden=false;
    const ready=()=>{unavailable.hidden=true;const meta=state.liveWatermarkPreviewMeta;fitPreviewSurface(meta?.width||original.naturalWidth,meta?.height||original.naturalHeight);$('compareDimensions').textContent=sourceDimensionsText(meta?.sourceWidth||original.naturalWidth,meta?.sourceHeight||original.naturalHeight);};
    original.onload=ready;original.onerror=()=>{unavailable.hidden=false;};setImageSource(original,state.previews[index]||'',`${file.name} ${t('livePreview')}`);if(original.complete&&original.naturalWidth)ready();
    $('compareDimensions').textContent=sourceDimensionsText(state.liveWatermarkPreviewMeta?.sourceWidth,state.liveWatermarkPreviewMeta?.sourceHeight);
    $('compareSaving').textContent=t('livePreview');$('compareStatus').className='status pass';$('compareStatus').textContent=t('live');
    document.querySelectorAll('.result-card').forEach(card=>card.classList.toggle('selected',Number(card.dataset.resultIndex)===index));return;
  }

  if(state.toolMode==='redact'){
    redactLayersDock.hidden=false;
    const resultCurrent=result?.operation==='redact'&&state.processKeys[index]===redactSettingsKey(index);
    const regions=redactRegionsFor(index).length;
    syncRedactViewSwitch(resultCurrent);
    if(resultCurrent&&state.redactView==='compare'){
      document.querySelector('.comparison-copy p').textContent=t('redactCompareLabel');$('comparisonTitle').textContent=t('redactCompareTitle');comparisonHint.textContent=t('redactCompareHint');
      mask.hidden=false;badge.hidden=false;divider.hidden=false;range.hidden=false;originalBadge.hidden=false;original.hidden=false;
      original.onload=()=>{unavailable.hidden=true;fitPreviewSurface(result.outputWidth,result.outputHeight);};original.onerror=()=>{unavailable.hidden=false;};setImageSource(original,state.previews[index]||'',`${file.name} ${t('original')}`);
      if(!result.previewUrl)result.previewUrl=safeUrl(result.blob);setImageSource(output,result.previewUrl,`${file.name} ${t('redacted')}`);badge.querySelector('span').textContent=t('redacted');
      $('compareOutputSize').textContent=formatBytes(result.blob.size);$('compareDimensions').textContent=sourceDimensionsText(result.originalWidth,result.originalHeight);
      $('compareSaving').textContent=`${regions} ${t('redactRegions')}`;$('compareStatus').className='status pass';$('compareStatus').textContent=t('ready');fitPreviewSurface(result.outputWidth,result.outputHeight);updateComparisonPosition();
      document.querySelectorAll('.result-card').forEach(card=>card.classList.toggle('selected',Number(card.dataset.resultIndex)===index));return;
    }
    document.querySelector('.comparison-copy p').textContent=t('redactPreviewLabel');$('comparisonTitle').textContent=t('redactPreviewTitle');comparisonHint.textContent=resultCurrent?t('redactResumeHint'):t('redactPreviewHint');originalBadge.hidden=true;
    const liveReady=state.redactPreviewIndex===index&&state.redactPreviewMeta;
    redactCanvas.hidden=!liveReady;redactOverlay.hidden=!liveReady;original.hidden=!!liveReady;
    if(liveReady){fitPreviewSurface(state.redactPreviewMeta.width,state.redactPreviewMeta.height);renderRedactOverlay();}
    else{original.onload=()=>{unavailable.hidden=true;fitPreviewSurface(original.naturalWidth,original.naturalHeight);};original.onerror=()=>{unavailable.hidden=false;};setImageSource(original,state.previews[index]||'',`${file.name} ${t('redactPreviewTitle')}`);}
    $('compareDimensions').textContent=sourceDimensionsText(state.redactPreviewMeta?.sourceWidth,state.redactPreviewMeta?.sourceHeight);
    $('compareSaving').textContent=`${regions} ${t('redactRegions')}`;$('compareStatus').className='status pass';$('compareStatus').textContent=t('editing');
    document.querySelectorAll('.result-card').forEach(card=>card.classList.toggle('selected',Number(card.dataset.resultIndex)===index));return;
  }

  if(state.toolMode==='crop'){
    document.querySelector('.comparison-copy p').textContent=t('cropPreviewLabel');$('comparisonTitle').textContent=t('cropPreviewTitle');comparisonHint.textContent=t('cropPreviewHint');originalBadge.hidden=true;cropOverlay.hidden=false;original.hidden=false;
    const sourceUrl=state.previews[index]||'';
    const ready=()=>{
      if(state.toolMode!=='crop'||state.selectedIndex!==index||!original.naturalWidth||!original.naturalHeight)return;
      unavailable.hidden=true;ensureCropRect(index,original.naturalWidth,original.naturalHeight);fitPreviewSurface(original.naturalWidth,original.naturalHeight);$('compareDimensions').textContent=sourceDimensionsText(original.naturalWidth,original.naturalHeight);requestCropOverlayRender();
    };
    original.onload=ready;original.onerror=()=>{unavailable.hidden=false;cropOverlay.hidden=true;};setImageSource(original,sourceUrl,`${file.name} ${t('cropPreviewTitle')}`);if(original.complete&&original.naturalWidth)ready();
    $('compareDimensions').textContent=sourceDimensionsText(state.cropSourceMeta[index]?.width,state.cropSourceMeta[index]?.height);$('compareSaving').textContent=t('editing');$('compareStatus').className='status pass';$('compareStatus').textContent=t('editing');
    document.querySelectorAll('.result-card').forEach(card=>card.classList.toggle('selected',Number(card.dataset.resultIndex)===index));return;
  }

  if(state.toolMode==='remove-bg'){
    const aiModel=getBackgroundAIState();
    document.querySelector('.comparison-copy p').textContent=t('bgPreviewLabel');$('comparisonTitle').textContent=t('bgPreviewTitle');comparisonHint.textContent=state.bgEngine==='ai'&&!aiModel.ready?(aiModel.cached?t('bgPreviewCachedLoading'):t('bgPreviewNeedsModel')):t('bgPreviewHint');originalBadge.hidden=true;
    const liveReady=state.bgPreviewIndex===index&&state.bgPreviewMeta;
    backgroundInspectBtn.hidden=!liveReady;
    backgroundCanvas.hidden=!liveReady;original.hidden=false;previewSurface.classList.toggle('bg-compare',!!liveReady);divider.hidden=!liveReady;range.hidden=!liveReady;
    if(liveReady){if(!original.src||original.dataset.src!==state.previews[index]){setImageSource(original,state.previews[index]||'',`${file.name} ${t('original')}`);original.dataset.src=state.previews[index]||'';}fitPreviewSurface(state.bgPreviewMeta.width,state.bgPreviewMeta.height);updateComparisonPosition();$('compareDimensions').textContent=sourceDimensionsText(state.bgPreviewMeta.sourceWidth,state.bgPreviewMeta.sourceHeight);}
    else{original.onload=()=>{unavailable.hidden=true;fitPreviewSurface(original.naturalWidth,original.naturalHeight);$('compareDimensions').textContent=sourceDimensionsText(original.naturalWidth,original.naturalHeight);};original.onerror=()=>{unavailable.hidden=false;};setImageSource(original,state.previews[index]||'',`${file.name} ${t('bgPreviewTitle')}`);}
    $('compareSaving').textContent='BiRefNet Lite';$('compareStatus').className=`status ${state.bgEngine==='ai'&&aiModel.ready?'pass':'pending'}`;$('compareStatus').textContent=state.bgEngine==='ai'?(aiModel.ready?t('bgStatusReady'):aiModel.cached?t('bgStatusCacheLoading'):t('bgStatusNeedsModel')):t('bgPrototypeStatus');
    document.querySelectorAll('.result-card').forEach(card=>card.classList.toggle('selected',Number(card.dataset.resultIndex)===index));return;
  }

  if(state.toolMode==='vectorize'){
    document.querySelector('.comparison-copy p').textContent='SVG PRO';
    $('comparisonTitle').textContent=result?.operation==='vectorize'?t('vectorCompareTitle'):t('vectorPreviewTitle');
    comparisonHint.textContent=result?.operation==='vectorize'?t('vectorCompareHint'):t('vectorPreviewHint');
    original.onload=()=>{unavailable.hidden=true;fitPreviewSurface(original.naturalWidth,original.naturalHeight);$('compareDimensions').textContent=sourceDimensionsText(result?.originalWidth||original.naturalWidth,result?.originalHeight||original.naturalHeight);};
    original.onerror=()=>{unavailable.hidden=false;};
    setImageSource(original,state.previews[index]||'',`${file.name} 原圖`);
    if(result?.operation==='vectorize'){
      mask.hidden=false;badge.hidden=false;divider.hidden=false;range.hidden=false;
      if(!result.previewUrl)result.previewUrl=safeUrl(result.blob);
      setImageSource(output,result.previewUrl,`${file.name} SVG`);
      badge.querySelector('span').textContent='SVG';
      $('compareOutputSize').textContent=formatBytes(result.blob.size);
      $('compareDimensions').textContent=sourceDimensionsText(result.originalWidth,result.originalHeight);
      $('compareSaving').textContent=`${result.pathCount} paths · ${result.nodeCount} nodes`;
      $('compareStatus').className='status pass';$('compareStatus').textContent=`${result.similarity}% 相似`;
      fitPreviewSurface(result.outputWidth,result.outputHeight);updateComparisonPosition();updateVectorStats(result);
    }else{
      $('compareOutputSize').textContent='—';$('compareSaving').textContent=t('vectorNotConverted');$('compareStatus').className='status pending';$('compareStatus').textContent='SVG Pro';updateVectorStats(null);
    }
    document.querySelectorAll('.result-card').forEach(card=>card.classList.toggle('selected',Number(card.dataset.resultIndex)===index));return;
  }

  original.onload=()=>{unavailable.hidden=true;fitPreviewSurface(original.naturalWidth,original.naturalHeight);$('compareDimensions').textContent=sourceDimensionsText(result?.originalWidth||original.naturalWidth,result?.originalHeight||original.naturalHeight);};original.onerror=()=>{unavailable.hidden=false;};setImageSource(original,state.previews[index]||'',`${file.name} ${t('original')}`);
  const showCompare=!!result?.metTarget;
  if(showCompare){
    const converted=result.operation==='convert';document.querySelector('.comparison-copy p').textContent=t(converted?'convertCompareLabel':'compareLabel');$('comparisonTitle').textContent=t(converted?'convertCompareTitle':'compareTitle');comparisonHint.textContent=t(converted?'convertCompareHint':'compareHint');badge.querySelector('span').textContent=t(converted?'converted':'compressed');
    mask.hidden=false;badge.hidden=false;divider.hidden=false;range.hidden=false;
    if(!result.previewUrl)result.previewUrl=safeUrl(result.blob);setImageSource(output,result.previewUrl,`${file.name} ${t(converted?'converted':'compressed')}`);
    fitPreviewSurface(result.outputWidth,result.outputHeight);
    $('compareOutputSize').textContent=formatBytes(result.blob.size);$('compareDimensions').textContent=sourceDimensionsText(result.originalWidth,result.originalHeight);
    const saved=Math.max(0,Math.round((1-result.blob.size/file.size)*100));$('compareSaving').textContent=converted?formatName(result.outputType):`${saved}% ${t('smaller')}`;$('compareStatus').className='status pass';$('compareStatus').textContent=t(converted?'ready':'pass');updateComparisonPosition();
  }else{
    document.querySelector('.comparison-copy p').textContent=t('previewLabel');$('comparisonTitle').textContent=t('previewTitle');comparisonHint.textContent=t(state.compressionMode==='convert'?'convertPreviewHint':'previewHint');$('compareOutputSize').textContent='—';
    $('compareDimensions').textContent=sourceDimensionsText(original.naturalWidth,original.naturalHeight);$('compareSaving').textContent=t('previewOnly');
    $('compareStatus').className=`status ${result||error?'fail':'pending'}`;$('compareStatus').textContent=result||error?t('failed'):t('preview');
    if(result||error){failure.hidden=false;$('compareFailureText').textContent=result?failureReason(result,state.resultOptions[index]):errorReason(error);}
  }
  document.querySelectorAll('.result-card').forEach(card=>card.classList.toggle('selected',Number(card.dataset.resultIndex)===index));
}
function warmImage(url){
  if(!url)return Promise.resolve();
  return new Promise(resolve=>{const image=new Image();image.onload=image.onerror=()=>resolve();image.src=url;});
}
function selectResult(index,manual=true){
  if(!Number.isInteger(index)||index<0||index>=state.files.length)return;
  if(state.selectedIndex===index){if(manual)state.selectionManual=true;return;}
  state.selectedIndex=index;if(manual)state.selectionManual=true;state.comparePosition=50;state.redactSelected=null;
  $('compareFilename').textContent=state.files[index]?.name||'—';
  document.querySelectorAll('.result-card').forEach(card=>card.classList.toggle('selected',Number(card.dataset.resultIndex)===index));
  if(state.toolMode==='watermark'){clearLiveWatermarkPreview(true);scheduleWatermarkPreview();return;}
  if(state.toolMode==='remove-bg'){clearBackgroundPreview(true);scheduleBackgroundPreview();return;}
  if(state.toolMode==='redact'){
    clearRedactPreview(true);updateRedactActions();
    const result=state.results[index],current=result?.operation==='redact'&&state.processKeys[index]===redactSettingsKey(index);
    if(current){if(!result.previewUrl)result.previewUrl=safeUrl(result.blob);Promise.all([warmImage(state.previews[index]),warmImage(result.previewUrl)]).then(()=>{if(state.selectedIndex===index)renderComparison();});}
    else scheduleRedactPreview(0);
    return;
  }
  if(state.toolMode==='crop'){renderComparison();requestCropOverlayRender();return;}
  const result=state.results[index];if(result&&!result.previewUrl)result.previewUrl=safeUrl(result.blob);
  Promise.all([warmImage(state.previews[index]),warmImage(result?.previewUrl)]).then(()=>{if(state.selectedIndex===index)renderComparison();});
}

function removeButtonHtml(index){return `<button class="remove-result" type="button" data-remove-index="${index}" aria-label="${escapeHtml(t('removeImage'))}" title="${escapeHtml(t('removeImage'))}">×</button>`;}
function resultMeterHtml({percent=100,over=false,wait=false,limit=false}={}){
  const pct=Math.max(0,Math.min(100,Number(percent)||0));
  return `<div class="progress mini-meter${over?' over-limit':''}${wait?' waiting':''}${limit?' limit-meter':''}"${limit?' data-limit="100"':''}><i style="width:${pct}%"></i></div>`;
}
function resultCardHtml(file,index,result) {
  if (!result.previewUrl) result.previewUrl=safeUrl(result.blob);
  const isWatermark=result.operation==='watermark',isRedact=result.operation==='redact',isCrop=result.operation==='crop',isBackground=result.operation==='remove-bg',isVector=result.operation==='vectorize',isConvert=result.operation==='convert';
  const limitMode=state.toolMode==='compress'&&state.compressionMode==='limit';
  const over=limitMode&&!result.metTarget;
  const saved=Math.max(0,Math.round((1-result.blob.size/file.size)*100));
  const reason=over?failureReason(result,state.resultOptions[index]):'';
  const kinds=result.watermarkKinds||[],watermarkKind=kinds.length===2?t('textAndImage'):kinds.includes('image')?t('imageOnly'):t('textOnly');
  const cropLabel=CROP_PRESETS[result.cropPreset]?.label||`${result.outputWidth}×${result.outputHeight}`;
  const detail=isWatermark?`${t('watermark')} · ${watermarkKind}`:isRedact?`${t('redact')} · ${result.regionCount} ${t('redactRegions')}`:isCrop?`${t('crop')} · ${escapeHtml(cropLabel)}`:isBackground?`${t('bgResultLabel')} · PNG`:isVector?`SVG Pro · ${result.pathCount} ${t('paths')} · ${result.nodeCount} ${t('nodes')}`:isConvert?`${t('converted')} · ${formatName(result.outputType)}`:`${t('saved')} · ${saved}%`;
  const status=isVector?'SVG':limitMode?(result.metTarget?t('pass'):t('failed')):t('ready');
  const meter=limitMode?resultMeterHtml({percent:result.targetBytes?result.blob.size/result.targetBytes*100:100,over,limit:true}):resultMeterHtml();
  const label=`${file.name}, ${formatBytes(file.size)} to ${formatBytes(result.blob.size)}, ${detail}`;
  return `<article class="result-card done${over?' over-limit':''}${selectedClass(index)}" data-result-index="${index}" data-select-result="${index}" tabindex="0" aria-label="${escapeHtml(label)}">${removeButtonHtml(index)}<div class="thumb"><img src="${result.previewUrl}" alt="" /></div>${meter}<div class="result-info"><strong title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</strong><span class="result-size" title="${formatBytes(file.size)} → ${formatBytes(result.blob.size)}">${formatBytes(file.size)} → ${formatBytes(result.blob.size)}</span></div><div class="result-card-foot"><span class="status ${over?'fail':'pass'}">${status}</span></div>${reason?`<div class="result-reason"><strong>!</strong><span>${escapeHtml(reason)}</span></div>`:''}</article>`;
}
function errorCardHtml(file,index,error) {
  const label=`${file.name}, ${t('failed')}`;
  return `<article class="result-card failed${selectedClass(index)}" data-result-index="${index}" data-select-result="${index}" tabindex="0" aria-label="${escapeHtml(label)}">${removeButtonHtml(index)}<div class="thumb placeholder error-thumb"><span>!</span></div>${resultMeterHtml({percent:100,over:true,limit:state.toolMode==='compress'&&state.compressionMode==='limit'})}<div class="result-info"><strong title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</strong><span class="result-size">${formatBytes(file.size)}</span></div><div class="result-card-foot"><span class="status fail">${t('failed')}</span></div><div class="result-reason"><strong>!</strong><span>${escapeHtml(errorReason(error))}</span></div></article>`;
}
function queuedCardHtml(file,index) {
  const editable=state.toolMode==='watermark'||state.toolMode==='redact'||state.toolMode==='crop'||state.toolMode==='remove-bg',stateText=state.toolMode==='vectorize'?t('vectorNotConverted'):state.toolMode==='redact'?t('editing'):editable?t('preview'):t('waiting');
  const limit=state.toolMode==='compress'&&state.compressionMode==='limit';
  return `<article class="result-card queued${selectedClass(index)}" data-result-index="${index}" data-select-result="${index}" tabindex="0" aria-label="${escapeHtml(file.name)}">${removeButtonHtml(index)}${queueThumb(file,index)}${resultMeterHtml({percent:0,wait:true,limit})}<div class="result-info"><strong title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</strong><span class="result-size">${formatBytes(file.size)}</span></div><div class="result-card-foot"><span class="status pending">${stateText}</span></div></article>`;
}
function renderCard(index) {
  const existing=document.querySelector(`[data-result-index="${index}"]`); if(!existing)return;
  const html=state.results[index]?resultCardHtml(state.files[index],index,state.results[index]):state.errors[index]?errorCardHtml(state.files[index],index,state.errors[index]):queuedCardHtml(state.files[index],index);
  existing.outerHTML=html; renderComparison();
}
function renderCards() {
  if($('inputFormatNote'))$('inputFormatNote').hidden=!state.files.some(file=>/\.(gif|apng|webp|tiff?)$/i.test(file.name||'')||/^image\/(gif|webp|tiff?)$/i.test(file.type||''));
  if(!state.files.length){$('resultsSection').hidden=true;$('emptyResults').hidden=false;$('dropZone').hidden=false;$('resultList').hidden=true;$('resultList').innerHTML='';syncMoreSettings();syncDownloadAvailability();return;}
  $('emptyResults').hidden=true;$('resultsSection').hidden=false;$('dropZone').hidden=true;$('resultList').hidden=false;
  $('resultList').classList.toggle('single',state.files.length===1);
  chooseDefaultResult(); $('resultList').innerHTML=state.files.map((file,i)=>state.results[i]?resultCardHtml(file,i,state.results[i]):state.errors[i]?errorCardHtml(file,i,state.errors[i]):queuedCardHtml(file,i)).join('')+'<button id="resultAddBtn" class="result-add" type="button" aria-label="'+escapeHtml(t('addImages'))+'"><span aria-hidden="true">＋</span><small>'+escapeHtml(t('addImages'))+'</small></button><button id="clearBtn" class="strip-clear" type="button">'+escapeHtml(t('clearAll'))+'</button>';syncMoreSettings();
  syncDownloadAvailability(); updateResultsSummary(); renderComparison();
}
function updateResultsSummary() {
  if(!state.files.length)return;
  const completed=state.results.filter(Boolean).length+state.errors.filter(Boolean).length;
  if(!completed){$('resultsSummary').textContent=t('queuedTitle');return;}
  const passed=state.results.filter(r=>r?.metTarget).length;
  let text=state.toolMode==='vectorize'?`${passed}/${state.files.length} ${t('vectorSummary')}`:state.toolMode==='watermark'?`${passed}/${state.files.length} ${t('watermarkSummary')}`:state.toolMode==='redact'?`${passed}/${state.files.length} ${t('redactSummary')}`:state.toolMode==='crop'?`${passed}/${state.files.length} ${t('cropSummary')}`:state.toolMode==='remove-bg'?`${passed}/${state.files.length} ${t('bgSummary')}`:state.compressionMode==='convert'?`${passed}/${state.files.length} ${t('convertSummary')}`:`${passed}/${state.files.length} ${t('passSummary')}`;
  if(state.lastSkipped) text+=` · ${state.lastSkipped} ${t('skippedSummary')}`;
  $('resultsSummary').textContent=text;
}

async function prepareFilePreview(file){
  try{
    const source=await browserImageSource(file);
    const indexes=[];
    for(let index=0;index<state.files.length;index++)if(state.files[index]===file)indexes.push(index);
    for(const index of indexes){
      if(source===file&&state.previews[index])continue;
      const previous=state.previews[index];
      state.previews[index]=URL.createObjectURL(source);
      if(previous)URL.revokeObjectURL(previous);
      renderCard(index);
    }
  }catch(error){
    for(let index=0;index<state.files.length;index++)if(state.files[index]===file){
      state.errors[index]={message:error.message||String(error)};renderCard(index);
    }
  }
}
function addFiles(files) {
  const incoming=[...files].filter(isImageFile);
  if(!incoming.length)return;
  const room=30-state.files.length; if(room<=0)return toast(t('tooMany')); if(incoming.length>room)toast(t('tooMany'));
  incoming.slice(0,room).forEach(file=>{state.files.push(file);state.previews.push(requiresImagePreparation(file)?'':URL.createObjectURL(file));prepareFilePreview(file);state.results.push(null);state.errors.push(null);state.processKeys.push(null);state.resultOptions.push(null);state.redactRegions.push([]);state.redactHistory.push({undo:[],redo:[]});state.cropRects.push(null);state.cropSourceMeta.push(null);});
  if(state.selectedIndex===null)state.selectedIndex=0; state.lastSkipped=0;$('fileInput').value='';renderCards();updateQueue();scheduleAutoProcess();if(state.toolMode==='watermark')scheduleWatermarkPreview();if(state.toolMode==='redact'){updateRedactActions();scheduleRedactPreview();}if(state.toolMode==='crop')requestCropOverlayRender();if(state.toolMode==='remove-bg')scheduleBackgroundPreview();
}
function resetAll() {
  if($('inputFormatNote'))$('inputFormatNote').hidden=true;
  bumpOutputGeneration();
  clearLiveWatermarkPreview();clearRedactPreview();clearCropEditor();clearBackgroundPreview();clearWatermarkCache();clearRedactCache();clearCropCache();state.files.forEach(file=>clearBackgroundRemovalCache(file));state.results.forEach(r=>r?.previewUrl&&URL.revokeObjectURL(r.previewUrl));state.previews.forEach(url=>URL.revokeObjectURL(url));
  state.files=[];state.results=[];state.errors=[];state.previews=[];state.processKeys=[];state.resultOptions=[];state.redactRegions=[];state.redactHistory=[];state.cropRects=[];state.cropSourceMeta=[];state.busy=false;state.lastSkipped=0;state.selectedIndex=null;state.selectionManual=false;state.comparePosition=50;state.redactSelected=null;state.redactView='edit';
  $('fileInput').value='';$('canvas')?.style.removeProperty('height');$('resultsSection').hidden=true;$('emptyResults').hidden=false;$('dropZone').hidden=false;$('comparisonPanel').hidden=true;$('resultList').hidden=true;$('resultList').innerHTML='';syncMoreSettings();updateVectorStats(null);syncDownloadAvailability();updateQueue();updateRedactActions();
}
function removeFile(index){
  if(state.busy||!Number.isInteger(index)||index<0||index>=state.files.length)return;
  clearWatermarkCache(state.files[index]);clearRedactCache(state.files[index]);clearCropCache(state.files[index]);clearBackgroundRemovalCache(state.files[index]);state.results[index]?.previewUrl&&URL.revokeObjectURL(state.results[index].previewUrl);state.previews[index]&&URL.revokeObjectURL(state.previews[index]);
  state.files.splice(index,1);state.results.splice(index,1);state.errors.splice(index,1);state.previews.splice(index,1);state.processKeys.splice(index,1);state.resultOptions.splice(index,1);state.redactRegions.splice(index,1);state.redactHistory.splice(index,1);state.cropRects.splice(index,1);state.cropSourceMeta.splice(index,1);
  clearLiveWatermarkPreview();clearRedactPreview();clearCropEditor();clearBackgroundPreview();state.lastSkipped=0;state.selectionManual=false;state.redactSelected=null;
  if(!state.files.length)state.selectedIndex=null;else state.selectedIndex=Math.min(index,state.files.length-1);
  $('fileInput').value='';renderCards();updateQueue();if(state.toolMode==='watermark')scheduleWatermarkPreview();if(state.toolMode==='redact'){updateRedactActions();scheduleRedactPreview();}if(state.toolMode==='crop')requestCropOverlayRender();if(state.toolMode==='remove-bg')scheduleBackgroundPreview();
}
function prepareCard(index) {
  const old=state.results[index]; if(old?.previewUrl)URL.revokeObjectURL(old.previewUrl);
  state.results[index]=null;state.errors[index]=null;state.resultOptions[index]=null;
  renderCard(index);
}
function updateCardProgress(index,pct) {
  const card=document.querySelector(`[data-result-index="${index}"]`);if(!card)return;
  card.classList.remove('queued');card.classList.add('working');const status=card.querySelector('.status');status.textContent=`${t('processing')} ${Math.round(pct)}%`;
  const bar=card.querySelector('.progress i');if(bar)bar.style.width=`${pct}%`;
}

async function processAll() {
  // A manual run requested while an auto-preview run is in flight is queued, never dropped.
  if(state.busy){if(state.autoRun&&!processAll.fromAuto)state.pendingManualRun=true;return;}
  if(!processAll.fromAuto){clearTimeout(autoProcessTimer);autoProcessTimer=0;state.autoRun=false;}
  if(!state.files.length)return toast(t('addFirst'));
  const isWatermark=state.toolMode==='watermark',isRedact=state.toolMode==='redact',isCrop=state.toolMode==='crop',isBackground=state.toolMode==='remove-bg',isVector=state.toolMode==='vectorize';
  const opts=isWatermark?watermarkOptions():isBackground?backgroundOptions():isVector?vectorOptions():isCrop?null:isRedact?null:inputOptions();
  if(isWatermark&&!opts.text&&!opts.imageFile)return toast(t('watermarkContentRequired'));
  if(isBackground&&opts.engine==='ai'&&!getBackgroundAIState().ready)return toast(t('bgModelRequiredToast'));
  if(!isWatermark&&!isRedact&&!isCrop&&!isBackground&&!isVector&&opts.resizeMode==='exact'&&(!opts.maxWidth||!opts.maxHeight))return toast(t('invalidExact'));
  const todo=[];let skipped=0;const shouldSkip=(index,key)=>state.processKeys[index]===key&&(!state.errors[index]||processAll.fromAuto);
  if(isRedact){
    let anyRegion=false;
    for(let i=0;i<state.files.length;i++){
      const regions=redactRegionsFor(i);if(!regions.length)continue;anyRegion=true;
      const key=redactSettingsKey(i);if(shouldSkip(i,key))skipped++;else todo.push(i);
    }
    if(!anyRegion)return toast(t('redactNeedRegion'));
  }else if(isCrop){
    for(let i=0;i<state.files.length;i++){const key=cropSettingsKey(i);if(shouldSkip(i,key))skipped++;else todo.push(i);}
  }else{
    const key=isWatermark?watermarkSettingsKey(opts):isBackground?backgroundSettingsKey(opts):isVector?vectorSettingsKey(opts):settingsKey(opts);
    for(let i=0;i<state.files.length;i++){if(shouldSkip(i,key))skipped++;else todo.push(i);}
  }
  state.lastSkipped=skipped;
  if(!todo.length){updateResultsSummary();toast(t('alreadyProcessed'));return;}
  state.busy=true;syncDownloadAvailability();updateQueue();$('processBtn').classList.add('busy');if(!state.autoRun||isVector)toast(isVector?t('vectorWorking'):t(isWatermark?'watermarkWorking':isRedact?'redactWorking':isCrop?'cropWorking':isBackground?'bgWorking':state.compressionMode==='convert'?'convertWorking':'working'));
  const generation=state.outputGeneration,run={};state.activeRun=run;let staleRun=false;
  const isStale=()=>state.outputGeneration!==generation;
  // Undo the in-progress card for file i, but only if that file is still in the list at the same index.
  const abandon=(i,file,result)=>{if(result?.previewUrl)URL.revokeObjectURL(result.previewUrl);if(state.files[i]===file){state.resultOptions[i]=null;renderCard(i);}staleRun=true;};
  try{
  for(const i of todo){
    if(isStale()){staleRun=true;break;}
    const file=state.files[i];
    prepareCard(i);
    const itemOpts=isCrop?cropOptions(i):opts;
    const key=isRedact?redactSettingsKey(i):isWatermark?watermarkSettingsKey(opts):isCrop?cropSettingsKey(itemOpts):isBackground?backgroundSettingsKey(opts):isVector?vectorSettingsKey(opts):settingsKey(opts);
    state.resultOptions[i]=isRedact?{regions:cloneRegions(redactRegionsFor(i))}:{...itemOpts};
    try{
      const progress=p=>{if(!isStale()&&state.files[i]===file)updateCardProgress(i,p);};
      const result=await (isWatermark? applyWatermarks(state.files[i],opts,progress):isRedact?await applyRedactions(state.files[i],cloneRegions(redactRegionsFor(i)),progress):isCrop?await applyCrop(state.files[i],itemOpts,progress):isBackground?await removeBackgroundDemo(state.files[i],opts,progress):isVector?await vectorizeImage(state.files[i],opts,progress):compressImage(state.files[i],opts,progress));
      if(isStale()){abandon(i,file,result);break;}
      state.results[i]=result;state.errors[i]=null;state.processKeys[i]=key;if(result.metTarget&&!state.selectionManual&&!state.results[state.selectedIndex]?.metTarget)state.selectedIndex=i;renderCard(i);
    }catch(error){
      if(isStale()){abandon(i,file,null);break;}
      console.warn('PixelQuota processing failure:',state.files[i]?.name,error);
      state.results[i]=null;state.errors[i]={message:String(error?.message||error)};state.processKeys[i]=key;renderCard(i);
    }
  }
  }finally{
    // A newer run (possible after Clear all) owns the busy state and UI from here.
    if(state.activeRun!==run)return;
    state.activeRun=null;state.busy=false;$('processBtn').classList.remove('busy');
  }
  if(!state.files.length){syncDownloadAvailability();updateQueue();return;}
  state.busy=false;const auto=state.autoRun;state.autoRun=false;if(state.pendingManualRun){state.pendingManualRun=false;$('processBtn').classList.remove('busy');setTimeout(processAll,0);return;}if(isRedact&&!staleRun){if(!auto)state.redactView='compare';renderComparison();}$('processBtn').classList.remove('busy');syncDownloadAvailability();updateQueue();updateResultsSummary();if(staleRun){if(auto){scheduleAutoProcess();return;}state.staleRetries=(state.staleRetries||0)+1;if(state.staleRetries<=2){setTimeout(processAll,60);return;}state.staleRetries=0;return toast(t('settingsChangedRerun'));}state.staleRetries=0;if(auto&&isRedact)return;toast(isVector?t('vectorDone'):t(isWatermark?'watermarkDone':isRedact?'redactDone':isCrop?'cropDone':isBackground?'bgDone':state.compressionMode==='convert'?'convertDone':'done'));
}

function downloadBlob(blob,name){const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1600);}
async function downloadCurrent(){
  const index=Number.isInteger(state.selectedIndex)?state.selectedIndex:0;
  if(!state.files[index])return toast(t('noOutputs'));
  if(!resultIsCurrent(index)){
    await processAll();
    if(state.busy||!resultIsCurrent(index))return;
  }
  const result=state.results[index];if(result)downloadBlob(result.blob,result.outputName);
}
async function downloadAll(){
  if(!state.files.length)return toast(t('noOutputs'));
  const stale=state.files.some((_,index)=>!resultIsCurrent(index));
  if(stale){await processAll();if(state.busy||state.files.some((_,index)=>!resultIsCurrent(index)))return;}
  const good=state.results.filter(Boolean);if(!good.length)return toast(t('noOutputs'));const entries={};for(const r of good){let name=r.outputName,n=2;const dot=name.lastIndexOf('.'),stem=dot>0?name.slice(0,dot):name,ext=dot>0?name.slice(dot):'';while(name in entries)name=`${stem} (${n++})${ext}`;entries[name]=new Uint8Array(await r.blob.arrayBuffer());}const zipped=zipSync(entries,{level:6});const name=state.toolMode==='vectorize'?'pixelquota-svg-pro.zip':state.toolMode==='watermark'?'pixelquota-watermarked.zip':state.toolMode==='redact'?'pixelquota-redacted.zip':state.toolMode==='crop'?'pixelquota-social-crops.zip':state.toolMode==='remove-bg'?'pixelquota-background-removed.zip':'pixelquota-images.zip';downloadBlob(new Blob([zipped],{type:'application/zip'}),name);toast(t('zipReady'));}
function setPreset(kb){const changed=targetKb()!==kb;state.customMode=false;$('targetKb').value=kb;if(changed)invalidateAllOutputs();updateGate();}
function setCustom(){state.customMode=true;updateGate();$('targetKb').focus();$('targetKb').select();}
function setFormat(format){const button=document.querySelector(`#formatButtons [data-format="${format}"]`);if(button?.disabled)return toast(t('formatUnavailable'));const changed=state.outputFormat!==format;state.outputFormat=format;if(changed)invalidateAllOutputs();document.querySelectorAll('#formatButtons [data-format]').forEach(b=>b.classList.toggle('active',b.dataset.format===format));}
function setResize(mode){const changed=state.resizeMode!==mode;state.resizeMode=mode;if(changed)invalidateAllOutputs();document.querySelectorAll('#resizeButtons button').forEach(b=>b.classList.toggle('active',b.dataset.resize===mode));}

function initMonetization(){const m=cfg.monetization||{};if(m.sponsorText&&m.sponsorUrl){const slot=$('adTop');slot.hidden=false;$('adTopInner').innerHTML=`<a class="sponsor-link" href="${escapeHtml(m.sponsorUrl)}" rel="sponsored noopener" target="_blank">${escapeHtml(m.sponsorText)}</a>`;return;}if(m.adsenseClient&&m.adsenseSlotTop&&location.protocol.startsWith('http')){const s=document.createElement('script');s.async=true;s.crossOrigin='anonymous';s.src=`https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(m.adsenseClient)}`;document.head.appendChild(s);const slot=$('adTop');slot.hidden=false;$('adTopInner').innerHTML=`<ins class="adsbygoogle" style="display:block" data-ad-client="${escapeHtml(m.adsenseClient)}" data-ad-slot="${escapeHtml(m.adsenseSlotTop)}" data-ad-format="auto" data-full-width-responsive="true"></ins>`;try{(window.adsbygoogle=window.adsbygoogle||[]).push({});}catch{}}}
function syncRangeVisual(input){
  if(!input)return;
  const min=Number(input.min||0),max=Number(input.max||100),value=Number(input.value||min);
  const percent=max===min?0:Math.max(0,Math.min(100,((value-min)/(max-min))*100));
  input.style.setProperty('--range-fill',`${percent}%`);
}
function bindPercentRange(inputId,outputId){
  const input=$(inputId),output=$(outputId);
  const refresh=()=>{output.textContent=`${input.value}%`;syncRangeVisual(input);watermarkSettingsChanged();};
  input.oninput=refresh;input.onchange=()=>{output.textContent=`${input.value}%`;syncRangeVisual(input);};syncRangeVisual(input);
}

function initPositionPickers(){
  for(const [id,popover] of [['watermark-position',$('watermarkPositions')],['watermark-image-position',$('watermarkImagePositions')]]){
    if(popover)positionPickers.push(setupPositionPicker({id,popover,overlayManager}));
  }
}
function initNumericSettings(){
  numericControls=createNumericControls({
    onDragStart:input=>{if(input.id==='redactStrength'){setRedactView('edit');beginRedactStrengthEdit();}},
    onDragEnd:input=>{if(input.id==='redactStrength')finishRedactStrengthEdit();}
  });
}
function initColorPickers(){
  watermarkColorPicker=createColorPicker({
    input:$('watermarkColor'),toggle:$('colorPickerToggle'),preview:$('colorPickerPreview'),hexLabel:$('colorPickerHex'),
    popover:$('colorPickerPopover'),field:$('colorField'),cursor:$('colorFieldCursor'),hue:$('colorHue'),hexInput:$('colorHexInput'),
    presetRoot:$('watermarkColorPresets'),presetAttribute:'data-color',onChange:()=>watermarkSettingsChanged(),overlayManager,overlayId:'watermark-color'
  });
  redactColorPicker=createColorPicker({
    input:$('redactColor'),toggle:$('redactColorPickerToggle'),preview:$('redactColorPickerPreview'),hexLabel:$('redactColorPickerHex'),
    popover:$('redactColorPickerPopover'),field:$('redactColorField'),cursor:$('redactColorFieldCursor'),hue:$('redactColorHue'),hexInput:$('redactColorHexInput'),
    presetRoot:$('redactColorPresets'),presetAttribute:'data-redact-color',onChange:color=>{state.redactColor=color;},overlayManager,overlayId:'redact-color'
  });
}

function bind(){
  $('toolModeSwitch').onclick=e=>{const b=e.target.closest('[data-tool-mode]');if(b)setToolMode(b.dataset.toolMode);};
  $('compressModeSwitch').onclick=e=>{const b=e.target.closest('[data-compress-mode]');if(b)setCompressionMode(b.dataset.compressMode);};
  $('watermarkSubtoolSwitch').onclick=e=>{const b=e.target.closest('[data-watermark-panel]');if(b)setWatermarkPanel(b.dataset.watermarkPanel);};
  $('watermarkPresets').onclick=e=>{const b=e.target.closest('[data-watermark-preset]');if(b)applyWatermarkPreset(b.dataset.watermarkPreset);};
  $('watermarkAlignButtons').onclick=e=>{const b=e.target.closest('[data-align]');if(b)setWatermarkTextAlign(b.dataset.align);};
  $('watermarkPositions').onclick=e=>{const b=e.target.closest('[data-position]');if(b)setWatermarkPosition(b.dataset.position);};
  $('watermarkImagePositions').onclick=e=>{const b=e.target.closest('[data-position]');if(b)setWatermarkImagePosition(b.dataset.position);};
  $('redactModeButtons').onclick=e=>{const b=e.target.closest('[data-redact-mode]');if(b){setRedactView('edit');setRedactMode(b.dataset.redactMode);}};
  $('redactViewSwitch').onclick=e=>{const b=e.target.closest('[data-redact-view]');if(b)setRedactView(b.dataset.redactView);};
  $('redactStrength').onpointerdown=()=>{setRedactView('edit');beginRedactStrengthEdit();};
  $('redactStrength').onkeydown=e=>{if(e.key.startsWith('Arrow')||e.key==='Home'||e.key==='End'||e.key==='PageUp'||e.key==='PageDown')beginRedactStrengthEdit();};
  $('redactStrength').oninput=e=>setRedactStrength(e.target.value,true);
  $('redactStrength').onchange=finishRedactStrengthEdit;$('redactStrength').onpointerup=finishRedactStrengthEdit;$('redactStrength').onpointercancel=finishRedactStrengthEdit;
  $('redactUndo').onclick=()=>{setRedactView('edit');undoRedact();};$('redactRedo').onclick=()=>{setRedactView('edit');redoRedact();};$('redactDelete').onclick=()=>{setRedactView('edit');deleteRedactRegion();};
  $('redactLayerList').onclick=e=>{setRedactView('edit');const remove=e.target.closest('[data-redact-layer-delete]');if(remove){deleteRedactLayer(Number(remove.dataset.redactLayerDelete));return;}const layer=e.target.closest('[data-redact-layer-index]');if(layer)selectRedactLayer(Number(layer.dataset.redactLayerIndex));};
  $('redactOverlayCanvas').addEventListener('pointerdown',onRedactPointerDown);$('redactOverlayCanvas').addEventListener('pointermove',onRedactPointerMove);$('redactOverlayCanvas').addEventListener('pointerup',onRedactPointerUp);$('redactOverlayCanvas').addEventListener('pointercancel',onRedactPointerUp);$('redactOverlayCanvas').addEventListener('pointerleave',()=>{if(!redactPointer)$('redactOverlayCanvas').style.cursor='crosshair';});
  $('watermarkText').oninput=()=>{updateWatermarkStateIndicators();watermarkSettingsChanged();};
  bindPercentRange('watermarkOpacity','watermarkOpacityValue');
  bindPercentRange('watermarkSize','watermarkSizeValue');
  bindPercentRange('watermarkImageOpacity','watermarkImageOpacityValue');
  bindPercentRange('watermarkImageSize','watermarkImageSizeValue');
  $('watermarkImageBtn').onclick=()=>$('watermarkImageInput').click();
  $('watermarkImageInput').onchange=e=>{const input=e.currentTarget,file=input.files?.[0];input.value='';if(file)setWatermarkImage(file);};
  $('watermarkImageClear').onclick=clearWatermarkImage;
  $('bgLoadModel').onclick=loadBackgroundModelUI;
  $('backgroundInspectBtn').onclick=openBackgroundInspector;
  $('backgroundInspectClose').onclick=()=>closeBackgroundInspector();
  document.querySelector('.edge-inspect-zoom').onclick=e=>{const b=e.target.closest('[data-edge-zoom]');if(b)setBackgroundInspectorZoom(Number(b.dataset.edgeZoom));};
  $('backgroundInspectViewport').addEventListener('pointerdown',onBackgroundInspectPointerDown);
  $('backgroundInspectViewport').addEventListener('pointermove',onBackgroundInspectPointerMove);
  $('backgroundInspectViewport').addEventListener('pointerup',onBackgroundInspectPointerUp);
  $('backgroundInspectViewport').addEventListener('pointercancel',onBackgroundInspectPointerUp);
  $('backgroundInspectModal').addEventListener('pointerdown',e=>{if(e.target===$('backgroundInspectModal'))closeBackgroundInspector();});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('backgroundInspectModal').hidden){e.preventDefault();closeBackgroundInspector();}});
  $('cropPlatformButtons').onclick=e=>{const b=e.target.closest('[data-crop-platform]');if(b)setCropPlatform(b.dataset.cropPlatform);};
  $('cropPresetGrid').onclick=e=>{const b=e.target.closest('[data-crop-preset]');if(b)setCropPreset(b.dataset.cropPreset);};
  $('cropReset').onclick=resetCropFrame;
  $('cropOverlayCanvas').addEventListener('pointerdown',onCropPointerDown);$('cropOverlayCanvas').addEventListener('pointermove',onCropPointerMove);$('cropOverlayCanvas').addEventListener('pointerup',onCropPointerUp);$('cropOverlayCanvas').addEventListener('pointercancel',onCropPointerUp);$('cropOverlayCanvas').addEventListener('pointerleave',()=>{if(!cropPointer)$('cropOverlayCanvas').style.cursor='default';});
  $('browseBtn').onclick=e=>{e.stopPropagation();$('fileInput').click();};
  $('dropZone').onclick=e=>{if(!e.target.closest('button'))$('fileInput').click();};
  $('dropZone').onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();$('fileInput').click();}};
  $('fileInput').onchange=e=>addFiles(e.target.files);
  $('addMoreBtn').onclick=()=>{$('fileInput').click();};
  ['dragenter','dragover'].forEach(ev=>$('dropZone').addEventListener(ev,e=>{e.preventDefault();$('dropZone').classList.add('dragging')}));
  ['dragleave','drop'].forEach(ev=>$('dropZone').addEventListener(ev,e=>{e.preventDefault();$('dropZone').classList.remove('dragging')}));
  $('dropZone').addEventListener('drop',e=>addFiles(e.dataTransfer.files));
  window.addEventListener('paste',e=>{const files=[...(e.clipboardData?.files||[])];if(files.length)addFiles(files);});
  $('presetRow').onclick=e=>{const preset=e.target.closest('[data-kb]');if(preset)return setPreset(Number(preset.dataset.kb));const custom=e.target.closest('[data-custom]');if(custom)setCustom();};
  $('targetKb').addEventListener('input',()=>{state.customMode=true;invalidateAllOutputs();updateGate();});
  ['maxWidth','maxHeight'].forEach(id=>$(id).addEventListener('input',invalidateAllOutputs));$('stripMetadata').addEventListener('change',invalidateAllOutputs);
  $('formatButtons').onclick=e=>{const b=e.target.closest('[data-format]');if(b)setFormat(b.dataset.format);};
  $('resizeButtons').onclick=e=>{const b=e.target.closest('[data-resize]');if(b)setResize(b.dataset.resize);};
  $('processBtn').onclick=processAll;$('downloadAllBtn').onclick=downloadAll;$('downloadCurrentBtn').onclick=downloadCurrent;
  $('compareRange').oninput=e=>updateComparisonPosition(e.target.value);
  document.querySelector('.comparison-stage').onclick=e=>{const button=e.target.closest('[data-canvas-step]');if(!button||state.files.length<2)return;const step=Number(button.dataset.canvasStep)||0;const next=(state.selectedIndex??0)+step;selectResult((next+state.files.length)%state.files.length);};
  $('resultList').onclick=e=>{if(e.target.closest('#resultAddBtn')){$('fileInput').click();return;}if(e.target.closest('#clearBtn')){resetAll();return;}const remove=e.target.closest('[data-remove-index]');if(remove){e.stopPropagation();removeFile(Number(remove.dataset.removeIndex));return;}const b=e.target.closest('[data-download-index]');if(b){e.stopPropagation();const r=state.results[Number(b.dataset.downloadIndex)];if(r)downloadBlob(r.blob,r.outputName);return;}const card=e.target.closest('[data-select-result]');if(card)selectResult(Number(card.dataset.selectResult));};
  $('resultList').onkeydown=e=>{if((e.key==='Enter'||e.key===' ')&&e.target.closest('[data-select-result]')&&!e.target.closest('button')){e.preventDefault();selectResult(Number(e.target.closest('[data-select-result]').dataset.selectResult));}};
  $('languageToggle').onclick=()=>toggleLanguageMenu();
  $('languageOptions').onclick=e=>{const option=e.target.closest('[data-locale]');if(!option)return;applyLocale(option.dataset.locale);updateRedactActions();closeLanguageMenu();$('languageToggle').focus();};
  $('languageMenu').onkeydown=e=>{const options=[...document.querySelectorAll('#languageOptions [data-locale]')];if(e.key==='Escape'){e.preventDefault();closeLanguageMenu({restoreFocus:true});return;}if((e.key==='ArrowDown'||e.key==='ArrowUp')&&!$('languageOptions').hidden){e.preventDefault();const current=Math.max(0,options.indexOf(document.activeElement)),next=(current+(e.key==='ArrowDown'?1:-1)+options.length)%options.length;options[next]?.focus();}};
  let resizeFrame=0;window.addEventListener('resize',()=>{if(resizeFrame)return;resizeFrame=requestAnimationFrame(()=>{resizeFrame=0;fitCurrentPreviewSurface();requestCropOverlayRender();if(!$('backgroundInspectModal').hidden){const canvas=$('backgroundInspectCanvas');backgroundInspector.baseWidth=canvas.getBoundingClientRect().width/backgroundInspector.zoom;backgroundInspector.baseHeight=canvas.getBoundingClientRect().height/backgroundInspector.zoom;applyBackgroundInspectorTransform();}});});
}
// Selection is shown with an .active class; mirror it to aria-pressed so assistive tech can read it.
function initPressedStateSync(){
  const groups=['toolModeSwitch','compressModeSwitch','formatButtons','resizeButtons','watermarkAlignButtons','redactModeButtons','cropPlatformButtons','cropPresetGrid','redactViewSwitch'].map(id=>$(id)).filter(Boolean);
  const sync=button=>button.setAttribute('aria-pressed',String(button.classList.contains('active')));
  for(const group of groups){
    group.querySelectorAll('button').forEach(sync);
    new MutationObserver(records=>{for(const r of records)if(r.target.tagName==='BUTTON')sync(r.target);}).observe(group,{subtree:true,attributes:true,attributeFilter:['class']});
  }
}
function init(){initPressedStateSync();initPageMode();initLanguageOverlay();initPositionPickers();initNumericSettings();initColorPickers();bind();applyLocale(state.locale);setFormat(state.outputFormat);setResize(state.resizeMode);syncCompressionModeUI();initFormatCapabilities();setWatermarkPanel(state.watermarkPanel);setWatermarkColor('#ffffff');setRedactMode(state.redactMode);setRedactStrength(state.redactStrength,false);redactColorPicker.setColor(state.redactColor,false);setCropPlatform(state.cropPlatform);setCropPreset(state.cropPreset);updateWatermarkStateIndicators();updateRedactActions();syncBackgroundEngineUI();initBackgroundAICacheState();syncDownloadAvailability();initMonetization();window.PixelQuotaTest={addFiles,removeFile,processAll,state,compressImage,detectEncoderSupport,applyWatermarks,renderWatermarkPreview,applyRedactions,renderRedactPreview,applyCrop,renderCropPreview,removeBackgroundDemo,renderBackgroundRemovalPreview,renderBackgroundRemovalInspection,BACKGROUND_REMOVAL_ENGINE,loadBackgroundAIModel,getBackgroundAIState,probeBackgroundAICache,vectorizeImage,vectorOptions,vectorSettingsKey,updateVectorStats,setPreset,setCustom,setFormat,setResize,setCompressionMode,setToolMode,setWatermarkPanel,setWatermarkPosition,setWatermarkImagePosition,setWatermarkTextAlign,setWatermarkColor,setRedactMode,setRedactStrength,setRedactView,loadBackgroundModelUI,syncBackgroundEngineUI,setCropPlatform,setCropPreset,resetCropFrame,applyWatermarkPreset,settingsKey,inputOptions,watermarkOptions,backgroundOptions,backgroundSettingsKey,cropOptions,cropSettingsKey,redactRegionsFor,redactSettingsKey,undoRedact,redoRedact,deleteRedactRegion,selectRedactLayer,deleteRedactLayer,renderRedactLayers,renderRedactOverlay,renderCropOverlay,redactHandle,updateRedactCursor,syncRangeVisual,selectResult,renderComparison,fitPreviewSurface,updateComparisonPosition,updateWatermarkLivePreview,updateRedactPreview,updateBackgroundPreview,openBackgroundInspector,closeBackgroundInspector,setBackgroundInspectorZoom,backgroundInspector};}

/* ---- motion: jelly indicators, hover compare, hero swap ---- */
function installMotion(){
  const reduce=matchMedia('(prefers-reduced-motion: reduce)');
  const ids=['toolModeSwitch','compressModeSwitch','presetRow','formatButtons','resizeButtons','redactModeButtons','cropPlatformButtons','watermarkAlignButtons','redactViewSwitch'];
  const box=a=>({l:a.offsetLeft,t:a.offsetTop,w:a.offsetWidth,h:a.offsetHeight});
  const place=(g,ind,animate)=>{
    const a=[...g.children].find(b=>b.classList.contains('active')&&!b.hidden&&b.offsetWidth);
    if(!a){ind.style.opacity='0';ind._b=null;return;}
    const n=box(a),o=ind._b; ind._b=n; ind.style.opacity='1';
    const px=v=>v+'px',set=b=>({left:px(b.l),top:px(b.t),width:px(b.w),height:px(b.h)});
    Object.assign(ind.style,set(n));
    if(!animate||!o||reduce.matches||(o.l===n.l&&o.w===n.w))return;
    const l=Math.min(o.l,n.l),r=Math.max(o.l+o.w,n.l+n.w);
    ind.getAnimations().forEach(x=>x.cancel());
    ind.animate([{...set(o),easing:'cubic-bezier(.5,0,.7,.4)'},{left:px(l),width:px(r-l),top:px(n.t),height:px(n.h),offset:.4,easing:'cubic-bezier(.2,1.5,.35,1)'},set(n)],{duration:520});
  };
  ids.map(id=>document.getElementById(id)).filter(Boolean).forEach(g=>{
    const ind=document.createElement('span');ind.className='seg-ind';ind.setAttribute('aria-hidden','true');g.prepend(ind);g.classList.add('has-ind');
    let raf=0;const q=anim=>{cancelAnimationFrame(raf);raf=requestAnimationFrame(()=>place(g,ind,anim));};
    new MutationObserver(()=>q(true)).observe(g,{attributes:true,attributeFilter:['class','hidden'],subtree:true});
    const ro=new ResizeObserver(()=>q(false));[g,...g.querySelectorAll(':scope>button')].forEach(el=>ro.observe(el));q(false);
  });
  const stage=$('comparisonStage');
  if(stage){
    const live=()=>{const r=$('compareRange');return r&&!r.hidden;};
    stage.addEventListener('pointermove',e=>{if(e.pointerType!=='mouse'||!live())return;const s=$('previewSurface').getBoundingClientRect();if(!s.width||e.clientX<s.left||e.clientX>s.right||e.clientY<s.top||e.clientY>s.bottom)return;cancelAnimationFrame(back);stage.classList.add('is-scrubbing');updateComparisonPosition((e.clientX-s.left)/s.width*100);});
    let back=0;const glide=to=>{cancelAnimationFrame(back);const from=state.comparePosition,t0=performance.now(),d=reduce.matches?0:520;const step=now=>{const k=d?Math.min(1,(now-t0)/d):1,e=1-Math.pow(1-k,3);updateComparisonPosition(from+(to-from)*e);if(k<1)back=requestAnimationFrame(step);};back=requestAnimationFrame(step);};
    stage.addEventListener('pointerenter',()=>cancelAnimationFrame(back));
    stage.addEventListener('pointerleave',e=>{if(e.pointerType!=='mouse')return;stage.classList.remove('is-scrubbing');});
  }
  const hero=[$('heroTitle'),$('heroSub')].filter(Boolean);
  let heroRaf=0;
  new MutationObserver(()=>{if(reduce.matches)return;cancelAnimationFrame(heroRaf);heroRaf=requestAnimationFrame(()=>hero.forEach((el,i)=>el.animate([{opacity:0,transform:'translateY(8px)',filter:'blur(6px)'},{opacity:1,transform:'none',filter:'blur(0)'}],{duration:460,delay:i*50,easing:'cubic-bezier(.2,.8,.2,1)',fill:'backwards'})));}).observe(hero[0],{childList:true,characterData:true,subtree:true});
}
init();
installMotion();
