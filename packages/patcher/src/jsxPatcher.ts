import { parse as babelParse } from '@babel/parser';
import MagicString from 'magic-string';
import type { EditableStyleKey, SinglePatchPayload } from '@vct/core';

export class PatchRefusalError extends Error {
  constructor(
    public readonly code: 'NODE_NOT_FOUND' | 'DYNAMIC_BINDING' | 'SYNTAX_ERROR',
    message: string
  ) {
    super(message);
  }
}

function getJsxTagName(nameNode: any): string {
  if (!nameNode) return '';
  if (nameNode.type === 'JSXIdentifier') return nameNode.name;
  if (nameNode.type === 'JSXMemberExpression') {
    return `${getJsxTagName(nameNode.object)}.${getJsxTagName(nameNode.property)}`;
  }
  return '';
}

function escapeJsxText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\{/g, '&#123;')
    .replace(/\}/g, '&#125;');
}

export function patchJsxSource(code: string, payload: SinglePatchPayload): string {
  const ast = babelParse(code, {
    sourceType: 'module',
    plugins: ['jsx', 'typescript', 'decorators-legacy']
  });

  const matches: any[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'JSXElement') {
      const open = node.openingElement;
      const line = open?.loc?.start?.line;
      const col = typeof open?.loc?.start?.column === 'number' ? open.loc.start.column + 1 : -1;
      const tag = getJsxTagName(open?.name);
      if (
        line === payload.targetLocation.line &&
        col === payload.targetLocation.column &&
        tag === payload.targetLocation.tagName
      ) {
        matches.push(node);
      }
    }
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'comments' || key === 'leadingComments' || key === 'trailingComments') {
        continue;
      }
      const val = node[key];
      if (Array.isArray(val)) {
        for (const item of val) walk(item);
      } else if (val && typeof val === 'object') {
        walk(val);
      }
    }
  };
  walk(ast.program);

  if (matches.length !== 1) {
    throw new PatchRefusalError(
      'NODE_NOT_FOUND',
      `未能唯一命中目标 JSX 节点 ${payload.targetLocation.tagName} (${payload.targetLocation.line}:${payload.targetLocation.column})，命中数：${matches.length}`
    );
  }

  const jsxEl = matches[0];
  const openEl = jsxEl.openingElement;
  const ms = new MagicString(code);

  // 1. Static Text Edit
  if (payload.textEdit) {
    const children: any[] = jsxEl.children ?? [];
    if (children.some((c) => c.type === 'JSXExpressionContainer')) {
      throw new PatchRefusalError(
        'DYNAMIC_BINDING',
        '检测到 JSX 动态文本表达式或国际化调用，安全拒绝覆盖静态文本'
      );
    }
    if (children.some((c) => c.type === 'JSXElement' || c.type === 'JSXFragment')) {
      throw new PatchRefusalError('DYNAMIC_BINDING', '目标节点包含子组件标签，不支持整段纯文本覆盖');
    }
    const textNodes = children.filter((c) => c.type === 'JSXText');
    const escaped = escapeJsxText(payload.textEdit.newText);
    if (textNodes.length === 0) {
      if (openEl.selfClosing) {
        throw new PatchRefusalError('DYNAMIC_BINDING', '自闭合标签不支持直接写入内部文本');
      }
      ms.appendLeft(openEl.end, escaped);
    } else {
      const first = textNodes[0];
      const rawSlice = code.slice(first.start, first.end);
      const leadMatch = rawSlice.match(/^\s*/)?.[0] ?? '';
      const trailMatch = rawSlice.match(/\s*$/)?.[0] ?? '';
      const nextContent =
        rawSlice.trim().length > 0 ? `${leadMatch}${escaped}${trailMatch}` : escaped;
      ms.overwrite(first.start, textNodes[textNodes.length - 1].end, nextContent);
    }
  }

  // 2. Static className Token Replacement
  if (payload.classEdit) {
    const classAttr = (openEl.attributes ?? []).find(
      (a: any) => a.type === 'JSXAttribute' && a.name?.name === 'className'
    );
    if (classAttr) {
      if (!classAttr.value || classAttr.value.type !== 'StringLiteral') {
        throw new PatchRefusalError('DYNAMIC_BINDING', '检测到动态 className 表达式，安全拒绝直接改写类名');
      }
      const tokens = classAttr.value.value.split(/\s+/).filter(Boolean);
      const updated = tokens.map((tok: string) => payload.classEdit!.replaceMap[tok] ?? tok);
      ms.overwrite(classAttr.value.start, classAttr.value.end, JSON.stringify(updated.join(' ')));
    }
  }

  // 3. Static Style Object Merge
  if (payload.styleEdit && Object.keys(payload.styleEdit).length > 0) {
    const entries = Object.entries(payload.styleEdit).filter(
      ([, v]) => v !== undefined && v !== null
    ) as Array<[EditableStyleKey, string]>;

    const styleAttr = (openEl.attributes ?? []).find(
      (a: any) => a.type === 'JSXAttribute' && a.name?.name === 'style'
    );

    if (!styleAttr) {
      const pairs = entries.map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(', ');
      const insertPos = openEl.selfClosing ? openEl.end - 2 : openEl.end - 1;
      ms.appendLeft(insertPos, ` style={{ ${pairs} }}`);
    } else {
      if (
        !styleAttr.value ||
        styleAttr.value.type !== 'JSXExpressionContainer' ||
        styleAttr.value.expression.type !== 'ObjectExpression'
      ) {
        throw new PatchRefusalError(
          'DYNAMIC_BINDING',
          '检测到非静态对象字面量的动态 style={...} 绑定，安全拒绝直写'
        );
      }

      const objExpr = styleAttr.value.expression;
      const props: any[] = objExpr.properties ?? [];
      if (props.some((p) => p.type === 'SpreadElement')) {
        throw new PatchRefusalError('DYNAMIC_BINDING', 'style 对象包含展开运算符 ...，安全拒绝直写');
      }

      const toAppend: string[] = [];
      for (const [k, v] of entries) {
        const existingProp = props.find((p) => {
          if (p.type !== 'ObjectProperty') return false;
          const pName =
            p.key.type === 'Identifier'
              ? p.key.name
              : p.key.type === 'StringLiteral'
                ? p.key.value
                : '';
          return pName === k;
        });

        if (existingProp) {
          const valNode = existingProp.value;
          const isStaticLiteral =
            valNode.type === 'StringLiteral' ||
            valNode.type === 'NumericLiteral' ||
            (valNode.type === 'UnaryExpression' && valNode.argument?.type === 'NumericLiteral');
          if (!isStaticLiteral) {
            throw new PatchRefusalError(
              'DYNAMIC_BINDING',
              `style.${k} 当前绑定了动态变量或表达式，安全拒绝覆盖`
            );
          }
          ms.overwrite(valNode.start, valNode.end, JSON.stringify(v));
        } else {
          toAppend.push(`${k}: ${JSON.stringify(v)}`);
        }
      }

      if (toAppend.length > 0) {
        if (props.length === 0) {
          ms.overwrite(objExpr.start, objExpr.end, `{ ${toAppend.join(', ')} }`);
        } else {
          const lastProp = props[props.length - 1];
          ms.appendLeft(lastProp.end, `, ${toAppend.join(', ')}`);
        }
      }
    }
  }

  const nextCode = ms.toString();

  // Secondary AST syntax verification before returning
  try {
    babelParse(nextCode, {
      sourceType: 'module',
      plugins: ['jsx', 'typescript', 'decorators-legacy']
    });
  } catch (err) {
    throw new PatchRefusalError('SYNTAX_ERROR', `生成代码未通过二次语法校验：${String(err)}`);
  }

  return nextCode;
}
