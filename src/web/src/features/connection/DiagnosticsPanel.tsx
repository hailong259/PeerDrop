import {useEffect,useMemo,useState} from 'react';
import {readConnectionDiagnostics,redactDiagnostics,type ConnectionDiagnostics} from './diagnostics';
import type {TransferController} from '../transfer/transfer-controller';
import type {TransferProgress} from '../transfer/protocol-types';
import {formatBytes} from '../transfer/progress';
interface Props {pc:RTCPeerConnection|null;transfer:TransferController|null;progress:TransferProgress|null;summaryLabel?:string;className?:string}
export function DiagnosticsPanel({pc,transfer,progress,summaryLabel='Chi tiết lỗi',className}:Props){
  const [open,setOpen]=useState(false),[stats,setStats]=useState<ConnectionDiagnostics|null>(null),[now,setNow]=useState(performance.now());
  const connectionStart=useMemo(()=>performance.now(),[pc]),stageStart=useMemo(()=>performance.now(),[progress?.transferId,progress?.stage]);
  useEffect(()=>{
    setStats(null);if(!open)return;let stopped=false,timer:ReturnType<typeof setTimeout>|undefined;
    const poll=async()=>{const value=pc?await readConnectionDiagnostics(pc):null;if(stopped)return;setStats(value);setNow(performance.now());timer=setTimeout(()=>void poll(),1000);};void poll();
    return()=>{stopped=true;clearTimeout(timer);};
  },[pc,open]);
  async function download(){
    const value=redactDiagnostics({...pc?await readConnectionDiagnostics(pc):{},stage:progress?.stage??'idle',bytesQueued:progress?.bytesQueued??0,bytesReceived:progress?.bytesReceived??0,durableOffset:progress?.durableOffset??0,totalBytes:progress?.totalBytes??0,engineBufferBytes:transfer?.metrics.engineBufferBytes??0,outstandingBytes:transfer?.metrics.outstandingBytes??0,storageWriteMs:null,stageDurationMs:Math.max(0,performance.now()-stageStart),connectionDurationMs:pc?Math.max(0,performance.now()-connectionStart):null});
    const link=document.createElement('a');link.href='data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(value,null,2));link.download='peerdrop-diagnostics.json';document.body.append(link);link.click();link.remove();
  }
  const detailsClassName=className?`connection-diagnostics ${className}`:'connection-diagnostics';
  return <details className={detailsClassName} onToggle={event=>setOpen(event.currentTarget.open)}><summary>{summaryLabel}</summary>{open&&<div>
    <p>Chỉ các chỉ số được liệt kê dưới đây được xuất khi bạn chọn tải. Dữ liệu này được tạo tại thiết bị của bạn.</p>
    <dl data-testid="connection-diagnostics"><dt>Trạng thái kết nối</dt><dd>{stats?.connectionState??'Chưa có dữ liệu'}</dd><dt>Trạng thái ICE</dt><dd>{stats?.iceState??'Chưa có dữ liệu'}</dd><dt>Candidate cục bộ / từ xa</dt><dd data-testid="candidate-types">{stats?.localCandidateType??'Chưa có dữ liệu'} / {stats?.remoteCandidateType??'Chưa có dữ liệu'}</dd><dt>Giao thức / RTT</dt><dd>{stats?.protocol??'Chưa có dữ liệu'} / {stats?.rttSeconds==null?'Chưa có dữ liệu':`${Math.round(stats.rttSeconds*1000)} ms`}</dd><dt>Buffer của engine / bytes chưa ACK</dt><dd>{formatBytes(transfer?.metrics.engineBufferBytes??0)} / {formatBytes(transfer?.metrics.outstandingBytes??0)}</dd><dt>Thời gian ở giai đoạn hiện tại</dt><dd>{Math.max(0,Math.floor((now-stageStart)/1000))} giây</dd></dl>
    {stats?.scopeViolation&&<p role="alert" className="error">Phát hiện relay candidate; đường kết nối này vượt phạm vi STUN-only đã cấu hình.</p>}
    <button type="button" className="secondary" onClick={()=>void download()}>Tải diagnostics</button>
  </div>}</details>;
}
