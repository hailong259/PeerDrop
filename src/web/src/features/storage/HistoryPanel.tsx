import {useCallback,useEffect,useId,useRef,useState} from 'react';
import type {StoragePort,TransferRecord} from './storage-types';
import type {TransferProgress,TransferStage} from '../transfer/protocol-types';
import {exportVerifiedFile,confirmSaved,discardBrowserCopy,type NativeExportPort} from './export';
import {isTransferActive} from '../transfer/transfer-state';
import {formatBytes} from '../transfer/progress';
import {canPreviewMedia} from './media-preview';
import {MediaPreviewModal} from './MediaPreviewModal';
interface Props {
  storage:StoragePort;
  progress:TransferProgress|null;
  working:boolean;
  canResume:boolean;
  refreshKey:string;
  onResume:(record:TransferRecord)=>Promise<void>;
  onStageChange:(id:string,stage:TransferStage)=>void;
}
const exportable=(stage:TransferStage)=>['verified','saved','export-pending'].includes(stage);
const messages:Record<string,string>={
  PARTIAL_FILE_MISSING:'Dữ liệu cục bộ không còn tồn tại. Cần gửi lại file từ đầu.',
  PARTIAL_NOT_FOUND:'Dữ liệu cục bộ không còn tồn tại. Cần gửi lại file từ đầu.',
  STORAGE_LOCKED:'Một tab khác đang sử dụng file này. Hãy dừng thao tác ở tab đó trước.',
  DIRECTORY_PICKER_UNSUPPORTED:'Trình duyệt không hỗ trợ chọn thư mục có quyền ghi ở địa chỉ này.',
  DIRECTORY_PERMISSION_DENIED:'Chưa được cấp quyền ghi vào thư mục. Hãy chọn thư mục khác.',
  BATCH_BUSY:'Hãy kết thúc lượt gửi hiện tại trước khi tiếp tục file này.'
};
export function HistoryPanel({storage,progress,working,canResume,refreshKey,onResume,onStageChange}:Props){
  const [records,setRecords]=useState<TransferRecord[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[deleting,setDeleting]=useState<string|null>(null);
  const [exporting,setExporting]=useState<string|null>(null),[notice,setNotice]=useState('');const exportAbort=useRef<AbortController|null>(null);
  const [resumeOpen,setResumeOpen]=useState(false);
  const [preview,setPreview]=useState<{file:File;name:string;mimeType:string}|null>(null);
  const resumeListId=useId();
  useEffect(()=>()=>{exportAbort.current?.abort();},[storage]);
  const refresh=useCallback(async()=>setRecords(await storage.list()),[storage]);
  useEffect(()=>{let active=true;void storage.list().then(rows=>{if(active)setRecords(rows);}).catch(()=>{});return()=>{active=false;};},[storage,progress?.transferId,progress?.stage,refreshKey]);
  async function run(action:()=>Promise<void>){
    setBusy(true);setError('');setNotice('');
    try{await action();await refresh();}
    catch(failure){
      setError(failure instanceof Error?(failure.name==='NotAllowedError'?'DIRECTORY_PERMISSION_DENIED':failure.message):'STORAGE_FAILED');
    }
    finally{setBusy(false);}
  }
  async function exportFile(record:TransferRecord,download:boolean){
      const id=record.manifest.transferId,abort=new AbortController();exportAbort.current=abort;setExporting(id);setBusy(true);setError('');setNotice('');onStageChange(id,'exporting');
    try{
      let native:NativeExportPort|null|undefined=download?null:undefined;
      if(!download&&import.meta.env.MODE==='test')native=(await import('../../../tests/harness/app-native-export-boundary')).applicationNativeExport();
      const outcome=await exportVerifiedFile(record,storage,abort.signal,native);
      if(outcome.kind==='failed')setError(outcome.code);
      if(outcome.kind==='cancelled')setNotice('Đã hủy xuất file; bản trong trình duyệt vẫn được giữ lại.');
      const current=await storage.get(id);if(current)onStageChange(id,current.stage);await refresh();
    }catch(failure){setError(failure instanceof Error?failure.message:'EXPORT_FAILED');const current=await storage.get(id).catch(()=>null);if(current)onStageChange(id,current.stage);}
    finally{exportAbort.current=null;setExporting(null);setBusy(false);}
  }
  async function confirm(record:TransferRecord,remove:boolean){await confirmSaved(record.manifest.transferId,remove,storage);onStageChange(record.manifest.transferId,'saved');}
  async function openPreview(record:TransferRecord){
    setBusy(true);
    try{
      const file=await storage.getFile(record.manifest.transferId);
      setPreview({file,name:record.savedFileName??record.manifest.name,mimeType:file.type||record.manifest.mimeType||''});
    }catch{setError('PREVIEW_LOAD_FAILED');}
    finally{setBusy(false);}
  }
  const active=isTransferActive(progress);
  const unavailable=active||working||busy;
  const unfinished=records.filter(record=>!exportable(record.stage)&&(!active||record.manifest.transferId!==progress?.transferId));
  if(!records.length&&!notice&&!error)return null;
  return <div className="local-files">
    {unfinished.length>0&&<div className="local-resume">
      <button type="button" className="secondary" aria-expanded={resumeOpen} aria-controls={resumeListId}
        onClick={()=>setResumeOpen(open=>!open)}>Tiếp tục file chưa hoàn tất</button>
      <div id={resumeListId} hidden={!resumeOpen}>
        {!canResume&&<p className="storage-note">Hãy ghép đôi và kết nối với thiết bị gửi để tiếp tục.</p>}
        <ul className="resume-list" aria-label="File chưa hoàn tất">
          {unfinished.map(record=><li data-testid="resume-record" data-transfer-id={record.manifest.transferId}
            data-durable={record.checkpoint.durableOffset} key={record.manifest.transferId}>
            <div><strong className="filename">{record.manifest.name}</strong>
              <p className="storage-note">Đã lưu an toàn {formatBytes(record.checkpoint.durableOffset)} / {formatBytes(record.manifest.size)}</p>
            </div>
            <button type="button" className="secondary" disabled={!canResume||unavailable}
              onClick={()=>void run(()=>onResume(record))}>Tiếp tục file</button>
          </li>)}
        </ul>
      </div>
    </div>}
    {records.length>0&&<details className="local-management">
      <summary>Quản lý dữ liệu cục bộ</summary>
      {records.map(record=><article className="history-row" data-testid="history-row" data-stage={record.stage} data-transfer-id={record.manifest.transferId} data-durable={record.checkpoint.durableOffset} key={record.manifest.transferId}>
      <h3>{record.savedFileName??record.manifest.name}</h3><p>Checkpoint gần nhất: {formatBytes(record.checkpoint.durableOffset)} / {formatBytes(record.manifest.size)}.</p>
      <p>{exportable(record.stage)?'Dữ liệu đã xác minh.':'Có dữ liệu để kiểm tra và tiếp tục.'}</p>
      {record.stage==='export-pending'&&<p className="notice">Đang tải xuống • Tự động dọn dẹp bộ nhớ tạm sau 60s.</p>}
      {record.stage==='saved'&&<p className="notice">Đã lưu • Đã tự động dọn dẹp bộ nhớ tạm.</p>}
      <div className="actions">
        {exportable(record.stage)&&<><button type="button" disabled={unavailable} onClick={()=>void exportFile(record,false)}>Lưu file</button><button type="button" className="secondary" disabled={unavailable} onClick={()=>void exportFile(record,true)}>Tải xuống</button>{canPreviewMedia(record.manifest.mimeType,record.manifest.name)&&<button type="button" className="secondary" data-testid="preview-button" disabled={unavailable} onClick={()=>void openPreview(record)}>👁️ Xem trước</button>}</>}
        {exporting===record.manifest.transferId&&<button type="button" className="secondary" onClick={()=>exportAbort.current?.abort()}>Hủy xuất file</button>}
        {['saved','export-pending'].includes(record.stage)&&<><button type="button" disabled={unavailable} onClick={()=>void run(()=>confirm(record,false))}>Xác nhận đã lưu</button><button type="button" className="secondary" disabled={unavailable} onClick={()=>void run(()=>confirm(record,true))}>Xác nhận và xóa bản trong trình duyệt</button></>}
        <button className="secondary" type="button" disabled={unavailable} onClick={()=>void run(async()=>{const id=record.manifest.transferId;try{const recovered=await storage.recover(id);if(recovered.checkpoint.durableOffset===recovered.manifest.size&&!await storage.verify(id))throw new Error('FILE_HASH_MISMATCH');const checked=await storage.get(id);if(checked)onStageChange(id,checked.stage);}finally{await storage.close(id);}})}>Kiểm tra dữ liệu</button>
        <button className="secondary" type="button" disabled={unavailable} onClick={()=>setDeleting(record.manifest.transferId)}>Xóa dữ liệu</button>
        {deleting===record.manifest.transferId&&<button className="secondary" type="button" disabled={unavailable} onClick={()=>void run(async()=>{await discardBrowserCopy(record.manifest.transferId,storage);setDeleting(null);})}>Xác nhận xóa</button>}
      </div>
      </article>)}
    </details>}
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert" className="error" data-error-code={error}>{messages[error]??'Không thể xử lý dữ liệu cục bộ. Hãy kiểm tra dung lượng và thử lại.'}</p>}
    {preview&&<MediaPreviewModal file={preview.file} fileName={preview.name} mimeType={preview.mimeType} onClose={()=>setPreview(null)}/>}
  </div>;
}
