import { mountAgentPanel } from './agentPanel.js';
import { askDesign } from './designClient.js';
import {
  type EditableStyleKey,
  type PatchResponse,
  type SiblingSnapshot,
  type SinglePatchPayload,
  type UndoPatchRequest,
  type UndoPatchResponse,
  CSS_PROPERTY_MAP,
  parseTranslatePair,
  tryMatchTailwindClassReplacement,
  verifyAppliedTruth
} from '@vct/core';
import {
  type InspectedTarget,
  detectDevHandshake,
  findTargetAfterHmr,
  getCurrentRouteKey,
  inspectElement,
  readComputedStyles
} from '@vct/inspector';

export interface VCTTransport {
  sendPatch(payload: SinglePatchPayload): Promise<PatchResponse>;
  sendUndo(payload: UndoPatchRequest): Promise<UndoPatchResponse>;
}

export interface VCTOverlayController {
  destroy(): void;
  isActive(): boolean;
}

interface DraftSnapshot {
  element: HTMLElement;
  originalInlineStyles: Map<string, { value: string; priority: string }>;
  originalText: string | null;
}

function createDefaultTransport(): VCTTransport {
  const sendViaRelayOrFetch = async <TReq, TRes>(path: string, body: TReq): Promise<TRes> => {
    const hs = detectDevHandshake();
    const base = hs?.endpoint ?? '/__vct';
    const url = `${window.location.origin}${base}${path}`;

    // Prefer Chrome Extension Isolated-World -> Background relay if available to bypass strict page CSP
    if ((window as any).__VCT_EXT_RELAY_READY__ === true) {
      const reqId = `req-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      return new Promise<TRes>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          window.removeEventListener('message', onMsg);
          reject(new Error('Extension relay timed out'));
        }, 8000);
        function onMsg(ev: MessageEvent) {
          if (ev.source !== window || ev.data?.type !== 'VCT_RELAY_RESPONSE' || ev.data?.reqId !== reqId) {
            return;
          }
          window.clearTimeout(timer);
          window.removeEventListener('message', onMsg);
          if (ev.data.error) reject(new Error(ev.data.error));
          else resolve(ev.data.data as TRes);
        }
        window.addEventListener('message', onMsg);
        window.postMessage(
          {
            type: 'VCT_RELAY_REQUEST',
            reqId,
            url,
            headers: {
              'content-type': 'application/json',
              'x-vct-token': hs?.sessionToken ?? ''
            },
            body: JSON.stringify(body)
          },
          '*'
        );
      });
    }

    const resp = await window.fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-vct-token': hs?.sessionToken ?? ''
      },
      body: JSON.stringify(body)
    });
    return (await resp.json()) as TRes;
  };

  return {
    sendPatch: (payload) => sendViaRelayOrFetch<SinglePatchPayload, PatchResponse>('/patch', payload),
    sendUndo: (payload) => sendViaRelayOrFetch<UndoPatchRequest, UndoPatchResponse>('/undo', payload)
  };
}

function computeClippedBox(el: HTMLElement): {
  rect: DOMRect;
  clipInset: string | null;
  visible: boolean;
} {
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return { rect, clipInset: null, visible: false };
  }

  let clipLeft = 0;
  let clipTop = 0;
  let clipRight = window.innerWidth;
  let clipBottom = window.innerHeight;

  let parent = el.parentElement;
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const cs = window.getComputedStyle(parent);
    const ox = cs.overflowX;
    const oy = cs.overflowY;
    if (ox !== 'visible' || oy !== 'visible') {
      const pr = parent.getBoundingClientRect();
      clipLeft = Math.max(clipLeft, pr.left);
      clipTop = Math.max(clipTop, pr.top);
      clipRight = Math.min(clipRight, pr.right);
      clipBottom = Math.min(clipBottom, pr.bottom);
    }
    parent = parent.parentElement;
  }

  // Account for sticky headers covering the top of the viewport above this element
  const stickyCandidates = document.querySelectorAll<HTMLElement>('header, nav, .sticky-nav');
  for (const sc of stickyCandidates) {
    if (sc === el || sc.contains(el) || el.contains(sc)) continue;
    const scStyle = window.getComputedStyle(sc);
    if (scStyle.position === 'sticky' || scStyle.position === 'fixed') {
      const sr = sc.getBoundingClientRect();
      if (sr.top <= 4 && sr.bottom > clipTop && sr.width > window.innerWidth * 0.5) {
        clipTop = Math.max(clipTop, sr.bottom);
      }
    }
  }

  const interLeft = Math.max(rect.left, clipLeft);
  const interTop = Math.max(rect.top, clipTop);
  const interRight = Math.min(rect.right, clipRight);
  const interBottom = Math.min(rect.bottom, clipBottom);

  if (interRight <= interLeft + 1 || interBottom <= interTop + 1) {
    return { rect, clipInset: null, visible: false };
  }

  const insetTop = Math.max(0, interTop - rect.top);
  const insetRight = Math.max(0, rect.right - interRight);
  const insetBottom = Math.max(0, rect.bottom - interBottom);
  const insetLeft = Math.max(0, interLeft - rect.left);

  const hasClip = insetTop > 0.5 || insetRight > 0.5 || insetBottom > 0.5 || insetLeft > 0.5;
  return {
    rect,
    clipInset: hasClip
      ? `inset(${insetTop.toFixed(1)}px ${insetRight.toFixed(1)}px ${insetBottom.toFixed(1)}px ${insetLeft.toFixed(1)}px)`
      : null,
    visible: true
  };
}

const STYLE_FIELD_META: Array<{ key: EditableStyleKey; label: string; placeholder: string }> = [
  { key: 'color', label: '文字颜色', placeholder: '#2563eb' },
  { key: 'backgroundColor', label: '背景颜色', placeholder: '#eff6ff' },
  { key: 'fontSize', label: '字号 (font-size)', placeholder: '18px' },
  { key: 'paddingTop', label: '内边距 (padding)', placeholder: '24px' },
  { key: 'borderRadius', label: '圆角 (radius)', placeholder: '16px' },
  { key: 'marginTop', label: '上外边距', placeholder: '16px' },
  { key: 'translate', label: '独立位移 (translate)', placeholder: '20px 10px' }
];

let activeController: VCTOverlayController | null = null;

export function mountVCTOverlay(customTransport?: VCTTransport): VCTOverlayController {
  if (activeController?.isActive()) {
    return activeController;
  }

  const existing = document.querySelector('vct-root');
  if (existing) existing.remove();

  const transport = customTransport ?? createDefaultTransport();
  const host = document.createElement('vct-root');
  host.setAttribute('popover', 'manual');
  host.style.cssText = [
    'position: fixed !important',
    'inset: 0 !important',
    'width: 100vw !important',
    'height: 100vh !important',
    'margin: 0 !important',
    'padding: 0 !important',
    'border: none !important',
    'background: transparent !important',
    'pointer-events: none !important',
    'overflow: visible !important',
    'z-index: 2147483646 !important'
  ].join(';');

  const shadow = host.attachShadow({ mode: 'open' });
  document.documentElement.appendChild(host);
  if (typeof (host as any).showPopover === 'function') {
    try {
      (host as any).showPopover();
    } catch {
      // Fallback to high z-index fixed layer if popover API is restricted
    }
  }

  shadow.innerHTML = `
    <style>
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
      .canvas-layer { position: fixed; inset: 0; pointer-events: none; overflow: hidden; }
      .hover-box {
        position: fixed; top: 0; left: 0; pointer-events: none;
        border: 1.5px dashed #0ea5e9; background: rgba(14, 165, 233, 0.06);
        border-radius: 4px; display: none;
      }
      .selected-box {
        position: fixed; top: 0; left: 0; pointer-events: none;
        border: 2px solid #10b981; background: rgba(16, 185, 129, 0.06);
        border-radius: 4px; display: none;
      }
      .sibling-box {
        position: fixed; top: 0; left: 0; pointer-events: none;
        border: 2px dashed #f59e0b; background: rgba(245, 158, 11, 0.05);
        border-radius: 4px;
      }
      .sibling-box.global-active {
        border: 2px solid #10b981; background: rgba(16, 185, 129, 0.08);
      }
      .sibling-badge {
        position: absolute; top: -20px; right: 0;
        background: #f59e0b; color: #fff; font-size: 10px; font-weight: 700;
        padding: 1px 6px; border-radius: 999px; white-space: nowrap;
      }
      .sibling-box.global-active .sibling-badge {
        background: #10b981;
      }
      .hud {
        position: fixed; right: 16px; bottom: 16px; width: min(388px, calc(100vw - 32px)); max-height: calc(100dvh - 32px); overscroll-behavior: contain;
        overflow-y: auto; pointer-events: auto;
        background: #0f172a; color: #f8fafc; border: 1px solid #334155;
        border-radius: 14px; padding: 14px; box-shadow: 0 20px 40px rgba(2, 6, 23, 0.45);
        font-size: 12px; line-height: 1.45;
      }
      @media (max-width: 700px) {
        .hud { left: 8px; right: 8px; bottom: max(8px, env(safe-area-inset-bottom)); width: auto; max-height: 52dvh; padding: 10px; }
        #actions-bar { flex-wrap: wrap; }
      }
      .hud-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
      .brand { font-weight: 700; font-size: 13px; display: flex; align-items: center; gap: 6px; }
      .pill { font-size: 10px; padding: 2px 7px; border-radius: 999px; font-weight: 600; }
      .pill.trial { background: #334155; color: #cbd5e1; }
      .pill.linked { background: #065f46; color: #6ee7b7; }
      .btn {
        border: 1px solid #334155; background: #1e293b; color: #f8fafc;
        border-radius: 8px; padding: 5px 10px; font-size: 12px; font-weight: 600; cursor: pointer;
      }
      .btn:hover:not(:disabled) { background: #334155; }
      .btn:disabled { opacity: 0.45; cursor: not-allowed; }
      .btn.primary { background: #10b981; border-color: #059669; color: #022c22; }
      .btn.primary:hover:not(:disabled) { background: #34d399; }
      .btn.danger { background: #7f1d1d; border-color: #991b1b; color: #fecaca; }
      .section { background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 10px; margin-bottom: 8px; }
      .label { color: #94a3b8; font-size: 11px; margin-bottom: 4px; }
      .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; word-break: break-all; }
      .scope-item { display: flex; align-items: flex-start; gap: 6px; margin-top: 6px; cursor: pointer; }
      .scope-item.disabled { opacity: 0.5; cursor: not-allowed; }
      .field-row { display: flex; gap: 6px; margin-top: 6px; align-items: center; }
      select, input[type="text"] {
        background: #0f172a; color: #f8fafc; border: 1px solid #475569;
        border-radius: 7px; padding: 5px 8px; font-size: 12px; width: 100%;
      }
      pre.diff {
        margin: 6px 0 0; padding: 8px; background: #020617; border-radius: 8px;
        border: 1px solid #334155; color: #a7f3d0; overflow-x: auto; max-height: 130px;
      }
      .banner { border-radius: 9px; padding: 8px 10px; margin-bottom: 8px; font-weight: 600; }
      .banner.ok { background: #064e3b; border: 1px solid #10b981; color: #d1fae5; }
      .banner.warn { background: #78350f; border: 1px solid #f59e0b; color: #fef3c7; }
      .offscreen-tip { color: #fbbf24; cursor: pointer; text-decoration: underline; margin-top: 4px; display: none; }
    </style>
    <div class="canvas-layer" id="canvas-layer">
      <div class="hover-box" id="hover-box"></div>
      <div class="selected-box" id="selected-box"></div>
      <div id="siblings-container"></div>
    </div>
    <div class="hud" id="hud">
      <div class="hud-header">
        <div class="brand">
          <span>VCT</span>
          <span class="pill" id="link-pill">检测中</span>
        </div>
        <div style="display:flex;gap:6px;">
          <button class="btn" id="parent-btn" disabled>↑ 上一层</button>
          <button class="btn danger" id="close-btn">✕ 关闭</button>
        </div>
      </div>
      <div id="verify-banner-slot"></div>
      <div class="section" id="target-section">
        <div id="empty-hint" style="color:#94a3b8;">在页面上悬停并单击任意真实元素开始试用（支持直接拖拽元素位移）。</div>
        <div id="selected-info" style="display:none;">
          <div class="label">当前选中组件与坐标</div>
          <div class="mono" id="chain-text"></div>
          <div class="mono" style="color:#38bdf8;margin-top:3px;" id="source-text"></div>
          <div class="offscreen-tip" id="offscreen-tip">当前目标已滚出视野 · 点击滚回</div>
        </div>
      </div>
      <div class="section" id="scope-section" style="display:none;">
        <div class="label">改动影响范围（画布实时高亮）</div>
        <div id="scope-options"></div>
      </div>
      <div id="agent-panel" hidden></div>
      <div class="section" id="edit-section" style="display:none;">
        <div class="label">改一处（实时预览）</div>
        <div id="text-edit-wrap" style="margin-bottom:8px;display:none;">
          <div class="label">静态文本内容</div>
          <input type="text" id="text-input" />
        </div>
        <div class="label">高频基础样式</div>
        <div class="field-row">
          <select id="style-key-select" style="width:46%;"></select>
          <input type="text" id="style-val-input" style="width:54%;" />
        </div>
        <div class="field-row" style="justify-content:space-between;margin-top:8px;">
          <span class="mono" style="color:#94a3b8;" id="old-val-hint"></span>
          <button class="btn" id="reset-draft-btn">重置预览</button>
        </div>
      </div>
      <div class="section" id="diff-section" style="display:none;">
        <div class="label" id="diff-file-label">即将改写文件与 Diff</div>
        <pre class="diff mono" id="diff-pre"></pre>
      </div>
      <div style="display:flex;gap:6px;justify-content:flex-end;" id="actions-bar">
        <button class="btn" id="hold-compare-btn" style="display:none;">👁 按住对比改前</button>
        <button class="btn" id="undo-commit-btn" style="display:none;">↩ 撤回源码修改</button>
        <button class="btn primary" id="apply-btn" disabled>⚡ 写入源码并核验</button>
      </div>
    </div>
  `;

  const hoverBox = shadow.getElementById('hover-box') as HTMLDivElement;
  const selectedBox = shadow.getElementById('selected-box') as HTMLDivElement;
  const siblingsContainer = shadow.getElementById('siblings-container') as HTMLDivElement;
  const linkPill = shadow.getElementById('link-pill') as HTMLSpanElement;
  const parentBtn = shadow.getElementById('parent-btn') as HTMLButtonElement;
  const closeBtn = shadow.getElementById('close-btn') as HTMLButtonElement;
  const verifyBannerSlot = shadow.getElementById('verify-banner-slot') as HTMLDivElement;
  const emptyHint = shadow.getElementById('empty-hint') as HTMLDivElement;
  const selectedInfo = shadow.getElementById('selected-info') as HTMLDivElement;
  const chainText = shadow.getElementById('chain-text') as HTMLDivElement;
  const sourceText = shadow.getElementById('source-text') as HTMLDivElement;
  const offscreenTip = shadow.getElementById('offscreen-tip') as HTMLDivElement;
  const scopeSection = shadow.getElementById('scope-section') as HTMLDivElement;
  const scopeOptionsEl = shadow.getElementById('scope-options') as HTMLDivElement;
  const editSection = shadow.getElementById('edit-section') as HTMLDivElement;
  const textEditWrap = shadow.getElementById('text-edit-wrap') as HTMLDivElement;
  const textInput = shadow.getElementById('text-input') as HTMLInputElement;
  const styleKeySelect = shadow.getElementById('style-key-select') as HTMLSelectElement;
  const styleValInput = shadow.getElementById('style-val-input') as HTMLInputElement;
  const oldValHint = shadow.getElementById('old-val-hint') as HTMLSpanElement;
  const resetDraftBtn = shadow.getElementById('reset-draft-btn') as HTMLButtonElement;
  const diffSection = shadow.getElementById('diff-section') as HTMLDivElement;
  const diffFileLabel = shadow.getElementById('diff-file-label') as HTMLDivElement;
  const diffPre = shadow.getElementById('diff-pre') as HTMLPreElement;
  const holdCompareBtn = shadow.getElementById('hold-compare-btn') as HTMLButtonElement;
  const undoCommitBtn = shadow.getElementById('undo-commit-btn') as HTMLButtonElement;
  const applyBtn = shadow.getElementById('apply-btn') as HTMLButtonElement;

  for (const item of STYLE_FIELD_META) {
    const opt = document.createElement('option');
    opt.value = item.key;
    opt.textContent = item.label;
    styleKeySelect.appendChild(opt);
  }

  let destroyed = false;
  let hoveredEl: HTMLElement | null = null;
  let inspected: InspectedTarget | null = null;
  let currentRoute = getCurrentRouteKey();
  let rafPending = false;

  // Active draft tracking (isolated in memory, stripped cleanly on reset/route-change/HMR/close)
  const draftSnapshots = new Map<HTMLElement, DraftSnapshot>();
  let draftText: string | null = null;
  let draftStyleKey: EditableStyleKey = 'color';
  let draftStyleValue: string = '';
  let latestDryRun: PatchResponse | null = null;

  // Last committed patch info for Hold-to-Compare & SHA-256 guarded source undo
  let lastCommit: {
    patchId: string;
    leafSourceRaw: string | null;
    elementId: string | null;
    instanceIndex: number;
    tagName: string;
    beforeStyles: Partial<Record<EditableStyleKey, string>>;
    beforeText: string | null;
  } | null = null;

  // Drag gesture state
  let dragState: {
    pointerId: number;
    startClientX: number;
    startClientY: number;
    baseTranslateX: number;
    baseTranslateY: number;
    hasMoved: boolean;
  } | null = null;

  const agentSlot = shadow.getElementById('agent-panel')!;
  let generation = 0;
  const agentPanel = mountAgentPanel(agentSlot, async (intent, image, signal, status) => {
    const hs=detectDevHandshake(), target=inspected;
    if(!hs?.agent || !target) throw Error('请先选择元素，并在 Vite 中启用 Agent。');
    const result=await askDesign(hs,target,intent,image,signal,status);
    if(target!==inspected || !target.element.isConnected) throw Error('选中元素已更新，请重新选择。');
    return result;
  },(key,value)=>{
    if(!inspected || !inspected.element.isConnected || !Object.hasOwn(CSS_PROPERTY_MAP,key)) return;
    draftStyleKey=key as EditableStyleKey;
    draftStyleValue=value;
    renderSelectedPanel();
    applyCurrentDraftToCanvas();
  });

  function refreshHandshakeStatus() {
    const hs = detectDevHandshake();
    if (hs) {
      linkPill.textContent = '已连接 Vite 源码';
      linkPill.className = 'pill linked';
    } else {
      linkPill.textContent = '免接入试用态';
      linkPill.className = 'pill trial';
    }
  }
  refreshHandshakeStatus();

  function isInsideVct(e: Event): boolean {
    return e.composedPath().some((n) => n === host);
  }

  function scheduleGeometrySync() {
    if (rafPending || destroyed) return;
    rafPending = true;
    window.requestAnimationFrame(() => {
      rafPending = false;
      if (destroyed) return;
      syncBoxesNow();
    });
  }

  function syncBoxesNow() {
    if (hoveredEl && hoveredEl.isConnected && hoveredEl !== inspected?.element) {
      const hb = computeClippedBox(hoveredEl);
      if (hb.visible) {
        hoverBox.style.display = 'block';
        hoverBox.style.width = `${hb.rect.width}px`;
        hoverBox.style.height = `${hb.rect.height}px`;
        hoverBox.style.transform = `translate3d(${hb.rect.left}px, ${hb.rect.top}px, 0)`;
        hoverBox.style.clipPath = hb.clipInset ?? 'none';
      } else {
        hoverBox.style.display = 'none';
      }
    } else {
      hoverBox.style.display = 'none';
    }

    siblingsContainer.innerHTML = '';
    if (!inspected) {
      selectedBox.style.display = 'none';
      offscreenTip.style.display = 'none';
      return;
    }

    if (!inspected.element.isConnected) {
      ++generation;
      agentPanel.reset();
      clearDraftPreviews();
      inspected = null;
      renderSelectedPanel();
      selectedBox.style.display = 'none';
      return;
    }

    const sb = computeClippedBox(inspected.element);
    if (sb.visible) {
      selectedBox.style.display = 'block';
      selectedBox.style.width = `${sb.rect.width}px`;
      selectedBox.style.height = `${sb.rect.height}px`;
      selectedBox.style.transform = `translate3d(${sb.rect.left}px, ${sb.rect.top}px, 0)`;
      selectedBox.style.clipPath = sb.clipInset ?? 'none';
      offscreenTip.style.display = 'none';
    } else {
      selectedBox.style.display = 'none';
      offscreenTip.style.display = 'block';
    }

    const isGlobal = inspected.identity.selectedScope === 'component-global';
    inspected.sameSourceElements.forEach((sib, idx) => {
      if (!sib.isConnected) return;
      const box = computeClippedBox(sib);
      if (!box.visible) return;
      const div = document.createElement('div');
      div.className = `sibling-box ${isGlobal ? 'global-active' : ''}`;
      div.style.width = `${box.rect.width}px`;
      div.style.height = `${box.rect.height}px`;
      div.style.transform = `translate3d(${box.rect.left}px, ${box.rect.top}px, 0)`;
      div.style.clipPath = box.clipInset ?? 'none';
      const badge = document.createElement('span');
      badge.className = 'sibling-badge';
      badge.textContent = isGlobal ? `同步修改 #${idx + 2}` : `同组件复用 (不受影响)`;
      div.appendChild(badge);
      siblingsContainer.appendChild(div);
    });
  }

  function snapshotBeforePreview(el: HTMLElement, cssProp?: string) {
    let snap = draftSnapshots.get(el);
    if (!snap) {
      snap = {
        element: el,
        originalInlineStyles: new Map(),
        originalText: el.children.length === 0 ? el.textContent : null
      };
      draftSnapshots.set(el, snap);
    }
    if (cssProp && !snap.originalInlineStyles.has(cssProp)) {
      snap.originalInlineStyles.set(cssProp, {
        value: el.style.getPropertyValue(cssProp),
        priority: el.style.getPropertyPriority(cssProp)
      });
    }
  }

  function clearDraftPreviews() {
    for (const snap of draftSnapshots.values()) {
      for (const [prop, orig] of snap.originalInlineStyles.entries()) {
        if (orig.value) {
          snap.element.style.setProperty(prop, orig.value, orig.priority);
        } else {
          snap.element.style.removeProperty(prop);
        }
      }
      if (snap.originalText !== null && snap.element.children.length === 0) {
        snap.element.textContent = snap.originalText;
      }
    }
    draftSnapshots.clear();
  }

  function applyCurrentDraftToCanvas() {
    clearDraftPreviews();
    if (!inspected) return;

    const targets =
      inspected.identity.selectedScope === 'component-global'
        ? [inspected.element, ...inspected.sameSourceElements]
        : [inspected.element];

    if (draftText !== null && inspected.directText !== null && draftText !== inspected.directText) {
      for (const t of targets) {
        if (t.children.length === 0) {
          snapshotBeforePreview(t);
          t.textContent = draftText;
        }
      }
    }

    if (draftStyleValue.trim() !== '') {
      const cssProp = CSS_PROPERTY_MAP[draftStyleKey];
      for (const t of targets) {
        snapshotBeforePreview(t, cssProp);
        // Deliberately DO NOT set !important in preview so preview faithfully reflects inline specificity
        t.style.setProperty(cssProp, draftStyleValue.trim());
      }
    }

    scheduleGeometrySync();
    void refreshDryRunDiff();
  }

  function buildPatchPayload(dryRun: boolean): SinglePatchPayload | null {
    if (!inspected) return null;
    const scope = inspected.identity.selectedScope as 'single-element' | 'call-site' | 'component-global';
    const opt = inspected.scopeResolution.options.find((o) => o.scope === scope);
    if (!opt || !opt.enabled || !opt.targetLocation) return null;

    const hasTextChange =
      draftText !== null && inspected.directText !== null && draftText !== inspected.directText;
    const hasStyleChange = draftStyleValue.trim() !== '';
    if (!hasTextChange && !hasStyleChange) return null;

    const hs = detectDevHandshake();
    const payload: SinglePatchPayload = {
      patchId: `patch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      sessionToken: hs?.sessionToken ?? '',
      platform: 'web',
      targetLocation: opt.targetLocation,
      scope,
      dryRun,
      expectedSha256: !dryRun ? latestDryRun?.currentSha256 : undefined
    };

    if (hasTextChange && inspected.directText !== null) {
      payload.textEdit = {
        expectedOldText: inspected.directText,
        newText: draftText!
      };
    }

    if (hasStyleChange) {
      const val = draftStyleValue.trim();
      const twMatch =
        scope !== 'call-site'
          ? tryMatchTailwindClassReplacement(inspected.existingClassAttr, draftStyleKey, val)
          : null;
      if (twMatch) {
        payload.classEdit = { replaceMap: { [twMatch.oldToken]: twMatch.newToken } };
      } else {
        payload.styleEdit = { [draftStyleKey]: val };
      }
    }

    return payload;
  }

  async function refreshDryRunDiff() {
    latestDryRun = null;
    const hs = detectDevHandshake();
    const seq=++generation;
    applyBtn.disabled=true;
    const payload = buildPatchPayload(true);

    if (!payload) {
      diffSection.style.display = 'none';
      applyBtn.disabled = true;
      return;
    }

    if (!hs) {
      diffSection.style.display = 'block';
      diffFileLabel.textContent = '未接入本地写回插件（当前为浏览器安全预览）';
      diffPre.textContent =
        `已在页面实时预览并标出影响范围。\n如需一键写入本地源码，请在 vite.config.ts 添加：\n  import { vctPlugin } from '@vct/vite-plugin';\n  plugins: [vctPlugin(), ...]`;
      applyBtn.disabled = true;
      return;
    }

    try {
      const res = await transport.sendPatch(payload);
      if(seq!==generation)return;
      latestDryRun = res;
      diffSection.style.display = 'block';
      if (res.ok) {
        diffFileLabel.textContent = `即将修改文件：${res.targetFile}`;
        diffPre.textContent = res.diffSnippet || '(无差异)';
        applyBtn.disabled = false;
      } else {
        diffFileLabel.textContent = `安全拒写保护：${res.targetFile}`;
        diffPre.textContent = res.message;
        applyBtn.disabled = true;
      }
    } catch (err) {
      if(seq!==generation)return;
      diffSection.style.display = 'block';
      diffFileLabel.textContent = '本地写回服务连接失败';
      diffPre.textContent = String(err);
      applyBtn.disabled = true;
    }
  }

  function renderSelectedPanel() {
    refreshHandshakeStatus();
    agentSlot.hidden=!inspected || !detectDevHandshake()?.agent;
    if (!inspected) {
      emptyHint.style.display = 'block';
      selectedInfo.style.display = 'none';
      scopeSection.style.display = 'none';
      editSection.style.display = 'none';
      diffSection.style.display = 'none';
      parentBtn.disabled = true;
      applyBtn.disabled = true;
      return;
    }

    emptyHint.style.display = 'none';
    selectedInfo.style.display = 'block';
    scopeSection.style.display = 'block';
    editSection.style.display = 'block';

    const parentCandidate = inspected.element.parentElement;
    parentBtn.disabled = !parentCandidate || parentCandidate === document.body || parentCandidate === document.documentElement;

    const chainNames = inspected.identity.componentChain.map((c) => c.name);
    chainText.textContent =
      chainNames.length > 0
        ? `${chainNames.join(' › ')} › <${inspected.identity.tagName}>`
        : `<${inspected.identity.tagName}>`;

    const leaf = inspected.identity.leafSource;
    sourceText.textContent = leaf
      ? `定义点: ${leaf.filePath}:${leaf.line}:${leaf.column}`
      : `运行时元素 <${inspected.identity.tagName}> (本页同组件共 ${inspected.identity.reuseStats.sameDefinitionCountOnPage} 处)`;

    scopeOptionsEl.innerHTML = '';
    for (const opt of inspected.scopeResolution.options) {
      const labelEl = document.createElement('label');
      labelEl.className = `scope-item ${opt.enabled ? '' : 'disabled'}`;
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'vct-scope';
      radio.value = opt.scope;
      radio.checked = inspected.identity.selectedScope === opt.scope;
      radio.disabled = !opt.enabled;
      radio.addEventListener('change', () => {
        if (!inspected || !opt.enabled) return;
        inspected.identity.selectedScope = opt.scope;
        applyCurrentDraftToCanvas();
      });

      const textBox = document.createElement('div');
      const titleDiv = document.createElement('div');
      titleDiv.textContent = opt.label;
      textBox.appendChild(titleDiv);
      if (opt.targetLocation) {
        const sub = document.createElement('div');
        sub.className = 'mono';
        sub.style.color = '#94a3b8';
        sub.textContent = `→ ${opt.targetLocation.filePath}:${opt.targetLocation.line}`;
        textBox.appendChild(sub);
      }
      if (!opt.enabled && opt.disabledReason) {
        const reason = document.createElement('div');
        reason.style.color = '#fbbf24';
        reason.textContent = opt.disabledReason;
        textBox.appendChild(reason);
      }

      labelEl.appendChild(radio);
      labelEl.appendChild(textBox);
      scopeOptionsEl.appendChild(labelEl);
    }

    if (inspected.directText !== null) {
      textEditWrap.style.display = 'block';
      textInput.value = draftText ?? inspected.directText;
    } else {
      textEditWrap.style.display = 'none';
    }

    styleKeySelect.value = draftStyleKey;
    const meta = STYLE_FIELD_META.find((m) => m.key === draftStyleKey);
    styleValInput.placeholder = meta?.placeholder ?? '';
    styleValInput.value = draftStyleValue;
    oldValHint.textContent = `当前值: ${inspected.computedStyles[draftStyleKey] || 'auto'}`;
  }

  function selectElement(el: HTMLElement) {
    ++generation;
    agentPanel.reset();
    applyBtn.disabled=true;
    diffSection.style.display='none';
    clearDraftPreviews();
    verifyBannerSlot.innerHTML = '';
    inspected = inspectElement(el);
    draftText = inspected.directText;
    draftStyleValue = '';
    latestDryRun = null;
    renderSelectedPanel();
    scheduleGeometrySync();
  }

  function showBanner(kind: 'ok' | 'warn', msg: string) {
    verifyBannerSlot.innerHTML = '';
    const div = document.createElement('div');
    div.className = `banner ${kind}`;
    div.textContent = msg;
    verifyBannerSlot.appendChild(div);
  }

  function waitForHmrOrSettle(timeoutMs = 1200): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        window.removeEventListener('vct:hmr-after-update', onHmr);
        window.setTimeout(resolve, 90);
      };
      const onHmr = () => finish();
      window.addEventListener('vct:hmr-after-update', onHmr, { once: true });
      window.setTimeout(finish, timeoutMs);
    });
  }

  // --- UI Controls Event Wiring ---
  parentBtn.addEventListener('click', () => {
    if (inspected?.element.parentElement && inspected.element.parentElement !== document.body) {
      selectElement(inspected.element.parentElement);
    }
  });

  offscreenTip.addEventListener('click', () => {
    inspected?.element.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  textInput.addEventListener('input', () => {
    draftText = textInput.value;
    applyCurrentDraftToCanvas();
  });

  styleKeySelect.addEventListener('change', () => {
    draftStyleKey = styleKeySelect.value as EditableStyleKey;
    draftStyleValue = '';
    renderSelectedPanel();
    applyCurrentDraftToCanvas();
  });

  styleValInput.addEventListener('input', () => {
    draftStyleValue = styleValInput.value;
    applyCurrentDraftToCanvas();
  });

  resetDraftBtn.addEventListener('click', () => {
    if (!inspected) return;
    ++generation;
    clearDraftPreviews();
    draftText = inspected.directText;
    draftStyleValue = '';
    renderSelectedPanel();
    diffSection.style.display = 'none';
    applyBtn.disabled = true;
    scheduleGeometrySync();
  });

  applyBtn.addEventListener('click', async () => {
    if (!inspected) return;
    const payload = buildPatchPayload(false);
    if (!payload) return;

    applyBtn.disabled = true;

    agentPanel.reset();
    // 1. Strip temporary preview FIRST to capture clean pre-commit baseline of siblings & before-state
    const targetElBefore = inspected.element;
    const leafSourceRaw = targetElBefore.getAttribute('data-vct-source');
    const elementId = targetElBefore.id || null;
    const instanceIndex = inspected.identity.reuseStats.instanceIndex;
    const tagName = inspected.identity.tagName;
    const checkSiblingIsolation = inspected.identity.selectedScope === 'call-site';

    clearDraftPreviews();
    const beforeStyles = readComputedStyles(targetElBefore);
    const beforeText = inspected.directText;
    const baselineSiblings: SiblingSnapshot[] = inspected.sameSourceElements.map((sib) => ({
      rect: {
        width: sib.getBoundingClientRect().width,
        height: sib.getBoundingClientRect().height
      },
      styles: readComputedStyles(sib)
    }));

    try {
      const res = await transport.sendPatch(payload);
      if (!res.ok) {
        showBanner('warn', `写入已安全中止：${res.message}`);
        applyCurrentDraftToCanvas();
        return;
      }

      // 2. Wait for Vite HMR update and strip any lingering temporary preview styles
      await waitForHmrOrSettle();
      clearDraftPreviews();

      // 3. Re-anchor target & siblings from live post-HMR DOM and verify truth!
      const { target: postTarget, siblings: postSiblings } = findTargetAfterHmr({
        leafSourceRaw,
        elementId,
        instanceIndex,
        tagName
      });

      const expectedStylesForVerify: Partial<Record<EditableStyleKey, string | null>> =
        payload.styleEdit ??
        (draftStyleValue.trim() ? { [draftStyleKey]: draftStyleValue.trim() } : undefined) ??
        {};

      const verification = verifyAppliedTruth({
        targetFound: Boolean(postTarget),
        expectedText: payload.textEdit?.newText,
        actualText: postTarget && postTarget.children.length === 0 ? (postTarget.textContent ?? '') : undefined,
        expectedStyles: expectedStylesForVerify,
        actualStyles: postTarget ? readComputedStyles(postTarget) : undefined,
        checkSiblingIsolation,
        baselineSiblings,
        currentSiblings: postSiblings.map((sib) => ({
          rect: {
            width: sib.getBoundingClientRect().width,
            height: sib.getBoundingClientRect().height
          },
          styles: readComputedStyles(sib)
        }))
      });

      lastCommit = {
        patchId: payload.patchId,
        leafSourceRaw,
        elementId,
        instanceIndex,
        tagName,
        beforeStyles,
        beforeText
      };
      holdCompareBtn.style.display = 'inline-block';
      undoCommitBtn.style.display = 'inline-block';

      if (postTarget) {
        inspected = inspectElement(postTarget);
        draftText = inspected.directText;
        draftStyleValue = '';
        renderSelectedPanel();
        diffSection.style.display = 'none';
        scheduleGeometrySync();
      }

      showBanner(verification.status === 'verified' ? 'ok' : 'warn', verification.message);
    } catch (err) {
      showBanner('warn', `写入请求异常：${String(err)}`);
    }
  });

  // Hold-to-Compare Before State
  const restoreHoldPreview = () => {
    clearDraftPreviews();
    scheduleGeometrySync();
  };
  holdCompareBtn.addEventListener('pointerdown', () => {
    if (!lastCommit) return;
    const { target } = findTargetAfterHmr(lastCommit);
    if (!target) return;
    for (const [k, oldVal] of Object.entries(lastCommit.beforeStyles) as Array<[EditableStyleKey, string | undefined]>) {
      if (oldVal !== undefined) {
        const cssProp = CSS_PROPERTY_MAP[k];
        snapshotBeforePreview(target, cssProp);
        target.style.setProperty(cssProp, oldVal);
      }
    }
    if (lastCommit.beforeText !== null && target.children.length === 0) {
      snapshotBeforePreview(target);
      target.textContent = lastCommit.beforeText;
    }
    scheduleGeometrySync();
  });
  holdCompareBtn.addEventListener('pointerup', restoreHoldPreview);
  holdCompareBtn.addEventListener('pointercancel', restoreHoldPreview);
  holdCompareBtn.addEventListener('pointerleave', restoreHoldPreview);

  undoCommitBtn.addEventListener('click', async () => {
    if (!lastCommit) return;
    const hs = detectDevHandshake();
    try {
      const res = await transport.sendUndo({
        patchId: lastCommit.patchId,
        sessionToken: hs?.sessionToken ?? ''
      });
      if (!res.ok) {
        showBanner('warn', `撤回已拒绝：${res.message}`);
        return;
      }
      await waitForHmrOrSettle();
      const { target } = findTargetAfterHmr(lastCommit);
      lastCommit = null;
      holdCompareBtn.style.display = 'none';
      undoCommitBtn.style.display = 'none';
      if (target) {
        selectElement(target);
      }
      showBanner('ok', `↩ 已安全撤回源码修改（${res.targetFile}）`);
    } catch (err) {
      showBanner('warn', `撤回失败：${String(err)}`);
    }
  });

  // --- Host Document Capture Sandbox & Drag Gesture ---
  const onPointerMoveDoc = (e: PointerEvent) => {
    if (destroyed) return;
    if (dragState && inspected && e.pointerId === dragState.pointerId) {
      const dx = Math.round(e.clientX - dragState.startClientX);
      const dy = Math.round(e.clientY - dragState.startClientY);
      if (!dragState.hasMoved && Math.hypot(dx, dy) < 4) {
        return;
      }
      dragState.hasMoved = true;
      draftStyleKey = 'translate';
      draftStyleValue = `${dragState.baseTranslateX + dx}px ${dragState.baseTranslateY + dy}px`;
      styleKeySelect.value = 'translate';
      styleValInput.value = draftStyleValue;
      applyCurrentDraftToCanvas();
      return;
    }

    if (isInsideVct(e)) {
      hoveredEl = null;
      scheduleGeometrySync();
      return;
    }

    const target = e.target instanceof HTMLElement ? e.target : null;
    if (target && target !== document.body && target !== document.documentElement) {
      hoveredEl = target;
    } else {
      hoveredEl = null;
    }
    scheduleGeometrySync();
  };

  const onPointerDownCapture = (e: PointerEvent) => {
    if (destroyed || isInsideVct(e)) return;
    if (e.button !== 0) return;
    const target = e.target instanceof HTMLElement ? e.target : null;
    if (!target || target === document.body || target === document.documentElement) return;

    e.preventDefault();
    e.stopImmediatePropagation();

    if (!inspected || inspected.element !== target) {
      selectElement(target);
    }

    // Prepare drag baseline from current computed translate (strip preview first ONLY if starting fresh)
    const currentT = parseTranslatePair(
      draftStyleKey === 'translate' && draftStyleValue
        ? draftStyleValue
        : inspected?.computedStyles.translate
    );
    dragState = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      baseTranslateX: currentT.x,
      baseTranslateY: currentT.y,
      hasMoved: false
    };
  };

  const onPointerUpCapture = (e: PointerEvent) => {
    if (dragState && e.pointerId === dragState.pointerId) {
      dragState = null;
    }
    if (!isInsideVct(e)) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };

  const onSuppressHostAction = (e: Event) => {
    if (destroyed || isInsideVct(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  // Scroll & Resize & Route Watchers
  const onAnyScroll = () => scheduleGeometrySync();
  const resizeObserver = new ResizeObserver(() => scheduleGeometrySync());
  resizeObserver.observe(document.documentElement);

  const checkRouteChange = () => {
    const nextRoute = getCurrentRouteKey();
    if (nextRoute !== currentRoute) {
      currentRoute = nextRoute;
      ++generation;
      agentPanel.reset();
      clearDraftPreviews();
      inspected = null;
      hoveredEl = null;
      verifyBannerSlot.innerHTML = '';
      renderSelectedPanel();
      scheduleGeometrySync();
    }
  };

  const origPushState = history.pushState;
  const origReplaceState = history.replaceState;
  history.pushState = function (...args) {
    const ret = origPushState.apply(this, args);
    checkRouteChange();
    return ret;
  };
  history.replaceState = function (...args) {
    const ret = origReplaceState.apply(this, args);
    checkRouteChange();
    return ret;
  };

  window.addEventListener('popstate', checkRouteChange);
  window.addEventListener('hashchange', checkRouteChange);
  document.addEventListener('scroll', onAnyScroll, { capture: true, passive: true });
  window.addEventListener('resize', onAnyScroll, { passive: true });

  window.addEventListener('pointermove', onPointerMoveDoc, { capture: true, passive: true });
  window.addEventListener('pointerdown', onPointerDownCapture, { capture: true });
  window.addEventListener('pointerup', onPointerUpCapture, { capture: true });
  window.addEventListener('click', onSuppressHostAction, { capture: true });
  window.addEventListener('auxclick', onSuppressHostAction, { capture: true });
  window.addEventListener('submit', onSuppressHostAction, { capture: true });

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    ++generation;
    agentPanel.destroy();
    clearDraftPreviews();
    resizeObserver.disconnect();
    history.pushState = origPushState;
    history.replaceState = origReplaceState;
    window.removeEventListener('popstate', checkRouteChange);
    window.removeEventListener('hashchange', checkRouteChange);
    document.removeEventListener('scroll', onAnyScroll, { capture: true });
    window.removeEventListener('resize', onAnyScroll);
    window.removeEventListener('pointermove', onPointerMoveDoc, { capture: true });
    window.removeEventListener('pointerdown', onPointerDownCapture, { capture: true });
    window.removeEventListener('pointerup', onPointerUpCapture, { capture: true });
    window.removeEventListener('click', onSuppressHostAction, { capture: true });
    window.removeEventListener('auxclick', onSuppressHostAction, { capture: true });
    window.removeEventListener('submit', onSuppressHostAction, { capture: true });
    host.remove();
    if (activeController === controller) {
      activeController = null;
    }
  };

  closeBtn.addEventListener('click', () => destroy());

  const controller: VCTOverlayController = {
    destroy,
    isActive: () => !destroyed
  };
  activeController = controller;
  return controller;
}

export function toggleVCTOverlay(): boolean {
  if (activeController?.isActive()) {
    activeController.destroy();
    return false;
  }
  mountVCTOverlay();
  return true;
}
