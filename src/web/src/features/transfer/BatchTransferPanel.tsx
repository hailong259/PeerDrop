import {type ReactNode,useEffect,useState} from 'react';
import confetti from 'canvas-confetti';
import type {BatchController} from './batch-controller';
import {BATCH_MAX_FILES,type BatchItem,type BatchSnapshot,type BatchStage} from './batch-types';
import {formatBytes} from './progress';
import {DropZone} from '../dashboard/DropZone';
import {canPreviewMedia} from '../storage/media-preview';
import {MediaPreviewModal} from '../storage/MediaPreviewModal';

import {calculateBatchProgress,getBatchStageLabel,getBatchItemLabel,formatFolderName} from './batch-ui-helpers';

interface Props {
  controller:BatchController|null;
  snapshot:BatchSnapshot|null;
  readiness:{canOffer:boolean;canChooseDirectory:boolean};
  showTransfer:boolean;
  showPicker:boolean;
  fileActive:boolean;
  direction?:'send'|'receive';
  children:ReactNode;
}

const errors:Record<string,string>={
  CONTROL_UNAVAILABLE:'Máy chủ điều phối chưa sẵn sàng. File hiện tại có thể hoàn tất nếu kết nối trực tiếp còn mở.',
  DIRECTORY_PICKER_UNSUPPORTED:'Trình duyệt không hỗ trợ chọn thư mục có quyền ghi ở địa chỉ này.',
  DIRECTORY_PERMISSION_DENIED:'Chưa được cấp quyền ghi vào thư mục. Hãy chọn thư mục khác.',
  EXPORT_PERMISSION_DENIED:'Không thể ghi file vào thư mục. Bản đã xác minh vẫn được giữ.',
  EXPORT_QUOTA_EXCEEDED:'Thư mục đã hết chỗ trống. Bản đã xác minh vẫn được giữ.',
  BATCH_EXPIRED:'Lượt gửi hết thời gian chờ.',
  USER_REJECTED:'Thiết bị nhận đã từ chối lượt gửi.',
  BATCH_BUSY:'Thiết bị kia đang xử lý một lượt khác.',
  SIMULTANEOUS_OFFER:'Đang xử lý lượt gửi của chủ phiên.',
  CURRENT_FILE_RESUME_REQUIRED:'Hãy tiếp tục file chưa hoàn tất trên thiết bị nhận.',
  BATCH_FILE_LIMIT:'Mỗi lượt nhận tối đa 32 file.',
  CONTROL_TOO_LARGE:'Danh sách file vượt giới hạn của kết nối. Hãy tách thành nhiều lượt.',
  CHANNEL_CLOSED:'Kênh truyền dữ liệu P2P đã bị đóng. Hãy kiểm tra kết nối giữa 2 thiết bị.',
  PEER_OFFLINE:'Thiết bị đối phương đã ngắt kết nối hoặc ngoại tuyến.',
  FILE_INTERRUPTED:'Quá trình truyền file bị gián đoạn. Bạn có thể tiếp tục lại file sau.',
  FILE_START_FAILED:'Không thể bắt đầu gửi file. Hãy kiểm tra lại kết nối.',
  EXPORT_FAILED:'Không thể xuất file vào thư mục lưu trữ.',
  RELAY_LIMIT_EXCEEDED:'File vượt quá giới hạn 300MB khi truyền qua máy chủ trung gian (TURN).',
  RELAY_NOT_ALLOWED:'Không cho phép kết nối trung gian (TURN).',
  PERMIT_INVALID:'Giấy phép chuyển file không hợp lệ hoặc lệch đồng hồ thiết bị. Hãy kiểm tra ngày giờ hệ thống.',
  PERMIT_MISSING:'Thiếu giấy phép ủy quyền từ máy chủ. Hãy thử lại.',
  BATCH_OFFER_FAILED:'Không thể khởi tạo lượt gửi file. Hãy kiểm tra lại kết nối.',
  BATCH_FAILED:'Lượt gửi file gặp sự cố. Hãy thử lại.',
  PEER_UNAVAILABLE:'Thiết bị đối phương không phản hồi hoặc kết nối bị gián đoạn.',
  PROTOCOL_UNSUPPORTED:'Giao thức truyền file không tương thích.'
};

export function BatchTransferPanel({controller,snapshot,readiness,showTransfer,showPicker,fileActive,direction,children}:Props){
  const [files,setFiles]=useState<File[]>([]);
  const [error,setError]=useState('');
  const [preview,setPreview]=useState<{file:Blob|File;name:string;mimeType:string}|null>(null);

  async function openPreview(entry:BatchItem){
    try{
      if(incoming){
        const dir=controller?.currentDirectory;
        if(dir){
          const handle=await dir.getFileHandle(entry.savedFileName??entry.name);
          const file=await handle.getFile();
          setPreview({file,name:entry.savedFileName??entry.name,mimeType:file.type||''});
        }
      }else{
        const file=controller?.getFile(entry.transferId);
        if(file){
          setPreview({file,name:file.name,mimeType:file.type||''});
        }
      }
    }catch{}
  }

  const busy=!!snapshot&&!['done','cancelled','rejected'].includes(snapshot.stage);
  const canSelect=!!controller&&!busy;
  const canOffer=readiness.canOffer&&canSelect;
  const current=snapshot?.entries[snapshot.currentIndex];
  const incoming=snapshot?.direction==='receive';
  const choosing=snapshot?.stage==='awaiting-consent'||snapshot?.stage==='choosing-directory';
  const receiverRetry=incoming&&snapshot.stage==='stopped'&&current?.progress?.stage==='verified';
  const senderContinue=!incoming&&snapshot?.stage==='stopped'&&current?.progress?.stage!=='verified'
    &&!current?.progress?.durableOffset;
  const code=error||snapshot?.reason;

  useEffect(()=>{
    if(snapshot?.stage==='done'){
      try{
        confetti({particleCount:100,spread:70,origin:{y:0.6}});
        if(typeof navigator!=='undefined'&&'vibrate' in navigator)navigator.vibrate(300);
      }catch{}
    }
  },[snapshot?.stage]);

  useEffect(()=>{
    if(!showTransfer)setFiles([]);
  },[showTransfer]);

  function add(selection:FileList|null){
    if(!selection||!canSelect)return;
    const added=Array.from(selection);
    if(files.length+added.length>BATCH_MAX_FILES){setError('BATCH_FILE_LIMIT');return;}
    setError('');
    setFiles(current=>[...current,...added]);
  }
  async function run(action:()=>Promise<void>){
    setError('');
    try{await action();}
    catch(failure){
      setError((failure as Error)?.name==='NotAllowedError'?'DIRECTORY_PERMISSION_DENIED':
        failure instanceof Error?failure.message:'BATCH_FAILED');
    }
  }

  return <section className={showTransfer?'card batch':'before-transfer'} data-stage={snapshot?.stage} aria-label={showTransfer?'Lượt gửi file':undefined}>
    {showTransfer&&<>
    <div className="batch-title"><h2>{incoming||(!snapshot&&direction==='receive')?'Nhận file':'Gửi file'}</h2>
      {snapshot&&<span className="batch-state" role="status" data-testid="batch-stage" data-stage={snapshot.stage}>{getBatchStageLabel(snapshot.stage,!incoming)}</span>}
    </div>
    {showPicker&&(!busy||snapshot?.direction==='send')&&(
      <DropZone
        canOffer={canOffer}
        canSelect={canSelect}
        onFilesSelected={selection => add(selection)}
        pendingFiles={files}
        onRemovePendingFile={index => setFiles(list => list.filter((_, i) => i !== index))}
        onSendBatch={() => void run(async () => {
          await controller!.offer(files);
          setFiles([]);
        })}
      />
    )}
    {snapshot&&<>
      <p className="batch-summary" data-testid="batch-progress">{snapshot.entries.filter(entry=>entry.stage==='saved').length}/{snapshot.entries.length} {incoming?'file đã lưu':'file đã gửi'}
        {' · '}{formatBytes(snapshot.entries.reduce((total,entry)=>total+entry.size,0))}</p>
      {snapshot.entries.length>0&&(()=>{
        const calc=calculateBatchProgress(snapshot);
        return <div className="batch-overall-progress-card" data-testid="batch-overall-progress-card">
          <div className="batch-overall-header">
            <span className="font-semibold">{incoming?'Tiến trình nhận: ':'Tiến trình gửi: '}{calc.percent}%</span>
            <span>{formatBytes(calc.completedBytes)} / {formatBytes(calc.totalBytes)}</span>
          </div>
          <progress className="batch-overall-progress" data-testid="batch-overall-progress" aria-label={incoming?'Tiến trình nhận file':'Tiến trình gửi file'} value={calc.percent} max={100}/>
        </div>;
      })()}
      {snapshot.folderName&&<p className="folder-note">Thư mục lưu · {formatFolderName(snapshot.folderName)}</p>}
      <ol className="batch-entries">{snapshot.entries.map((entry,index)=><li key={entry.transferId}
        aria-current={fileActive&&index===snapshot.currentIndex?'true':undefined}>
        <div className="batch-entry-left">
          <span className="filename" data-testid={incoming?'incoming-name':undefined}>{entry.name}</span>
          <small>{formatBytes(entry.size)}</small>
          {entry.stage==='transferring'&&(
            <progress className="mini-progress-bar" data-testid="item-mini-progress" aria-label={`Tiến trình ${entry.name}`}
              value={entry.progress&&entry.size>0?Math.min(100,Math.round((entry.progress.bytesReceived/entry.size)*100)):0} max={100}/>
          )}
        </div>
        <div className="batch-entry-right">
          <span className={`batch-item-state item-stage-${entry.stage}`}>{getBatchItemLabel(entry.stage,!incoming)}</span>
          {incoming&&entry.stage==='saved'&&<span className="auto-cleaned-badge" title="Đã tự động dọn dẹp bộ nhớ tạm">✓ Đã dọn dẹp</span>}
          {entry.stage==='saved'&&canPreviewMedia('',entry.name)&&<button type="button" className="secondary preview-btn" data-testid="preview-button" onClick={()=>void openPreview(entry)}>👁️ Xem trước</button>}
        </div>
      </li>)}</ol>
      {snapshot.stage==='done'&&snapshot.folderName&&<div className="actions" style={{marginTop:'.5rem'}}>
        <button type="button" className="secondary" onClick={async()=>{
          try{if('showOpenFilePicker' in window)await (window as unknown as {showOpenFilePicker:()=>Promise<unknown>}).showOpenFilePicker();}catch{}
        }}>📂 Mở thư mục tải về</button>
      </div>}
      {incoming&&choosing&&<div className="actions"><button type="button" disabled={!controller||!readiness.canChooseDirectory||snapshot.stage==='choosing-directory'} onClick={()=>void run(()=>controller!.accept())}>Chấp nhận và chọn thư mục</button>
        {!readiness.canChooseDirectory&&<button type="button" onClick={()=>void run(()=>controller!.accept())}>Chấp nhận tải về</button>}
        <button type="button" className="secondary" onClick={()=>controller?.reject()}>Từ chối</button></div>}
      {incoming&&choosing&&!readiness.canChooseDirectory&&snapshot.entries.reduce((total,entry)=>total+entry.size,0)>524_288_000&&<p className="notice" style={{background:'#fef3c7',borderColor:'#f59e0b',color:'#92400e'}}>⚠️ Cả lượt lớn hơn 500MB trên trình duyệt không có thư mục trực tiếp. Hãy đảm bảo máy đủ bộ nhớ trống.</p>}
      {receiverRetry&&<button type="button" onClick={()=>void run(()=>controller!.retrySave())}>Chọn thư mục và thử lưu lại</button>}
      {senderContinue&&<button type="button" disabled={!readiness.canOffer} onClick={()=>void run(()=>controller!.resumeQueue())}>Tiếp tục lượt gửi</button>}
      {busy&&!choosing&&!fileActive&&<button className="secondary" type="button" onClick={()=>void run(()=>controller!.cancel(true))}>Dừng lượt gửi</button>}
      {busy&&choosing&&!incoming&&<button className="secondary" type="button" onClick={()=>void run(()=>controller!.cancel(true))}>Hủy lời mời nhận</button>}
    </>}
    {code&&<p className="error" role="alert" data-error-code={code}>{errors[code]??'Không thể tiếp tục lượt gửi. Hãy kiểm tra kết nối hoặc nơi lưu file.'}</p>}
    </>}
    {children}
    {preview&&<MediaPreviewModal file={preview.file} fileName={preview.name} mimeType={preview.mimeType} onClose={()=>setPreview(null)}/>}
  </section>;
}
