import type { EditableStyleKey, VerificationResult } from './types.js';

const TAILWIND_SCALE_MAP: Partial<Record<EditableStyleKey, { prefix: RegExp; values: Record<string, string> }>> = {
  paddingTop: {
    prefix: /^(p|py|pt)-(\d+|px)$/,
    values: { '8px': 'p-2', '12px': 'p-3', '16px': 'p-4', '24px': 'p-6', '32px': 'p-8' }
  },
  borderRadius: {
    prefix: /^rounded(?:-(none|sm|md|lg|xl|2xl|3xl|full))?$/,
    values: { '0px': 'rounded-none', '4px': 'rounded-sm', '8px': 'rounded-lg', '12px': 'rounded-xl', '16px': 'rounded-2xl' }
  },
  fontSize: {
    prefix: /^text-(xs|sm|base|lg|xl|2xl|3xl)$/,
    values: { '12px': 'text-xs', '14px': 'text-sm', '16px': 'text-base', '18px': 'text-lg', '20px': 'text-xl', '24px': 'text-2xl' }
  }
};

/**
 * 若元素已有匹配的静态 Tailwind 工具类且新值恰好对齐标准刻度，则生成无冲突的类替换映射。
 */
export function tryMatchTailwindClassReplacement(
  existingClassAttr: string,
  styleKey: EditableStyleKey,
  newValue: string
): { oldToken: string; newToken: string } | null {
  const rule = TAILWIND_SCALE_MAP[styleKey];
  if (!rule) return null;
  const targetToken = rule.values[newValue.trim()];
  if (!targetToken) return null;

  const tokens = existingClassAttr.split(/\s+/).filter(Boolean);
  const matched = tokens.find((tok) => rule.prefix.test(tok));
  if (!matched || matched === targetToken) return null;

  // 若旧类名是四向简写 p-4，只有当目标也是同前缀 p-* 时才直接替换，避免误删其余三边内边距
  if (matched.startsWith('p-') && !targetToken.startsWith('p-')) {
    return null;
  }

  return { oldToken: matched, newToken: targetToken };
}

export function parseCssColorToRgba(input: string): [number, number, number, number] | null {
  const s = input.trim().toLowerCase();
  const hexMatch = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (hexMatch) {
    const h = hexMatch[1];
    if (h.length === 3) {
      return [
        parseInt(h[0] + h[0], 16),
        parseInt(h[1] + h[1], 16),
        parseInt(h[2] + h[2], 16),
        1
      ];
    }
    return [
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16),
      1
    ];
  }

  const rgbMatch = s.match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/);
  if (rgbMatch) {
    return [
      Math.round(Number(rgbMatch[1])),
      Math.round(Number(rgbMatch[2])),
      Math.round(Number(rgbMatch[3])),
      rgbMatch[4] !== undefined ? Number(rgbMatch[4]) : 1
    ];
  }
  return null;
}

export function parseTranslatePair(raw: string | undefined | null): { x: number; y: number } {
  if (!raw || raw === 'none') return { x: 0, y: 0 };
  const parts = raw.trim().split(/\s+/);
  const x = parseFloat(parts[0] || '0');
  const y = parts.length > 1 ? parseFloat(parts[1] || '0') : 0;
  return {
    x: Number.isFinite(x) ? x : 0,
    y: Number.isFinite(y) ? y : 0
  };
}

export function isStyleValueMatched(
  key: EditableStyleKey,
  expected: string,
  actualComputed: string
): boolean {
  if (key === 'color' || key === 'backgroundColor') {
    const expRgba = parseCssColorToRgba(expected);
    const actRgba = parseCssColorToRgba(actualComputed);
    if (expRgba && actRgba) {
      return (
        Math.abs(expRgba[0] - actRgba[0]) <= 1 &&
        Math.abs(expRgba[1] - actRgba[1]) <= 1 &&
        Math.abs(expRgba[2] - actRgba[2]) <= 1 &&
        Math.abs(expRgba[3] - actRgba[3]) <= 0.05
      );
    }
    return expected.trim().toLowerCase() === actualComputed.trim().toLowerCase();
  }

  if (key === 'translate') {
    const expT = parseTranslatePair(expected);
    const actT = parseTranslatePair(actualComputed);
    return Math.abs(expT.x - actT.x) <= 1.5 && Math.abs(expT.y - actT.y) <= 1.5;
  }

  const expNum = parseFloat(expected);
  const actNum = parseFloat(actualComputed);
  if (Number.isFinite(expNum) && Number.isFinite(actNum)) {
    return Math.abs(expNum - actNum) <= 1.5;
  }

  return expected.trim() === actualComputed.trim();
}

export interface SiblingSnapshot {
  rect: { width: number; height: number };
  styles: Partial<Record<EditableStyleKey, string>>;
}

export function verifyAppliedTruth(params: {
  targetFound: boolean;
  expectedText?: string;
  actualText?: string;
  expectedStyles?: Partial<Record<EditableStyleKey, string | null>>;
  actualStyles?: Partial<Record<EditableStyleKey, string>>;
  checkSiblingIsolation: boolean;
  baselineSiblings?: SiblingSnapshot[];
  currentSiblings?: SiblingSnapshot[];
}): VerificationResult {
  if (!params.targetFound) {
    return {
      status: 'target-missing',
      message: '⚠️ HMR 后未能重新定位目标节点，请刷新页面确认结构变化。',
      mismatchedKeys: [],
      affectedSiblingCount: 0
    };
  }

  if (
    params.expectedText !== undefined &&
    params.actualText !== undefined &&
    params.expectedText.trim() !== params.actualText.trim()
  ) {
    return {
      status: 'style-overridden',
      message: '⚠️ 源码已写入，但页面实际文本与预期不一致（可能被运行时逻辑覆盖）。',
      mismatchedKeys: [],
      affectedSiblingCount: 0
    };
  }

  const mismatchedKeys: EditableStyleKey[] = [];
  if (params.expectedStyles && params.actualStyles) {
    for (const [k, expVal] of Object.entries(params.expectedStyles) as Array<[EditableStyleKey, string | null | undefined]>) {
      if (expVal === undefined || expVal === null) continue;
      const actVal = params.actualStyles[k] ?? '';
      if (!isStyleValueMatched(k, expVal, actVal)) {
        mismatchedKeys.push(k);
      }
    }
  }

  if (mismatchedKeys.length > 0) {
    return {
      status: 'style-overridden',
      message: `⚠️ 源码已写入，但页面实际样式未达预期（属性 ${mismatchedKeys.join(', ')} 可能被更高优先级 CSS 或 !important 覆盖）。`,
      mismatchedKeys,
      affectedSiblingCount: 0
    };
  }

  let affectedSiblingCount = 0;
  if (
    params.checkSiblingIsolation &&
    params.baselineSiblings &&
    params.currentSiblings &&
    params.baselineSiblings.length === params.currentSiblings.length
  ) {
    for (let i = 0; i < params.baselineSiblings.length; i++) {
      const base = params.baselineSiblings[i];
      const curr = params.currentSiblings[i];
      const sizeChanged =
        Math.abs(base.rect.width - curr.rect.width) > 1.5 ||
        Math.abs(base.rect.height - curr.rect.height) > 1.5;
      let styleChanged = false;
      for (const [sk, baseVal] of Object.entries(base.styles) as Array<[EditableStyleKey, string | undefined]>) {
        if (baseVal !== undefined && curr.styles[sk] !== undefined && baseVal !== curr.styles[sk]) {
          styleChanged = true;
          break;
        }
      }
      if (sizeChanged || styleChanged) {
        affectedSiblingCount++;
      }
    }
  }

  if (affectedSiblingCount > 0) {
    return {
      status: 'collateral-change',
      message: `⚠️ 目标已生效，但检测到同页其余 ${affectedSiblingCount} 处复用实例也发生了变化。`,
      mismatchedKeys: [],
      affectedSiblingCount
    };
  }

  const siblingNote =
    params.checkSiblingIsolation && params.baselineSiblings && params.baselineSiblings.length > 0
      ? `（同页其余 ${params.baselineSiblings.length} 处复用实例未受影响）`
      : '';

  return {
    status: 'verified',
    message: `✅ 源码已生效 · 页面实测与预期一致${siblingNote}`,
    mismatchedKeys: [],
    affectedSiblingCount: 0
  };
}
