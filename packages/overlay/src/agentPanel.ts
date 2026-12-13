type AgentVariant = { label: string; key: string; value: string };
type AgentResult = { summary: string; variants: AgentVariant[]; image?: string; notice?: string };
type AgentAsk = (intent: string, image: boolean, signal: AbortSignal, status: (message: string) => void) => Promise<AgentResult>;
const DATA_IMG_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;

const STYLES = `
#agent-panel{margin-bottom:8px}.vct-ap,.vct-ap *{box-sizing:border-box}
.vct-ap{width:100%;max-width:360px;min-width:0;padding:12px;border-radius:10px;background:#0f172a;border:1px solid #1e293b;color:#e2e8f0;font:12px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;display:flex;flex-direction:column;gap:8px;box-shadow:0 8px 24px rgba(2,6,23,.45)}
.vct-ap-head{display:flex;align-items:center;gap:6px;font-weight:600;color:#f8fafc;letter-spacing:.02em}
.vct-ap-dot{width:7px;height:7px;border-radius:50%;background:#22d3ee;box-shadow:0 0 8px rgba(34,211,238,.7)}
.vct-ap #agent-intent{width:100%;min-height:64px;max-height:136px;resize:vertical;padding:8px 9px;border-radius:7px;border:1px solid #334155;background:#162033;color:#f1f5f9;font:inherit;outline:none}
.vct-ap #agent-intent:focus{border-color:#22d3ee;box-shadow:0 0 0 2px rgba(34,211,238,.18)}
.vct-ap #agent-intent::placeholder{color:#a0afc2}
.vct-ap-bar,.vct-ap-acts{display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:space-between}
.vct-ap-opt{font-size:11px;display:inline-flex;align-items:center;gap:5px;color:#cbd5e1;cursor:pointer;user-select:none}
.vct-ap-opt input{accent-color:#22d3ee;margin:0;cursor:pointer}
.vct-ap-btn{appearance:none;border-radius:6px;padding:5px 10px;font:inherit;font-weight:500;cursor:pointer;transition:background .15s,border-color .15s}
.vct-ap-btn:disabled{opacity:.45;cursor:not-allowed}
.vct-ap #agent-ask{background:#67e8f9;border:1px solid #22d3ee;color:#0c2434}
.vct-ap #agent-ask:hover:not(:disabled){background:#06b6d4}
.vct-ap #agent-cancel{background:#1e293b;border:1px solid #334155;color:#cbd5e1}
.vct-ap #agent-cancel:hover:not(:disabled){border-color:#64748b;color:#f8fafc}
.vct-ap #agent-status{min-height:16px;font-size:11px;color:#94a3b8;overflow-wrap:anywhere}
.vct-ap #agent-status[data-tone="busy"]{color:#22d3ee}
.vct-ap #agent-status[data-tone="error"]{color:#fca5a5;background:rgba(239,68,68,.12);border:1px solid rgba(248,113,113,.35);border-radius:6px;padding:5px 7px}
.vct-ap-summary,.vct-ap-notice{margin:0;padding:6px 8px;border-radius:7px;overflow-wrap:anywhere}
.vct-ap-summary{background:#162033;border:1px solid #1e293b;color:#e2e8f0}
.vct-ap-notice{background:rgba(250,204,21,.08);border:1px solid rgba(250,204,21,.28);color:#fde68a;font-size:11px}
.vct-ap #agent-variants{display:flex;flex-direction:column;gap:5px}
.vct-ap-var{width:100%;text-align:left;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 9px;border-radius:7px;border:1px solid #334155;background:#162033;color:#e2e8f0;font:inherit;cursor:pointer}
.vct-ap-var:hover{border-color:#38bdf8;background:#1b2840}
.vct-ap-var.is-active{border-color:#22d3ee;background:rgba(34,211,238,.14);color:#f8fafc}
.vct-ap-var span:first-child{font-weight:500;overflow-wrap:anywhere}
.vct-ap-var-val{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:#67e8f9;flex-shrink:0}
.vct-ap-img-wrap{border-radius:7px;overflow:hidden;border:1px solid #334155;background:#020617}
.vct-ap-img{display:block;width:100%;max-height:176px;object-fit:contain}
.vct-ap [hidden]{display:none}`;

const TEMPLATE = `<div class="vct-ap-head"><span class="vct-ap-dot"></span><span>Agent 样式微调</span></div>
<textarea id="agent-intent" aria-label="优化需求" maxlength="600" placeholder="描述视觉调整需求，如：提高对比度、改成青色圆角按钮…"></textarea>
<div class="vct-ap-bar">
  <label class="vct-ap-opt"><input id="agent-image" type="checkbox" /><span>生图预览（可能计费）</span></label>
  <div class="vct-ap-acts">
    <button id="agent-cancel" class="vct-ap-btn" type="button" disabled>取消</button>
    <button id="agent-ask" class="vct-ap-btn" type="button">请 Agent 优化</button>
  </div>
</div>
<div id="agent-status" role="status" aria-live="polite"></div>
<p class="vct-ap-summary" hidden></p>
<div id="agent-variants" hidden></div>
<div class="vct-ap-img-wrap" hidden><img class="vct-ap-img" alt="Agent 预览图" /></div>
<p class="vct-ap-notice" hidden></p>`;

export function mountAgentPanel(
  container: HTMLElement,
  ask: AgentAsk,
  preview: (key: string, value: string) => void,
): { reset(): void; destroy(): void } {
  const styleEl = document.createElement("style");
  styleEl.textContent = STYLES;
  const root = document.createElement("section");
  root.className = "vct-ap";
  root.innerHTML = TEMPLATE;
  container.append(styleEl, root);

  const q = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const intentEl = q<HTMLTextAreaElement>("#agent-intent");
  const imageEl = q<HTMLInputElement>("#agent-image");
  const askBtn = q<HTMLButtonElement>("#agent-ask");
  const cancelBtn = q<HTMLButtonElement>("#agent-cancel");
  const statusEl = q<HTMLElement>("#agent-status");
  const summaryEl = q<HTMLElement>(".vct-ap-summary");
  const variantsEl = q<HTMLElement>("#agent-variants");
  const imgWrap = q<HTMLElement>(".vct-ap-img-wrap");
  const imgEl = q<HTMLImageElement>(".vct-ap-img");
  const noticeEl = q<HTMLElement>(".vct-ap-notice");

  const uiAc = new AbortController();
  const opt = { signal: uiAc.signal };
  let epoch = 0, destroyed = false, composing = false;
  let inflight: AbortController | null = null;

  const setStatus = (msg: string, tone: "" | "busy" | "error" = "") => {
    statusEl.textContent = msg;
    if (tone) statusEl.dataset.tone = tone;
    else delete statusEl.dataset.tone;
  };
  const setBusy = (busy: boolean) => { askBtn.disabled = busy; cancelBtn.disabled = !busy; };
  const clearOutput = () => {
    summaryEl.textContent = ""; summaryEl.hidden = true;
    variantsEl.replaceChildren(); variantsEl.hidden = true;
    imgEl.removeAttribute("src"); imgWrap.hidden = true;
    noticeEl.textContent = ""; noticeEl.hidden = true;
  };
  // Advance epoch before aborting so stale callbacks or promises cannot mutate UI.
  const abortInflight = () => {
    epoch += 1;
    const prev = inflight;
    inflight = null;
    prev?.abort();
    setBusy(false);
  };

  const renderResult = (res: AgentResult) => {
    clearOutput();
    const summary = typeof res.summary === "string" ? res.summary.trim() : "";
    if (summary) { summaryEl.textContent = summary; summaryEl.hidden = false; }
    const items = Array.isArray(res.variants) ? res.variants.slice(0, 3) : [];
    for (const v of items) {
      const btn = document.createElement("button");
      btn.type = "button"; btn.className = "vct-ap-var"; btn.setAttribute("aria-pressed", "false");
      const lbl = document.createElement("span"); lbl.textContent = v.label;
      const val = document.createElement("span"); val.className = "vct-ap-var-val"; val.textContent = `${v.key}: ${v.value}`;
      btn.append(lbl, val);
      btn.addEventListener("click", () => {
        if (destroyed) return;
        for (const el of variantsEl.children) {
          const active = el === btn;
          el.classList.toggle("is-active", active);
          el.setAttribute("aria-pressed", String(active));
        }
        preview(v.key, v.value);
      }, opt);
      variantsEl.append(btn);
    }
    variantsEl.hidden = items.length === 0;
    const src = typeof res.image === "string" ? res.image.trim() : "";
    if (DATA_IMG_RE.test(src)) { imgEl.src = src; imgWrap.hidden = false; }
    const notice = typeof res.notice === "string" ? res.notice.trim() : "";
    if (notice) { noticeEl.textContent = notice; noticeEl.hidden = false; }
  };

  const submit = async () => {
    if (destroyed || inflight) return;
    const intent = intentEl.value.trim();
    if (!intent) { setStatus("请输入优化需求", "error"); intentEl.focus(); return; }
    if (intent.length > 600) { setStatus("需求内容请控制在 600 字以内", "error"); return; }
    abortInflight();
    const id = epoch;
    const ac = new AbortController();
    inflight = ac;
    setBusy(true); clearOutput(); setStatus("正在请求 Agent…", "busy");
    const isStale = () => destroyed || id !== epoch || ac.signal.aborted;
    try {
      const res = await ask(intent, imageEl.checked, ac.signal, (msg) => {
        if (!isStale() && inflight === ac) setStatus(msg, "busy");
      });
      if (isStale()) return;
      inflight = null; setBusy(false); renderResult(res); setStatus("已生成建议，点击方案预览");
    } catch (err) {
      if (destroyed || id !== epoch) return;
      inflight = null; setBusy(false);
      if (ac.signal.aborted) { setStatus("已取消"); return; }
      setStatus(err instanceof Error && err.message ? err.message : "请求失败，请重试", "error");
    }
  };

  // Isolate panel keystrokes from host page shortcuts while preserving IME input.
  for (const ev of ["keydown", "keyup", "keypress"] as const) root.addEventListener(ev, (e) => e.stopPropagation(), opt);
  intentEl.addEventListener("compositionstart", () => { composing = true; }, opt);
  intentEl.addEventListener("compositionend", () => { composing = false; }, opt);
  intentEl.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !composing && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault(); void submit();
    }
  }, opt);
  askBtn.addEventListener("click", () => { void submit(); }, opt);
  cancelBtn.addEventListener("click", () => { if (!destroyed && inflight) { abortInflight(); setStatus("已取消"); } }, opt);
  imgEl.addEventListener("error", () => { imgEl.removeAttribute("src"); imgWrap.hidden = true; }, opt);

  return {
    reset() { if (!destroyed) { abortInflight(); clearOutput(); imageEl.checked=false; setStatus(""); } },
    destroy() { if (!destroyed) { destroyed = true; abortInflight(); uiAc.abort(); clearOutput(); styleEl.remove(); root.remove(); } },
  };
}
