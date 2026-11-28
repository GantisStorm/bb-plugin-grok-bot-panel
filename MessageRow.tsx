import { useRef, useState, type ReactNode } from 'react';
import { markdownHtml } from './local/markdown';
import { Icon } from './components/ui/icon';
import { ExternalGlyph, ZapGlyph } from './components/ui/glyphs';
import type { Card, Message } from './contract';

const compact = new Intl.NumberFormat('en', {notation: 'compact', maximumFractionDigits: 1});
function age(ms: number) {
  const minutes = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  return minutes < 1 ? 'now' : minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes/60)}h` : new Date(ms).toLocaleDateString(undefined,{month:'short',day:'numeric'});
}
function linkedText(text: string) {
  const pieces: ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(/\[([^\]\n]+)\]\(<?(https:\/\/[^\s<>()]+)>?\)/g)) {
    const [raw,label,link] = match;
    pieces.push(text.slice(end,match.index));
    try {
      const u = new URL(link);
      if (u.protocol !== 'https:' || u.username || u.password) throw Error();
      pieces.push(<a className="gb-reference" key={match.index} href={u.href} target="_blank" rel="noopener noreferrer">{['x.com','twitter.com'].includes(u.hostname)&&<span aria-hidden="true">𝕏 </span>}{label}</a>);
    } catch { pieces.push(raw); }
    end = match.index + raw.length;
  }
  pieces.push(text.slice(end));
  return pieces;
}
function Photo({url,alt,onOpen}:{url:string;alt:string;onOpen?:(src:string,alt:string)=>void}) {
  const [failed,setFailed] = useState(false);
  const [loaded,setLoaded] = useState(false);
  return <button type="button" className={`gb-photo${loaded||failed?'':' gb-photo-loading'}`} title={alt} aria-label={alt} onClick={()=>{if(!failed)onOpen?.(url,alt);}} disabled={!onOpen}>
    {failed ? 'Image unavailable' : <>
      {!loaded&&<span className="gb-photo-shimmer" aria-hidden="true"/>}
      <img src={url} alt={alt} referrerPolicy="no-referrer" onLoad={()=>setLoaded(true)} onError={()=>setFailed(true)} />
    </>}
  </button>;
}
const metrics = [
  ['replies','M20 12a7 7 0 0 1-7 7H9l-5 3v-6a7 7 0 0 1 5-12h4a7 7 0 0 1 7 8Z'],
  ['reposts','m3 9 4-4 4 4 M7 5v10a3 3 0 0 0 3 3h4 M21 15l-4 4-4-4 M17 19V9a3 3 0 0 0-3-3h-4'],
  ['likes','M20.5 5.8a5 5 0 0 0-7.2 0L12 7.2l-1.3-1.4a5 5 0 0 0-7.2 7L12 21l8.5-8.2a5 5 0 0 0 0-7Z'],
  ['views','M4 20v-6 M9 20V7 M14 20V3 M19 20V10'],
] as const;
function XCard({card,openImage}:{card:Card;openImage?:(src:string,alt:string|undefined,name:string)=>void}) {
  const {author} = card;
  const [noAvatar,hideAvatar] = useState(false);
  const url = `https://x.com/${author.username}${card.kind==='post'?`/status/${card.id}`:''}`;
  return <article className="gb-xcard" aria-label={card.kind==='post'?`Post by @${author.username}`:`X profile of @${author.username}`}>
    <a className="gb-byline" href={url} target="_blank" rel="noopener noreferrer">
      {author.avatarUrl&&!noAvatar?<img src={author.avatarUrl} alt="" referrerPolicy="no-referrer" onError={()=>hideAvatar(true)}/>:<span className="gb-monogram" aria-hidden="true">{author.name.slice(0,1)}</span>}
      <span className="gb-author"><strong>{author.name}</strong><small>@{author.username}{card.kind==='post'&&card.createdAtMs!=null&&<> · <time dateTime={new Date(card.createdAtMs).toISOString()}>{age(card.createdAtMs)}</time></>}</small></span><ExternalGlyph className="gb-open"/>
    </a>
    <p>{card.kind==='post'?card.text:card.bio}</p>
    {card.kind==='post'&&card.quoted&&<article className="gb-quote" aria-label={`Quoted post by @${card.quoted.author.username}`}>
      <div className="gb-quote-head"><strong>{card.quoted.author.name}</strong><small>@{card.quoted.author.username}{card.quoted.createdAtMs!=null&&<> · <time dateTime={new Date(card.quoted.createdAtMs).toISOString()}>{age(card.quoted.createdAtMs)}</time></>}</small></div>
      {card.quoted.text&&<p>{card.quoted.text}</p>}
      {card.quoted.media.map((m,i)=><Photo key={m.url} url={m.url} alt={m.alt || `Image ${i+1} in the quoted post`} onOpen={openImage?((src,alt)=>openImage(src,alt,alt)):undefined}/>)}
    </article>}
    {card.kind==='post'&&<>{card.media.map((m,i)=><Photo key={m.url} url={m.url} alt={m.alt || `Image ${i+1} in @${author.username}’s post`} onOpen={openImage?((src,alt)=>openImage(src,alt,alt)):undefined}/>)}
    {card.metrics&&<footer>{metrics.map(([field,path])=>{const n=card.metrics?.[field];return n==null?null:<span key={field} title={`${n.toLocaleString()} ${field}`} aria-label={`${n} ${field}`}><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={path}/></svg>{compact.format(n)}</span>;})}</footer>}</>}
  </article>;
}
function ApprovalCard({m,decide}:{m:Message;decide?:(m:Message,d:'accept'|'decline')=>void}) {
  const [confirm,setConfirm]=useState<'accept'|'decline'|null>(null);
  const a=m.approval!;
  return <article className="gb-approval" aria-label="Grok Bot approval needed">
    <header><strong>Approval needed</strong><small>{a.type==='local-tool-permission'?'Local tool permission':'Auto-review'}</small></header>
    {a.summary&&<p>{a.summary}</p>}
    {a.command&&<pre>{a.command}</pre>}
    {a.detail&&<p className="gb-approval-detail">{a.detail}</p>}
    <div className="gb-approval-actions">
      {confirm?<>
        <span>Send “{confirm}” to Grok?</span>
        <button type="button" className="gb-approve" onClick={()=>{const d=confirm;setConfirm(null);decide?.(m,d);}}>Confirm {confirm}</button>
        <button type="button" onClick={()=>setConfirm(null)}>Cancel</button>
      </>:<>
        <button type="button" className="gb-approve" onClick={()=>setConfirm('accept')}>Accept once</button>
        <button type="button" onClick={()=>setConfirm('decline')}>Decline</button>
      </>}
    </div>
  </article>;
}
function Media({a,openFile,openImage,onExpire}:{a:NonNullable<Message['attachment']>;openFile?:(name:string,alt:string|undefined,href:string|undefined)=>void;openImage?:(src:string,alt:string|undefined,name:string)=>void;onExpire?:()=>void}) {
  const [failed,setFailed]=useState(false);
  const retried=useRef(false);
  // A signed URL can lapse while the panel sits idle; refetch once before giving up.
  const expired=()=>{ if(retried.current){setFailed(true);return;} retried.current=true; onExpire?.(); };
  const url=a.url?.startsWith('https://')?a.url:undefined;
  if(url&&!failed&&a.kind==='image')return <figure className="gb-media"><img src={url} alt={a.alt??a.name} referrerPolicy="no-referrer" loading="lazy" onError={expired} role="button" tabIndex={0} title={a.name} onClick={()=>openImage?.(url,a.alt?.trim()||undefined,a.name)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openImage?.(url,a.alt?.trim()||undefined,a.name);}}}/></figure>;
  if(url&&!failed&&a.kind==='video')return <figure className="gb-media"><video src={url} controls preload="metadata" playsInline title={a.name} aria-label={a.name} onError={expired}/></figure>;
  if(url&&!failed&&a.kind==='audio')return <figure className="gb-media"><audio src={url} controls preload="metadata" title={a.name} aria-label={a.name} onError={expired}/></figure>;
  return <button type="button" className="gb-attach" onClick={()=>openFile?.(a.name,a.alt,url)} disabled={!openFile} title={`Open ${a.name}`} aria-label={`Open ${a.name}`}>
    <span className="gb-attach-kind" aria-hidden="true">{a.kind==='video'?'▶':a.kind==='audio'?'♪':'▤'}</span>
    <span className="gb-attach-body">
      <strong>{a.name}</strong>
      {a.alt&&<small>{a.alt}</small>}
      {failed&&url&&<small className="gb-attach-note">Preview unavailable</small>}
    </span>
  </button>;
}
export function MessageRow({m,insert,decide,openText,openImage,openFile,onExpire,onWidget,answer}:{m:Message;insert?:(text:string)=>void;decide?:(m:Message,d:'accept'|'decline')=>void;openText?:(text:string)=>void;openImage?:(src:string,alt:string|undefined,name:string)=>void;openFile?:(name:string,alt:string|undefined,href:string|undefined)=>void;onExpire?:()=>void;onWidget?:(entryId:string,value:string)=>void;answer?:string}) {
  if (m.approval) return <ApprovalCard m={m} decide={decide}/>;
  if (m.widget) return <section className="gb-widget" aria-label="Grok Bot question">
    <p className="gb-widget-prompt">{m.widget.prompt}</p>
    <div className="gb-widget-options">
      {m.widget.options.map(option => {
        const chosen = answer !== undefined && option.value === answer;
        return <button key={option.value} type="button" className={chosen ? 'gb-widget-chosen' : undefined} aria-pressed={answer === undefined ? undefined : chosen} onClick={()=>onWidget?.(m.id,option.value)} disabled={!onWidget || answer !== undefined}>{option.label}</button>;
      })}
    </div>
    {answer!==undefined
      ? <small className="gb-widget-note">Answered.</small>
      : m.widget.allowCustom?<small className="gb-widget-note">Or type your own answer in the composer.</small>:null}
  </section>;
  const visible = m.image && m.text === m.image.url ? '' : m.text.slice(0,m.cardsStart).trimEnd();
  return <div className={`gb-row gb-${m.role}`}>
    {visible&&(m.role==='bot'
      ? <div className="gb-bubble gb-bubble-open gb-md" role="button" tabIndex={0} title="Open message"
          onClick={e=>{if((e.target as HTMLElement).closest('a'))return;if((window.getSelection()?.toString()??'').trim())return;openText?.(visible);}}
          onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openText?.(visible);}}} dangerouslySetInnerHTML={{__html:markdownHtml(visible)}}/>
      : <div className="gb-bubble gb-bubble-open" role="button" tabIndex={0} title="Open message"
          onClick={e=>{if((e.target as HTMLElement).closest('a'))return;if((window.getSelection()?.toString()??'').trim())return;openText?.(visible);}}
          onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openText?.(visible);}}}>{linkedText(visible)}</div>)}
    {m.cards?.map((c,i)=><XCard key={c.kind==='post'?c.id:`${c.author.username}-${i}`} card={c} openImage={openImage}/>)}
    {m.image&&<Photo key={m.image.url} url={m.image.url} alt={m.image.alt} onOpen={openImage?((src,alt)=>openImage(src,alt,alt)):undefined}/>}
    {m.attachment&&<Media a={m.attachment} openFile={openFile} openImage={openImage} onExpire={onExpire}/>}
    {m.role==='bot'&&m.text&&insert&&<button type="button" className="gb-insert" onClick={()=>insert(m.text)} title="Insert into BB draft" aria-label="Insert into BB draft"><ZapGlyph/></button>}
    {!!m.reactions?.length&&(()=>{
      const counts=new Map<string,{n:number;by:Set<string>}>();
      for(const r of m.reactions!){const hit=counts.get(r.emoji)??{n:0,by:new Set<string>()};hit.n++;if(r.by)hit.by.add(r.by);counts.set(r.emoji,hit);}
      return <div className="gb-reactions" aria-label="Reactions">
        {[...counts.entries()].map(([emoji,{n,by}])=><span key={emoji} className="gb-reaction" title={[...by].join(', ')||undefined}>{emoji}{n>1?<small>{n}</small>:null}</span>)}
      </div>;
    })()}
  </div>;
}
