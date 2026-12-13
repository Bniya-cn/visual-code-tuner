import { parse as parseVueSfc } from '@vue/compiler-sfc';
import { baseParse as parseHtmlDom } from '@vue/compiler-dom';
import MagicString from 'magic-string';
import { CSS_PROPERTY_MAP, type EditableStyleKey, type SinglePatchPayload } from '@vct/core';
import { PatchRefusalError } from './jsxPatcher.js';

function escapeTemplateText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\{\{/g, '&#123;&#123;')
    .replace(/\}\}/g, '&#125;&#125;');
}

function parseInlineStyleString(styleStr: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of styleStr.split(';')) {
    const idx = part.indexOf(':');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) map.set(k, v);
  }
  return map;
}

function serializeInlineStyleMap(map: Map<string, string>): string {
  return Array.from(map.entries())
    .map(([k, v]) => `${k}: ${v}`)
    .join('; ');
}

function findOpeningTagInsertOffset(code: string, startOffset: number, endOffset: number): number {
  let inQuote: '"' | "'" | null = null;
  for (let i = startOffset; i < endOffset; i++) {
    const ch = code[i];
    if (inQuote) {
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      continue;
    }
    if (ch === '/' && code[i + 1] === '>') {
      return i;
    }
    if (ch === '>') {
      return i;
    }
  }
  throw new PatchRefusalError('SYNTAX_ERROR', '未能定位模板起始标签闭合位置');
}

export function patchVueOrHtmlSource(
  code: string,
  payload: SinglePatchPayload,
  isVueSfc: boolean
): string {
  let rootAst: any;
  if (isVueSfc) {
    const { descriptor, errors } = parseVueSfc(code, { filename: payload.targetLocation.filePath });
    if (errors.length > 0 || !descriptor.template?.ast) {
      throw new PatchRefusalError('SYNTAX_ERROR', '原始 Vue SFC 文件解析失败或缺少 <template>');
    }
    rootAst = descriptor.template.ast;
  } else {
    rootAst = parseHtmlDom(code);
  }

  const matches: any[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 1) {
      const line = node.loc?.start?.line;
      const col = node.loc?.start?.column;
      if (
        line === payload.targetLocation.line &&
        col === payload.targetLocation.column &&
        node.tag === payload.targetLocation.tagName
      ) {
        matches.push(node);
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child);
    }
  };
  walk(rootAst);

  if (matches.length !== 1) {
    throw new PatchRefusalError(
      'NODE_NOT_FOUND',
      `未能唯一命中目标模板节点 <${payload.targetLocation.tagName}> (${payload.targetLocation.line}:${payload.targetLocation.column})，命中数：${matches.length}`
    );
  }

  const elNode = matches[0];
  const props: any[] = elNode.props ?? [];
  const ms = new MagicString(code);

  // 1. Static Text Edit
  if (payload.textEdit) {
    const hasTextDirective = props.some(
      (p) => p.type === 7 && (p.name === 'text' || p.name === 'html')
    );
    if (hasTextDirective) {
      throw new PatchRefusalError('DYNAMIC_BINDING', '检测到 v-text / v-html 指令，安全拒绝覆盖文本');
    }

    const children: any[] = elNode.children ?? [];
    if (children.some((c) => c.type === 5)) {
      throw new PatchRefusalError(
        'DYNAMIC_BINDING',
        '检测到模板插值表达式 {{ ... }} 或国际化调用，安全拒绝覆盖静态文本'
      );
    }
    if (children.some((c) => c.type === 1)) {
      throw new PatchRefusalError('DYNAMIC_BINDING', '目标元素包含子标签，不支持纯文本覆盖');
    }

    const textNodes = children.filter((c) => c.type === 2);
    const escaped = escapeTemplateText(payload.textEdit.newText);
    if (textNodes.length === 0) {
      const closeOpenIdx = findOpeningTagInsertOffset(
        code,
        elNode.loc.start.offset,
        elNode.loc.end.offset
      );
      if (code[closeOpenIdx] === '/') {
        throw new PatchRefusalError('DYNAMIC_BINDING', '自闭合标签不支持直接写入内部文本');
      }
      ms.appendLeft(closeOpenIdx + 1, escaped);
    } else {
      const first = textNodes[0];
      const last = textNodes[textNodes.length - 1];
      const rawSlice = code.slice(first.loc.start.offset, last.loc.end.offset);
      const lead = rawSlice.match(/^\s*/)?.[0] ?? '';
      const trail = rawSlice.match(/\s*$/)?.[0] ?? '';
      const nextText = rawSlice.trim().length > 0 ? `${lead}${escaped}${trail}` : escaped;
      ms.overwrite(first.loc.start.offset, last.loc.end.offset, nextText);
    }
  }

  // 2. Static class Replacement
  if (payload.classEdit) {
    const hasDynamicClass = props.some(
      (p) => p.type === 7 && p.name === 'bind' && p.arg?.content === 'class'
    );
    if (hasDynamicClass) {
      throw new PatchRefusalError('DYNAMIC_BINDING', '检测到动态 :class 绑定，安全拒绝直接替换静态类');
    }
    const classAttr = props.find((p) => p.type === 6 && p.name === 'class');
    if (classAttr?.value) {
      const tokens = String(classAttr.value.content).split(/\s+/).filter(Boolean);
      const updated = tokens.map((tok: string) => payload.classEdit!.replaceMap[tok] ?? tok);
      ms.overwrite(
        classAttr.value.loc.start.offset,
        classAttr.value.loc.end.offset,
        `"${updated.join(' ')}"`
      );
    }
  }

  // 3. Static style Attribute Merge
  if (payload.styleEdit && Object.keys(payload.styleEdit).length > 0) {
    const hasDynamicStyle = props.some(
      (p) => p.type === 7 && p.name === 'bind' && p.arg?.content === 'style'
    );
    if (hasDynamicStyle) {
      throw new PatchRefusalError('DYNAMIC_BINDING', '检测到动态 :style 绑定，安全拒绝覆盖');
    }

    const entries = Object.entries(payload.styleEdit).filter(
      ([, v]) => v !== undefined && v !== null
    ) as Array<[EditableStyleKey, string]>;

    const styleAttr = props.find((p) => p.type === 6 && p.name === 'style');
    if (styleAttr?.value) {
      const styleMap = parseInlineStyleString(String(styleAttr.value.content));
      for (const [k, v] of entries) {
        styleMap.set(CSS_PROPERTY_MAP[k], v);
      }
      ms.overwrite(
        styleAttr.value.loc.start.offset,
        styleAttr.value.loc.end.offset,
        `"${serializeInlineStyleMap(styleMap)}"`
      );
    } else {
      const styleMap = new Map<string, string>();
      for (const [k, v] of entries) {
        styleMap.set(CSS_PROPERTY_MAP[k], v);
      }
      const insertPos = findOpeningTagInsertOffset(
        code,
        elNode.loc.start.offset,
        elNode.loc.end.offset
      );
      ms.appendLeft(insertPos, ` style="${serializeInlineStyleMap(styleMap)}"`);
    }
  }

  const nextCode = ms.toString();

  // Secondary syntax verification
  if (isVueSfc) {
    const check = parseVueSfc(nextCode, { filename: payload.targetLocation.filePath });
    if (check.errors.length > 0) {
      throw new PatchRefusalError(
        'SYNTAX_ERROR',
        `修改后 Vue SFC 未通过语法校验：${check.errors[0].message}`
      );
    }
  } else {
    parseHtmlDom(nextCode, {
      onError(err) {
        throw new PatchRefusalError('SYNTAX_ERROR', `修改后 HTML 未通过语法校验：${err.message}`);
      }
    });
  }

  return nextCode;
}
