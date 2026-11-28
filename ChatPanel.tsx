import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { experimental_useFixedTabTarget, useComposer, useRealtime, useRpc } from '@get-bb/plugin-sdk/app';
import { Button } from './components/ui/button';
import type { Activity, Bot, Message, rpcContract, Usage } from './contract';
import { MessageRow } from './MessageRow';
import { Icon } from './components/ui/icon';
import { PdfView } from './local/pdf-view';
import { Spinner } from './local/spinner';
import { markdownHtml } from './local/markdown';
import { deriveAnswers } from './local/answers';
import { parseDelimited } from './local/csv';
import { PlusGlyph, RefreshGlyph, SearchGlyph, SendGlyph } from './components/ui/glyphs';
import './conversation.css';

export const tab = { id: 'conversation', context: { kind: 'thread' }, availability: 'fixed', experimental_target: {
  validate(v: unknown): v is string { return typeof v === 'string' && !!v.trim(); },
} } as const;
const errorText = (e: unknown) => e instanceof Error ? e.message : 'Request failed. Refresh and try again.';
const TEXT_PREVIEW = new Set(['txt','md','csv','tsv','json','jsonl','log','yml','yaml','xml','html','css','js','ts','tsx','jsx','py','sh','sql','toml','ini','env','docx','xlsx','pptx']);
const drafts = new Map<string, string>(); // Window-only; never copy message bodies into BB metadata.

const activityLabel = {thinking:'Thinking…', working:'Working…', typing:'Typing…', 'needs-input':'Needs your attention in Grok Bot'};
export function ChatPanel({threadId}: {threadId: string}) { return <LinkedPanel key={threadId} threadId={threadId}/>; }
const AVATAR_COLORS:Record<string,string> = {black:'#3a3a3a',gray:'#6f6f6f',slate:'#64748b',blue:'#4c7dd4',indigo:'#6366f1',violet:'#8b5cf6',purple:'#7d5bc6',magenta:'#b0509b',pink:'#c25d8f',rose:'#e11d48',red:'#c25050',maroon:'#7f1d1d',orange:'#c9722f',amber:'#d19a2b',yellow:'#c2a03a',lime:'#65a30d',green:'#3f9a63',teal:'#3f9a9a',cyan:'#22a2b8',brown:'#8b5e3c'};
function Avatar({bot,size=32}:{bot:Bot;size?:number}) {
  const named = bot.avatarColor ? AVATAR_COLORS[bot.avatarColor.toLowerCase()] : undefined;
  const color = bot.avatarColor && /^#[0-9a-f]{6}$/i.test(bot.avatarColor) ? bot.avatarColor : named ?? '#3a3a3a';
  return <span className="gb-avatar" style={{width:size,height:size,['--gb-av' as string]:color} as unknown as CSSProperties} aria-hidden="true">{bot.name.trim().charAt(0).toUpperCase()||'?'}</span>;
}
function LinkedPanel({threadId}: {threadId: string}) {
  const rpc = useRpc<typeof rpcContract>();
  const [bot,setBot] = useState<Bot|null|undefined>();
  const [choosing,choose] = useState(false), [revision,refresh] = useState(0);
  const [roster, setRoster] = useState<Bot[]|null>(null);
  const [error,fail] = useState(''), [busy,setBusy] = useState(false);
  const [usage,setUsage] = useState<Usage|null>(null);
  const rail = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLButtonElement>(null);
  const pickerBox = useRef<HTMLDivElement>(null);
  const headRow = useRef<HTMLDivElement>(null);
  const usageBox = useRef<HTMLDivElement>(null);
  const [usageOpen,setUsageOpen] = useState(false);
  const [search,setSearch] = useState<string|null>(null);
  const [pulse,setPulse] = useState(0);
  const searching = search !== null;
  const [edges,setEdges] = useState({start:false,end:false});
  const picked = experimental_useFixedTabTarget(tab);
  useRealtime('binding-changed', data => { if (data && typeof data === 'object' && 'threadId' in data && data.threadId === threadId) refresh(n=>n+1); });
  useEffect(()=>{
    let live=true; fail('');
    rpc.call('binding',{threadId}).then(b=>{if(live)setBot(b);},e=>{if(live)fail(errorText(e));});
    return ()=>{live=false;};
  },[threadId,rpc,revision]);
  const picker = bot === null || choosing;
  useEffect(()=>{
    if(!picker)return;
    let live=true; setRoster(null); fail('');
    rpc.call('roster',{threadId}).then(r=>{if(live)setRoster(r);},e=>{if(live)fail(errorText(e));});
    return ()=>{live=false;};
  },[picker,rpc,threadId,revision]);
  async function attach(id:string|null) {
    if(busy)return; setBusy(true); fail('');
    try { const b=await rpc.call('attach',{threadId,botId:id}); setBot(b); choose(false); }
    catch(e){fail(errorText(e));} finally{setBusy(false);}
  }
  useEffect(()=>{
    if(!picker)return;
    const onKey=(e:KeyboardEvent)=>{if(e.key==='Escape')choose(false);};
    window.addEventListener('keydown',onKey);
    return ()=>window.removeEventListener('keydown',onKey);
  },[picker]);
  useEffect(()=>{
    const el=rail.current;
    if(!picker||!el)return;
    const sync=()=>setEdges({start:el.scrollLeft>2,end:el.scrollLeft+el.clientWidth<el.scrollWidth-2});
    // A vertical wheel over the rail scrolls it sideways; the panel itself keeps its scroll.
    const wheel=(e:WheelEvent)=>{
      if(Math.abs(e.deltaY)<=Math.abs(e.deltaX))return;
      const max=el.scrollWidth-el.clientWidth;
      if(max<=0)return;
      const next=el.scrollLeft+e.deltaY;
      if((next<0&&el.scrollLeft<=0)||(next>max&&el.scrollLeft>=max))return;
      e.preventDefault(); el.scrollLeft=next;
    };
    sync();
    el.addEventListener('scroll',sync,{passive:true});
    el.addEventListener('wheel',wheel,{passive:false});
    const observer=new ResizeObserver(sync); observer.observe(el);
    return ()=>{el.removeEventListener('scroll',sync);el.removeEventListener('wheel',wheel);observer.disconnect();};
  },[picker,roster]);
  useEffect(()=>{
    if(!picker)return;
    const onDown=(event:PointerEvent)=>{
      const target=event.target as Node|null;
      if(!target)return;
      if(pickerBox.current?.contains(target)||headRow.current?.contains(target))return;
      choose(false);
    };
    document.addEventListener('pointerdown',onDown);
    return ()=>document.removeEventListener('pointerdown',onDown);
  },[picker]);
  useEffect(()=>{
    let live=true;
    const load=()=>rpc.call('usage',{threadId}).then(u=>{if(live)setUsage(u);},()=>{if(live)setUsage(null);});
    void load();
    const timer=setInterval(load,60000);
    return ()=>{live=false;clearInterval(timer);};
  },[rpc,threadId,revision]);
  useEffect(()=>{
    if(!usageOpen)return;
    const onDown=(event:PointerEvent)=>{ if(!usageBox.current?.contains(event.target as Node)) setUsageOpen(false); };
    const onKey=(event:KeyboardEvent)=>{ if(event.key==='Escape') setUsageOpen(false); };
    document.addEventListener('pointerdown',onDown);
    window.addEventListener('keydown',onKey);
    return ()=>{document.removeEventListener('pointerdown',onDown);window.removeEventListener('keydown',onKey);};
  },[usageOpen]);
  function nudge(dir:number){ const el=rail.current; if(el) el.scrollBy({left:dir*el.clientWidth*0.9,behavior:'smooth'}); }
  return <section className="gb-panel" aria-label="Grok Bot conversation">
    <header className="gb-header">
      <div className="gb-headrow" ref={headRow}>
        <button ref={pill} type="button" className="gb-botbtn" disabled={busy||bot===undefined} aria-expanded={picker} aria-label={bot?`Linked Bot: ${bot.name}. Choose another`:'Choose a Grok Bot'} onClick={()=>choose(!choosing)}>
          {bot?<Avatar bot={bot} size={20}/>:<Icon name="grok-bot-panel/bot-mark"/>}
          <span>{bot?bot.name:'Choose a Grok Bot'}</span>
          <Icon name="ChevronDown"/>
        </button>
      </div>
      <div className="gb-tools">
        <button type="button" className="gb-tool" aria-label="Find in recent messages" title="Find in recent messages" aria-expanded={searching} onClick={()=>setSearch(searching?null:'')}><SearchGlyph/></button>
        <button type="button" className="gb-tool" aria-label="Refresh messages" title="Refresh messages" onClick={()=>setPulse(n=>n+1)}><RefreshGlyph/></button>
      {usage && <div className="gb-usewrap" ref={usageBox}>
        <button type="button" className={usage.blocked||usage.percent>=90?'gb-usage gb-hot':'gb-usage'} aria-expanded={usageOpen} aria-label="Grok Bot usage details" onClick={()=>setUsageOpen(o=>!o)}>
          {usage.blocked?'No usage':`${usage.percent<10?Math.round(usage.percent*10)/10:Math.round(usage.percent)}%`}<span className="gb-usage-word">{usage.blocked?'':' used'}</span>
        </button>
        {usageOpen && <div className="gb-usepop" role="dialog" aria-label="Grok Bot usage">
          <div className="gb-usehead"><span>Weekly usage</span><strong>{usage.percent<10?Math.round(usage.percent*10)/10:Math.round(usage.percent)}%</strong></div>
          <div className="gb-meter" role="img" aria-label={`${Math.round(usage.percent)} percent of weekly usage`}><span style={{width:`${Math.min(100,usage.percent)}%`}}/></div>
          {usage.plan && <p>Plan · {usage.plan}</p>}
          {usage.resetsAt && <p>Resets {new Date(usage.resetsAt).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}</p>}
          {(usage.blocked || usage.available===false) && <p className="gb-usewarn">No usage available until the reset.</p>}
          {usage.billingUrl && <a href={usage.billingUrl} target="_blank" rel="noopener noreferrer">Billing and plan</a>}
        </div>}
      </div>}
      </div>
    </header>
    {error && <div role="alert" className="gb-alert">{error} <Button size="sm" variant="outline" disabled={busy} onClick={()=>refresh(n=>n+1)}>Retry</Button></div>}
    {bot===undefined && !error && <p className="gb-notice"><Spinner label="Loading link…"/></p>}
    {picker && <div className="gb-picker" role="group" aria-label="Choose a Grok Bot" ref={pickerBox}>
      {roster===null && !error && <p className="gb-notice"><Spinner label="Loading Bots…"/></p>}
      {roster?.length===0 && <p className="gb-notice">No Bots found on this account.</p>}
      {!!roster?.length && <div className="gb-rail">
        <button type="button" className="gb-nudge gb-prev" aria-label="Earlier Bots" disabled={!edges.start} onClick={()=>nudge(-1)}><Icon name="ChevronLeft"/></button>
        <div className="gb-cards" ref={rail}>
          {roster.map(b=><button key={b.id} type="button" className="gb-card" aria-pressed={bot?.id===b.id} disabled={busy} onClick={()=>void attach(b.id)}>
            <Avatar bot={b} size={24}/>
            <span className="gb-card-body"><strong>{b.name}</strong>{b.title?<small>{b.title}</small>:null}</span>
            {b.running?<span className="gb-card-dot gb-card-run" title="Running" aria-label="Running"/>:b.unread?<span className="gb-card-dot" title="Unread" aria-label="Unread"/>:null}
          </button>)}
        </div>
        <button type="button" className="gb-nudge gb-next" aria-label="More Bots" disabled={!edges.end} onClick={()=>nudge(1)}><Icon name="ChevronRight"/></button>
      </div>}
      {bot && <div className="gb-pickerfoot"><button type="button" className="gb-detach" disabled={busy} onClick={()=>void attach(null)}>Detach Grok Bot</button></div>}
    </div>}
    {picked && !bot && <p className="gb-notice">Choose a Bot to review your selected BB text. Nothing has been sent.</p>}
    {bot && <Conversation key={bot.id} bot={bot} threadId={threadId} changing={choosing||busy} search={search} setSearch={setSearch} pulse={pulse}/>}
  </section>;
}
function matchesMessage(row: Message, needle: string) {
  const includes = (value?: string) => value?.toLowerCase().includes(needle);
  return includes(row.text) || includes(row.author) || includes(row.image?.alt) || row.cards?.some(card =>
    includes(card.author.name) || includes(`@${card.author.username}`) ||
    (card.kind === 'profile' ? includes(card.bio) : includes(card.text) || card.media.some(m => includes(m.alt))));
}
function Conversation({threadId,bot,changing,search,setSearch,pulse}:{threadId:string;bot:Bot;changing:boolean;search:string|null;setSearch:(value:string|null)=>void;pulse:number}) {
  const rpc=useRpc<typeof rpcContract>(), composer=useComposer();
  const picked=experimental_useFixedTabTarget(tab);
  const key=`${threadId}/${bot.id}`;
  const [draft,setDraft]=useState(()=>drafts.get(key)??'');
  const [rows,setRows]=useState<Message[]|null>(null),[loadError,fail]=useState(''),[rev,refresh]=useState(0);
  const [activity,setActivity]=useState<Activity>(null);
  const searching=search!==null, needle=search?.trim().toLowerCase();
  const visibleRows=needle ? rows?.filter(row=>matchesMessage(row,needle)) : rows;
  const [sending,setSending]=useState(false),[notice,notify]=useState('');
  const viewerBox=useRef<HTMLDivElement>(null);
  const [viewer,setViewer]=useState<{text?:string;src?:string;alt?:string;name?:string;file?:{name:string;alt?:string;href?:string}}|null>(null);
  const answersKey=`gb-answers:${threadId}:${bot.id}`;
  const [answers,setAnswers]=useState<Record<string,string>>(()=>{try{return JSON.parse(localStorage.getItem(answersKey)??'{}') as Record<string,string>;}catch{return {};}});
  const [pdfBytes,setPdfBytes]=useState<Uint8Array|null>(null);
  const [pdfLoading,setPdfLoading]=useState(false);
  const [pdfFailed,setPdfFailed]=useState(false);
  const derivedAnswers=useMemo(()=>deriveAnswers(rows,answers),[rows,answers]);
  // Keep a recovered answer once the confirmation scrolls out of the window.
  useEffect(()=>{
    const entries=Object.entries(derivedAnswers);
    if(!entries.length)return;
    setAnswers(prev=>{
      const next={...prev};
      for(const [id,value] of entries) if(!next[id]) next[id]=value;
      try{localStorage.setItem(answersKey,JSON.stringify(next));}catch{}
      for(const [id,value] of entries) void rpc.call('setAnswer',{threadId,botId:bot.id,entryId:id,value}).catch(()=>{});
      return next;
    });
  },[derivedAnswers,answersKey]);
  const [fileBody,setFileBody]=useState<{loading?:boolean;text?:string;truncated?:boolean;error?:string;format?:'text'|'markdown'|'docx'|'xlsx'|'pptx';html?:string}|null>(null);
  const [staged,setStaged]=useState<{id:string;uploadId?:string;name:string;size:number;state:'uploading'|'ready'|'error';progress:number;error?:string}[]>([]);
  const fileInput=useRef<HTMLInputElement>(null);
  const cancelled=useRef(new Set<string>());
  const inFlight=useRef(false),scroll=useRef<HTMLDivElement>(null),atEnd=useRef(true);
  const rowsRef=useRef<Message[]|null>(null), actRef=useRef<Activity>(null), seq=useRef(0), applied=useRef(0), fastUntil=useRef(0);
  const awaiting=useRef<{botIds:Set<string>}|null>(null);
  const [waitingSince,setWaitingSince]=useState<number|null>(null);
  const [now,setNow]=useState(()=>Date.now());
  useEffect(()=>{ if(waitingSince===null)return; const timer=setInterval(()=>setNow(Date.now()),1000); return ()=>clearInterval(timer); },[waitingSince]);
  async function sendViewerToDraft(){
    const current=viewer;
    if(!current)return;
    try{
      if(current.text){
        // Text replaces the draft; attachments already staged are preserved.
        const replacement=current.text;
        composer.replace(latest=>({...latest,text:replacement,mentions:[]}));
        notify('Replaced the BB draft. Not sent.');
        setViewer(null);
        return;
      }
      const href=current.file?.href ?? current.src;
      const name=current.file?.name ?? current.name ?? 'attachment';
      if(!href)return;
      const lower=name.toLowerCase();
      const mimeType=/\.(png)$/.test(lower)?'image/png':/\.(jpe?g)$/.test(lower)?'image/jpeg':/\.gif$/.test(lower)?'image/gif':/\.webp$/.test(lower)?'image/webp':undefined;
      const att=await rpc.call('attachFile',{threadId,url:href,name,...(mimeType?{mimeType}:{})});
      composer.replace(latest=>({
        ...latest,
        attachments:[...latest.attachments,{type:att.type,path:att.path,name:att.name,sizeBytes:att.sizeBytes,...(att.mimeType?{mimeType:att.mimeType}:{})}],
      }));
      notify('Added to the BB draft — BB keeps its own copy, Grok keeps the original. Not sent.');
      setViewer(null);
    }catch(e){notify(errorText(e));}
  }
  function edit(s:string){ if(s)drafts.set(key,s);else drafts.delete(key); setDraft(s); }
  useEffect(()=>{
    const element=scroll.current;
    if(!element)return;
    let live=true, visible=false, inflight=0, rtt=400, timer:ReturnType<typeof setTimeout>|undefined;
    function onScreen(){return live && visible && !document.hidden;}
    function merge(prev:Message[]|null,snapshot:Message[]){
      const echoed=(prev??[]).filter(m=>m.id.startsWith('local-') && !snapshot.some(r=>r.role==='user' && (r.text===m.text || r.text.startsWith(m.text))));
      return echoed.length?[...snapshot,...echoed]:snapshot;
    }
    async function probe(){
      if(inflight>=3 || !onScreen())return;
      const id=++seq.current; inflight++;
      const started=performance.now();
      try{
        const snapshot=await rpc.call('transcript',{threadId,botId:bot.id,limit:searching?200:60});
        rtt=rtt*0.6+(performance.now()-started)*0.4;
        if(!onScreen() || id<applied.current)return;
        applied.current=id;
        const next=merge(rowsRef.current,snapshot.rows);
        rowsRef.current=next; actRef.current=snapshot.activity;
        if(awaiting.current && next.some(r=>r.role==='bot' && !awaiting.current!.botIds.has(r.id))){ awaiting.current=null; setWaitingSince(null); }
        setRows(next); setActivity(snapshot.activity); fail('');
      }catch(e){
        rtt=Math.min(rtt*2,4000);
        if(onScreen() && id>=applied.current){fail(errorText(e));setActivity(null);}
      }finally{inflight--;}
    }
    // Three lanes staggered at a third of the measured round-trip; detection floor is one round-trip.
    function tick(){
      if(!onScreen()){timer=setTimeout(tick,1000);return;}
      void probe();
      const last=rowsRef.current?.filter(r=>!r.approval).at(-1);
      const awaiting=actRef.current!==null || !last || last.role==='user';
      // Cap the 3-lane rate at five minutes so a Bot that never answers cannot keep it running.
      if(!awaiting) fastUntil.current=0;
      else if(!fastUntil.current) fastUntil.current=Date.now()+300000;
      const active=awaiting && Date.now()<fastUntil.current;
      timer=setTimeout(tick,active?Math.max(80,Math.min(600,rtt/3)):5000);
    }
    function visibility(){clearTimeout(timer);tick();}
    const observer=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;visibility();});
    observer.observe(element);
    document.addEventListener('visibilitychange',visibility);
    return ()=>{live=false;clearTimeout(timer);observer.disconnect();document.removeEventListener('visibilitychange',visibility);};
  },[rpc,threadId,bot.id,rev,searching,pulse]);
  useEffect(()=>{if(!searching && atEnd.current && scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;},[rows,searching]);
  useEffect(()=>{
    setFileBody(null);
    const file=viewer?.file;
    if(!file?.href)return;
    const ext=(file.name.split('.').pop()??'').toLowerCase();
    if(!TEXT_PREVIEW.has(ext))return;
    let live=true;
    setFileBody({loading:true});
    rpc.call('readText',{threadId,url:file.href,name:file.name})
      .then(result=>{if(live)setFileBody({text:result.text,truncated:result.truncated,format:result.format,html:result.html});})
      .catch(e=>{if(live)setFileBody({error:errorText(e)});});
    return ()=>{live=false;};
  },[viewer?.file?.href]);
  useEffect(()=>{
    setPdfBytes(null);setPdfLoading(false);setPdfFailed(false);
    const file=viewer?.file;
    if(!file?.href)return;
    const pdf=/\.pdf$/i.test(file.name);
    const office=/\.(pptx?|docx?|odp|odt)$/i.test(file.name);
    if(!pdf && !office)return;
    let live=true;
    const decode=(b64:string)=>{const bin=atob(b64),bytes=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);return bytes;};
    // Office previews go through LibreOffice so slides keep their layout and images.
    if(office)setPdfLoading(true);
    const request = office ? rpc.call('officePdf',{threadId,url:file.href}) : rpc.call('fileBytes',{threadId,url:file.href});
    request.then(result=>{if(!live)return;setPdfLoading(false);setPdfBytes(decode(result.base64));})
      .catch(()=>{if(live){setPdfLoading(false);setPdfFailed(true);}});
    return ()=>{live=false;};
  },[viewer?.file?.href]);
  useEffect(()=>{
    if(!viewer)return;
    const previous=document.activeElement as HTMLElement|null;
    const focusables=()=>Array.from(viewerBox.current?.querySelectorAll<HTMLElement>('button, a[href]') ?? []);
    focusables()[0]?.focus();
    const onKey=(e:KeyboardEvent)=>{
      if(e.key==='Escape'){setViewer(null);return;}
      if(e.key!=='Tab')return;
      const items=focusables();
      if(items.length===0)return;
      const first=items[0], last=items[items.length-1];
      if(e.shiftKey && document.activeElement===first){e.preventDefault();last.focus();}
      else if(!e.shiftKey && document.activeElement===last){e.preventDefault();first.focus();}
    };
    window.addEventListener('keydown',onKey);
    return ()=>{window.removeEventListener('keydown',onKey);previous?.focus?.();};
  },[viewer]);
  async function decideApproval(m:Message, decision:'accept'|'decline'){
    if(!m.approval)return;
    try{
      await rpc.call('respondApproval',{threadId,botId:bot.id,entryId:m.approval.entryId,requestId:m.approval.requestId,kind:m.approval.type,decision});
      notify(decision==='accept'?'Approval sent.':'Declined.');
      refresh(n=>n+1);
    }catch(e){notify(errorText(e));}
  }
  function toBase64(bytes:Uint8Array){let out='';const step=0x8000;for(let i=0;i<bytes.length;i+=step)out+=String.fromCharCode(...bytes.subarray(i,i+step));return btoa(out);}
  async function addFiles(list:FileList|null){
    if(!list)return;
    for(const file of Array.from(list)){
      if(file.size===0){notify('That file is empty.');continue;}
      if(file.size>50*1024*1024){notify('Attach files up to 50 MB.');continue;}
      const id=`f-${Date.now()}-${Math.random().toString(36).slice(2,8)}`;
      setStaged(items=>[...items,{id,name:file.name,size:file.size,state:'uploading',progress:0}]);
      try{
        const {uploadId}=await rpc.call('uploadBegin',{threadId,botId:bot.id,name:file.name,sizeBytes:file.size});
        const step=512*1024;let sent=0;
        for(let offset=0;offset<file.size;offset+=step){
          if(cancelled.current.has(id)){await rpc.call('uploadAbort',{threadId,uploadId}).catch(()=>undefined);return;}
          const slice=new Uint8Array(await file.slice(offset,Math.min(offset+step,file.size)).arrayBuffer());
          if(cancelled.current.has(id)){await rpc.call('uploadAbort',{threadId,uploadId}).catch(()=>undefined);return;}
          await rpc.call('uploadChunk',{threadId,uploadId,base64:toBase64(slice)});
          sent+=slice.length;
          setStaged(items=>items.map(item=>item.id===id?{...item,progress:Math.round(sent/file.size*100)}:item));
        }
        setStaged(items=>items.map(item=>item.id===id?{...item,uploadId,state:'ready',progress:100}:item));
      }catch(e){
        if(cancelled.current.has(id))return;
        setStaged(items=>items.map(item=>item.id===id?{...item,state:'error',error:errorText(e)}:item));
      }
    }
  }
  function dropFile(id:string){
    cancelled.current.add(id);
    const item=staged.find(s=>s.id===id);
    if(item?.uploadId)void rpc.call('uploadAbort',{threadId,uploadId:item.uploadId}).catch(()=>undefined);
    setStaged(items=>items.filter(s=>s.id!==id));
  }
  async function send(){
    if(inFlight.current||changing||!draft.trim()||draft.length>16000)return;
    if(staged.some(item=>item.state==='uploading')){notify('Wait for the upload to finish.');return;}
    if(staged.some(item=>item.state==='error')){notify('Remove the failed attachment before sending.');return;}
    const attachments=staged.filter(item=>item.state==='ready'&&item.uploadId).map(item=>({uploadId:item.uploadId!,name:item.name}));
    // Files the user dropped on BB's own composer ride along with this message.
    const composerAttachments=(composer.draft?.attachments??[]).slice(0,6).map(att=>({path:att.path,name:att.name,...('sourceProjectId' in att && att.sourceProjectId?{projectId:att.sourceProjectId}:{})}));
    inFlight.current=true;setSending(true);notify('');
    try {
      const outgoing=draft, r=await rpc.call('send',{threadId,botId:bot.id,text:outgoing,...(attachments.length?{attachments}:{}),...(composerAttachments.length?{composerAttachments}:{})});
      if(r.delivery==='cancelled')return;
      edit('');setStaged([]);
      if(r.delivery==='accepted'){
        const echoed:Message={id:`local-${r.messageId??Date.now()}`,role:'user',author:'You',text:outgoing};
        const next=rowsRef.current?[...rowsRef.current,echoed]:null;
        rowsRef.current=next; actRef.current=null;
        if(next)setRows(next);
        awaiting.current={botIds:new Set((next??[]).filter(m=>m.role==='bot').map(m=>m.id))};
        setWaitingSince(Date.now()); setNow(Date.now());
        refresh(n=>n+1);
      } else notify('Delivery unknown. Check the conversation before sending again.');
    }
    catch(e){notify(`${errorText(e)} Check the conversation before retrying.`);}
    finally{inFlight.current=false;setSending(false);}
  }
  return <>
    {searching&&<div className="gb-find" role="search" aria-label="Recent conversation search">
      <label htmlFor={`find-${threadId}`}>Find in recent messages</label>
      <div><input id={`find-${threadId}`} type="search" autoFocus value={search} placeholder="Text, author, or tweet" onChange={e=>setSearch(e.target.value)} onKeyDown={e=>{if(e.key==='Escape')setSearch(null);}}/>
      <button type="button" onClick={()=>setSearch(null)}>Close</button></div>
      <small role="status">{rows && needle ? `${visibleRows?.length ?? 0} of ${rows.length} messages · ` : ''}Latest 200 entries only</small>
    </div>}
    {loadError&&<div role="alert">{loadError} <Button size="sm" variant="outline" onClick={()=>refresh(n=>n+1)}>Retry</Button></div>}
    <div ref={scroll} onScroll={e=>{const d=e.currentTarget;atEnd.current=d.scrollHeight-d.clientHeight-d.scrollTop<40;}} className="gb-feed" aria-label="Recent messages"><div className="gb-flow">
      {visibleRows?.map(m=><MessageRow key={m.id} m={m} decide={decideApproval} onWidget={(entryId,value)=>{void rpc.call('setAnswer',{threadId,botId:bot.id,entryId,value}).catch(()=>{});setAnswers(prev=>{const next={...prev,[entryId]:value};try{localStorage.setItem(answersKey,JSON.stringify(next));}catch{}return next;});void rpc.call('respondWidget',{threadId,botId:bot.id,entryId,value}).then(()=>{notify('Answer sent.');refresh(n=>n+1);}).catch(e=>notify(`Marked here, but BB could not deliver it: ${errorText(e)}`));}} answer={answers[m.id] ?? derivedAnswers[m.id]} openText={text=>setViewer({text})} openImage={(src,alt,name)=>setViewer({src,alt,name})} openFile={(name,alt,href)=>setViewer({file:{name,...(alt?{alt}:{}),...(href?{href}:{})}})} onExpire={()=>refresh(n=>n+1)} insert={text=>{composer.insert(text,{at:'end',block:true});notify('Inserted into the BB draft. Not sent.');}}/>)}
      {!visibleRows?.length&&!loadError&&<p className="gb-notice">{rows?(needle?'No matches in recent messages.':'No recent messages.'):<Spinner label="Loading messages…"/>}</p>}
      {!loadError&&!searching&&<div role="status" className="gb-activity">{activity?activityLabel[activity]:waitingSince!==null?`Waiting for Grok Bot · ${Math.floor(Math.max(0,now-waitingSince)/60000)}:${String(Math.floor(Math.max(0,now-waitingSince)/1000)%60).padStart(2,'0')}`:''}</div>}
    </div></div>
    {picked&&<div className="rounded-md border border-border p-2"><p className="font-medium">Selected BB text</p><p className="max-h-16 overflow-auto whitespace-pre-wrap break-words">{picked.target}</p><Button disabled={sending||changing} variant="outline" size="sm" onClick={()=>{edit(draft?`${draft}\n\n${picked.target}`:picked.target);picked.clear();}}>Add to Grok draft</Button> <Button variant="ghost" size="sm" onClick={()=>picked.clear()}>Dismiss</Button></div>}
    <form className="gb-compose" onSubmit={e=>{e.preventDefault();void send();}}>
      <span role="status" className="gb-notice">{draft.length>16000?'Shorten this message to 16,000 characters.':notice}</span>
      {staged.length>0&&<div className="gb-staged">{staged.map(item=><span key={item.id} className={item.state==='error'?'gb-chip gb-chip-error':'gb-chip'}>
        <span className="gb-chip-name">{item.name}</span>
        <span className="gb-chip-meta">{item.state==='uploading'?`${item.progress}%`:item.state==='error'?'failed':Math.max(1,Math.round(item.size/1024))+' KB'}</span>
        <button type="button" onClick={()=>dropFile(item.id)} aria-label={`Remove ${item.name}`}>×</button>
      </span>)}</div>}
      <div className="gb-bar">
        <button type="button" className="gb-attach-btn" title="Attach images or files" aria-label="Attach images or files" disabled={sending||changing} onClick={()=>fileInput.current?.click()}><PlusGlyph/></button>
        <input ref={fileInput} type="file" multiple hidden onChange={e=>{void addFiles(e.target.files);e.target.value='';}}/>
        <textarea aria-label={`Message ${bot.name}`} placeholder={`Message ${bot.name}`} rows={1} value={draft} disabled={sending||changing} onChange={e=>edit(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();void send();}}}/>
        <button className="gb-send" title="Send to Bot" aria-label="Send to Bot" disabled={changing||sending||!draft.trim()||draft.length>16000||staged.some(item=>item.state==='uploading')} type="submit"><SendGlyph/></button>
      </div>
    </form>
    {viewer&&createPortal(<div className="gb-viewer" role="dialog" aria-modal="true" data-bb-plugin="grok-bot-panel" aria-label={viewer.src?viewer.alt??'Image':viewer.file?viewer.file.name:'Message'} onClick={()=>setViewer(null)}>
      <div className="gb-viewer-inner" ref={viewerBox} onClick={e=>e.stopPropagation()}>
        {viewer.src?<div className="gb-viewer-media">{viewer.name&&<strong>{viewer.name}</strong>}<img src={viewer.src} alt={viewer.alt??viewer.name??''}/>{viewer.alt&&<p>{viewer.alt}</p>}</div>
          :viewer.file?<div className="gb-viewer-file">
            <strong>{viewer.file.name}</strong>
            {pdfLoading&&<p className="gb-viewer-note"><Spinner label="Preparing the preview…"/></p>}
            {pdfBytes&&<PdfView bytes={pdfBytes} name={viewer.file.name}/>}
            {viewer.file.alt&&<p>{viewer.file.alt}</p>}
            {fileBody?.loading&&<p className="gb-viewer-note"><Spinner label="Loading preview…"/></p>}
            {fileBody?.error&&<p className="gb-viewer-note">Preview unavailable · {fileBody.error}</p>}
            {!pdfBytes&&!pdfLoading&&<>            {fileBody?.html&&fileBody.format&&fileBody.format!=='text'
              ?<div className={fileBody.format==='markdown'?'gb-doc gb-md':'gb-doc'} dangerouslySetInnerHTML={{__html:fileBody.html}}/>
              :fileBody?.text!==undefined
                ? (()=>{const ext=(viewer.file?.name.split('.').pop()??'').toLowerCase();const table=ext==='csv'||ext==='tsv'?parseDelimited(fileBody.text,ext==='tsv'?'\t':','):null;
                    return table
                      ? <div className="gb-csv-wrap"><table className="gb-csv"><thead><tr>{table[0]?.map((cell,i)=><th key={i}>{cell}</th>)}</tr></thead><tbody>{table.slice(1).map((cells,index)=><tr key={index}>{cells.map((cell,i)=><td key={i}>{cell}</td>)}</tr>)}</tbody></table></div>
                      : <pre className="gb-viewer-text">{fileBody.text||'(empty file)'}</pre>;})()
                : !fileBody?.loading && !fileBody?.error && !/\.pdf$/i.test(viewer.file.name) && viewer.file.href
                  ? <p className="gb-viewer-note">No preview for this file type. <a href={viewer.file.href} target="_blank" rel="noopener noreferrer">Open</a></p>
                  : null}</>}
            {fileBody?.truncated&&<p className="gb-viewer-note">Showing the first 200 KB.</p>}
          </div>
          :<div className="gb-md gb-viewer-message" dangerouslySetInnerHTML={{__html:markdownHtml(viewer.text ?? '')}}/>}
        <div className="gb-viewer-bar">
          {(viewer.text||viewer.file||viewer.src)&&<button type="button" className="gb-viewer-send" onClick={()=>void sendViewerToDraft()}>Add to BB draft</button>}
          {viewer.text&&<button type="button" onClick={()=>{void navigator.clipboard?.writeText(viewer.text??'');}}>Copy</button>}
          <button type="button" onClick={()=>setViewer(null)}>Close</button>
        </div>
      </div>
    </div>, document.body)}
  </>;
}
