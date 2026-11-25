import type {TransferProgress} from './protocol-types';
export interface ProgressView {receivedPercent:number;durablePercent:number;speedText:string;etaText:string;stageLabel:string;stale:boolean}
export interface ProgressClock {now():number;setTimeout(callback:()=>void,delay:number):unknown;clearTimeout(handle:unknown):void}
const labels:Record<TransferProgress['stage'],string>={idle:'Chưa chọn file',preparing:'Đang chuẩn bị và tính SHA-256','awaiting-consent':'Chờ đồng ý',transferring:'Đang truyền',recovering:'Đang kiểm tra dữ liệu để tiếp tục',paused:'Đã tạm dừng',verifying:'Đang xác minh toàn bộ file',verified:'Đã xác minh',exporting:'Đang xuất file','export-pending':'Chờ xác nhận đã lưu',saved:'Đã lưu',cancelled:'Đã dừng',failed:'Truyền file thất bại'};
const userSenderLabels:Record<TransferProgress['stage'],string>={
  idle:'Sẵn sàng',
  preparing:'Đang chuẩn bị file...',
  'awaiting-consent':'Đang chờ máy kia xác nhận...',
  transferring:'Đang gửi',
  recovering:'Đang kết nối lại...',
  paused:'Đang tạm dừng',
  verifying:'Đang hoàn tất phía người nhận...',
  verified:'Đang hoàn tất phía người nhận...',
  exporting:'Đang hoàn tất phía người nhận...',
  'export-pending':'Đang hoàn tất phía người nhận...',
  saved:'Đã gửi xong',
  cancelled:'Đã hủy',
  failed:'Gián đoạn'
};
const userReceiverLabels:Record<TransferProgress['stage'],string>={
  idle:'Sẵn sàng',
  preparing:'Đang chuẩn bị nhận...',
  'awaiting-consent':'Đang chờ chọn nơi lưu...',
  transferring:'Đang nhận',
  recovering:'Đang chuẩn bị tải tiếp...',
  paused:'Đang tạm dừng',
  verifying:'Đang hoàn tất & lưu file...',
  verified:'Đang hoàn tất & lưu file...',
  exporting:'Đang hoàn tất & lưu file...',
  'export-pending':'Đang hoàn tất & lưu file...',
  saved:'Đã lưu',
  cancelled:'Đã hủy',
  failed:'Gián đoạn'
};
export function formatUserStageLabel(stage:TransferProgress['stage'],isSend:boolean):string{
  return (isSend?userSenderLabels:userReceiverLabels)[stage]??stage;
}
export function formatEtaText(seconds:number|null):string{
  if(seconds===null||!Number.isFinite(seconds)||seconds<0)return '—';
  const rounded=Math.ceil(seconds);
  if(rounded<60)return `Còn khoảng ${rounded} giây`;
  const mins=Math.floor(rounded/60),rem=rounded%60;
  return rem>0?`Còn khoảng ${mins} phút ${rem} giây`:`Còn khoảng ${mins} phút`;
}
export function formatBytes(bytes:number):string{if(!Number.isFinite(bytes))return '0 B';const units=['B','KB','MB','GB','TB','PB'];let value=Math.max(0,bytes),index=0;while(value>=1024&&index<units.length-1){value/=1024;index++;}return `${new Intl.NumberFormat('vi-VN',{maximumFractionDigits:1}).format(value)} ${units[index]}`;}
export function formatProgress(value:TransferProgress,now:number):ProgressView{
  const complete=['verifying','verified','exporting','export-pending','saved'].includes(value.stage);
  const percent=(bytes:number)=>value.totalBytes===0?(complete?100:0):Math.max(0,Math.min(100,bytes/value.totalBytes*100));
  const stale=value.stage==='paused'||value.stage==='recovering'||now-value.updatedAt>2000;
  const active=value.stage==='transferring'&&!stale;
  return {receivedPercent:percent(value.bytesReceived),durablePercent:percent(value.durableOffset),stageLabel:labels[value.stage],stale,
    speedText:active&&value.bytesPerSecond!==null&&Number.isFinite(value.bytesPerSecond)&&value.bytesPerSecond>0?`${formatBytes(value.bytesPerSecond)}/s`:'—',
    etaText:active&&value.etaSeconds!==null&&Number.isFinite(value.etaSeconds)&&value.etaSeconds>=0?`Khoảng ${Math.ceil(value.etaSeconds)} giây`:'—'};
}
const defaultClock:ProgressClock={now:()=>performance.now(),setTimeout:(callback,delay)=>setTimeout(callback,delay),clearTimeout:handle=>clearTimeout(handle as ReturnType<typeof setTimeout>)};
class ThrottledProgress {
  private lastAt:number|undefined;private lastStage?:TransferProgress['stage'];private timer?:unknown;private pending?:TransferProgress;private stopped=false;
  constructor(private sink:(value:TransferProgress)=>void,private interval:number,private clock:ProgressClock=defaultClock){}
  publish(value:TransferProgress,force=false){
    if(this.stopped)return;this.pending={...value};
    if(force||this.lastAt===undefined||this.lastStage!==value.stage||this.clock.now()-this.lastAt>=this.interval){this.flush();return;}
    if(this.timer===undefined)this.timer=this.clock.setTimeout(()=>{this.timer=undefined;this.flush();},Math.max(0,this.interval-(this.clock.now()-this.lastAt)));
  }
  private flush(){if(this.timer!==undefined)this.clock.clearTimeout(this.timer);this.timer=undefined;const value=this.pending;this.pending=undefined;if(!value||this.stopped)return;this.lastAt=this.clock.now();this.lastStage=value.stage;this.sink(value);}
  stop(){this.stopped=true;if(this.timer!==undefined)this.clock.clearTimeout(this.timer);this.timer=undefined;this.pending=undefined;}
}
export class ProgressPublisher extends ThrottledProgress {constructor(sink:(value:TransferProgress)=>void,clock?:ProgressClock){super(sink,500,clock);}}
export class UiProgressCoalescer extends ThrottledProgress {constructor(sink:(value:TransferProgress)=>void,clock?:ProgressClock){super(sink,200,clock);}}
