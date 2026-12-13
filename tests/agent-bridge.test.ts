import { describe, expect, it, vi } from 'vitest';
import { authorize, parseRequest, parseResult, requestDesign } from '../packages/vite-plugin/src/agent';

const rawRequest = (patch: Record<string, unknown> = {}) => ({
  intent: 'make the button calmer',
  tag: 'button',
  styles: { color: '#112233' },
  image: false,
  ...patch,
});

const rawResult = (patch: Record<string, unknown> = {}) => ({
  summary: 'Calmer button',
  variants: [
    { label: 'Soft', key: 'color', value: '#334455' },
    { label: 'Dense', key: 'paddingTop', value: '8px' },
  ],
  ...patch,
});

describe('parseRequest', () => {
  it('trims the intent and keeps only known fields', () => {
    const parsed = parseRequest(rawRequest({ intent: '  tighten spacing  ' }));
    expect(parsed.intent).toBe('tighten spacing');
    expect(parsed.tag).toBe('button');
    expect(parsed.styles).toEqual({ color: '#112233' });
  });

  it('accepts a legal subset of whitelisted CSS properties', () => {
    const styles = { backgroundColor: '#ff0000', fontSize: '16px', fontWeight: '600' };
    expect(parseRequest(rawRequest({ styles })).styles).toEqual(styles);
  });

  it('rejects empty, overlong and non-object payloads', () => {
    expect(() => parseRequest(null)).toThrow();
    expect(() => parseRequest(rawRequest({ intent: '   ' }))).toThrow();
    expect(() => parseRequest(rawRequest({ intent: 'x'.repeat(601) }))).toThrow();
  });

  it('rejects field escalation and unknown top-level keys', () => {
    for (const extra of [{ html: '<b>x</b>' }, { text: 'page text' }, { path: '/etc/passwd' }, { url: 'https://evil.test' }, { selector: 'body' }]) {
      expect(() => parseRequest(rawRequest(extra))).toThrow();
    }
  });

  it('rejects unknown style properties and malicious CSS values', () => {
    expect(() => parseRequest(rawRequest({ styles: { backgroundImage: 'url(x)' } }))).toThrow();
    for (const value of ['url(javascript:alert(1))', 'expression(alert(1))', 'red; background-image:url(x)', '</style><script>alert(1)</script>']) {
      expect(() => parseRequest(rawRequest({ styles: { color: value } }))).toThrow();
    }
  });

  it('rejects an uppercase or malformed tag, markup intent and non-boolean image', () => {
    expect(() => parseRequest(rawRequest({ tag: 'BUTTON' }))).toThrow();
    expect(() => parseRequest(rawRequest({ tag: '<button>' }))).toThrow();
    expect(() => parseRequest(rawRequest({ intent: '<img src=x onerror=alert(1)>' }))).toThrow();
    expect(() => parseRequest(rawRequest({ image: 'yes' }))).toThrow();
  });
});

describe('parseResult', () => {
  it('accepts one to three validated variants and returns the raw shape', () => {
    const raw = { summary: 'Variant set', variants: [
      { label: 'Color', key: 'color', value: '#00ff00' },
      { label: 'Size', key: 'fontSize', value: '16px' },
      { label: 'Weight', key: 'fontWeight', value: '900' },
    ] };
    expect(parseResult(raw)).toEqual(raw);
  });

  it('rejects unexpected top-level fields', () => {
    for (const extra of [{ type: 'result' }, { notice: 'x' }, { image: 'data:image/png;base64,AA==' }, { url: 'https://evil.test' }]) {
      expect(() => parseResult(rawResult(extra))).toThrow();
    }
  });

  it('rejects zero and too many variants', () => {
    expect(() => parseResult(rawResult({ variants: [] }))).toThrow();
    const four = Array.from({ length: 4 }, (_, i) => ({ label: `v${i}`, key: 'color', value: '#112233' }));
    expect(() => parseResult(rawResult({ variants: four }))).toThrow();
  });

  it('rejects unknown keys and out-of-range values', () => {
    const variant = (key: string, value: string) => rawResult({ variants: [{ label: 'x', key, value }] });
    for (const [key, value] of [
      ['backgroundImage', '#112233'], ['color', 'red'], ['color', '#fff'], ['fontSize', '9px'],
      ['fontSize', '97px'], ['fontSize', '16.5px'], ['paddingTop', '121px'], ['paddingTop', '-1px'],
      ['fontWeight', '550'], ['fontWeight', '1000'], ['borderRadius', '8'],
    ]) expect(() => parseResult(variant(key, value))).toThrow();
  });

  it('rejects markup and URLs in text fields', () => {
    expect(() => parseResult(rawResult({ summary: '<script>alert(1)</script>' }))).toThrow();
    expect(() => parseResult(rawResult({ variants: [{ label: 'https://evil.test', key: 'color', value: '#112233' }] }))).toThrow();
  });
});

describe('authorize', () => {
  it('allows same-origin loopback with the expected token', () => {
    expect(authorize('127.0.0.1:5173', 'http://127.0.0.1:5173', 'secret', 'secret')).toBe(true);
    expect(authorize('localhost:5173', 'http://localhost:5173', 'secret', 'secret')).toBe(true);
  });

  it('rejects missing or wrong credentials', () => {
    expect(authorize(undefined, 'http://127.0.0.1:5173', 'secret', 'secret')).toBe(false);
    expect(authorize('127.0.0.1:5173', undefined, 'secret', 'secret')).toBe(false);
    expect(authorize('127.0.0.1:5173', 'http://127.0.0.1:5173', undefined, 'secret')).toBe(false);
    expect(authorize('127.0.0.1:5173', 'http://127.0.0.1:5173', 'wrong', 'secret')).toBe(false);
    expect(authorize('127.0.0.1:5173', 'http://127.0.0.1:5173', '', '')).toBe(false);
  });

  it('rejects a different port or host name', () => {
    expect(authorize('127.0.0.1:5173', 'http://127.0.0.1:6006', 'secret', 'secret')).toBe(false);
    expect(authorize('127.0.0.1:5173', 'http://localhost:5173', 'secret', 'secret')).toBe(false);
  });

  it('rejects look-alike domains and opaque origins', () => {
    expect(authorize('127.0.0.1.evil.test:5173', 'http://127.0.0.1.evil.test:5173', 'secret', 'secret')).toBe(false);
    expect(authorize('localhost.evil.test:5173', 'http://localhost.evil.test:5173', 'secret', 'secret')).toBe(false);
    expect(authorize('127.0.0.1:5173', 'https://evil.test', 'secret', 'secret')).toBe(false);
    expect(authorize('127.0.0.1:5173', 'null', 'secret', 'secret')).toBe(false);
  });
});

describe('requestDesign', () => {
  it('returns the validated result and forwards request and signal', async () => {
    const req = parseRequest(rawRequest());
    const controller = new AbortController();
    const suggest = vi.fn(async () => rawResult());
    const out = await requestDesign(req, { suggest }, controller.signal);
    expect(suggest).toHaveBeenCalledWith(req, controller.signal);
    expect(out).toMatchObject({ type: 'result', summary: 'Calmer button' });
    expect(out.variants).toEqual(rawResult().variants);
  });

  it('does not call image generation without an explicit request', async () => {
    const image = vi.fn(async () => '');
    const out = await requestDesign(parseRequest(rawRequest()), {suggest:async()=>rawResult(), image}, new AbortController().signal);
    expect(image).not.toHaveBeenCalled();
    expect(out.image).toBeUndefined();
  });

  it('attaches the optional image data URL', async () => {
    const image = vi.fn(async () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a2kAAAAASUVORK5CYII=');
    const out = await requestDesign(parseRequest(rawRequest({image:true})), { suggest: async () => rawResult(), image }, new AbortController().signal);
    expect(image).toHaveBeenCalledOnce();
    expect(out.image).toBe('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a2kAAAAASUVORK5CYII=');
  });

  it('degrades to CSS with a notice when no image provider exists', async () => {
    const out = await requestDesign(parseRequest(rawRequest({image:true})), { suggest: async () => rawResult() }, new AbortController().signal);
    expect(out.type).toBe('result');
    expect(out.variants).toHaveLength(2);
    expect(out.image).toBeUndefined();
    expect(out.notice).toBeTruthy();
  });

  it('degrades to CSS with a notice when the image provider fails', async () => {
    const image = async () => { throw new Error('render failed'); };
    const out = await requestDesign(parseRequest(rawRequest({image:true})), { suggest: async () => rawResult(), image }, new AbortController().signal);
    expect(out.image).toBeUndefined();
    expect(out.notice).toBeTruthy();
  });

  it('never calls providers when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const suggest = vi.fn(async () => rawResult());
    const image = vi.fn(async () => 'data:image/png;base64,AA==');
    await expect(requestDesign(parseRequest(rawRequest()), { suggest, image }, controller.signal)).rejects.toThrow();
    expect(suggest).not.toHaveBeenCalled();
    expect(image).not.toHaveBeenCalled();
  });

  it('discards a result that resolves after cancellation', async () => {
    const controller = new AbortController();
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const suggest = async () => { await gate; return rawResult(); };
    const work = requestDesign(parseRequest(rawRequest()), { suggest }, controller.signal);
    controller.abort();
    release();
    await expect(work).rejects.toThrow();
  });
});
