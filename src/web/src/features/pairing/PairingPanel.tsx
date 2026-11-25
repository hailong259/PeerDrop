import type React from 'react';
import {useEffect,useRef,useState} from 'react';
import QRCode from 'qrcode';
import {ApiError,SessionClient} from './session-client';
import {SignalingClient} from './signalr-client';
import type {Invitation,JoinRequestView,SessionView} from './session-types';
import {normalizePairingCode,parseInvitationUrl} from './invitation-link';

export type SignalingApi = SessionClient;

interface Props {
  api:SessionClient;signaling:SignalingClient;
  onSessionChange?:(session:SessionView|null,actorId:string,isReconnect?:boolean)=>void;
  onUserClose?:()=>void;
  onControlReset?:()=>void;canResetControl?:boolean;
  onRequestCloseRef?:React.MutableRefObject<(() => Promise<void>) | null> | React.RefObject<(() => Promise<void>) | null>;
}
const codeOf=(error:unknown)=>error instanceof ApiError?error.code:'REQUEST_FAILED';
export const labelKey = 'peerdrop-device-label';
export const sessionStoreKey = 'peerdrop-active-session';
export function savedLabel() {
  try { return localStorage.getItem(labelKey) ?? 'Thiết bị của tôi'; } catch { return 'Thiết bị của tôi'; }
}
const messages:Record<string,string>={
  INVITATION_INVALID:'Mã mời không hợp lệ hoặc đã hết hạn. Hãy kiểm tra mã mới.',
  OWNER_REJECTED:'Chủ phiên đã từ chối yêu cầu ghép đôi.',
  INVITATION_REFRESHED:'Chủ phiên đã đổi mã. Hãy nhập mã mới hoặc quét lại QR.',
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
  SELF_JOIN:'Mã này thuộc thiết bị của bạn. Hãy dùng mã hoặc QR của thiết bị còn lại.',
  QR_INVITATION_INVALID:'QR này không chứa lời mời hợp lệ của PeerDrop tại địa chỉ hiện tại.',
  CAMERA_UNAVAILABLE:'Trang này không mở được camera. Hãy nhập mã hoặc dùng app camera của thiết bị để mở liên kết.',
  DEVICE_LABEL_TOO_LONG:'Tên thiết bị tối đa 64 ký tự.',
  CSRF_REJECTED:'Không thể xác thực yêu cầu. Hãy tải lại trang và thử lại.',
  HOST_REJECTED:'Địa chỉ truy cập không khớp cấu hình máy chủ. Hãy truy cập đúng địa chỉ (ví dụ: http://localhost:8080).',
  ORIGIN_REJECTED:'Địa chỉ nguồn không hợp lệ. Hãy kiểm tra URL trên thanh địa chỉ.'
};
export function PairingPanel({api,signaling,onSessionChange,onUserClose,onControlReset,canResetControl=true,onRequestCloseRef}:Props){
  const [actorId,setActorId]=useState('');const actorRef=useRef('');
  const [ready,setReady]=useState(false);const [busy,setBusy]=useState(false);const [retry,setRetry]=useState(0);
  const [phase,setPhase]=useState<'idle'|'inviting'|'pending'|'paired'|'closed'>('idle');
  const [session,setSession]=useState<SessionView|null>(null);const sessionRef=useRef<SessionView|null>(null);
  const [invitation,setInvitation]=useState<Invitation|null>(null);const [qr,setQr]=useState('');
  const [pending,setPending]=useState<JoinRequestView|null>(null);const pendingRef=useRef<JoinRequestView|null>(null);
  const [requests,setRequests]=useState<JoinRequestView[]>([]);const resolutions=useRef(new Map<string,string>());
  const [label,setLabel]=useState(savedLabel);
  const [directJoin,setDirectJoin]=useState(false);
  const [manualCode,setManualCode]=useState('');
  const [startupInvite,setStartupInvite]=useState<{code:string|null}|null>(null);
  const [retryInvite,setRetryInvite]=useState<string|null>(null);
  const [scanning,setScanning]=useState(false);
  const scanner=useRef<AbortController|null>(null);
  const camera=useRef<HTMLVideoElement>(null);
  const enlargedQr=useRef<HTMLDialogElement>(null);
  const joining=useRef(false);
  const usedStartupInvite=useRef(false);
  const [error,setError]=useState('');const [control,setControl]=useState('connecting');
  const isOwner=session?.ownerId===actorId;
  const invitationUrl=invitation?.url??'';
  const codeToSubmit=normalizePairingCode(manualCode);
  const canJoin=ready&&!busy&&!session&&!pending;
  const showPairOptions=!pending&&phase!=='paired';
  const showErrorInJoin=showPairOptions&&['INVITATION_INVALID','INVITATION_REFRESHED','SELF_JOIN','QR_INVITATION_INVALID','CAMERA_UNAVAILABLE'].includes(error);
  function updateSession(value:SessionView|null,isReconnect=false){
    sessionRef.current=value;setSession(value);
    if(value&&value.state==='paired'){try{sessionStorage.setItem(sessionStoreKey,value.sessionId);}catch{}}
    else{try{sessionStorage.removeItem(sessionStoreKey);}catch{}}
    onSessionChange?.(value,actorRef.current,isReconnect);
  }
  function updatePending(value:JoinRequestView|null){pendingRef.current=value;setPending(value);}
  function isPaired(){return sessionRef.current?.state==='paired';}

  useEffect(()=>{
    const url=new URL(window.location.href);
    if(url.searchParams.has('code')){
      setStartupInvite({code:parseInvitationUrl(url.href,window.location.origin)});
      url.searchParams.delete('code');
      history.replaceState(null,'',url.pathname+url.search+url.hash);
    }
  },[]);
  useEffect(()=>()=>scanner.current?.abort(),[]);
  useEffect(()=>{
    let active=true;
    const unsubscribers=[
      signaling.on('ConnectionState',value=>{if(active){setControl(value.state);setReady(value.state==='connected');if(value.state==='connected')setError(current=>['SIGNALING_UNAVAILABLE','NETWORK_ERROR','SIGNALING_ERROR','HEARTBEAT_TIMEOUT','CREDENTIAL_ROTATED'].includes(current)?'':current);}}),
      signaling.on('JoinRequested',request=>{
        if(sessionRef.current?.sessionId===request.sessionId&&sessionRef.current.state==='inviting')
          setRequests(current=>[...current.filter(item=>item.requestId!==request.requestId),request].slice(-3));
      }),
      signaling.on('SessionChanged',value=>{
        if(value.ownerId!==actorRef.current&&value.guestId!==actorRef.current)return;
        const isReconnect=sessionRef.current?.sessionId===value.sessionId&&sessionRef.current?.state==='paired'&&value.state==='paired';
        updateSession(value,isReconnect);setPhase(value.state==='paired'?'paired':'inviting');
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
        if(sessionRef.current?.sessionId===value.sessionId){
          try{sessionStorage.removeItem(sessionStoreKey);}catch{}
          onUserClose?.();updateSession(null);updatePending(null);setRequests([]);setInvitation(null);setPhase('closed');
        }
      })
    ];
    setReady(false);
    let renewTimer:ReturnType<typeof setTimeout>|undefined;
    const scheduleRenew=(expiresAt:string)=>{
      if(renewTimer!==undefined)clearTimeout(renewTimer);
      const remaining=Date.parse(expiresAt)-Date.now();
      if(!Number.isFinite(remaining))return;
      const delay=Math.max(60_000,Math.min(12*3600_000,Math.floor(remaining/2)));
      renewTimer=setTimeout(()=>{
        if(!active)return;
        void api.renew().then(reply=>{if(active)scheduleRenew(reply.expiresAt);}).catch(failure=>{
          if(active&&codeOf(failure)!=='UNAUTHENTICATED')renewTimer=setTimeout(()=>{if(active)scheduleRenew(expiresAt);},60_000);
        });
      },delay);
    };
    void (async()=>{
      try{
        const actor=await api.bootstrap();if(!active)return;actorRef.current=actor.actorId;setActorId(actor.actorId);
        scheduleRenew(actor.expiresAt);
        await signaling.start();if(active){setReady(true);setError('');}
        const savedSessionId=(()=>{try{return sessionStorage.getItem(sessionStoreKey);}catch{return null;}})();
        if(savedSessionId&&active){
          const activeSession=await api.getCurrentSession(savedSessionId).catch(()=>null);
          if(activeSession&&activeSession.state==='paired'&&active){
            await signaling.observe(activeSession.sessionId).catch(()=>{});
            if(!active)return;
            updateSession(activeSession,true);
            setPhase('paired');
            updatePending(null);
            setRequests([]);
            setInvitation(null);
          }else{
            try{sessionStorage.removeItem(sessionStoreKey);}catch{}
          }
        }
      }catch(failure){if(active){setError(codeOf(failure));setReady(false);}}
    })();
    return()=>{active=false;if(renewTimer!==undefined)clearTimeout(renewTimer);unsubscribers.forEach(unsubscribe=>unsubscribe());void signaling.stop();};
  },[api,signaling,retry]);
  useEffect(()=>{
    if(!pending)return;
    const timer=setTimeout(()=>{if(pendingRef.current?.requestId===pending.requestId){updatePending(null);setPhase('idle');setError('REQUEST_EXPIRED');}},Math.max(0,Date.parse(pending.expiresAt)-Date.now()));
    return()=>clearTimeout(timer);
  },[pending]);
  useEffect(()=>{
    if(!session||!ready)return;
    const timer=setInterval(()=>{
      if(!signaling.canSignal)return;
      void signaling.probeHeartbeat(session.sessionId).catch(failure=>{
        const code=codeOf(failure);
        if(code==='SESSION_EXPIRED'||code==='UNAUTHENTICATED'){
          setError(code);setReady(false);
        }
      });
    },20000);
    return()=>clearInterval(timer);
  },[session,ready,signaling]);
  useEffect(()=>{
    let active=true;setQr('');
    if(invitationUrl)void QRCode.toDataURL(invitationUrl,{width:220,margin:2,errorCorrectionLevel:'M'}).then(value=>{if(active)setQr(value);}).catch(()=>{if(active)setError('QR_FAILED');});
    return()=>{active=false;};
  },[invitationUrl]);
  useEffect(()=>{
    if(!ready||!actorId||!startupInvite||usedStartupInvite.current)return;
    usedStartupInvite.current=true;
    if(startupInvite.code)void join(startupInvite.code);
    else setError('INVITATION_INVALID');
  },[ready,actorId,startupInvite]);
  async function run(action:()=>Promise<void>){setBusy(true);setError('');try{await action();}catch(failure){setError(codeOf(failure));}finally{setBusy(false);}}
  async function create(){await run(async()=>{const created=await api.create(label.trim()||'Thiết bị của tôi',directJoin);updateSession(created.session);setInvitation(created.invitation);setPhase('inviting');await signaling.observe(created.session.sessionId);});}
  async function join(code:string){
    if(joining.current||sessionRef.current||pendingRef.current)return;
    joining.current=true;
    setBusy(true);
    setError('');
    setRetryInvite(null);
    try {
      const result=await api.join(code,label.trim()||'Thiết bị của tôi');
      if('session' in result&&result.session){
        updateSession(result.session);
        setPhase('paired');
        await signaling.observe(result.session.sessionId);
        return;
      }
      const request=result as JoinRequestView;
      const resolved=resolutions.current.get(request.requestId);
      if(resolved){setError(resolved);return;}
      if(isPaired())return;
      updatePending(request);
      setPhase('pending');
    } catch(failure) {
      const reason=codeOf(failure);
      setError(reason);
      if(reason==='NETWORK_ERROR'||reason==='SIGNALING_UNAVAILABLE')setRetryInvite(code);
    } finally {
      joining.current=false;
      setBusy(false);
    }
  }
  async function openCamera(){
    const video=camera.current;
    if(!video||scanner.current||joining.current)return;
    const control=new AbortController();
    scanner.current=control;
    setScanning(true);
    setError('');
    try {
      const {scanInvitation}=await import('./qr-scanner');
      const code=await scanInvitation(video,window.location.origin,control.signal);
      if(!control.signal.aborted)await join(code);
    } catch(failure) {
      if(!control.signal.aborted)setError(failure instanceof Error&&failure.message==='QR_INVITATION_INVALID'
        ? 'QR_INVITATION_INVALID' : 'CAMERA_UNAVAILABLE');
    } finally {
      if(scanner.current===control){scanner.current=null;setScanning(false);}
    }
  }
  function cancelCamera(){
    scanner.current?.abort();
    scanner.current=null;
    setScanning(false);
  }
  async function approve(request:JoinRequestView){await run(async()=>{const paired=await api.approve(request.sessionId,request.requestId);updateSession(paired);setPhase('paired');setInvitation(null);setRequests([]);});}
  async function reject(request:JoinRequestView){await run(async()=>{await api.reject(request.sessionId,request.requestId);setRequests(items=>items.filter(item=>item.requestId!==request.requestId));});}
  async function refresh(){if(session)await run(async()=>{setInvitation(await api.refreshInvitation(session.sessionId));setRequests([]);});}
  async function close(){
    const current=session;if(!current)return;
    try{sessionStorage.removeItem(sessionStoreKey);}catch{}
    onUserClose?.();updateSession(null);updatePending(null);setInvitation(null);setRequests([]);setPhase('closed');
    if (current.ownerId === actorRef.current) {
      await run(()=>api.close(current.sessionId));
    }
  }
  useEffect(() => {
    if (onRequestCloseRef) {
      onRequestCloseRef.current = close;
      return () => { onRequestCloseRef.current = null; };
    }
  }, [onRequestCloseRef, session]);
  async function resetControl(){await run(async()=>{
    try{sessionStorage.removeItem(sessionStoreKey);}catch{}
    await signaling.resetControl();sessionRef.current=null;setSession(null);updatePending(null);setRequests([]);setInvitation(null);setPhase('idle');onControlReset?.();
    const actor=await api.bootstrap();actorRef.current=actor.actorId;setActorId(actor.actorId);await signaling.start();setReady(true);setControl('connected');
  });}
  const errorMessage=error&&<p role="alert" className="error" data-error-code={error}>{messages[error]??'Không thể hoàn tất yêu cầu. Hãy thử lại.'}</p>;
  return <section className="pairing" aria-label="Ghép đôi thiết bị">
    <div className={`status-line${phase === 'paired' ? ' status-line-hidden' : ''}`}>
      <div className="status-badge-wrapper">
        <span className="pair-status-dot" data-state={phase} />
        <span data-testid="pair-status" data-state={phase}>{({idle:'Sẵn sàng ghép đôi',inviting:'Đang chờ thiết bị',pending:'Đang chờ chủ phiên duyệt',paired:'Đã ghép đôi',closed:'Phiên đã đóng'})[phase]}</span>
      </div>
      <small data-testid="control-status" data-state={control} className="control-status-badge">
        <span className={`control-indicator-dot dot-${control}`} />
        {control==='connected'?'Đã kết nối điều phối':'Chưa có kết nối điều phối'}
      </small>
    </div>
    {typeof RTCPeerConnection!=='function'&&<p className="notice" data-testid="capability-warning">Trình duyệt chưa hỗ trợ WebRTC cần thiết để truyền file. Hãy thử trình duyệt khác.</p>}
    {!showErrorInJoin&&errorMessage}
    {retryInvite&&<button type="button" disabled={!ready||busy} onClick={()=>void join(retryInvite)}>Thử lại lời mời</button>}
    {!ready&&<button type="button" className="retry-btn" onClick={()=>setRetry(value=>value+1)}>Thử lại kết nối</button>}
    {!ready&&session&&<div className="actions"><button type="button" disabled={!canResetControl||busy} onClick={()=>void resetControl()}>Ghép đôi phiên mới</button>{!canResetControl&&<p className="storage-note">File hiện tại vẫn tiếp tục. Có thể ghép đôi phiên mới sau khi file hoàn tất hoặc kết nối trực tiếp đã đóng.</p>}</div>}
    {showPairOptions&&<div className="pair-options">
      <section className="card invite-card" aria-label="Mời thiết bị">
        <div className="card-header-icon">📡</div>
        <h2>Mời thiết bị</h2>
        {invitation&&isOwner?<><div className="invitation">
          {qr&&<button type="button" className="qr-button" aria-label="Phóng to QR" onClick={()=>enlargedQr.current?.showModal()}>
            <img data-testid="pair-qr" src={qr} width={148} height={148} alt="QR chứa liên kết mời"/>
          </button>}
          <div><strong data-testid="pair-code" className="pair-code">{invitation.code}</strong>
            <a data-testid="invitation-link" href={invitationUrl}>Liên kết mời</a>
            <p className="expiry-text">Hết hạn lúc {new Date(invitation.expiresAt).toLocaleTimeString()}</p></div>
        </div><button type="button" className="secondary" disabled={!ready||busy} onClick={()=>void refresh()}>Đổi mã</button></>
          :<><p className="card-subtitle">Tạo mã hoặc QR để mời thiết bị còn lại.</p>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', margin: '0.5rem 0', fontSize: '0.85rem', cursor: 'pointer' }}>
            <input type="checkbox" checked={directJoin} onChange={e => setDirectJoin(e.target.checked)} style={{ width: 'auto' }} />
            <span>⚡ Ghép đôi nhanh (Tự động duyệt)</span>
          </label>
          <button type="button" className="create-session-btn" disabled={!ready||busy||scanning} onClick={()=>void create()}>Tạo phiên</button></>}
      </section>
      <section className="card join-card" aria-label="Tham gia">
        <div className="card-header-icon">🔗</div>
        <h2>Tham gia</h2>
        <label>Tên thiết bị<input aria-label="Tên thiết bị" value={label} maxLength={64} placeholder="Ví dụ: Laptop cá nhân" onChange={event=>{
          const value=event.target.value;setLabel(value);try{localStorage.setItem(labelKey,value);}catch{}
        }}/></label>
        <form onSubmit={event=>{
          event.preventDefault();
          if(!canJoin||!codeToSubmit||joining.current)return;
          cancelCamera();
          void join(codeToSubmit);
        }}>
          <label>Nhập mã 5 ký tự<input className="manual-pair-code" value={manualCode} autoComplete="off"
            autoCapitalize="characters" spellCheck={false} placeholder="VD: ABC12" disabled={!canJoin} onChange={event=>setManualCode(event.target.value)}/></label>
          <div className="actions">
            <button type="submit" disabled={!canJoin||!codeToSubmit}>Tham gia</button>
            {scanning?<button type="button" className="secondary" onClick={cancelCamera}>Hủy quét</button>:
              <button type="button" className="secondary" disabled={!canJoin} onClick={()=>void openCamera()}>Bật camera quét QR</button>}
          </div>
        </form>
        {showErrorInJoin&&errorMessage}
        <div className="camera-preview" hidden={!scanning}><video ref={camera} muted playsInline aria-label="Camera quét QR"/></div>
      </section>
    </div>}
    {qr&&<dialog ref={enlargedQr} className="qr-dialog" aria-label="QR ghép đôi" onClick={e => { if (e.target === enlargedQr.current) enlargedQr.current?.close(); }}>
      <div className="qr-dialog-content">
        <div className="qr-image-wrapper">
          <img width={320} height={320} src={qr} alt="QR ghép đôi phóng to"/>
        </div>
        <p className="qr-dialog-code">Mã ghép đôi: <strong>{invitation?.code}</strong></p>
        <p className="qr-dialog-hint">Quét mã bằng camera điện thoại hoặc trình quét QR</p>
      </div>
      <form method="dialog"><button type="submit">Đóng</button></form>
    </dialog>}
    {pending&&<div className="card pending-card"><h2>Chờ phê duyệt</h2><p>Đối chiếu mã yêu cầu <strong data-testid="request-reference">{pending.reference}</strong> trên thiết bị chủ phiên.</p></div>}
    {isOwner&&requests.map(request=><article className="card approval-card" key={request.requestId} data-testid="pending-peer"><h3>{request.label||'Thiết bị khách'}</h3><p>Mã yêu cầu: <strong>{request.reference}</strong></p><div className="actions">
      <button type="button" data-testid="approve-peer" disabled={!ready||busy} onClick={()=>void approve(request)}>Chấp nhận</button>
      <button type="button" className="secondary" disabled={!ready||busy} onClick={()=>void reject(request)}>Từ chối</button>
    </div></article>)}
  </section>;
}
