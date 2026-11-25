import { formatBytes } from './progress';

export interface ErrorContext {
  wrongFileName?: string;
  expectedName?: string;
  expectedSize?: number;
}

const DEFAULT_ERROR_MESSAGE = 'Không thể hoàn tất thao tác. Hãy kiểm tra kết nối hoặc dung lượng máy rồi thử lại.';

const staticMessages: Record<string, string> = {
  CONTROL_UNAVAILABLE: 'Kết nối điều phối tạm gián đoạn. File đang gửi vẫn có thể hoàn tất nếu 2 máy còn nối trực tiếp.',
  DIRECTORY_PICKER_UNSUPPORTED: 'Trình duyệt không hỗ trợ chọn thư mục ở địa chỉ này.',
  DIRECTORY_PERMISSION_DENIED: 'Trình duyệt chưa được cấp quyền lưu vào thư mục này. Hãy chọn lại thư mục khác.',
  EXPORT_PERMISSION_DENIED: 'Không thể ghi file vào thư mục đã chọn. Dữ liệu đã tải vẫn được giữ an toàn.',
  EXPORT_QUOTA_EXCEEDED: 'Thư mục lưu đã hết dung lượng trống. Dữ liệu đã tải vẫn được giữ an toàn.',
  PARTIAL_FILE_MISSING: 'Dữ liệu tải dở không còn trên trình duyệt nên không thể tải tiếp.',
  PARTIAL_NOT_FOUND: 'Dữ liệu tải dở không còn trên trình duyệt nên không thể tải tiếp.',
  STORAGE_LOCKED: 'Một tab khác đang giữ file này. Hãy đóng tab đó rồi thử lại.',
  STORAGE_QUOTA_EXCEEDED: 'Trình duyệt đã hết dung lượng lưu trữ tạm. Hãy giải phóng dung lượng rồi thử lại.',
  STORAGE_UNSUPPORTED: 'Trình duyệt hiện tại không hỗ trợ lưu file tải dở an toàn.',
  STORAGE_CLOSED: 'Bộ nhớ tạm của trình duyệt đã bị đóng. Hãy tải lại trang rồi thử lại.',
  STORAGE_INTERRUPTED: 'Quá trình lưu dữ liệu tạm bị gián đoạn. Phần đã lưu vẫn được giữ lại để tiếp tục sau.',
  STORAGE_WORKER_FAILED: 'Trình xử lý lưu trữ của trình duyệt gặp sự cố. Hãy tải lại trang rồi thử lại.',
  TRANSFER_BUSY: 'Đang có một lượt truyền file khác. Hãy chờ hoàn tất trước.',
  CURRENT_FILE_RESUME_REQUIRED: 'Cần tiếp tục file đang truyền dở trước khi gửi file mới.',
  MANIFEST_MISMATCH: 'Thông tin file không khớp với lượt truyền trước đó.',
  CHECKPOINT_INVALID: 'Điểm lưu tiến trình không hợp lệ nên không thể tải tiếp.',
  RESUME_FAILED: 'Không thể tiếp tục truyền file. Hãy thử lại hoặc bắt đầu lượt gửi mới.',
  RESUME_UNSUPPORTED: 'Phiên bản hiện tại hoặc thiết bị kia không hỗ trợ tải tiếp file này.',
  RESUME_NOT_REQUESTED: 'Thiết bị kia chưa yêu cầu tiếp tục file này.',
  FILE_HASH_MISMATCH: 'Dữ liệu file sau khi nhận không khớp với bản gốc. Hãy thử gửi lại.',
  FILE_SIZE_MISMATCH: 'Dung lượng file không khớp với bản gốc.',
  SOURCE_TRUNCATED: 'File nguồn đang đọc bị thay đổi hoặc bị cắt ngắn trong lúc gửi.',
  BATCH_EXPIRED: 'Hết thời gian chờ xác nhận từ máy kia.',
  USER_REJECTED: 'Máy kia đã từ chối lượt gửi.',
  BATCH_BUSY: 'Đang có một lượt truyền khác chạy. Hãy chờ hoàn tất trước.',
  SIMULTANEOUS_OFFER: 'Đang xử lý lượt gửi từ thiết bị kia.',
  BATCH_FILE_LIMIT: 'Mỗi lượt chỉ gửi tối đa 1.024 file.',
  BATCH_NO_VALID_FILES: 'Không có file hợp lệ để gửi (file rỗng 0 byte hoặc không thể đọc).',
  CONTROL_TOO_LARGE: 'Danh sách file quá lớn cho một lần gửi. Hãy chia thành nhiều lượt.',
  CHANNEL_CLOSED: 'Kết nối giữa hai thiết bị tạm thời bị ngắt. Phần dữ liệu đã truyền vẫn được giữ an toàn.',
  PEER_OFFLINE: 'Thiết bị kia đã ngắt kết nối hoặc ngoại tuyến.',
  FILE_INTERRUPTED: 'Quá trình truyền file bị gián đoạn. Phần đã tải được giữ lại để tiếp tục sau.',
  FILE_START_FAILED: 'Không thể bắt đầu gửi file. Hãy kiểm tra kết nối giữa hai máy.',
  EXPORT_FAILED: 'Không thể lưu file vào thư mục đích.',
  RELAY_LIMIT_EXCEEDED: 'Tổng dung lượng vượt quá giới hạn 300 MB khi truyền qua mạng từ xa (máy chủ trung gian). Hãy nối cùng mạng Wi-Fi hoặc chia nhỏ file.',
  RELAY_NOT_ALLOWED: 'Không cho phép truyền qua máy chủ trung gian.',
  PERMIT_INVALID: 'Phiên cấp quyền không hợp lệ hoặc đồng hồ thiết bị bị lệch giờ.',
  PERMIT_MISSING: 'Thiếu xác thực từ máy chủ. Hãy thử lại.',
  BATCH_OFFER_FAILED: 'Không thể gửi yêu cầu truyền file. Hãy kiểm tra kết nối.',
  BATCH_FAILED: 'Quá trình truyền gặp sự cố. Hãy thử lại.',
  PEER_UNAVAILABLE: 'Thiết bị kia không phản hồi. Hãy kiểm tra kết nối.',
  PROTOCOL_UNSUPPORTED: 'Hai máy đang dùng phiên bản khác nhau. Hãy tải lại trang trên cả hai thiết bị.',
  PEER_CANCELLED: 'Thiết bị kia đã hủy lượt truyền.',
  DISK_BUSY: 'Bộ nhớ hoặc thư mục lưu đang bận xử lý file trước. Hãy thử lại sau giây lát.',
  DIRECTORY_PICK_FAILED: 'Không thể chọn thư mục lưu. Hãy thử chọn lại thư mục khác.'
};

export function clampedResumePercent(offset: number, total: number): number {
  if (!Number.isFinite(offset) || !Number.isFinite(total) || total <= 0) return 0;
  const safeOffset = Math.max(0, offset);
  return Math.max(0, Math.min(99, Math.round((safeOffset / total) * 100)));
}

export function formatFriendlyError(code: string, ctx?: ErrorContext): string {
  if (code === 'SOURCE_MISMATCH') {
    if (ctx?.wrongFileName && ctx?.expectedName && ctx.expectedSize !== undefined) {
      if (ctx.wrongFileName === ctx.expectedName) {
        return `File "${ctx.wrongFileName}" có cùng tên nhưng nội dung hoặc thông tin không khớp với bản gốc "${ctx.expectedName}" (${formatBytes(ctx.expectedSize)}). Hãy chọn lại đúng file ban đầu.`;
      }
      return `File vừa chọn không khớp với bản gốc. Bạn vừa chọn "${ctx.wrongFileName}", nhưng máy kia cần "${ctx.expectedName}" (${formatBytes(ctx.expectedSize)}).`;
    }
    if (ctx?.expectedName && ctx.expectedSize !== undefined) {
      return `File vừa chọn không khớp với bản gốc. Máy kia cần "${ctx.expectedName}" (${formatBytes(ctx.expectedSize)}).`;
    }
    return 'File vừa chọn không khớp với bản gốc. Hãy chọn lại đúng file ban đầu.';
  }
  return Object.hasOwn(staticMessages, code) ? staticMessages[code] : DEFAULT_ERROR_MESSAGE;
}
