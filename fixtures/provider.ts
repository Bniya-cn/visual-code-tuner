import {codexAgent, type DesignAgent} from '../packages/vite-plugin/dist/index.js';

export function demoAgent(): DesignAgent | undefined {
  if (process.env.VCT_AGENT !== 'codex') return;
  const model = process.env.VCT_IMAGE_MODEL;
  const key = process.env.OPENAI_API_KEY;
  if (!model || !key) return codexAgent;
  return {
    ...codexAgent,
    async image(input, signal) {
      const response = await fetch('https://api.openai.com/v1/images/generations', {
        method: 'POST',
        signal,
        redirect: 'error',
        headers: {'Content-Type': 'application/json', Authorization: 'Bearer '+key},
        body: JSON.stringify({
          model,
          prompt: 'Design a realistic UI close-up of the selected element in a plausible composition. ' +
            'Show the requested change. No annotations, no code. Input: '+JSON.stringify(input)
        })
      });
      if (!response.ok) throw Error('Image request failed');
      const data = await response.json() as {data?: Array<{b64_json?: string}>};
      return 'data:image/png;base64,'+(data.data?.[0]?.b64_json ?? '');
    }
  };
}
