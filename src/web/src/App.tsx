import {useCallback,useEffect,useRef,useState} from 'react';
import {SessionClient} from './features/pairing/session-client';
import {SignalingClient} from './features/pairing/signalr-client';
import {PairingPanel, labelKey, savedLabel} from './features/pairing/PairingPanel';
import {PeerConnectionController} from './features/connection/peer-connection';
import {candidateFaultBoundary} from './features/connection/connection-signaling';
import type {ConnectionState} from './features/connection/connection-types';
import type {SessionView} from './features/pairing/session-types';
import type {BatchOfferPermit,TransferPermit} from './features/pairing/session-types';
import type {TransferController} from './features/transfer/transfer-controller';
import {createBatchTransferSession} from './features/transfer/batch-transfer-session';
import {BatchTransferPanel} from './features/transfer/BatchTransferPanel';
import type {BatchController} from './features/transfer/batch-controller';
import type {BatchSnapshot} from './features/transfer/batch-types';
import {batchKvStore} from './features/storage/batch-kv';
import {canChooseReceiveDirectory,chooseReceiveDirectory} from './features/storage/directory-destination';
import {TransferPanel} from './features/transfer/TransferPanel';
import {UiProgressCoalescer} from './features/transfer/progress';
import type {TransferProgress} from './features/transfer/protocol-types';
import {OpfsClient} from './features/storage/opfs-client';
import {detectStorageCapabilities,requireStorageCapabilities} from './features/storage/capabilities';
import type {TransferRecord} from './features/storage/storage-types';
import {HistoryPanel} from './features/storage/HistoryPanel';
import {isTransferActive} from './features/transfer/transfer-state';
import {DiagnosticsPanel} from './features/connection/DiagnosticsPanel';
import {ConnectedPeerCard} from './features/dashboard/ConnectedPeerCard';
import {getStoredTheme, resolveTheme, setStoredTheme, type ThemePreference} from './features/theme/theme';
import {inspectConnectionRoute, type ConnectionRouteType} from './features/connection/route-inspection';
import {WakeLockManager} from './features/device/wake-lock';
import {InAppBrowserBanner} from './features/device/InAppBrowserBanner';
import {TextTransferController} from './features/transfer/text-controller';
import {TextShareCard} from './features/transfer/TextShareCard';
import './styles/theme.css';
import './app.css';
export default function App(){
  const [services]=useState(()=>{const api=new SessionClient();return {api,signaling:new SignalingClient(api)};});
  const controller=useRef<PeerConnectionController|null>(null);const cohort=useRef('');const generation=useRef(0);
  const activeChannel=useRef<{channel:RTCDataChannel;epoch:string}|null>(null);
  const transferRef=useRef<TransferController|null>(null);
  const batchRef=useRef<BatchController|null>(null);
  const [transport,setTransport]=useState<{channel:RTCDataChannel;epoch:string;session:SessionView;actorId:string}|null>(null);
  const [transfer,setTransfer]=useState<TransferController|null>(null),[progress,setProgress]=useState<TransferProgress|null>(null);
  const [batch,setBatch]=useState<BatchController|null>(null),[batchSnapshot,setBatchSnapshot]=useState<BatchSnapshot|null>(null);
  const [lastSaved,setLastSaved]=useState<string|null>(null);
  const [resumeRequest,setResumeRequest]=useState<TransferRecord|null>(null),[historyStorage,setHistoryStorage]=useState<OpfsClient|null>(null);
  const [storageError,setStorageError]=useState(''),[storageLoading,setStorageLoading]=useState(false),[canOffer,setCanOffer]=useState(false);
  const [pair,setPair]=useState<{session:SessionView;actorId:string}|null>(null);
  const wakeLock=useRef<WakeLockManager>(new WakeLockManager());
  useEffect(()=>()=>wakeLock.current.dispose(),[]);
  const textController=useRef<TextTransferController|null>(null);
  const [lastReceivedText,setLastReceivedText]=useState<string|null>(null);
  const currentPair=useRef(pair);currentPair.current=pair;
  const [connection,setConnection]=useState<{state:ConnectionState;reason?:string}>({state:'idle'});
  const [routeType,setRouteType]=useState<ConnectionRouteType>('P2P');
  const currentRoute=useRef<ConnectionRouteType>('P2P');currentRoute.current=routeType;
  const [hadTransport,setHadTransport]=useState(false);
  useEffect(()=>{
    if(transport)setHadTransport(true);
    else if(pair?.session.state!=='paired')setHadTransport(false);
  },[transport,pair?.session.state]);
  useEffect(()=>{
    if(connection.state!=='connected'||!controller.current?.peerConnection)return;
    let active=true;
    const check=async()=>{
      if(!controller.current?.peerConnection)return;
      const type=await inspectConnectionRoute(controller.current.peerConnection);
      if(active)setRouteType(type);
    };
    void check();
    const interval=setInterval(check,3000);
    return()=>{active=false;clearInterval(interval);};
  },[connection.state]);
  const [deviceLabel,setDeviceLabel]=useState(savedLabel);
  const handleEditDeviceLabel=()=>{
    if(typeof window==='undefined')return;
    const nextName=window.prompt('Nhập tên thiết bị của bạn:',deviceLabel);
    if(nextName&&nextName.trim()){
      const clean=nextName.trim().slice(0,64);
      setDeviceLabel(clean);
      try{localStorage.setItem(labelKey,clean);}catch{}
    }
  };
  const [themePref,setThemePref]=useState<ThemePreference>(getStoredTheme);
  const [systemDark,setSystemDark]=useState(()=>{
    if(typeof window==='undefined'||!window.matchMedia)return false;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });
  useEffect(()=>{
    if(typeof window==='undefined'||!window.matchMedia)return;
    const media=window.matchMedia('(prefers-color-scheme: dark)');
    const listener=(e:MediaQueryListEvent)=>setSystemDark(e.matches);
    media.addEventListener('change',listener);
    return()=>media.removeEventListener('change',listener);
  },[]);
  const activeTheme=resolveTheme(themePref,systemDark);
  useEffect(()=>{
    if(typeof document!=='undefined'){
      document.documentElement.setAttribute('data-theme',activeTheme);
    }
  },[activeTheme]);
  const cycleTheme=()=>{
    const next:Record<ThemePreference,ThemePreference>={system:'dark',dark:'light',light:'system'};
    const nextPref=next[themePref];
    setThemePref(nextPref);
    setStoredTheme(nextPref);
  };
  const themeIcons:Record<ThemePreference,string>={system:'🌓 Tự động',dark:'🌙 Tối',light:'☀️ Sáng'};
  const isConnecting=useRef(false);
  const closeSessionRef = useRef<(() => Promise<void>) | null>(null);
  const closeConnection=useCallback(()=>{
    isConnecting.current=false;
    textController.current=null;
    void transferRef.current?.cancel(true).catch(()=>{});setTransport(null);
    generation.current++;cohort.current='';controller.current?.close('USER_CLOSE');controller.current=null;activeChannel.current=null;
  },[]);
  const handleDisconnect = useCallback(() => {
    if (closeSessionRef.current) {
      void closeSessionRef.current().catch(() => {});
    } else {
      closeConnection();
    }
  }, [closeConnection]);
  const sessionChanged=useCallback((session:SessionView|null,actorId:string,isReconnect=false)=>{
    if(!session){setPair(null);closeConnection();return;}
    setPair({session,actorId});if(session.state!=='paired')return;
    const key=session.sessionId+':'+actorId;
    if(cohort.current===key){
      if(!isReconnect)return;
      if(isConnecting.current)return;
      const currentState=controller.current?.connectionState;
      const channelOpen=activeChannel.current?.channel.readyState==='open';
      if(channelOpen&&currentState!=='failed'&&currentState!=='closed')return;
    }
    closeConnection();cohort.current=key;const ticket=++generation.current;
    if(typeof RTCPeerConnection!=='function'){setConnection({state:'failed',reason:'UNSUPPORTED_BROWSER'});return;}
    isConnecting.current=true;
    void (async()=>{
      try{
        const configuration=await services.api.connectionConfig(true);if(ticket!==generation.current)return;
        const faults=import.meta.env.MODE==='test'?Reflect.get(window,'__PEERDROP_TEST_FAULTS__') as {dropCandidates?:boolean}|undefined:undefined;
        const signaling=faults?.dropCandidates?candidateFaultBoundary(services.signaling):services.signaling;
        controller.current=new PeerConnectionController({signaling,session:{...session,actorId},iceServers:configuration.iceServers,allowTurn:true,
          onState:(state,reason)=>{if(ticket===generation.current)setConnection({state,reason});},
          onChannel:(channel,epoch)=>{if(ticket===generation.current){activeChannel.current={channel,epoch};setTransport({channel,epoch,session,actorId});}}
        });
        await controller.current.connect();
      }catch(error){if(ticket===generation.current)setConnection({state:'failed',reason:error instanceof Error?error.message:'CONNECTION_ERROR'});}
      finally{if(ticket===generation.current)isConnecting.current=false;}
    })();
  },[services,closeConnection]);
  useEffect(()=>()=>closeConnection(),[closeConnection]);
  useEffect(()=>{
    let active=true,client:OpfsClient|undefined;
    void batchKvStore.listActiveSessions().catch(()=>{});
    void detectStorageCapabilities().then(capabilities=>{requireStorageCapabilities(capabilities);if(!active)return;client=new OpfsClient();setHistoryStorage(client);}).catch(()=>{});
    return()=>{active=false;client?.dispose();};
  },[]);
  useEffect(()=>{
    const update=()=>{setCanOffer(services.signaling.canSignal);batchRef.current?.handleAuthorityChange();};
    const off=[services.signaling.on('ConnectionState',value=>{update();if(value.state!=='connected'&&cohort.current)transferRef.current?.handleControlEvent({type:'unavailable',sessionId:cohort.current.split(':')[0]});}),
      services.signaling.on('ControlSessionExpired',value=>{update();transferRef.current?.handleControlEvent({type:'session-expired',sessionId:value.sessionId});}),
      services.signaling.on('CredentialInvalidated',()=>{update();if(cohort.current)transferRef.current?.handleControlEvent({type:'credential-invalidated',sessionId:cohort.current.split(':')[0]});})];update();return()=>off.forEach(fn=>fn());
  },[services]);
  useEffect(()=>{
    if(!transport)return;
    let active=true,engine:TransferController|undefined,adapter:ReturnType<typeof createBatchTransferSession>|undefined,client:OpfsClient|undefined;
    const permits:TransferPermit[]=[],batchPermits:BatchOfferPermit[]=[];
    const ui=new UiProgressCoalescer(value=>{if(active){setProgress(value);if(!isTransferActive(value))setResumeRequest(null);}});
    const off=services.signaling.on('FileOfferAuthorized',permit=>{if(engine)engine.onPermit(permit);else if(permits.length<2)permits.push(permit);});
    const offBatch=services.signaling.on('BatchOfferAuthorized',permit=>{
      if(adapter)adapter.batch.onPermit(permit);else if(batchPermits.length<2)batchPermits.push(permit);
    });
    setTransfer(null);setBatch(null);setBatchSnapshot(null);setProgress(null);setLastSaved(null);setResumeRequest(null);setStorageError('');setStorageLoading(true);
    void(async()=>{
      try{
        const capabilities=await detectStorageCapabilities();requireStorageCapabilities(capabilities);if(!active)return;
        client=import.meta.env.MODE==='test'?(await import('../tests/harness/app-storage-boundary')).createApplicationStorage():new OpfsClient();
        if(!active){client.dispose();return;}
        const owner=transport.actorId===transport.session.ownerId,sessionId=transport.session.sessionId;
        const canAuthorize=()=>services.signaling.canSignal&&currentPair.current?.session.sessionId===sessionId
          &&currentPair.current?.actorId===transport.actorId;
        const textCtrl=new TextTransferController({
          epoch:transport.epoch,
          send:msg=>engine!.sendText(msg),
          onTextReceived:text=>{if(active)setLastReceivedText(text);}
        });
        textController.current=textCtrl;
        adapter=createBatchTransferSession({
          channel:transport.channel,epoch:transport.epoch,storage:client,maxMessageBytes:controller.current?.peerConnection?.sctp?.maxMessageSize??0,
          identity:{sessionId,localActorId:transport.actorId,remoteActorId:owner?transport.session.guestId!:transport.session.ownerId,role:owner?'owner':'guest'},
          canAuthorize,
          authorizeFile:id=>services.signaling.authorizeFileOffer(sessionId,id),
          authorizeBatch:id=>services.signaling.authorizeBatchOffer(sessionId,id),
          canChooseDirectory:canChooseReceiveDirectory,chooseDirectory:chooseReceiveDirectory,
          onBatchState:snapshot=>{if(active)setBatchSnapshot(snapshot);},
          onResumeOffer:record=>{if(active)setResumeRequest(record);},onProgress:value=>ui.publish(value),
          getRoute:()=>currentRoute.current,
          onTextMessage:msg=>textCtrl.handleMessage(msg),
          onProtocolUnavailable:()=>{if(active)setStorageError('PROTOCOL_UNSUPPORTED');},
          onResumeSaveError:code=>{if(active)setStorageError(code);},
          onResumeSaved:id=>{if(active)setLastSaved(id);}
        });
        engine=adapter.engine;batchRef.current=adapter.batch;setBatch(adapter.batch);
        batchPermits.forEach(permit=>adapter!.batch.onPermit(permit));batchPermits.length=0;
        permits.forEach(permit=>engine!.onPermit(permit));permits.length=0;transferRef.current=engine;setTransfer(engine);
      }catch(error){if(active)setStorageError(error instanceof Error?error.message:'STORAGE_UNSUPPORTED');}
      finally{if(active)setStorageLoading(false);}
    })();
    return()=>{active=false;off();offBatch();ui.stop();adapter?.dispose();client?.dispose();if(transferRef.current===engine)transferRef.current=null;if(batchRef.current===adapter?.batch)batchRef.current=null;setTransfer(null);setBatch(null);};
  },[transport,services]);
  const dataOpen=connection.state==='connected'&&transport?.channel.readyState==='open';
  const authorizedTransport=canOffer&&pair?.session.sessionId===transport?.session.sessionId&&pair?.actorId===transport?.actorId;
  const batchRunning=batchSnapshot?.stage==='transferring';
  const peerLabel=pair?.actorId===pair?.session.ownerId?pair?.session.guestLabel:pair?.session.ownerLabel;
  const saved=progress&&(lastSaved===progress.transferId||batchSnapshot?.entries.some(
    item=>item.transferId===progress.transferId&&item.stage==='saved'));
  const displayProgress=progress?.stage==='verified'&&saved?{...progress,stage:'saved' as const}:progress;
  const hasTransport=!!transport||(pair?.session.state==='paired'&&hadTransport);
  const showTransfer=pair?.session.state==='paired'&&!!(hasTransport||progress);
  const fileActive=isTransferActive(progress);
  const isTransferring=batchRunning||fileActive;
  useEffect(()=>{
    if(typeof document!=='undefined'){document.body.classList.toggle('transferring',isTransferring);}
    if(isTransferring){void wakeLock.current.acquire();}
    else{wakeLock.current.release();}
  },[isTransferring]);
  const batchWorking=showTransfer&&!!batchSnapshot&&['authorizing','awaiting-consent','choosing-directory','transferring'].includes(batchSnapshot.stage);
  const partOfBatch=!!batchSnapshot?.entries.some(item=>item.transferId===progress?.transferId);
  const visibleBatch=batchWorking||!progress||partOfBatch?batchSnapshot:null;
  const currentFile=transfer?.currentFile;
  const displayedFile=currentFile&&currentFile.transferId===progress?.transferId?currentFile:undefined;
  const currentProgress=batchWorking&&!partOfBatch?null:displayProgress;
  const stateText:Record<ConnectionState,string>={idle:'Đang chuẩn bị kết nối',negotiating:'Đang kết nối',connected:'Đã kết nối',recovering:'Đang khôi phục kết nối',failed:'Không thể kết nối trực tiếp. Hãy kiểm tra mạng rồi thử lại.',closed:'Kết nối đã đóng'};
  return <main><InAppBrowserBanner /><header>
    <div className="header-brand">
      <div className="header-logo-icon">⚡</div>
      <div className="header-text">
        <h1>PeerDrop</h1>
        <p className="header-subtitle">Truyền file trực tiếp giữa hai thiết bị • Mã hóa E2E</p>
      </div>
    </div>
    <div className="header-actions">
      <button
        type="button"
        className="device-pill"
        title="Nhấp để đổi tên thiết bị của bạn"
        onClick={handleEditDeviceLabel}
      >
        <span className="device-pill-icon">💻</span>
        <span className="device-pill-name">{deviceLabel}</span>
        <span className="device-pill-edit">✏️</span>
      </button>
      <button
        type="button"
        className="theme-toggle-btn"
        aria-label="Chuyển chế độ giao diện"
        onClick={cycleTheme}
      >
        {themeIcons[themePref]}
      </button>
    </div>
  </header><PairingPanel {...services} onSessionChange={sessionChanged} onUserClose={closeConnection} onControlReset={()=>setPair(null)} canResetControl={(!isTransferActive(progress)&&!batchRunning)||!dataOpen} onRequestCloseRef={closeSessionRef}/>
    {pair?.session.state==='paired' ? (
      <>
        <ConnectedPeerCard
          peerName={peerLabel}
          connectionState={connection.state}
          stateReason={connection.reason}
          isTransferring={batchRunning || fileActive}
          isOwner={pair.actorId === pair.session.ownerId}
          canOffer={canOffer}
          routeType={routeType}
          onDisconnect={handleDisconnect}
          onRetry={() => { void controller.current?.connect().catch(() => {}); }}
        >
          <DiagnosticsPanel pc={controller.current?.peerConnection ?? null} transfer={transfer} progress={displayProgress} />
        </ConnectedPeerCard>
        <TextShareCard
          onSend={async text => {
            if (!textController.current) throw new Error('NOT_READY');
            await textController.current.sendText(text);
          }}
          lastReceivedText={lastReceivedText}
          ready={!!authorizedTransport && !!dataOpen}
        />
      </>
    ) : (
      <div className="standby-zone card">
        <div className="standby-icon">📂</div>
        <h3>Vùng truyền nhận file trực tiếp</h3>
        <p className="standby-text">Ghép đôi với thiết bị khác ở trên để bắt đầu gửi và nhận file qua WebRTC với tốc độ tối đa của mạng nội bộ.</p>
        <div className="standby-tags">
          <span className="standby-tag">⚡ Không qua server</span>
          <span className="standby-tag">🔒 Mã hóa trực tiếp</span>
          <span className="standby-tag">📁 Không giới hạn dung lượng</span>
          <span className="standby-tag">🧹 Tự động dọn dẹp bộ nhớ tạm</span>
        </div>
      </div>
    )}
    <BatchTransferPanel controller={batch} snapshot={visibleBatch} showTransfer={showTransfer}
      showPicker={hasTransport&&!resumeRequest&&(!fileActive||partOfBatch)} fileActive={fileActive&&partOfBatch} direction={displayedFile?.direction}
      readiness={{canOffer:!!authorizedTransport&&!!dataOpen&&!fileActive,canChooseDirectory:canChooseReceiveDirectory()}}>
      {showTransfer&&<TransferPanel key={resumeRequest?.manifest.transferId} controller={transfer} resumeRequest={resumeRequest}
        progress={currentProgress} fileName={partOfBatch?undefined:displayedFile?.name} direction={visibleBatch?.direction??displayedFile?.direction} canOffer={!!authorizedTransport} dataOpen={!!dataOpen}
        storageError={storageError} loading={storageLoading} onCancel={async keep=>{
          const current=batchSnapshot?.entries[batchSnapshot.currentIndex];
          if(batch&&current?.transferId===progress?.transferId)await batch.cancel(keep);
          else await transfer?.cancel(keep);
        }}/>}
      {historyStorage&&<HistoryPanel storage={historyStorage} progress={showTransfer?displayProgress:null} working={batchWorking}
        refreshKey={`${batchSnapshot?.batchId??''}:${batchSnapshot?.currentIndex??0}:${lastSaved??''}`}
        canResume={!!authorizedTransport&&!!dataOpen&&!!batch}
        onResume={async record=>{if(batch)await batch.resumeRecord(record);}}
        onStageChange={(id,stage)=>setProgress(current=>current?.transferId===id?{...current,stage,updatedAt:Date.now()}:current)}/>}
    </BatchTransferPanel>
    <footer>Giữ trang này hiển thị trong lúc truyền. File được gửi trực tiếp giữa hai thiết bị; kết nối không thành công sẽ được báo rõ.</footer></main>;
}
