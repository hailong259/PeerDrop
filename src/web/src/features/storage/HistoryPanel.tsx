import {useCallback,useEffect,useId,useRef,useState} from 'react';
import type {StoragePort,TransferRecord} from './storage-types';
import type {TransferProgress,TransferStage} from '../transfer/protocol-types';
import {isTransferActive} from '../transfer/transfer-state';
import {formatBytes} from '../transfer/progress';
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

export function HistoryPanel({storage,progress,working,canResume,refreshKey,onResume}:Props){
  const [records,setRecords]=useState<TransferRecord[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [notice,setNotice]=useState('');const exportAbort=useRef<AbortController|null>(null);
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

  const active=isTransferActive(progress);
  const unavailable=active||working||busy;
  const unfinished=records.filter(record=>!exportable(record.stage)&&(!active||record.manifest.transferId!==progress?.transferId));

  if(!unfinished.length&&!notice&&!error&&!preview)return null;

  return <div className="local-files">
    {unfinished.length>0&&<div className="local-resume">
      <button type="button" className="secondary" aria-expanded={resumeOpen} aria-controls={resumeListId}
        onClick={()=>setResumeOpen(open=>!open)}>Tiếp tục file chưa hoàn tất ({unfinished.length})</button>
      <div id={resumeListId} hidden={!resumeOpen}>
        {!canResume&&<p className="storage-note">Hãy ghép đôi và kết nối với thiết bị gửi để tiếp tục.</p>}
        <ul className="resume-list" aria-label="File chưa hoàn tất">
          {unfinished.map(record=><li data-testid="resume-record" data-transfer-id={record.manifest.transferId}
            data-durable={record.checkpoint.durableOffset} key={record.manifest.transferId}>
            <div><strong className="filename">{record.manifest.name}</strong>
              <p className="storage-note">Đã lưu an toàn {formatBytes(record.checkpoint.durableOffset)} / {formatBytes(record.manifest.size)}</p>
            </div>
            <div className="resume-actions">
              <button type="button" className="secondary" disabled={!canResume||unavailable}
                onClick={()=>void run(()=>onResume(record))}>Tiếp tục file</button>
              <button type="button" className="secondary" disabled={unavailable}
                onClick={()=>void run(async()=>{await storage.discard(record.manifest.transferId);await refresh();})}>Bỏ qua</button>
            </div>
          </li>)}
        </ul>
      </div>
    </div>}
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert" className="error" data-error-code={error}>{messages[error]??'Không thể xử lý dữ liệu. Hãy kiểm tra dung lượng và thử lại.'}</p>}
    {preview&&<MediaPreviewModal file={preview.file} fileName={preview.name} mimeType={preview.mimeType} onClose={()=>setPreview(null)}/>}
  </div>;
}
