import type {InspectedTarget,DevHandshake} from '@vct/inspector';

export async function askDesign(hs:DevHandshake, target:InspectedTarget, intent:string, image:boolean, signal:AbortSignal, status:(s:string)=>void) {
  const props=['color','backgroundColor','fontSize','borderRadius','paddingTop','fontWeight'] as const;
  const styles=Object.fromEntries(props.map(k=>[k,target.computedStyles[k]]));
  const response=await fetch('/__vct/agent',{
    method:'POST',signal,
    headers:{'Content-Type':'application/json','x-vct-token':hs.sessionToken},
    body:JSON.stringify({tag:target.element.localName,styles,intent,image})
  });
  if(!response.ok || !response.body)throw Error(response.status===403?'连接已过期，请刷新页面。':'请求未被接受，请检查描述和本地 Agent 配置。');
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer='';
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      buffer+=value;
      const lines=buffer.split('\n');
      buffer=lines.pop()!;
      for(const line of lines){
        signal.throwIfAborted();
        const event=JSON.parse(line);
        if(event.type==='status')status(event.message);
        if(event.type==='error')throw Error(event.message);
        if(event.type==='result')return event;
      }
    }
    throw Error('连接已中断，请重试。');
  }finally{await reader.cancel().catch(()=>{});}
}
