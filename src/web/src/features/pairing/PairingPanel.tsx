import {useEffect,useRef,useState} from 'react';
import QRCode from 'qrcode';
import {ApiError,SessionClient} from './session-client';
import {SignalingClient} from './signalr-client';
import type {Invitation,JoinRequestView,SessionView} from './session-types';

interface Props {
  api:SessionClient;signaling:SignalingClient;
  onSessionChange?:(session:SessionView|null,actorId:string)=>void;
  onUserClose?:()=>void;
  onControlReset?:()=>void;canResetControl?:boolean;
}
const normalize=(code:string)=>code.trim().toUpperCase().slice(0,5);
const codeOf=(error:unknown)=>error instanceof ApiError?error.code:'REQUEST_FAILED';
const messages:Record<string,string>={
  INVITATION_INVALID:'Mã mời không hợp lệ hoặc đã hết hạn. Hãy kiểm tra mã mới.',
  OWNER_REJECTED:'Chủ phiên đã từ chối yêu cầu ghép đôi.',
  INVITATION_REFRESHED:'Chủ phiên đã đổi mã. Hãy nhập mã mời mới.',
  SESSION_PAIRED:'Phiên đã ghép đôi với một thiết bị khác.',
  OWNER_CLOSED:'Chủ phiên đã đóng lời mời.',
  REQUEST_EXPIRED:'Yêu cầu đã hết hạn. Hãy gửi lại yêu cầu ghép đôi.',
  PAIRING_RATE_LIMITED:'Bạn đã thử quá nhiều lần. Hãy chờ một phút rồi thử lại.',
  PENDING_CAPACITY:'Có quá nhiều yêu cầu đang chờ. Hãy thử lại sau.',
  ACTOR_CAPACITY:'Máy chủ đang đủ số thiết bị. Hãy thử lại sau.',
  SESSION_CAPACITY:'Máy chủ đang đủ số phiên. Hãy thử lại sau.',
  SIGNALING_UNAVAILABLE:'Chưa thể kết nối với máy chủ điều phối. Hãy thử lại.',
  NETWORK_ERROR:'Mất kết nối với máy chủ điều phối. Hãy thử kết nối lại.',
  SESSION_EXPIRED:'Phiên điều phối đã hết hạn. Hãy ghép đôi lại khi cần kết nối mới.',
  CREDENTIAL_EXPIRED:'Phiên trình duyệt đã hết hạn. Hãy kết nối lại.',
  CREDENTIAL_ROTATED:'Thông tin phiên đã được làm mới. Đang kết nối lại.',
  CONNECTION_REPLACED:'Một tab khác đang sử dụng phiên điều phối của trình duyệt này.',
  SELF_JOIN:'Mã này thuộc thiết bị của bạn. Hãy nhập mã từ thiết bị còn lại.',
  DEVICE_LABEL_TOO_LONG:'Tên thiết bị tối đa 64 ký tự.',
  CSRF_REJECTED:'Không thể xác thực yêu cầu. Hãy tải lại trang và thử lại.'
};
export function PairingPanel({api,signaling,onSessionChange,onUserClose,onControlReset,canResetControl=true}:Props){
  const [actorId,setActorId]=useState('');const actorRef=useRef('');
  const [ready,setReady]=useState(false);const [busy,setBusy]=useState(false);const [retry,setRetry]=useState(0);
  const [phase,setPhase]=useState<'idle'|'inviting'|'pending'|'paired'|'closed'>('idle');
  const [session,setSession]=useState<SessionView|null>(null);const sessionRef=useRef<SessionView|null>(null);
  const [invitation,setInvitation]=useState<Invitation|null>(null);const [qr,setQr]=useState('');
  const [pending,setPending]=useState<JoinRequestView|null>(null);const pendingRef=useRef<JoinRequestView|null>(null);
  const [requests,setRequests]=useState<JoinRequestView[]>([]);const resolutions=useRef(new Map<string,string>());
  const [code,setCode]=useState('');const [label,setLabel]=useState('Thiết bị của tôi');
  const [error,setError]=useState('');const [control,setControl]=useState('connecting');
  const isOwner=session?.ownerId===actorId;
  const invitationUrl=invitation?`${window.location.origin}/?code=${encodeURIComponent(invitation.code)}`:'';
  function updateSession(value:SessionView|null){sessionRef.current=value;setSession(value);onSessionChange?.(value,actorRef.current);}
  function updatePending(value:JoinRequestView|null){pendingRef.current=value;setPending(value);}

  useEffect(()=>{
    const url=new URL(window.location.href);const value=url.searchParams.get('code');
    if(value!==null){setCode(normalize(value));url.searchParams.delete('code');history.replaceState(null,'',url.pathname+url.search+url.hash);}
  },[]);
  useEffect(()=>{
    let active=true;
    const unsubscribers=[
      signaling.on('ConnectionState',value=>{if(active){setControl(value.state);setReady(value.state==='connected');}}),
      signaling.on('JoinRequested',request=>{
        if(sessionRef.current?.sessionId===request.sessionId&&sessionRef.current.state==='inviting')
          setRequests(current=>[...current.filter(item=>item.requestId!==request.requestId),request].slice(-3));
      }),
      signaling.on('SessionChanged',value=>{
        if(value.ownerId!==actorRef.current&&value.guestId!==actorRef.current)return;
        updateSession(value);setPhase(value.state==='paired'?'paired':'inviting');
        if(value.state==='paired'){updatePending(null);setRequests([]);setInvitation(null);}
        if(signaling.observedSessionId!==value.sessionId)void signaling.observe(value.sessionId).catch(failure=>setError(codeOf(failure)));
      }),
      signaling.on('JoinRequestResolved',value=>{
        resolutions.current.set(value.requestId,value.reason);
        while(resolutions.current.size>32)resolutions.current.delete(resolutions.current.keys().next().value!);
        if(pendingRef.current?.requestId===value.requestId){updatePending(null);setPhase('idle');setError(value.reason);}
      }),
      signaling.on('ControlSessionExpired',value=>{if(sessionRef.current?.sessionId===value.sessionId){setReady(false);setControl('unavailable');setError(value.reason);}}),
      signaling.on('CredentialInvalidated',value=>{setReady(false);setControl('unavailable');setError(value.reason);}),
      signaling.on('UserClosedSession',value=>{
        if(sessionRef.current?.sessionId===value.sessionId){onUserClose?.();updateSession(null);updatePending(null);setRequests([]);setInvitation(null);setPhase('closed');}
      })
    ];
    setReady(false);
    void (async()=>{
      try{
        const actor=await api.bootstrap();if(!active)return;actorRef.current=actor.actorId;setActorId(actor.actorId);
        await signaling.start();if(active){setReady(true);setError('');}
      }catch(failure){if(active){setError(codeOf(failure));setReady(false);}}
    })();
    return()=>{active=false;unsubscribers.forEach(unsubscribe=>unsubscribe());void signaling.stop();};
  },[api,signaling,retry]);
  useEffect(()=>{
    if(!pending)return;
    const timer=setTimeout(()=>{if(pendingRef.current?.requestId===pending.requestId){updatePending(null);setPhase('idle');setError('REQUEST_EXPIRED');}},Math.max(0,Date.parse(pending.expiresAt)-Date.now()));
    return()=>clearTimeout(timer);
  },[pending]);
  useEffect(()=>{
    if(!session||!ready)return;
    const timer=setInterval(()=>{void signaling.heartbeat(session.sessionId).catch(failure=>{setError(codeOf(failure));setReady(false);});},20000);
    return()=>clearInterval(timer);
  },[session,ready,signaling]);
  useEffect(()=>{
    let active=true;setQr('');
    if(invitationUrl)void QRCode.toDataURL(invitationUrl,{width:220,margin:2,errorCorrectionLevel:'M'}).then(value=>{if(active)setQr(value);}).catch(()=>{if(active)setError('QR_FAILED');});
    return()=>{active=false;};
  },[invitationUrl]);
  async function run(action:()=>Promise<void>){setBusy(true);setError('');try{await action();}catch(failure){setError(codeOf(failure));}finally{setBusy(false);}}
  async function create(){await run(async()=>{const created=await api.create();updateSession(created.session);setInvitation(created.invitation);setPhase('inviting');await signaling.observe(created.session.sessionId);});}
  async function join(){await run(async()=>{
    const request=await api.join(normalize(code),label);
    const resolved=resolutions.current.get(request.requestId);
    if(resolved){setError(resolved);return;}
    if(sessionRef.current?.state==='paired')return;
    updatePending(request);setPhase('pending');
  });}
  async function approve(request:JoinRequestView){await run(async()=>{const paired=await api.approve(request.sessionId,request.requestId);updateSession(paired);setPhase('paired');setInvitation(null);setRequests([]);});}
  async function reject(request:JoinRequestView){await run(async()=>{await api.reject(request.sessionId,request.requestId);setRequests(items=>items.filter(item=>item.requestId!==request.requestId));});}
  async function refresh(){if(session)await run(async()=>{setInvitation(await api.refreshInvitation(session.sessionId));setRequests([]);});}
  async function close(){
    const current=session;if(!current)return;
    onUserClose?.();updateSession(null);updatePending(null);setInvitation(null);setRequests([]);setPhase('closed');
    await run(()=>api.close(current.sessionId));
  }
  async function resetControl(){await run(async()=>{
    await signaling.resetControl();sessionRef.current=null;setSession(null);updatePending(null);setRequests([]);setInvitation(null);setPhase('idle');onControlReset?.();
    const actor=await api.bootstrap();actorRef.current=actor.actorId;setActorId(actor.actorId);await signaling.start();setReady(true);setControl('connected');
  });}
  return <section className="pairing" aria-label="Ghép đôi thiết bị">
    <div className="status-line"><span data-testid="pair-status" data-state={phase}>{({idle:'Sẵn sàng ghép đôi',inviting:'Đang chờ thiết bị',pending:'Đang chờ chủ phiên duyệt',paired:'Đã ghép đôi',closed:'Phiên đã đóng'})[phase]}</span><small data-testid="control-status" data-state={control}>{control==='connected'?'Đã kết nối điều phối':'Chưa có kết nối điều phối'}</small></div>
    {typeof RTCPeerConnection!=='function'&&<p className="notice" data-testid="capability-warning">Trình duyệt chưa hỗ trợ WebRTC cần thiết để truyền file. Hãy thử trình duyệt khác.</p>}
    {error&&<p role="alert" className="error" data-error-code={error}>{messages[error]??'Không thể hoàn tất yêu cầu. Hãy thử lại.'}</p>}
    {!ready&&<button type="button" onClick={()=>setRetry(value=>value+1)}>Thử lại kết nối</button>}
    {!ready&&session&&<div className="actions"><button type="button" disabled={!canResetControl||busy} onClick={()=>void resetControl()}>Ghép đôi phiên mới</button>{!canResetControl&&<p className="storage-note">File hiện tại vẫn tiếp tục. Có thể ghép đôi phiên mới sau khi file hoàn tất hoặc kết nối trực tiếp đã đóng.</p>}</div>}
    {!session&&!pending&&<div className="pair-options">
      <div className="card"><h2>Gửi lời mời</h2><p>Tạo mã rồi chia sẻ với thiết bị còn lại.</p><button type="button" disabled={!ready||busy} onClick={()=>void create()}>Tạo phiên</button></div>
      <form className="card" onSubmit={event=>{event.preventDefault();void join();}}><h2>Tham gia phiên</h2>
        <label>Tên thiết bị<input aria-label="Tên thiết bị" value={label} onChange={event=>setLabel(event.target.value)} maxLength={64}/></label>
        <label>Mã ghép đôi<input aria-label="Mã ghép đôi" value={code} onChange={event=>setCode(normalize(event.target.value))} maxLength={5} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="K7M4P"/></label>
        <button type="submit" disabled={!ready||busy||code.length!==5}>Tham gia</button>
      </form>
    </div>}
    {invitation&&isOwner&&<div className="card invitation"><h2>Mời thiết bị còn lại</h2><strong data-testid="pair-code" className="pair-code">{invitation.code}</strong>
      {qr&&<img data-testid="pair-qr" src={qr} width={220} height={220} alt="QR chứa liên kết mời cùng origin"/>}
      <a data-testid="invitation-link" href={invitationUrl}>Liên kết mời</a><p>Mã hết hạn lúc {new Date(invitation.expiresAt).toLocaleTimeString()}. Mã mời chưa cấp quyền truy cập.</p>
      <button type="button" disabled={!ready||busy} onClick={()=>void refresh()}>Đổi mã</button>
    </div>}
    {pending&&<div className="card"><h2>Chờ phê duyệt</h2><p>Đối chiếu mã yêu cầu <strong data-testid="request-reference">{pending.reference}</strong> trên thiết bị chủ phiên.</p></div>}
    {isOwner&&requests.map(request=><article className="card" key={request.requestId} data-testid="pending-peer"><h3>{request.label||'Thiết bị khách'}</h3><p>Mã yêu cầu: <strong>{request.reference}</strong></p><div className="actions">
      <button type="button" data-testid="approve-peer" disabled={!ready||busy} onClick={()=>void approve(request)}>Chấp nhận</button>
      <button type="button" disabled={!ready||busy} onClick={()=>void reject(request)}>Từ chối</button>
    </div></article>)}
    {phase==='paired'&&<p className="notice">Hai thiết bị đã được duyệt. Mỗi lần chỉ truyền một file.</p>}
    {session&&isOwner&&<button type="button" className="secondary" disabled={busy} onClick={()=>void close()}>Đóng phiên</button>}
  </section>;
}
