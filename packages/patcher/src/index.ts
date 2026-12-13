import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { dirname, extname, isAbsolute, resolve, sep } from 'node:path';
import type {
  PatchResponse,
  SinglePatchPayload,
  UndoPatchRequest,
  UndoPatchResponse
} from '@vct/core';
import { PatchRefusalError, patchJsxSource } from './jsxPatcher.js';
import { patchVueOrHtmlSource } from './vuePatcher.js';

const ALLOWED_EXTENSIONS = new Set(['.vue', '.jsx', '.tsx', '.html']);
const MAX_PAYLOAD_BYTES = 65536;

export function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export function buildCompactDiff(before: string, after: string, filePath: string): string {
  if (before === after) return '(文件内容无变化)';
  const oldLines = before.split('\n');
  const newLines = after.split('\n');

  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
    start++;
  }

  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (oldEnd >= start && newEnd >= start && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd--;
    newEnd--;
  }

  const ctxStart = Math.max(0, start - 1);
  const out: string[] = [`--- a/${filePath}`, `+++ b/${filePath}`, `@@ -${start + 1} +${start + 1} @@`];
  for (let i = ctxStart; i < start; i++) {
    out.push(`  ${oldLines[i]}`);
  }
  for (let i = start; i <= oldEnd; i++) {
    out.push(`- ${oldLines[i]}`);
  }
  for (let i = start; i <= newEnd; i++) {
    out.push(`+ ${newLines[i]}`);
  }
  if (oldEnd + 1 < oldLines.length) {
    out.push(`  ${oldLines[oldEnd + 1]}`);
  }
  return out.join('\n');
}

function atomicWriteUtf8(realTargetPath: string, content: string): void {
  const dir = dirname(realTargetPath);
  const tmpPath = resolve(
    dir,
    `.vct-tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`
  );
  try {
    writeFileSync(tmpPath, content, 'utf8');
    renameSync(tmpPath, realTargetPath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

interface UndoEntry {
  patchId: string;
  filePath: string;
  realFilePath: string;
  beforeContent: string;
  afterSha256: string;
}

export class VCTPatcherSession {
  public readonly projectRootReal: string;
  public readonly sessionToken: string;
  private readonly appliedCache = new Map<string, PatchResponse>();
  private readonly undoRecords = new Map<string, UndoEntry>();
  private readonly fileQueues = new Map<string, Promise<unknown>>();

  constructor(projectRoot: string, customSessionToken?: string) {
    this.projectRootReal = realpathSync(projectRoot);
    this.sessionToken = customSessionToken ?? randomBytes(24).toString('hex');
  }

  private enqueueFileWork<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = this.fileQueues.get(key) ?? Promise.resolve();
    const next = prev.then(
      () => fn(),
      () => fn()
    );
    this.fileQueues.set(
      key,
      next.then(
        () => undefined,
        () => undefined
      )
    );
    return next;
  }

  private resolveSafeRealPath(relFilePath: string): { ok: true; realPath: string; ext: string } | { ok: false; code: 'PATH_OUT_OF_BOUNDS' | 'UNSUPPORTED_EXTENSION'; message: string } {
    if (
      !relFilePath ||
      isAbsolute(relFilePath) ||
      relFilePath.split(/[\\/]/).includes('..')
    ) {
      return {
        ok: false,
        code: 'PATH_OUT_OF_BOUNDS',
        message: '拒绝越界或绝对文件路径'
      };
    }

    const ext = extname(relFilePath).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return {
        ok: false,
        code: 'UNSUPPORTED_EXTENSION',
        message: `不支持的文件后缀 ${ext}（V0.1 仅允许 .vue / .jsx / .tsx / .html）`
      };
    }

    const candidate = resolve(this.projectRootReal, relFilePath);
    if (!existsSync(candidate)) {
      return {
        ok: false,
        code: 'PATH_OUT_OF_BOUNDS',
        message: `目标源文件不存在：${relFilePath}`
      };
    }

    const real = realpathSync(candidate);
    const rootPrefix = this.projectRootReal.endsWith(sep)
      ? this.projectRootReal
      : `${this.projectRootReal}${sep}`;
    if (!real.startsWith(rootPrefix)) {
      return {
        ok: false,
        code: 'PATH_OUT_OF_BOUNDS',
        message: '检测到符号链接指向项目根目录之外，安全拦截写入'
      };
    }

    return { ok: true, realPath: real, ext };
  }

  public async applyPatch(payload: SinglePatchPayload): Promise<PatchResponse> {
    const dryRun = Boolean(payload.dryRun);
    const targetFile = payload.targetLocation?.filePath ?? '';

    if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_PAYLOAD_BYTES) {
      return {
        ok: false,
        patchId: payload.patchId,
        dryRun,
        targetFile,
        message: '请求载荷超过 64KB 安全上限',
        refusalCode: 'PAYLOAD_TOO_LARGE'
      };
    }

    if (payload.sessionToken !== this.sessionToken) {
      return {
        ok: false,
        patchId: payload.patchId,
        dryRun,
        targetFile,
        message: '无效的本地会话令牌（Session Token 校验未通过）',
        refusalCode: 'INVALID_TOKEN'
      };
    }

    if (!dryRun && this.appliedCache.has(payload.patchId)) {
      return this.appliedCache.get(payload.patchId)!;
    }

    const pathCheck = this.resolveSafeRealPath(targetFile);
    if (!pathCheck.ok) {
      return {
        ok: false,
        patchId: payload.patchId,
        dryRun,
        targetFile,
        message: pathCheck.message,
        refusalCode: pathCheck.code
      };
    }

    return this.enqueueFileWork(pathCheck.realPath, () => {
      if (!dryRun && this.appliedCache.has(payload.patchId)) {
        return this.appliedCache.get(payload.patchId)!;
      }

      const originalCode = readFileSync(pathCheck.realPath, 'utf8');
      const currentSha256 = sha256Hex(originalCode);

      if (!dryRun && payload.expectedSha256 && payload.expectedSha256 !== currentSha256) {
        return {
          ok: false,
          patchId: payload.patchId,
          dryRun,
          targetFile,
          currentSha256,
          message: '源文件已在外部（如 IDE）被修改，哈希不一致，安全中止覆盖',
          refusalCode: 'HASH_CONFLICT'
        };
      }

      let updatedCode: string;
      try {
        if (pathCheck.ext === '.jsx' || pathCheck.ext === '.tsx') {
          updatedCode = patchJsxSource(originalCode, payload);
        } else {
          updatedCode = patchVueOrHtmlSource(originalCode, payload, pathCheck.ext === '.vue');
        }
      } catch (err) {
        if (err instanceof PatchRefusalError) {
          return {
            ok: false,
            patchId: payload.patchId,
            dryRun,
            targetFile,
            currentSha256,
            message: err.message,
            refusalCode: err.code
          };
        }
        return {
          ok: false,
          patchId: payload.patchId,
          dryRun,
          targetFile,
          currentSha256,
          message: `AST 解析异常：${String(err)}`,
          refusalCode: 'SYNTAX_ERROR'
        };
      }

      const diffSnippet = buildCompactDiff(originalCode, updatedCode, targetFile);
      if (dryRun) {
        return {
          ok: true,
          patchId: payload.patchId,
          dryRun: true,
          targetFile,
          currentSha256,
          diffSnippet,
          message: '预览 Diff 生成成功'
        };
      }

      atomicWriteUtf8(pathCheck.realPath, updatedCode);
      const afterSha256 = sha256Hex(updatedCode);

      this.undoRecords.set(payload.patchId, {
        patchId: payload.patchId,
        filePath: targetFile,
        realFilePath: pathCheck.realPath,
        beforeContent: originalCode,
        afterSha256
      });
      if (this.undoRecords.size > 30) {
        const oldest = this.undoRecords.keys().next().value;
        if (oldest) this.undoRecords.delete(oldest);
      }

      const response: PatchResponse = {
        ok: true,
        patchId: payload.patchId,
        dryRun: false,
        targetFile,
        currentSha256,
        afterSha256,
        diffSnippet,
        message: '源码无损写入成功'
      };
      this.appliedCache.set(payload.patchId, response);
      return response;
    });
  }

  public async undoPatch(req: UndoPatchRequest): Promise<UndoPatchResponse> {
    if (req.sessionToken !== this.sessionToken) {
      return {
        ok: false,
        patchId: req.patchId,
        message: '无效的本地会话令牌'
      };
    }

    const record = this.undoRecords.get(req.patchId);
    if (!record) {
      return {
        ok: false,
        patchId: req.patchId,
        message: '未找到可撤回的变更记录（可能已撤回或服务已重启）'
      };
    }

    return this.enqueueFileWork(record.realFilePath, () => {
      const currentOnDisk = readFileSync(record.realFilePath, 'utf8');
      const diskHash = sha256Hex(currentOnDisk);

      if (diskHash !== record.afterSha256) {
        return {
          ok: false,
          patchId: req.patchId,
          targetFile: record.filePath,
          message: '该文件在保存后又被外部（如 IDE）修改过，为保护您的新代码已拒绝撤回覆盖'
        };
      }

      atomicWriteUtf8(record.realFilePath, record.beforeContent);
      this.undoRecords.delete(req.patchId);
      return {
        ok: true,
        patchId: req.patchId,
        targetFile: record.filePath,
        restoredSha256: sha256Hex(record.beforeContent),
        message: '已精确恢复至修改前源码'
      };
    });
  }
}

export { PatchRefusalError, patchJsxSource, patchVueOrHtmlSource };
