import { useEffect, useState } from 'react';
import { hosted, type SwitchRequest } from '../lib/llm';

export function CreditRecovery() {
  const [request,setRequest]=useState<SwitchRequest>();
  const [help,setHelp]=useState(false);
  useEffect(()=>{
    const show=(event:Event)=>{event.preventDefault();setHelp(false);setRequest((event as CustomEvent<SwitchRequest>).detail);};
    const close=()=>setRequest(undefined);
    window.addEventListener('researchtrace:credit',show);
    window.addEventListener('researchtrace:credit-close',close);
    return ()=>{
      window.removeEventListener('researchtrace:credit',show);
      window.removeEventListener('researchtrace:credit-close',close);
    };
  },[]);
  if(!request) return null;
  const url='https://tokendance.space/credits';
  return <dialog className="hualong-consent" aria-label="TokenDance 余额不足" ref={node=>{if(node&&!node.open)node.showModal();}} onCancel={()=>request.decide(false)}>
    <h2>TokenDance 余额不足</h2>
    <p>请在原付款账户充值。保留本页，确认到账后继续原请求一次。请勿重复提交。关闭或停止任务将取消等待。</p>
    <a href={url} target="_blank" rel="noopener noreferrer" onClick={async e=>{
      if(!hosted)return;
      e.preventDefault();
      try {setHelp(!await (window as Window & {tokendance?:{open:(url:string)=>Promise<boolean>}}).tokendance?.open(url));}
      catch {setHelp(true);}
    }}>前往官方充值页 ↗</a>
    {help && <p>请关闭已有弹窗后重试，或复制地址：{url}</p>}
    <div><button className="button button-outline" onClick={()=>request.decide(false)}>停止等待</button>
    <button className="button button-primary" onClick={()=>request.decide(true)}>已充值，继续</button></div>
  </dialog>;
}
