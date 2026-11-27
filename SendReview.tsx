import { useState } from 'react';
import type { PluginPendingInteractionProps } from '@get-bb/plugin-sdk/app';
import { Button } from './components/ui/button';

export function SendReview({ interaction, submit, cancel }: PluginPendingInteractionProps) {
  const [pending,setPending] = useState(false);
  const [returnReply,setReturnReply] = useState(false);
  const [error,setError] = useState('');
  const p = interaction.payload;
  const valid = p !== null && typeof p === 'object' && !Array.isArray(p) && typeof p.name === 'string' && typeof p.botId === 'string' && typeof p.text === 'string' && p.kind === 'bot';
  async function decide(send: boolean) {
    if (pending) return;
    setPending(true); setError('');
    try { if (send && valid) await submit(returnReply?'send-and-read':'send-once'); else await cancel(); }
    catch { setError('Could not record your choice. Check whether the request is still pending.'); setPending(false); }
  }
  return <section className="space-y-2 p-3 text-sm" aria-label="Review Grok message">
    <h3 className="font-semibold">{valid ? (p.askToSend===false?'Return the reply to BB?':`Send to ${p.name}?`) : 'This message cannot be reviewed.'}</h3>
    {valid && <><p className="break-all text-xs text-muted-foreground">Bot · {String(p.botId)}</p>
      <pre className="max-h-52 overflow-auto whitespace-pre-wrap break-words rounded-md border p-2 font-sans">{String(p.text)}{(p.returnReply===true||returnReply)&&typeof p.instructions==='string'?`\n\n${p.instructions}`:''}</pre>
      <p className="text-xs text-muted-foreground">This sends the message to Grok. The Bot may use its connected tools.</p></>}
    {valid&&p.askReply===true&&<label className="flex items-center gap-2"><input type="checkbox" checked={returnReply} disabled={pending} onChange={e=>setReturnReply(e.target.checked)}/>Return matching replies to this BB thread</label>}
    {error && <p role="alert">{error}</p>}
    <div className="flex gap-2"><Button size="sm" variant="outline" disabled={pending} onClick={()=>void decide(false)}>Cancel</Button>
      {valid && <Button size="sm" disabled={pending} onClick={()=>void decide(true)}>{p.askToSend===false?(returnReply?'Send with reply return':'Send without reply return'):'Send once'}</Button>}</div>
  </section>;
}
