import {HubConnectionBuilder,HttpTransportType,HubConnectionState,LogLevel,type HubConnection} from '@microsoft/signalr';
import {ApiError,SessionClient} from './session-client';
import type {Attempt,BatchOfferPermit,IceEnvelope,JoinRequestView,SdpEnvelope,SessionView,TransferPermit} from './session-types';

export interface SignalingEvents {
  JoinRequested:JoinRequestView;JoinRequestResolved:{requestId:string;reason:string};SessionChanged:SessionView;
  AttemptStarted:Attempt;SdpReceived:SdpEnvelope;IceReceived:IceEnvelope;FileOfferAuthorized:TransferPermit;
  BatchOfferAuthorized:BatchOfferPermit;
  ControlSessionExpired:{sessionId:string;reason:string};UserClosedSession:{sessionId:string};CredentialInvalidated:{reason:string};
  ConnectionState:{state:'connecting'|'connected'|'reconnecting'|'disconnected'};
}
const VISIBILITY_HEARTBEAT_TIMEOUT_MS=4000;

export class SignalingClient {
  private connection?:HubConnection;
  private starting?:Promise<void>;
  private restarting?:Promise<void>;
  private events=new EventTarget();
  private observed?:string;
  private authorityValid=false;
  private latestAttempt?:Attempt;
  private earlySdp:SdpEnvelope[]=[];
  private earlyIce:IceEnvelope[]=[];
  private listenerCounts=new Map<keyof SignalingEvents,number>();
  private unsubscribeRenew:()=>void;
  private intentionallyStopped=false;
  private invalidated=false;
  private visibilityBound=false;
  constructor(private api:SessionClient){
    this.unsubscribeRenew=api.onRenewed(async()=>{await this.stop();await this.start();});
  }
  get canSignal(){return this.connection?.state===HubConnectionState.Connected&&this.authorityValid;}
  get observedSessionId(){return this.observed;}
  private handleVisibilityChange=()=>{
    if(typeof document==='undefined'||document.visibilityState!=='visible')return;
    if(this.intentionallyStopped||this.invalidated)return;
    const state=this.connection?.state;
    if(!this.connection||state===HubConnectionState.Disconnected){
      void this.start().catch(()=>{});
      return;
    }
    if(state===HubConnectionState.Reconnecting){
      void this.restartFromStale().catch(()=>{});
      return;
    }
    if(state===HubConnectionState.Connected&&this.observed){
      let timer:ReturnType<typeof setTimeout>|undefined;
      const probeTimeout=new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>reject(new Error('HEARTBEAT_TIMEOUT')),VISIBILITY_HEARTBEAT_TIMEOUT_MS);
      });
      void Promise.race([this.heartbeat(this.observed),probeTimeout]).catch(()=>{
        if(this.intentionallyStopped||this.invalidated)return;
        const current=this.connection?.state;
        if(current===HubConnectionState.Connected||current===HubConnectionState.Reconnecting){
          void this.restartFromStale().catch(()=>{});
        }else if(!this.connection||current===HubConnectionState.Disconnected){
          void this.start().catch(()=>{});
        }
      }).finally(()=>{if(timer!==undefined)clearTimeout(timer);});
    }
  };
  private bindVisibility(){
    if(this.visibilityBound||typeof document==='undefined'||typeof document.addEventListener!=='function')return;
    document.addEventListener('visibilitychange',this.handleVisibilityChange);
    this.visibilityBound=true;
  }
  private unbindVisibility(){
    if(!this.visibilityBound||typeof document==='undefined'||typeof document.removeEventListener!=='function')return;
    document.removeEventListener('visibilitychange',this.handleVisibilityChange);
    this.visibilityBound=false;
  }
  private restartFromStale(){
    if(this.starting)return this.starting;
    return this.restarting??=(async()=>{
      this.authorityValid=false;
      try{await this.connection?.stop();}catch{}
      if(this.intentionallyStopped||this.invalidated)return;
      await this.start();
    })().finally(()=>{this.restarting=undefined;});
  }
  on<K extends keyof SignalingEvents>(name:K,listener:(value:SignalingEvents[K])=>void){
    let active=true;
    const bound=(event:Event)=>listener((event as CustomEvent<SignalingEvents[K]>).detail);
    this.events.addEventListener(name,bound);this.listenerCounts.set(name,(this.listenerCounts.get(name)??0)+1);
    const replay=(value:unknown)=>queueMicrotask(()=>{if(active)listener(value as SignalingEvents[K]);});
    if(name==='AttemptStarted'&&this.latestAttempt)replay(this.latestAttempt);
    if(name==='SdpReceived'){for(const value of this.earlySdp)replay(value);this.earlySdp=[];}
    if(name==='IceReceived'){for(const value of this.earlyIce)replay(value);this.earlyIce=[];}
    return()=>{active=false;this.events.removeEventListener(name,bound);this.listenerCounts.set(name,Math.max(0,(this.listenerCounts.get(name)??1)-1));};
  }
  private emit<K extends keyof SignalingEvents>(name:K,value:SignalingEvents[K]){this.events.dispatchEvent(new CustomEvent(name,{detail:value}));}
  private state(state:SignalingEvents['ConnectionState']['state']){this.emit('ConnectionState',{state});}
  start():Promise<void>{
    this.intentionallyStopped=false;
    this.invalidated=false;
    this.bindVisibility();
    if(this.connection?.state===HubConnectionState.Connected)return Promise.resolve();
    return this.starting??=this.connect().finally(()=>{this.starting=undefined;});
  }
  private async connect(){
    if(!this.api.csrfToken)throw new ApiError('AUTH_NOT_READY',401);
    await this.connection?.stop();this.state('connecting');
    const connection=new HubConnectionBuilder().withUrl('/hubs/peer',{
      transport:HttpTransportType.WebSockets,headers:{'X-CSRF-TOKEN':this.api.csrfToken},withCredentials:true
    }).withAutomaticReconnect([0,1000,2000,5000,10000,15000]).configureLogging(LogLevel.Warning).build();
    this.connection=connection;
    const receive=<K extends keyof SignalingEvents>(name:K,handler:(value:SignalingEvents[K])=>void)=>connection.on(name,value=>{if(this.connection===connection)handler(value);});
    receive('JoinRequested',value=>this.emit('JoinRequested',value));
    connection.on('JoinRequestResolved',(requestId:string,reason:string)=>{if(this.connection===connection)this.emit('JoinRequestResolved',{requestId,reason});});
    receive('SessionChanged',value=>{this.emit('SessionChanged',value);});
    receive('AttemptStarted',value=>{this.latestAttempt=value;this.earlySdp=[];this.earlyIce=[];this.emit('AttemptStarted',value);});
    receive('SdpReceived',value=>{
      if(this.listenerCounts.get('SdpReceived'))this.emit('SdpReceived',value);
      else if(this.earlySdp.length<2)this.earlySdp.push(value);else this.backlogFailed(value.sessionId);
    });
    receive('IceReceived',value=>{
      if(this.listenerCounts.get('IceReceived'))this.emit('IceReceived',value);
      else if(this.earlyIce.length<256)this.earlyIce.push(value);else this.backlogFailed(value.sessionId);
    });
    receive('FileOfferAuthorized',value=>this.emit('FileOfferAuthorized',value));
    receive('BatchOfferAuthorized',value=>this.emit('BatchOfferAuthorized',value));
    connection.on('ControlSessionExpired',(sessionId:string,reason:string)=>{
      if(this.connection!==connection)return;this.authorityValid=false;this.emit('ControlSessionExpired',{sessionId,reason});
    });
    connection.on('UserClosedSession',(sessionId:string)=>{if(this.connection===connection)this.emit('UserClosedSession',{sessionId});});
    connection.on('CredentialInvalidated',(reason:string)=>{
      if(this.connection!==connection)return;this.invalidated=true;this.authorityValid=false;this.emit('CredentialInvalidated',{reason});void this.stop();
    });
    connection.onreconnecting(()=>{if(this.connection===connection){this.authorityValid=false;this.state('reconnecting');}});
    connection.onreconnected(()=>{if(this.connection===connection)void this.restoreObservation().catch(()=>{this.authorityValid=false;this.state('disconnected');});});
    connection.onclose(()=>{if(this.connection===connection){this.authorityValid=false;this.state('disconnected');}});
    try{await connection.start();await this.restoreObservation();}
    catch{this.authorityValid=false;this.state('disconnected');throw new ApiError('SIGNALING_UNAVAILABLE',0);}
  }
  private async restoreObservation(){
    if(this.observed)await this.observe(this.observed);
    this.authorityValid=true;this.state('connected');
  }
  private backlogFailed(sessionId:string){
    this.authorityValid=false;this.earlySdp=[];this.earlyIce=[];
    this.emit('ControlSessionExpired',{sessionId,reason:'SIGNALING_BACKLOG_LIMIT'});
  }
  async observe(sessionId:string){
    const previous=this.observed;this.observed=sessionId;
    try{await this.invoke<void>('ObserveSession',sessionId);this.authorityValid=true;}
    catch(error){this.observed=previous;throw error;}
  }
  beginAttempt(sessionId:string){return this.invoke<Attempt>('BeginAttempt',sessionId);}
  relaySdp(envelope:SdpEnvelope){return this.invoke<void>('RelaySdp',envelope);}
  relayIce(envelope:IceEnvelope){return this.invoke<void>('RelayIce',envelope);}
  heartbeat(sessionId:string){return this.invoke<void>('Heartbeat',sessionId);}
  authorizeFileOffer(sessionId:string,transferId:string){return this.invoke<TransferPermit>('AuthorizeFileOffer',sessionId,transferId);}
  authorizeBatchOffer(sessionId:string,batchId:string){return this.invoke<BatchOfferPermit>('AuthorizeBatchOffer',sessionId,batchId);}
  private async invoke<T>(method:string,...args:unknown[]):Promise<T>{
    if(this.connection?.state!==HubConnectionState.Connected)throw new ApiError('SIGNALING_UNAVAILABLE',0);
    try{return await this.connection.invoke<T>(method,...args);}
    catch(error){
      const code=error instanceof Error?error.message.match(/\b([A-Z][A-Z0-9_]{2,63})\s*$/)?.[1]:undefined;
      if(code==='SESSION_EXPIRED'&&this.observed){this.authorityValid=false;this.emit('ControlSessionExpired',{sessionId:this.observed,reason:code});}
      throw new ApiError(code??'SIGNALING_ERROR',0);
    }
  }
  async stop(){this.intentionallyStopped=true;this.unbindVisibility();this.authorityValid=false;await this.connection?.stop();this.state('disconnected');}
  async resetControl(){await this.stop();this.observed=undefined;this.latestAttempt=undefined;this.earlySdp=[];this.earlyIce=[];}
  async dispose(){this.unsubscribeRenew();await this.stop();}
}
