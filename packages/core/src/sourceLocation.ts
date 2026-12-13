import type { SourceLocation, LogicalUnit } from './types.js';

export function formatSourceAttr(loc: SourceLocation): string {
  const normalizedPath = loc.filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  return `${normalizedPath}:${loc.line}:${loc.column}:${loc.tagName}`;
}

export function parseSourceAttr(raw: string | null | undefined): SourceLocation | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const lastColon = trimmed.lastIndexOf(':');
  if (lastColon <= 0) return null;
  const secondLastColon = trimmed.lastIndexOf(':', lastColon - 1);
  if (secondLastColon <= 0) return null;
  const thirdLastColon = trimmed.lastIndexOf(':', secondLastColon - 1);
  if (thirdLastColon <= 0) return null;

  const filePath = trimmed.slice(0, thirdLastColon);
  const line = Number(trimmed.slice(thirdLastColon + 1, secondLastColon));
  const column = Number(trimmed.slice(secondLastColon + 1, lastColon));
  const tagName = trimmed.slice(lastColon + 1);

  if (
    !filePath ||
    !tagName ||
    !Number.isInteger(line) ||
    line < 1 ||
    !Number.isInteger(column) ||
    column < 1
  ) {
    return null;
  }

  return { filePath, line, column, tagName };
}

export function formatLogicalUnit(
  pxDelta: number,
  unit: LogicalUnit = 'px',
  options?: { scaleFactor?: number; viewportWidth?: number; rootFontSize?: number }
): string {
  const scale = options?.scaleFactor && options.scaleFactor > 0 ? options.scaleFactor : 1;
  const logicalPx = pxDelta / scale;

  switch (unit) {
    case 'px':
      return `${Math.round(logicalPx)}px`;
    case 'pt':
      return `${Math.round(logicalPx)}pt`;
    case 'dp':
      return `${Math.round(logicalPx)}dp`;
    case 'rpx': {
      const vw = options?.viewportWidth && options.viewportWidth > 0 ? options.viewportWidth : 375;
      return `${Math.round((logicalPx / vw) * 750)}rpx`;
    }
    case 'rem': {
      const root = options?.rootFontSize && options.rootFontSize > 0 ? options.rootFontSize : 16;
      return `${Number((logicalPx / root).toFixed(3))}rem`;
    }
  }
}
