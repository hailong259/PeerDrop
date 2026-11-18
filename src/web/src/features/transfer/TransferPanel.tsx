import {useEffect,useState} from 'react';
import type {TransferProgress} from './protocol-types';
import type {TransferController} from './transfer-controller';
import type {StorageCapabilities,TransferRecord} from '../storage/storage-types';
import {formatBytes,formatProgress} from './progress';
import {isTransferActive} from './transfer-state';
interface Props {controller:TransferController|null;resumeRequest:TransferRecord|null;progress:TransferProgress|null;canOffer:boolean;dataOpen:boolean;storage:StorageCapabilities|null;storageError:string;loading:boolean;onCancel:(keep:boolean)=>Promise<void>}
export function TransferPanel({controller,resumeRequest,progress,canOffer,dataOpen,storage,storageError,loading,onCancel}:Props){
  const [file,setFile]=useState<File|null>(null),[error,setError]=useState(''),[now,setNow]=useState(Date.now());
  useEffect(()=>{if(!progress||!isTransferActive(progress))return;const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[progress?.transferId,progress?.stage]);
  const active=isTransferActive(progress),view=progress?formatProgress(progress,Math.max(now,progress.updatedAt)):null;
  const resumeSource=!!resumeRequest&&progress?.transferId===resumeRequest.manifest.transferId;
  const chooseResume=resumeSource&&progress?.stage==='awaiting-consent';
  const available=storage?.quotaBytes!==null&&storage?.quotaBytes!==undefined?Math.max(0,storage.quotaBytes-(storage.usageBytes??0)):null;
  async function run(action:()=>Promise<void>){setError('');try{await action();}catch(failure){setError(failure instanceof Error?failure.message:'TRANSFER_FAILED');}}
  return <section className="card transfer" aria-label="Truyền file"><h2>Truyền file</h2>
    {loading&&<p role="status">Đang kiểm tra khả năng lưu dữ liệu của trình duyệt…</p>}
    {storageError&&<p role="alert" className="error" data-error-code={storageError}>{storageError==='PROTOCOL_UNSUPPORTED'
      ?'Hai thiết bị đang dùng phiên bản không tương thích. Hãy tải lại PeerDrop trên cả hai thiết bị.'
      :'Trình duyệt chưa thể lưu file để tiếp tục an toàn. Hãy kiểm tra quyền lưu trữ.'}</p>}
    {storage&&<p className="storage-note">{available===null?'Trình duyệt chưa báo dung lượng còn lại.':`Dung lượng còn lại ước tính: ${formatBytes(available)}.`} {storage.persistent?'Đã được cấp lưu trữ bền vững.':'Trình duyệt có thể thu hồi dữ liệu; hãy giữ bản gốc cho đến khi lưu xong.'}</p>}
    {resumeSource&&<div className="consent" data-testid="resume-source-request"><h3>Thiết bị còn lại muốn tiếp tục nhận file</h3><p className="filename">{resumeRequest.manifest.name}</p><p>Chọn lại file nguồn. Toàn bộ SHA-256 sẽ được kiểm tra trước khi truyền tiếp từ {formatBytes(resumeRequest.checkpoint.durableOffset)}.</p></div>}
    {resumeSource&&<>
      <label>Chọn file<input type="file" aria-label="Chọn file" disabled={!controller||!dataOpen||!chooseResume||!canOffer} onChange={event=>{setFile(event.target.files?.[0]??null);setError('');}}/></label>
      {file&&<p className="filename">{file.name} · {formatBytes(file.size)}</p>}
      <div className="actions"><button type="button" disabled={!controller||!file||!chooseResume||!canOffer||!dataOpen} onClick={()=>void run(()=>controller!.resume(file!,resumeRequest))}>Kiểm tra nguồn và tiếp tục</button><button className="secondary" type="button" disabled={!chooseResume} onClick={()=>controller?.reject(resumeRequest.manifest.transferId)}>Từ chối tiếp tục</button></div>
    </>}
    {!canOffer&&controller&&<p className="notice">Chưa có quyền điều phối để gửi file mới. File đã được duyệt vẫn có thể tiếp tục qua kết nối trực tiếp.</p>}
    <p className="transfer-stage" data-testid="transfer-stage" data-stage={progress?.stage??'idle'}>{view?.stageLabel??'Chưa chọn file'}</p>
    {progress&&view&&<div data-testid="transfer-counters" data-queued={progress.bytesQueued} data-received={progress.bytesReceived} data-durable={progress.durableOffset} data-total={progress.totalBytes}>
      <label>Đã nhận: {formatBytes(progress.bytesReceived)} / {formatBytes(progress.totalBytes)}<progress aria-label="Đã nhận" max={100} value={view.receivedPercent}/></label>
      <label>Đã lưu an toàn: {formatBytes(progress.durableOffset)} / {formatBytes(progress.totalBytes)}<progress aria-label="Đã lưu an toàn" max={100} value={view.durablePercent}/></label>
      <p>Đã đưa vào hàng đợi: {formatBytes(progress.bytesQueued)}. Tốc độ nhận ước tính: <span data-testid="speed">{view.speedText}</span>. Thời gian nhận còn lại ước tính: <span data-testid="eta">{view.etaText}</span>.</p>
      {view.stale&&<p className="storage-note">Tiến trình đang tạm dừng hoặc chưa có cập nhật mới.</p>}
      {progress.stage==='verified'&&<p className="notice">Toàn bộ file đã được xác minh. Việc lưu/xuất file được thực hiện trên thiết bị nhận.</p>}
      {progress.stage==='export-pending'&&<p className="notice">Đã bắt đầu tải xuống; đang chờ xác nhận đã lưu trên thiết bị này.</p>}
      {progress.stage==='failed'&&<p className="error">Không thể hoàn tất file. Phần dữ liệu đã lưu an toàn được giữ lại để kiểm tra và tiếp tục.</p>}
      {['transferring','paused'].includes(progress.stage)&&<div className="actions">
        {progress.stage==='paused'?<button type="button" disabled={!dataOpen} onClick={()=>controller?.continueCurrent()}>Tiếp tục</button>:<button type="button" onClick={()=>controller?.pause()}>Tạm dừng</button>}
      </div>}
      {active&&progress.stage!=='exporting'&&<div className="actions cancel-actions"><button className="secondary" type="button" onClick={()=>void run(()=>onCancel(true))}>Dừng và giữ phần đã nhận</button><button className="secondary" type="button" onClick={()=>void run(()=>onCancel(false))}>Dừng và xóa phần đã nhận</button></div>}
    </div>}
    {error&&<p role="alert" className="error" data-error-code={error}>{error==='SOURCE_MISMATCH'?'File nguồn không khớp với bản gốc. Hãy chọn lại đúng file; tên và dung lượng giống nhau chưa đủ.':'Không thể thực hiện thao tác với file. Hãy kiểm tra kết nối và dung lượng lưu trữ rồi thử lại.'}</p>}
  </section>;
}
