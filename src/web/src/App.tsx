import {useCallback,useEffect,useRef,useState} from 'react';
import {SessionClient} from './features/pairing/session-client';
import {SignalingClient} from './features/pairing/signalr-client';
import {PairingPanel, labelKey, savedLabel} from './features/pairing/PairingPanel';
import {PeerConnectionController} from './features/connection/peer-connection';
import {candidateFaultBoundary} from './features/connection/connection-signaling';
import type {ConnectionState} from './features/connection/connection-types';
import type {BatchOfferPermit,SessionView,TransferPermit} from './features/pairing/session-types';
import type {TransferController} from './features/transfer/transfer-controller';
import {createBatchTransferSession} from './features/transfer/batch-transfer-session';
import type {BatchController} from './features/transfer/batch-controller';
import {BATCH_MAX_FILES,type BatchItem,type BatchSnapshot} from './features/transfer/batch-types';
import {batchKvStore} from './features/storage/batch-kv';
import {canChooseReceiveDirectory,chooseReceiveDirectory} from './features/storage/directory-destination';
import {UiProgressCoalescer} from './features/transfer/progress';
import type {ResumeAvailableEntry,TransferProgress} from './features/transfer/protocol-types';
import {OpfsClient} from './features/storage/opfs-client';
import {detectStorageCapabilities,requireStorageCapabilities} from './features/storage/capabilities';
import type {TransferRecord} from './features/storage/storage-types';
import {isTransferActive} from './features/transfer/transfer-state';
import {DiagnosticsPanel} from './features/connection/DiagnosticsPanel';
import {ConnectedPeerCard} from './features/dashboard/ConnectedPeerCard';
import {getStoredTheme, resolveTheme, setStoredTheme, type ThemePreference} from './features/theme/theme';
import {inspectConnectionRoute, type ConnectionRouteType} from './features/connection/route-inspection';
import {WakeLockManager} from './features/device/wake-lock';
import {InAppBrowserBanner} from './features/device/InAppBrowserBanner';
import {TextTransferController} from './features/transfer/text-controller';
import {TransferWorkspace} from './features/transfer/TransferWorkspace';
import {SessionFileCache} from './features/transfer/session-file-cache';
import {clampedResumePercent} from './features/transfer/resume-errors';
import {MediaPreviewModal} from './features/storage/MediaPreviewModal';
import './app.css';
import './styles/theme.css';

function mapTransferErrorCode(error:unknown,fallback:string):string{
  if((error as {name?:string}|null)?.name==='NotAllowedError')return 'DIRECTORY_PERMISSION_DENIED';
  return error instanceof Error&&error.message?error.message:fallback;
}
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
  const [storageError,setStorageError]=useState(''),[canOffer,setCanOffer]=useState(false);
  const [pair,setPair]=useState<{session:SessionView;actorId:string}|null>(null);
  const sessionFileCache=useRef(new SessionFileCache());
  const prevSessionIdRef=useRef('');
  const rememberedBatchIdRef=useRef('');
  const [pendingFiles,setPendingFiles]=useState<File[]>([]);
  const [unfinishedRecords,setUnfinishedRecords]=useState<TransferRecord[]>([]);
  const [remoteResumeFiles,setRemoteResumeFiles]=useState<ResumeAvailableEntry[]>([]);
  const [autoResumedNotice,setAutoResumedNotice]=useState<string|null>(null);
  const [resumeError,setResumeError]=useState('');
  const [wrongFileName,setWrongFileName]=useState<string|undefined>(undefined);
  const [preview,setPreview]=useState<{file:Blob|File;name:string;mimeType:string}|null>(null);
  const refreshUnfinished=useCallback(async(client:OpfsClient|null)=>{
    if(!client){setUnfinishedRecords([]);return;}
    try{
      const rows=await client.list();
      setUnfinishedRecords(rows.filter(r=>!['verified','saved','export-pending'].includes(r.stage)));
    }catch{}
  },[]);
  useEffect(()=>{
    void refreshUnfinished(historyStorage);
  },[historyStorage,refreshUnfinished,pair?.session.sessionId,progress?.stage,batchSnapshot?.stage,lastSaved]);
  useEffect(()=>{
    const sid=pair?.session.sessionId??'';
    const isPaired=!!sid&&pair?.session.state==='paired';
    const resetSessionState=()=>{
      rememberedBatchIdRef.current='';
      setPendingFiles([]);
      setRemoteResumeFiles([]);
      setAutoResumedNotice(null);
      setBatchSnapshot(null);
      setProgress(null);
      setLastSaved(null);
      setResumeRequest(null);
      setResumeError('');
      setWrongFileName(undefined);
      setLastReceivedText(null);
      setStorageError('');
      setPreview(null);
    };
    if(!isPaired){
      sessionFileCache.current.clearSession();
      setPendingFiles([]);
      setRemoteResumeFiles([]);
      setAutoResumedNotice(null);
      if(prevSessionIdRef.current){
        prevSessionIdRef.current='';
        resetSessionState();
      }
      return;
    }
    if(prevSessionIdRef.current&&prevSessionIdRef.current!==sid){
      sessionFileCache.current.clearSession(prevSessionIdRef.current);
      resetSessionState();
    }
    prevSessionIdRef.current=sid;
  },[pair?.session.sessionId,pair?.session.state]);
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
  const closeConnection=useCallback((cancelActive=false)=>{
    isConnecting.current=false;
    textController.current=null;
    if(cancelActive){
      void transferRef.current?.cancel(true).catch(()=>{});
    }
    setTransport(null);
    generation.current++;cohort.current='';controller.current?.close('USER_CLOSE');controller.current=null;activeChannel.current=null;
  },[]);
  const handleDisconnect = useCallback(() => {
    if (closeSessionRef.current) {
      void closeSessionRef.current().catch(() => {});
    } else {
      closeConnection(true);
    }
  }, [closeConnection]);
  const startPeerConnection=useCallback((session:SessionView,actorId:string)=>{
    const key=session.sessionId+':'+actorId;
    closeConnection(false);cohort.current=key;const ticket=++generation.current;
    if(typeof RTCPeerConnection!=='function'){setConnection({state:'failed',reason:'UNSUPPORTED_BROWSER'});return;}
    isConnecting.current=true;
    void (async()=>{
      try{
        const configuration=await services.api.connectionConfig(true);if(ticket!==generation.current)return;
        const faults=import.meta.env.MODE==='test'?Reflect.get(window,'__PEERDROP_TEST_FAULTS__') as {dropCandidates?:boolean}|undefined:undefined;
        const signaling=faults?.dropCandidates?candidateFaultBoundary(services.signaling):services.signaling;
        controller.current=new PeerConnectionController({signaling,session:{...session,actorId},iceServers:configuration.iceServers,allowTurn:true,
          refreshIceServers:async()=>(await services.api.connectionConfig(true)).iceServers,
          onState:(state,reason)=>{if(ticket===generation.current)setConnection({state,reason});},
          onChannel:(channel,epoch)=>{if(ticket===generation.current){activeChannel.current={channel,epoch};setTransport({channel,epoch,session,actorId});}}
        });
        await controller.current.connect();
      }catch(error){if(ticket===generation.current)setConnection({state:'failed',reason:error instanceof Error?error.message:'CONNECTION_ERROR'});}
      finally{if(ticket===generation.current)isConnecting.current=false;}
    })();
  },[services,closeConnection]);
  const retryPeerConnection=useCallback(async()=>{
    const current=currentPair.current;
    if(!current||current.session.state!=='paired'||!services.signaling.canSignal||isConnecting.current)return;
    if(current.actorId===current.session.ownerId){
      startPeerConnection(current.session,current.actorId);
      return;
    }
    try{
      await services.signaling.observe(current.session.sessionId);
    }catch{}
  },[services,startPeerConnection]);
  const sessionChanged=useCallback((session:SessionView|null,actorId:string,isReconnect=false)=>{
    if(!session){setPair(null);closeConnection(true);return;}
    setPair({session,actorId});if(session.state!=='paired')return;
    const key=session.sessionId+':'+actorId;
    if(cohort.current===key){
      if(!isReconnect)return;
      if(isConnecting.current)return;
      const currentState=controller.current?.connectionState;
      const channelOpen=activeChannel.current?.channel.readyState==='open';
      if(channelOpen&&currentState!=='failed'&&currentState!=='closed')return;
    }
    startPeerConnection(session,actorId);
  },[closeConnection,startPeerConnection]);
  const peerRetryCountRef=useRef(0);
  useEffect(()=>{
    if(connection.state==='connected')peerRetryCountRef.current=0;
  },[connection.state]);
  useEffect(()=>{
    if(pair?.session.state!=='paired'||!hadTransport||connection.state!=='failed'||!canOffer)return;
    let active=true;
    let timer:ReturnType<typeof setTimeout>|undefined;
    const delays=[8000,15000,30000];
    const schedule=()=>{
      if(!active)return;
      if(timer!==undefined)clearTimeout(timer);
      const delay=delays[Math.min(peerRetryCountRef.current,delays.length-1)];
      timer=setTimeout(()=>{
        timer=undefined;
        if(!active)return;
        peerRetryCountRef.current++;
        void retryPeerConnection().finally(()=>{if(active)schedule();});
      },delay);
    };
    const triggerNow=()=>{
      if(!active||(typeof document!=='undefined'&&document.visibilityState==='hidden'))return;
      peerRetryCountRef.current=0;
      if(timer!==undefined){clearTimeout(timer);timer=undefined;}
      void retryPeerConnection().finally(()=>{if(active)schedule();});
    };
    schedule();
    window.addEventListener('online',triggerNow);
    document.addEventListener('visibilitychange',triggerNow);
    return()=>{
      active=false;
      if(timer!==undefined)clearTimeout(timer);
      window.removeEventListener('online',triggerNow);
      document.removeEventListener('visibilitychange',triggerNow);
    };
  },[pair?.session.state,pair?.session.sessionId,hadTransport,connection.state,canOffer,retryPeerConnection]);
  useEffect(()=>()=>closeConnection(true),[closeConnection]);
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
    let active=true,engine:TransferController|undefined,adapter:ReturnType<typeof createBatchTransferSession>|undefined,client:OpfsClient|undefined,textCtrl:TextTransferController|undefined;
    const permits:TransferPermit[]=[],batchPermits:BatchOfferPermit[]=[];
    const sessionId=transport.session.sessionId;
    let lastReceiveState:{transferId:string;durableOffset:number;stage:TransferProgress['stage']}|null=null;
    let batchTerminal=false;
    const ui=new UiProgressCoalescer(value=>{if(active){setProgress(value);if(!isTransferActive(value))setResumeRequest(null);}});
    const off=services.signaling.on('FileOfferAuthorized',permit=>{if(engine)engine.onPermit(permit);else if(permits.length<2)permits.push(permit);});
    const offBatch=services.signaling.on('BatchOfferAuthorized',permit=>{
      if(adapter)adapter.batch.onPermit(permit);else if(batchPermits.length<2)batchPermits.push(permit);
    });
    setTransfer(null);setBatch(null);setBatchSnapshot(null);setProgress(null);setLastSaved(null);setResumeRequest(null);
    setRemoteResumeFiles([]);setAutoResumedNotice(null);setStorageError('');setResumeError('');setWrongFileName(undefined);
    void(async()=>{
      try{
        const capabilities=await detectStorageCapabilities();requireStorageCapabilities(capabilities);if(!active)return;
        client=import.meta.env.MODE==='test'?(await import('../tests/harness/app-storage-boundary')).createApplicationStorage():new OpfsClient();
        if(!active){client.dispose();return;}
        const owner=transport.actorId===transport.session.ownerId;
        const canAuthorize=()=>services.signaling.canSignal&&currentPair.current?.session.sessionId===sessionId
          &&currentPair.current?.actorId===transport.actorId;
        textCtrl=new TextTransferController({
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
          onBatchState:snapshot=>{
            if(!active)return;
            if(snapshot.stage==='authorizing'||snapshot.stage==='awaiting-consent'){
              setProgress(null);
              setStorageError('');
              setResumeError('');
              setWrongFileName(undefined);
              setAutoResumedNotice(null);
              batchTerminal=false;
              if(snapshot.direction==='send')lastReceiveState=null;
            }
            if(snapshot.direction==='send'&&snapshot.stage==='authorizing'){
              setPendingFiles([]);
            }
            setBatchSnapshot(snapshot);
            if(snapshot.direction==='send'&&snapshot.stage==='transferring'&&rememberedBatchIdRef.current!==snapshot.batchId){
              const files=snapshot.entries
                .map(e=>adapter?.batch.getFile(e.transferId))
                .filter((f):f is File=>!!f);
              if(files.length===snapshot.entries.length){
                sessionFileCache.current.rememberFiles(sessionId,snapshot.entries,files);
                rememberedBatchIdRef.current=snapshot.batchId;
              }
            }
            if(snapshot.direction==='receive'){
              if(adapter?.batch.currentDirectory){
                sessionFileCache.current.setReceiveDirectory(sessionId,adapter.batch.currentDirectory);
              }
              if(['done','cancelled','rejected'].includes(snapshot.stage)){
                batchTerminal=true;
                lastReceiveState=null;
                sessionFileCache.current.setInterrupted(sessionId,null);
              }else{
                batchTerminal=false;
                const cur=snapshot.entries[snapshot.currentIndex];
                if(cur&&(cur.progress?.durableOffset??0)>0&&!['verified','saving','saved'].includes(cur.stage)){
                  lastReceiveState={transferId:cur.transferId,durableOffset:cur.progress!.durableOffset,stage:cur.progress!.stage};
                }
                if(snapshot.stage==='stopped'&&cur&&(cur.progress?.durableOffset??0)>0&&!['verified','saving','saved'].includes(cur.stage)){
                  sessionFileCache.current.setInterrupted(sessionId,cur.transferId);
                }
              }
            }
          },
          onContinueInterrupted:async transferId=>{
            if(!active||!client||!adapter)return;
            try{
              const rec=await client.recover(transferId);
              if(active){
                const started=await adapter.batch.resumeRecord(rec,{
                  directory:sessionFileCache.current.getReceiveDirectory(sessionId),
                  allowPicker:false
                });
                if(!started)throw new Error('DIRECTORY_PERMISSION_DENIED');
                if(active&&adapter.batch.snapshot?.stage==='transferring'){
                  const pct=clampedResumePercent(rec.checkpoint.durableOffset,rec.manifest.size);
                  setAutoResumedNotice(`Kết nối đã khôi phục — tự động tải tiếp từ ${pct}%`);
                }
              }
            }catch(err){
              if(active){
                setAutoResumedNotice(null);
                setResumeError(mapTransferErrorCode(err,'RESUME_FAILED'));
              }
              throw err;
            }
          },
          onResumeAvailable:files=>{if(active)setRemoteResumeFiles(files);},
          onResumeOffer:record=>{
            if(!active)return;
            if(adapter?.batch.snapshot&&['done','cancelled','rejected'].includes(adapter.batch.snapshot.stage)){
              setBatchSnapshot(null);
            }
            const cached=sessionFileCache.current.getFile(sessionId,record.manifest.transferId);
            if(cached&&engine){
              const pct=clampedResumePercent(record.checkpoint.durableOffset,record.manifest.size);
              setResumeError('');
              setWrongFileName(undefined);
              setAutoResumedNotice(`Kết nối đã khôi phục — tự động tải tiếp từ ${pct}%`);
              void engine.resume(cached,record).catch(err=>{
                if(!active)return;
                setAutoResumedNotice(null);
                const code=mapTransferErrorCode(err,'RESUME_FAILED');
                if(code==='SOURCE_MISMATCH')setWrongFileName(cached.name);
                setResumeError(code);
                setResumeRequest(record);
              });
            }else{
              setAutoResumedNotice(null);
              setResumeError('');
              setWrongFileName(undefined);
              setResumeRequest(record);
            }
          },
          onProgress:value=>{
            if(!active)return;
            const batchDir=adapter?.batch.snapshot?.direction;
            const batchStage=adapter?.batch.snapshot?.stage;
            const dir=batchDir??adapter?.engine.currentFile?.direction;
            if(value.stage==='saved'||value.stage==='verified'){
              setRemoteResumeFiles(curr=>curr.some(f=>f.transferId===value.transferId)
                ?curr.filter(f=>f.transferId!==value.transferId):curr);
            }
            if(dir==='receive'){
              if(['verified','saved','export-pending'].includes(value.stage)
                ||(value.stage==='cancelled'&&batchStage!=='stopped')){
                lastReceiveState=null;
                sessionFileCache.current.setInterrupted(sessionId,null);
              }else if(value.durableOffset>0&&value.stage!=='cancelled'){
                lastReceiveState={transferId:value.transferId,durableOffset:value.durableOffset,stage:value.stage};
              }
            }
            ui.publish(value);
          },
          getRoute:()=>currentRoute.current,
          onTextMessage:msg=>textCtrl!.handleMessage(msg),
          onProtocolUnavailable:()=>{if(active)setStorageError('PROTOCOL_UNSUPPORTED');},
          onResumeSaveError:code=>{if(active)setResumeError(code);},
          onResumeSaved:id=>{
            if(!active)return;
            setLastSaved(id);
            setRemoteResumeFiles(curr=>curr.some(f=>f.transferId===id)?curr.filter(f=>f.transferId!==id):curr);
          }
        });
        engine=adapter.engine;batchRef.current=adapter.batch;setBatch(adapter.batch);
        batchPermits.forEach(permit=>adapter!.batch.onPermit(permit));batchPermits.length=0;
        permits.forEach(permit=>engine!.onPermit(permit));permits.length=0;transferRef.current=engine;setTransfer(engine);

        // Tier-1 receiver auto-resume or Tier-2 RESUME_AVAILABLE broadcast once protocol is ready
        void(async()=>{
          try{
            await engine!.waitForProtocol();
            if(!active||!client||!adapter)return;
            const interruptedId=sessionFileCache.current.consumeInterrupted(sessionId);
            if(interruptedId&&active&&client&&adapter){
              try{
                const recovered=await client.recover(interruptedId);
                if(active){
                  const cachedDir=sessionFileCache.current.getReceiveDirectory(sessionId);
                  const started=await adapter.batch.resumeRecord(recovered,{
                    directory:cachedDir,
                    allowPicker:false
                  });
                  if(active&&started){
                    const pct=clampedResumePercent(recovered.checkpoint.durableOffset,recovered.manifest.size);
                    setAutoResumedNotice(`Kết nối đã khôi phục — tự động tải tiếp từ ${pct}%`);
                    return;
                  }
                }
              }catch{
                if(active)setAutoResumedNotice(null);
                // Fall through to RESUME_AVAILABLE broadcast if recovery/resumeRecord fails
              }
            }
            if(!active)return;
            const rows=await client.list();
            if(!active)return;
            const unfinished=rows
              .filter(r=>!['verified','saved','export-pending'].includes(r.stage))
              .slice(0,16)
              .map(r=>({
                transferId:r.manifest.transferId,
                name:r.manifest.name,
                size:r.manifest.size,
                durableOffset:r.checkpoint.durableOffset
              }));
            if(unfinished.length>0){
              engine!.sendResumeAvailable(unfinished);
            }
          }catch{}
        })();
      }catch(error){if(active)setStorageError(mapTransferErrorCode(error,'STORAGE_UNSUPPORTED'));}
    })();
    return()=>{
      active=false;off();offBatch();ui.stop();
      if(!batchTerminal&&lastReceiveState&&lastReceiveState.durableOffset>0
        &&currentPair.current?.session.sessionId===sessionId&&currentPair.current?.session.state==='paired'){
        sessionFileCache.current.setInterrupted(sessionId,lastReceiveState.transferId);
      }
      adapter?.dispose();client?.dispose();
      rememberedBatchIdRef.current='';
      if(textController.current===textCtrl)textController.current=null;
      if(transferRef.current===engine)transferRef.current=null;
      if(batchRef.current===adapter?.batch)batchRef.current=null;
      setTransfer(null);setBatch(null);
    };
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
  const visibleBatch=(batchWorking||!progress||partOfBatch)
    &&!(fileActive&&!batchWorking&&batchSnapshot&&['cancelled','rejected'].includes(batchSnapshot.stage))
    ?batchSnapshot
    :null;
  const currentFile=transfer?.currentFile;
  const displayedFile=currentFile&&currentFile.transferId===progress?.transferId?currentFile:undefined;
  const currentProgress=batchWorking&&!partOfBatch?null:displayProgress;
  const isPaired=pair?.session.state==='paired';
  const workspaceNode=(
    <TransferWorkspace
      paired={isPaired}
      peerName={peerLabel}
      canOffer={!!authorizedTransport && !!dataOpen && !fileActive && !!batch}
      canAuthorizeResume={!!authorizedTransport && !!dataOpen && !!batch}
      canSelect={!!batch && !batchWorking}
      dataOpen={!!dataOpen}
      canChooseDirectory={canChooseReceiveDirectory()}
      pendingFiles={pendingFiles}
      onFilesSelected={selection => {
        if (!selection) return;
        const added = Array.from(selection);
        if (pendingFiles.length + added.length > BATCH_MAX_FILES) {
          setStorageError('BATCH_FILE_LIMIT');
          return;
        }
        setStorageError('');
        setPendingFiles(curr => [...curr, ...added]);
      }}
      onRemovePendingFile={index => setPendingFiles(curr => curr.filter((_, i) => i !== index))}
      onClearPendingFiles={() => setPendingFiles([])}
      onSendBatch={async () => {
        if (!batch || pendingFiles.length === 0) return;
        setStorageError('');
        const filesToSend = pendingFiles;
        try {
          await batch.offer(filesToSend);
          setPendingFiles([]);
        } catch (err) {
          setStorageError(mapTransferErrorCode(err, 'BATCH_OFFER_FAILED'));
        }
      }}
      onSendText={async text => {
        if (!textController.current) throw new Error('NOT_READY');
        await textController.current.sendText(text);
      }}
      lastReceivedText={lastReceivedText}
      snapshot={visibleBatch}
      progress={currentProgress}
      fileName={partOfBatch ? undefined : displayedFile?.name}
      direction={visibleBatch?.direction ?? displayedFile?.direction}
      resumeRequest={resumeRequest}
      unfinishedRecords={unfinishedRecords}
      remoteResumeFiles={remoteResumeFiles}
      isPaused={!!batch?.isPaused || currentProgress?.stage === 'paused'}
      autoResumedNotice={autoResumedNotice}
      onAcceptBatch={async () => {
        if (!batch) return;
        setStorageError('');
        try {
          await batch.accept();
        } catch (err) {
          setStorageError(mapTransferErrorCode(err, 'BATCH_FAILED'));
        }
      }}
      onRejectBatch={() => batch?.reject()}
      onPause={() => transfer?.pause()}
      onContinue={() => transfer?.continueCurrent()}
      onCancel={async keep => {
        const batchBusy = !!batch && !!visibleBatch && !['done', 'cancelled', 'rejected'].includes(visibleBatch.stage);
        if (batchBusy) await batch.cancel(keep);
        else await transfer?.cancel(keep);
        if (!keep) {
          setBatchSnapshot(null);
          setProgress(null);
        }
      }}
      onPreview={async (entry: BatchItem) => {
        setStorageError('');
        try {
          const incoming = visibleBatch?.direction === 'receive';
          if (incoming) {
            const dir = batch?.currentDirectory;
            if (dir) {
              const handle = await dir.getFileHandle(entry.savedFileName ?? entry.name);
              const file = await handle.getFile();
              setPreview({ file, name: entry.savedFileName ?? entry.name, mimeType: file.type || '' });
              return;
            }
            const fallbackFile = await historyStorage?.getFile(entry.transferId);
            if (!fallbackFile) {
              throw new Error('PARTIAL_FILE_MISSING');
            }
            setPreview({ file: fallbackFile, name: entry.savedFileName ?? entry.name, mimeType: fallbackFile.type || '' });
          } else {
            const file = batch?.getFile(entry.transferId);
            if (!file) {
              throw new Error('PARTIAL_FILE_MISSING');
            }
            setPreview({ file, name: file.name, mimeType: file.type || '' });
          }
        } catch (err) {
          setStorageError(mapTransferErrorCode(err, 'PARTIAL_FILE_MISSING'));
        }
      }}
      onOpenFolder={async () => {
        setStorageError('');
        try {
          if ('showOpenFilePicker' in window) {
            const picker = Reflect.get(window, 'showOpenFilePicker') as
              ((opts?: { startIn?: FileSystemDirectoryHandle }) => Promise<unknown>) | undefined;
            if (picker) {
              await picker(batch?.currentDirectory ? { startIn: batch.currentDirectory } : undefined);
            }
          }
        } catch (err) {
          if ((err as { name?: string } | null)?.name !== 'AbortError') {
            setStorageError(mapTransferErrorCode(err, 'DIRECTORY_PICK_FAILED'));
          }
        }
      }}
      onRetrySave={() => batch?.retrySave()}
      onResumeQueue={() => batch?.resumeQueue()}
      onStartNew={() => {
        setBatchSnapshot(null);
        setProgress(null);
        setAutoResumedNotice(null);
        setStorageError('');
        setResumeError('');
        setWrongFileName(undefined);
      }}
      onResumeRecord={async record => {
        if (!batch) return;
        if (batch.snapshot && ['done', 'cancelled', 'rejected'].includes(batch.snapshot.stage)) {
          setBatchSnapshot(null);
        }
        setResumeError('');
        try {
          await batch.resumeRecord(record);
        } catch (err) {
          setResumeError(mapTransferErrorCode(err, 'RESUME_FAILED'));
        }
      }}
      onDiscardRecord={async transferId => {
        if (!historyStorage) return;
        setResumeError('');
        try {
          await historyStorage.discard(transferId);
          await refreshUnfinished(historyStorage);
        } catch (err) {
          setResumeError(mapTransferErrorCode(err, 'RESUME_FAILED'));
        }
      }}
      onSelectAndResume={async file => {
        if (!transfer || !resumeRequest) return;
        setResumeError('');
        setWrongFileName(undefined);
        try {
          await transfer.resume(file, resumeRequest);
        } catch (err) {
          const code = mapTransferErrorCode(err, 'TRANSFER_FAILED');
          if (code === 'SOURCE_MISMATCH') setWrongFileName(file.name);
          setResumeError(code);
        }
      }}
      onRejectResume={() => {
        try {
          if (resumeRequest) transfer?.reject(resumeRequest.manifest.transferId);
        } catch {}
        setResumeRequest(null);
        setResumeError('');
        setWrongFileName(undefined);
      }}
      resumeError={resumeError}
      wrongFileName={wrongFileName}
      workspaceError={storageError}
      onDismissResumeError={() => {
        setResumeError('');
        setWrongFileName(undefined);
      }}
      onDismissWorkspaceError={() => setStorageError('')}
    />
  );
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
  </header>
    {!isPaired && workspaceNode}
    <PairingPanel {...services} onSessionChange={sessionChanged} onUserClose={() => closeConnection(true)} onControlReset={()=>setPair(null)} canResetControl={(!isTransferActive(progress)&&!batchRunning)||!dataOpen} onRequestCloseRef={closeSessionRef}/>
    {isPaired ? (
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
          onRetry={() => { void retryPeerConnection(); }}
        >
          <DiagnosticsPanel pc={controller.current?.peerConnection ?? null} transfer={transfer} progress={displayProgress} />
        </ConnectedPeerCard>
        {workspaceNode}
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
    {preview && (
      <MediaPreviewModal
        file={preview.file}
        fileName={preview.name}
        mimeType={preview.mimeType}
        onClose={() => setPreview(null)}
      />
    )}
    <footer>
      <span>Giữ màn hình mở khi đang truyền file · Gửi trực tiếp không qua máy chủ</span>
      {isPaired && (
        <DiagnosticsPanel
          pc={controller.current?.peerConnection ?? null}
          transfer={transfer}
          progress={displayProgress}
          summaryLabel="Chi tiết kết nối"
          className="footer-diagnostics"
        />
      )}
    </footer></main>;
}
