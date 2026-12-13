import { authorize, parseRequest, requestDesign, type DesignAgent } from './agent.js';
export { codexAgent, type DesignAgent, type DesignRequest } from './agent.js';
import { parse as babelParse } from '@babel/parser';
import { parse as parseVueSfc } from '@vue/compiler-sfc';
import MagicString from 'magic-string';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, relative } from 'node:path';
import type { Plugin } from 'vite';
import type { SinglePatchPayload, UndoPatchRequest } from '@vct/core';
import { VCTPatcherSession } from '@vct/patcher';

const VIRTUAL_CLIENT_ID = '/@vct-dev-client';
const RESOLVED_VIRTUAL_CLIENT_ID = '\0vct-dev-client';

const VUE_SKIP_TAGS = new Set([
  'template',
  'slot',
  'component',
  'transition',
  'transition-group',
  'Transition',
  'TransitionGroup',
  'keep-alive',
  'KeepAlive',
  'teleport',
  'Teleport',
  'suspense',
  'Suspense',
  'RouterView',
  'router-view',
  'RouterLink',
  'router-link'
]);

function getJsxTagName(nameNode: any): string {
  if (!nameNode) return '';
  if (nameNode.type === 'JSXIdentifier') return nameNode.name;
  if (nameNode.type === 'JSXMemberExpression') {
    return `${getJsxTagName(nameNode.object)}.${getJsxTagName(nameNode.property)}`;
  }
  return '';
}

export function instrumentJsxCode(code: string, relFilePath: string): { code: string; map: any } | null {
  let ast: any;
  try {
    ast = babelParse(code, {
      sourceType: 'module',
      plugins: ['jsx', 'typescript', 'decorators-legacy']
    });
  } catch {
    return null;
  }

  const ms = new MagicString(code);
  let mutated = false;

  const walk = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'JSXOpeningElement') {
      const tagName = getJsxTagName(node.name);
      if (tagName && tagName !== 'Fragment' && tagName !== 'React.Fragment') {
        const line = node.loc?.start?.line;
        const col = typeof node.loc?.start?.column === 'number' ? node.loc.start.column + 1 : null;
        if (line && col) {
          const attrs: any[] = node.attributes ?? [];
          const isNative = /^[a-z]/.test(tagName) && !tagName.includes('.');
          const attrName = isNative ? 'data-vct-source' : '__vctCallsite';
          const alreadyHas = attrs.some(
            (a) => a.type === 'JSXAttribute' && a.name?.name === attrName
          );
          if (!alreadyHas) {
            const insertPos = node.selfClosing ? node.end - 2 : node.end - 1;
            ms.appendLeft(insertPos, ` ${attrName}="${relFilePath}:${line}:${col}:${tagName}"`);
            mutated = true;
          }
        }
      }
    }

    for (const k of Object.keys(node)) {
      if (k === 'loc' || k === 'comments' || k === 'leadingComments' || k === 'trailingComments') {
        continue;
      }
      const val = node[k];
      if (Array.isArray(val)) {
        for (const child of val) walk(child);
      } else if (val && typeof val === 'object') {
        walk(val);
      }
    }
  };

  walk(ast.program);
  if (!mutated) return null;
  return {
    code: ms.toString(),
    map: ms.generateMap({ hires: true })
  };
}

export function instrumentVueSfcCode(code: string, relFilePath: string): { code: string; map: any } | null {
  const { descriptor, errors } = parseVueSfc(code, { filename: relFilePath });
  if (errors.length > 0 || !descriptor.template?.ast) return null;

  const ms = new MagicString(code);
  let mutated = false;

  const walk = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 1 && typeof node.tag === 'string' && !VUE_SKIP_TAGS.has(node.tag)) {
      const line = node.loc?.start?.line;
      const col = node.loc?.start?.column;
      const startOffset = node.loc?.start?.offset;
      if (line && col && typeof startOffset === 'number') {
        const isNative = /^[a-z]/.test(node.tag);
        const attrName = isNative ? 'data-vct-source' : 'data-vct-callsite';
        const props: any[] = node.props ?? [];
        const alreadyHas = props.some((p) => p.type === 6 && p.name === attrName);
        if (!alreadyHas) {
          const insertPos = startOffset + 1 + node.tag.length;
          ms.appendLeft(insertPos, ` ${attrName}="${relFilePath}:${line}:${col}:${node.tag}"`);
          mutated = true;
        }
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child);
    }
  };

  walk(descriptor.template.ast);
  if (!mutated) return null;
  return {
    code: ms.toString(),
    map: ms.generateMap({ hires: true })
  };
}

function readJsonBody(req: IncomingMessage, limitBytes = 70000): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function isLoopbackHost(headerVal: string | undefined): boolean {
  if (!headerVal) return true;
  const hostOnly = headerVal.replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
  return hostOnly === 'localhost' || hostOnly === '127.0.0.1';
}

export function vctPlugin(options: {agent?:DesignAgent} = {}): Plugin {
  let projectRoot = process.cwd();
  let session: VCTPatcherSession | null = null;

  return {
    name: 'vite-plugin-vct',
    apply: 'serve',
    enforce: 'pre',

    configResolved(config) {
      projectRoot = config.root;
      session = new VCTPatcherSession(projectRoot);
    },

    resolveId(id) {
      if (id === VIRTUAL_CLIENT_ID) return RESOLVED_VIRTUAL_CLIENT_ID;
      return null;
    },

    load(id) {
      if (id === RESOLVED_VIRTUAL_CLIENT_ID && session) {
        return [
          `window.__VCT_DEV_HANDSHAKE__ = { endpoint: "/__vct", sessionToken: ${JSON.stringify(session.sessionToken)} };`,
          `window.__VCT_DEV_HANDSHAKE__.agent = ${!!options.agent};`,
          `if (import.meta.hot) {`,
          `  import.meta.hot.on("vite:afterUpdate", () => {`,
          `    window.dispatchEvent(new CustomEvent("vct:hmr-after-update"));`,
          `  });`,
          `}`
        ].join('\n');
      }
      return null;
    },

    transformIndexHtml() {
      return [
        {
          tag: 'script',
          attrs: { type: 'module', src: VIRTUAL_CLIENT_ID },
          injectTo: 'head-prepend'
        }
      ];
    },

    transform(code, id) {
      if (!id || id.startsWith('\0') || id.includes('node_modules')) return null;
      const [cleanPath, query = ''] = id.split('?');
      if (query.includes('vue') && query.includes('type=style')) return null;
      if (query.includes('vue') && query.includes('type=script')) return null;

      const relPath = relative(projectRoot, cleanPath).replace(/\\/g, '/');
      if (!relPath || relPath.startsWith('..')) return null;

      const ext = extname(cleanPath).toLowerCase();
      if (ext === '.jsx' || ext === '.tsx') {
        return instrumentJsxCode(code, relPath);
      }
      if (ext === '.vue' && !query) {
        return instrumentVueSfcCode(code, relPath);
      }
      return null;
    },

    configureServer(server) {
      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next) => {
        const url = req.url?.split('?')[0];
        if (url === '/__vct/agent') {
          const token=req.headers['x-vct-token'];
          res.setHeader('Cache-Control','no-store');
          if(!session || typeof token!=='string' || !authorize(req.headers.host,req.headers.origin,token,session.sessionToken)){
            res.writeHead(403).end();return;
          }
          if(!options.agent){res.writeHead(503).end();return;}
          if(req.method!=='POST' || !req.headers['content-type']?.startsWith('application/json')){
            res.writeHead(400).end();return;
          }
          const ctrl=new AbortController();
          const abort=()=>ctrl.abort();
          res.once('close',abort);
          let timer:NodeJS.Timeout|undefined;
          const send=(event:unknown)=>{if(!res.destroyed&&!res.writableEnded)res.write(JSON.stringify(event)+'\n')};
          const status=(message:string)=>send({type:'status',message});
          try{
            const input=parseRequest(await readJsonBody(req,8192));
            if(res.destroyed)return;
            res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8'});
            status('已连接，Agent 正在分析选中元素…');
            timer=setTimeout(()=>{
              abort();
              send({type:'error',message:'请求超时，请重试。'});
              res.end();
            },180000);
            send(await requestDesign(input,options.agent,ctrl.signal,status));
          }catch{
            if(!res.headersSent)res.writeHead(400);
            send({type:'error',message:'没有收到有效建议，请检查 Agent 登录或换一种描述。'});
          }finally{
            clearTimeout(timer);
            res.off('close',abort);
            if(!res.writableEnded)res.end();
          }
          return;
        }
        if (url !== '/__vct/patch' && url !== '/__vct/undo') {
          next();
          return;
        }

        res.setHeader('content-type', 'application/json; charset=utf-8');

        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, message: 'Method Not Allowed' }));
          return;
        }

        if (!isLoopbackHost(req.headers.host) || !isLoopbackHost(req.headers.origin)) {
          res.statusCode = 403;
          res.end(JSON.stringify({ ok: false, message: 'Forbidden origin or host' }));
          return;
        }

        if (!session) {
          session = new VCTPatcherSession(projectRoot);
        }

        try {
          const body = await readJsonBody(req);
          const headerToken = req.headers['x-vct-token'];
          if (typeof headerToken === 'string' && headerToken && !body.sessionToken) {
            body.sessionToken = headerToken;
          }

          if (url === '/__vct/patch') {
            const out = await session.applyPatch(body as SinglePatchPayload);
            res.statusCode = out.ok ? 200 : 400;
            res.end(JSON.stringify(out));
          } else {
            const out = await session.undoPatch(body as UndoPatchRequest);
            res.statusCode = out.ok ? 200 : 400;
            res.end(JSON.stringify(out));
          }
        } catch (err) {
          const isTooLarge = String(err).includes('PAYLOAD_TOO_LARGE');
          res.statusCode = isTooLarge ? 413 : 400;
          res.end(
            JSON.stringify({
              ok: false,
              message: isTooLarge ? '请求体超过上限' : `请求解析失败: ${String(err)}`,
              refusalCode: isTooLarge ? 'PAYLOAD_TOO_LARGE' : undefined
            })
          );
        }
      });
    }
  };
}

export default vctPlugin;
