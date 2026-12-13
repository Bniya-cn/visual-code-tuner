import { test, expect } from 'vitest';
import { createServer } from 'vite';
import { vctPlugin } from '@vct/vite-plugin';

test('Vite serves agent events only on the authenticated dev origin and never edits source', async () => {
  const server = await createServer({
    configFile:false, server:{host:'127.0.0.1',port:0}, logLevel:'silent',
    plugins:[vctPlugin({agent:{suggest:async () => ({
      summary:'更易辨认',variants:[{key:'fontSize',value:'36px',label:'大标题'}]
    })}})]
  });
  try {
    await server.listen();
    const origin = new URL(server.resolvedUrls!.local[0]).origin;
    const client = await (await fetch(origin+'/@vct-dev-client')).text();
    const token = client.match(/sessionToken:\s*"([^"]+)"/)?.[1];
    expect(token).toBeTruthy();
    const ask = (key:string, from=origin) => fetch(origin+'/__vct/agent',{
      method:'POST',headers:{'Content-Type':'application/json','Origin':from,'x-vct-token':key},
      body:JSON.stringify({tag:'h1',styles:{fontSize:'28px'},intent:'放大标题',image:true})
    });
    expect((await ask('bad')).status).toBe(403);
    expect((await ask(token!, 'http://localhost:9999')).status).toBe(403);
    const response = await ask(token!);
    const events=(await response.text()).trim().split('\n').map(line=>JSON.parse(line));
    expect(events[0].type).toBe('status');
    expect(events.at(-1)).toMatchObject({type:'result',notice:expect.any(String),variants:[{key:'fontSize',value:'36px',label:'大标题'}]});
  } finally {
    await server.close();
  }
});
