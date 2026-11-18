import {useCallback,useEffect,useRef,useState} from 'react';
import {SessionClient} from './features/pairing/session-client';
import {SignalingClient} from './features/pairing/signalr-client';
import {PairingPanel} from './features/pairing/PairingPanel';
import {PeerConnectionController} from './features/connection/peer-connection';
import {candidateFaultBoundary} from './features/connection/connection-signaling';
import type {ConnectionState} from './features/connection/connection-types';
import type {SessionView} from './features/pairing/session-types';
import type {TransferPermit} from './features/pairing/session-types';
import {createTransferController,type TransferController} from './features/transfer/transfer-controller';
import {TransferPanel} from './features/transfer/TransferPanel';
import {UiProgressCoalescer} from './features/transfer/progress';
import type {FileManifest,TransferProgress} from './features/transfer/protocol-types';
import {OpfsClient} from './features/storage/opfs-client';
import {detectStorageCapabilities,requireStorageCapabilities} from './features/storage/capabilities';
import type {StorageCapabilities,TransferRecord} from './features/storage/storage-types';
import {HistoryPanel} from './features/storage/HistoryPanel';
import {isTransferActive} from './features/transfer/transfer-state';
import {DiagnosticsPanel} from './features/connection/DiagnosticsPanel';
import './app.css';
export default function App(){
  const [services]=useState(()=>{const api=new SessionClient();return {api,signaling:new SignalingClient(api)};});
  const controller=useRef<PeerConnectionController|null>(null);const cohort=useRef('');const generation=useRef(0);
  const activeChannel=useRef<{channel:RTCDataChannel;epoch:string}|null>(null);
  const transferRef=useRef<TransferController|null>(null);
  const [transport,setTransport]=useState<{channel:RTCDataChannel;epoch:string;session:SessionView;actorId:string}|null>(null);
  const [transfer,setTransfer]=useState<TransferController|null>(null),[incoming,setIncoming]=useState<FileManifest|null>(null),[progress,setProgress]=useState<TransferProgress|null>(null);
  const [resumeRequest,setResumeRequest]=useState<TransferRecord|null>(null),[historyStorage,setHistoryStorage]=useState<OpfsClient|null>(null);
  const [storage,setStorage]=useState<StorageCapabilities|null>(null),[storageError,setStorageError]=useState(''),[storageLoading,setStorageLoading]=useState(false),[canOffer,setCanOffer]=useState(false);
  const [pair,setPair]=useState<{session:SessionView;actorId:string}|null>(null);
  const [connection,setConnection]=useState<{state:ConnectionState;reason?:string}>({state:'idle'});
  const closeConnection=useCallback(()=>{
    void transferRef.current?.cancel(true).catch(()=>{});setTransport(null);
    generation.current++;cohort.current='';controller.current?.close('USER_CLOSE');controller.current=null;activeChannel.current=null;
  },[]);
  const sessionChanged=useCallback((session:SessionView|null,actorId:string)=>{
    if(!session){setPair(null);closeConnection();return;}
    setPair({session,actorId});if(session.state!=='paired')return;
    const key=session.sessionId+':'+actorId;if(cohort.current===key)return;
    closeConnection();cohort.current=key;const ticket=++generation.current;
    if(typeof RTCPeerConnection!=='function'){setConnection({state:'failed',reason:'UNSUPPORTED_BROWSER'});return;}
    void (async()=>{
      try{
        const configuration=await services.api.connectionConfig();if(ticket!==generation.current)return;
        const faults=import.meta.env.MODE==='test'?Reflect.get(window,'__PEERDROP_TEST_FAULTS__') as {dropCandidates?:boolean}|undefined:undefined;
        const signaling=faults?.dropCandidates?candidateFaultBoundary(services.signaling):services.signaling;
        controller.current=new PeerConnectionController({signaling,session:{...session,actorId},iceServers:configuration.iceServers,
          onState:(state,reason)=>{if(ticket===generation.current)setConnection({state,reason});},
          onChannel:(channel,epoch)=>{if(ticket===generation.current){activeChannel.current={channel,epoch};setTransport({channel,epoch,session,actorId});}}
        });
        await controller.current.connect();
      }catch(error){if(ticket===generation.current)setConnection({state:'failed',reason:error instanceof Error?error.message:'CONNECTION_ERROR'});}
    })();
  },[services,closeConnection]);
  useEffect(()=>()=>closeConnection(),[closeConnection]);
  useEffect(()=>{
    let active=true,client:OpfsClient|undefined;
    void detectStorageCapabilities().then(capabilities=>{requireStorageCapabilities(capabilities);if(!active)return;client=new OpfsClient();setHistoryStorage(client);}).catch(()=>{});
    return()=>{active=false;client?.dispose();};
  },[]);
  useEffect(()=>{
    const update=()=>setCanOffer(services.signaling.canSignal);
    const off=[services.signaling.on('ConnectionState',value=>{update();if(value.state!=='connected'&&cohort.current)transferRef.current?.handleControlEvent({type:'unavailable',sessionId:cohort.current.split(':')[0]});}),
      services.signaling.on('ControlSessionExpired',value=>{update();transferRef.current?.handleControlEvent({type:'session-expired',sessionId:value.sessionId});}),
      services.signaling.on('CredentialInvalidated',()=>{update();if(cohort.current)transferRef.current?.handleControlEvent({type:'credential-invalidated',sessionId:cohort.current.split(':')[0]});})];update();return()=>off.forEach(fn=>fn());
  },[services]);
  useEffect(()=>{
    if(!transport)return;
    let active=true,engine:TransferController|undefined,client:OpfsClient|undefined;const permits:TransferPermit[]=[];
    const ui=new UiProgressCoalescer(value=>{if(active){setProgress(value);if(!isTransferActive(value))setResumeRequest(null);}});
    const off=services.signaling.on('FileOfferAuthorized',permit=>{if(engine)engine.onPermit(permit);else if(permits.length<2)permits.push(permit);});
    setTransfer(null);setProgress(null);setIncoming(null);setResumeRequest(null);setStorage(null);setStorageError('');setStorageLoading(true);
    void(async()=>{
      try{
        const capabilities=await detectStorageCapabilities();requireStorageCapabilities(capabilities);if(!active)return;
        client=import.meta.env.MODE==='test'?(await import('../tests/harness/app-storage-boundary')).createApplicationStorage():new OpfsClient();
        if(!active){client.dispose();return;}
        engine=createTransferController({channel:transport.channel,epoch:transport.epoch,storage:client,maxMessageBytes:controller.current?.peerConnection?.sctp?.maxMessageSize??0,
          authorization:{sessionId:transport.session.sessionId,localActorId:transport.actorId,remoteActorId:transport.actorId===transport.session.ownerId?transport.session.guestId!:transport.session.ownerId},
          authorizeOffer:id=>{if(!services.signaling.canSignal)throw new Error('CONTROL_UNAVAILABLE');return services.signaling.authorizeFileOffer(transport.session.sessionId,id);},
          canAuthorize:()=>services.signaling.canSignal,
          onOffer:manifest=>{if(active){setResumeRequest(null);setIncoming(manifest);}},onResumeOffer:record=>{if(active){setIncoming(null);setResumeRequest(record);}},onProgress:value=>ui.publish(value)
        });
        permits.forEach(permit=>engine!.onPermit(permit));permits.length=0;transferRef.current=engine;setTransfer(engine);setStorage(capabilities);
      }catch(error){if(active)setStorageError(error instanceof Error?error.message:'STORAGE_UNSUPPORTED');}
      finally{if(active)setStorageLoading(false);}
    })();
    return()=>{active=false;off();ui.stop();engine?.dispose();client?.dispose();if(transferRef.current===engine)transferRef.current=null;setTransfer(null);};
  },[transport,services]);
  const dataOpen=connection.state==='connected'&&transport?.channel.readyState==='open';
  const authorizedTransport=canOffer&&pair?.session.sessionId===transport?.session.sessionId&&pair?.actorId===transport?.actorId;
  const stateText:Record<ConnectionState,string>={idle:'Chưa tạo kết nối trực tiếp',negotiating:'Đang tạo kết nối trực tiếp',connected:'Kết nối trực tiếp đã sẵn sàng',recovering:'Đang khôi phục kết nối',failed:'Không thể kết nối trực tiếp. Hãy kiểm tra mạng rồi thử lại.',closed:'Kết nối đã đóng'};
  return <main><header><span className="eyebrow">Hai thiết bị · Trình duyệt · P2P</span><h1>PeerDrop</h1><p>Ghép đôi an toàn, truyền file trực tiếp.</p></header><PairingPanel {...services} onSessionChange={sessionChanged} onUserClose={closeConnection} onControlReset={()=>setPair(null)} canResetControl={!isTransferActive(progress)||!dataOpen}/>
    {pair?.session.state==='paired'&&<section className="card" aria-label="Kết nối trực tiếp"><p data-testid="connection-state" data-state={connection.state} data-reason={connection.reason}>{stateText[connection.state]}</p>
      {connection.state==='failed'&&pair.actorId===pair.session.ownerId&&<button type="button" disabled={!canOffer} onClick={()=>{void controller.current?.connect().catch(()=>{});}}>Thử lại kết nối trực tiếp</button>}
    </section>}
    {(transport||progress)&&<TransferPanel controller={transfer} incoming={incoming} resumeRequest={resumeRequest} progress={progress} canOffer={!!authorizedTransport} dataOpen={!!dataOpen} storage={storage} storageError={storageError} loading={storageLoading}/>}
    {historyStorage&&<HistoryPanel storage={historyStorage} controller={transfer} progress={progress} canResume={!!authorizedTransport&&!!dataOpen} onStageChange={(id,stage)=>setProgress(current=>current?.transferId===id?{...current,stage,updatedAt:Date.now()}:current)}/>}
    <DiagnosticsPanel pc={controller.current?.peerConnection??null} transfer={transfer} progress={progress}/>
    <footer>Giữ trang này hiển thị trong lúc truyền. File được gửi trực tiếp giữa hai thiết bị; kết nối không thành công sẽ được báo rõ.</footer></main>;
}
