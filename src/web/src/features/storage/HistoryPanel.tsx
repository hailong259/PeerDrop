import {useCallback,useEffect,useRef,useState} from 'react';
import type {StoragePort,TransferRecord} from './storage-types';
import type {TransferController} from '../transfer/transfer-controller';
import type {TransferProgress,TransferStage} from '../transfer/protocol-types';
import {exportVerifiedFile,confirmSaved,discardBrowserCopy,type NativeExportPort} from './export';
import {isTransferActive} from '../transfer/transfer-state';
import {formatBytes} from '../transfer/progress';
interface Props {storage:StoragePort;controller:TransferController|null;progress:TransferProgress|null;canResume:boolean;refreshKey?:string;onResume?:(record:TransferRecord)=>Promise<void>;onStageChange?:(id:string,stage:TransferStage)=>void}
export function HistoryPanel({storage,controller,progress,canResume,refreshKey,onResume,onStageChange}:Props){
  const [records,setRecords]=useState<TransferRecord[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[deleting,setDeleting]=useState<string|null>(null);
  const [exporting,setExporting]=useState<string|null>(null),[notice,setNotice]=useState('');const exportAbort=useRef<AbortController|null>(null);
  useEffect(()=>()=>{exportAbort.current?.abort();},[storage]);
  const refresh=useCallback(async()=>setRecords(await storage.list()),[storage]);
  useEffect(()=>{let active=true;void storage.list().then(rows=>{if(active)setRecords(rows);}).catch(()=>{});return()=>{active=false;};},[storage,progress?.transferId,progress?.stage,refreshKey]);
  async function run(action:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await action();await refresh();}catch(failure){setError(failure instanceof Error?failure.message:'STORAGE_FAILED');}finally{setBusy(false);}}
  async function exportFile(record:TransferRecord,download:boolean){
    const id=record.manifest.transferId,abort=new AbortController();exportAbort.current=abort;setExporting(id);setBusy(true);setError('');setNotice('');onStageChange?.(id,'exporting');
    try{
      let native:NativeExportPort|null|undefined=download?null:undefined;
      if(!download&&import.meta.env.MODE==='test')native=(await import('../../../tests/harness/app-native-export-boundary')).applicationNativeExport();
      const outcome=await exportVerifiedFile(record,storage,abort.signal,native);
      if(outcome.kind==='failed')setError(outcome.code);
      if(outcome.kind==='cancelled')setNotice('Đã hủy xuất file; bản trong trình duyệt vẫn được giữ lại.');
      const current=await storage.get(id);if(current)onStageChange?.(id,current.stage);await refresh();
    }catch(failure){setError(failure instanceof Error?failure.message:'EXPORT_FAILED');const current=await storage.get(id).catch(()=>null);if(current)onStageChange?.(id,current.stage);}
    finally{exportAbort.current=null;setExporting(null);setBusy(false);}
  }
  async function confirm(record:TransferRecord,remove:boolean){await confirmSaved(record.manifest.transferId,remove,storage);onStageChange?.(record.manifest.transferId,'saved');}
  const active=isTransferActive(progress);
  return <section className="card" aria-label="File trong trình duyệt"><h2>File trong trình duyệt</h2><p className="storage-note">Giữ nguyên địa chỉ trang và hồ sơ trình duyệt. Checkpoint sẽ được kiểm tra lại trước khi tiếp tục; dữ liệu ở đây không cấp quyền ghép đôi.</p>
    {!records.length&&<p>Chưa có file được lưu trong trình duyệt này.</p>}
    {records.map(record=><article className="history-row" data-testid="history-row" data-stage={record.stage} data-transfer-id={record.manifest.transferId} data-durable={record.checkpoint.durableOffset} key={record.manifest.transferId}>
      <h3>{record.savedFileName??record.manifest.name}</h3><p>Checkpoint gần nhất: {formatBytes(record.checkpoint.durableOffset)} / {formatBytes(record.manifest.size)}.</p>
      <p>{['verified','saved','export-pending'].includes(record.stage)?'Đã xác minh; dữ liệu vẫn được giữ lại.':'Có dữ liệu để kiểm tra và tiếp tục.'}</p>
      {record.stage==='export-pending'&&<p className="notice">Đã bắt đầu tải xuống. Kiểm tra file ở nơi tải xuống rồi xác nhận đã lưu; bản trong trình duyệt chưa bị xóa.</p>}
      {record.stage==='saved'&&<p className="notice">Đã lưu. Bản trong trình duyệt vẫn được giữ cho đến khi bạn yêu cầu xóa.</p>}
      <div className="actions">
        {['verified','saved','export-pending'].includes(record.stage)&&<><button type="button" disabled={active||busy} onClick={()=>void exportFile(record,false)}>Lưu file</button><button type="button" className="secondary" disabled={active||busy} onClick={()=>void exportFile(record,true)}>Tải xuống</button></>}
        {exporting===record.manifest.transferId&&<button type="button" className="secondary" onClick={()=>exportAbort.current?.abort()}>Hủy xuất file</button>}
        {['saved','export-pending'].includes(record.stage)&&<><button type="button" disabled={active||busy} onClick={()=>void run(()=>confirm(record,false))}>Xác nhận đã lưu</button><button type="button" className="secondary" disabled={active||busy} onClick={()=>void run(()=>confirm(record,true))}>Xác nhận và xóa bản trong trình duyệt</button></>}
        {!['verified','saved','export-pending'].includes(record.stage)&&<button type="button" disabled={!controller||!canResume||active||busy} onClick={()=>void run(()=>onResume?onResume(record):controller!.requestResume(record))}>Tiếp tục file</button>}
        <button className="secondary" type="button" disabled={active||busy} onClick={()=>void run(async()=>{const id=record.manifest.transferId;try{const recovered=await storage.recover(id);if(recovered.checkpoint.durableOffset===recovered.manifest.size&&!await storage.verify(id))throw new Error('FILE_HASH_MISMATCH');const checked=await storage.get(id);if(checked)onStageChange?.(id,checked.stage);}finally{await storage.close(id);}})}>Kiểm tra dữ liệu</button>
        <button className="secondary" type="button" disabled={active||busy} onClick={()=>setDeleting(record.manifest.transferId)}>Xóa dữ liệu</button>
        {deleting===record.manifest.transferId&&<button className="secondary" type="button" disabled={busy} onClick={()=>void run(async()=>{await discardBrowserCopy(record.manifest.transferId,storage);setDeleting(null);})}>Xác nhận xóa</button>}
      </div>
    </article>)}
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert" className="error" data-error-code={error}>{error==='PARTIAL_FILE_MISSING'||error==='PARTIAL_NOT_FOUND'?'Dữ liệu cục bộ không còn tồn tại. Cần gửi lại file từ đầu.':error==='STORAGE_LOCKED'?'Một tab khác đang sử dụng file này. Hãy dừng thao tác ở tab đó trước.':'Không thể xử lý dữ liệu cục bộ. Hãy kiểm tra dung lượng và thử lại.'}</p>}
  </section>;
}
