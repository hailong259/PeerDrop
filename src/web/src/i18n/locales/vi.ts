import type { TranslationDictionary } from '../types';

export const vi: TranslationDictionary = {
  common: {
    understood: 'Đã hiểu',
    close: 'Đóng',
    cancel: 'Hủy',
    reject: 'Từ chối',
    accept: 'Chấp nhận',
    remove: 'Xóa',
    retry: 'Thử lại',
    preview: 'Xem trước',
    loading: 'Đang tải…',
    unknownError: 'Không thể hoàn tất thao tác. Hãy kiểm tra kết nối rồi thử lại.',
    languageToggleAria: 'Chuyển ngôn ngữ',
    languageCode: 'VI'
  },
  app: {
    subtitle: 'Truyền file trực tiếp giữa hai thiết bị • Mã hóa E2E',
    defaultDeviceLabel: 'Thiết bị của tôi',
    renameDeviceTitle: 'Nhấp để đổi tên thiết bị của bạn',
    renameDeviceInputAria: 'Sửa tên thiết bị',
    saveDeviceNameAria: 'Lưu tên thiết bị',
    installApp: '📲 Cài app',
    installAppTitle: 'Cài đặt PeerDrop như ứng dụng',
    installAppAria: 'Cài đặt ứng dụng PeerDrop',
    themeToggleAria: 'Chuyển chế độ giao diện',
    themes: {
      system: '🌓 Tự động',
      dark: '🌙 Tối',
      light: '☀️ Sáng'
    },
    standbyTitle: 'Vùng truyền nhận file trực tiếp',
    standbyDescription:
      'Ghép đôi với thiết bị khác ở trên để bắt đầu gửi và nhận file qua WebRTC với tốc độ tối đa của mạng nội bộ.',
    standbyTags: {
      direct: '⚡ Không qua server',
      encrypted: '🔒 Mã hóa trực tiếp',
      unlimited: '📁 Không giới hạn dung lượng',
      autoCleanup: '🧹 Tự động dọn dẹp bộ nhớ tạm'
    },
    footerNotice: 'Giữ màn hình mở khi đang truyền file · Gửi trực tiếp không qua máy chủ',
    footerDiagnosticsLabel: 'Chi tiết kết nối',
    autoResumedNotice: 'Kết nối đã khôi phục — tự động tải tiếp từ {percent}%'
  },
  inAppBanner: {
    messagePrefix:
      'Bạn đang mở PeerDrop trong ứng dụng mạng xã hội (Zalo, Facebook...). WebRTC và lưu trữ tệp có thể bị hạn chế. Vui lòng bấm ',
    menuHint: '•••',
    openInBrowser: 'Mở bằng trình duyệt',
    closeAria: 'Đóng cảnh báo'
  },
  pairing: {
    regionAria: 'Ghép đôi thiết bị',
    phases: {
      idle: 'Sẵn sàng ghép đôi',
      inviting: 'Đang chờ thiết bị',
      pending: 'Đang chờ chủ phiên duyệt',
      paired: 'Đã ghép đôi',
      closed: 'Phiên đã đóng'
    },
    controlConnected: 'Đã kết nối điều phối',
    controlDisconnected: 'Chưa có kết nối điều phối',
    webrtcUnsupported:
      'Trình duyệt chưa hỗ trợ WebRTC cần thiết để truyền file. Hãy thử trình duyệt khác.',
    retryInvite: 'Thử lại lời mời',
    retryConnection: 'Thử lại kết nối',
    resetControl: 'Ghép đôi phiên mới',
    resetControlBusyNote:
      'File hiện tại vẫn tiếp tục. Có thể ghép đôi phiên mới sau khi file hoàn tất hoặc kết nối trực tiếp đã đóng.',
    inviteTitle: 'Mời thiết bị',
    inviteSubtitle: 'Tạo mã hoặc QR để mời thiết bị còn lại.',
    qrZoomAria: 'Phóng to QR',
    qrZoomHint: '🔍 Phóng to',
    qrImgAlt: 'QR chứa liên kết mời',
    invitationLink: 'Liên kết mời',
    copyCode: '📋 Copy mã',
    copyLink: '🔗 Copy link',
    expiresAt: 'Hết hạn lúc {time}',
    refreshCode: 'Đổi mã',
    quickPairTitle: 'Ghép đôi nhanh',
    quickPairBadgeOn: 'Tự động duyệt',
    quickPairBadgeOff: 'Duyệt thủ công',
    quickPairDescOn: 'Thiết bị kia vào thẳng khi nhập mã hoặc quét QR.',
    quickPairDescOff: 'Chủ phiên phải bấm Chấp nhận trước khi kết nối.',
    createSession: 'Tạo phiên',
    joinTitle: 'Tham gia',
    deviceLabel: 'Tên thiết bị',
    deviceLabelPlaceholder: 'Ví dụ: Laptop cá nhân',
    manualCodeLabel: 'Nhập mã 5 ký tự',
    manualCodePlaceholder: 'VD: ABC12',
    joinSubmit: 'Tham gia',
    cancelScan: 'Hủy quét',
    scanQrButton: 'Bật camera quét QR',
    cameraAria: 'Camera quét QR',
    scannerTitle: 'Quét mã QR ghép đôi',
    scannerSubtitle: 'Hướng camera vào mã QR trên thiết bị còn lại',
    cameraPermissionPending: 'Đang chờ cấp quyền camera. Bạn vẫn có thể nhập mã 5 ký tự ở trên.',
    cameraStarting: 'Đang mở ống kính camera…',
    scannerGuide: 'Đưa mã QR vào giữa khung ngắm',
    qrInvalidContinue:
      'Mã QR này không phải lời mời PeerDrop tại địa chỉ hiện tại — giữ nguyên camera để thử mã khác.',
    switchToManual: 'Nhập mã 5 ký tự thủ công',
    escToCloseHint: 'Nhấn Esc để đóng',
    expandScannerAria: 'Mở rộng camera toàn màn hình',
    collapseScannerAria: 'Thu gọn khung camera',
    cameraHints: {
      permission: 'Quyền truy cập camera đã bị từ chối trong trình duyệt.',
      notFound: 'Không tìm thấy camera khả dụng trên thiết bị này.',
      inUse: 'Camera đang được sử dụng bởi ứng dụng hoặc tab khác.'
    },
    qrDialogAria: 'QR ghép đôi',
    qrDialogImgAlt: 'QR ghép đôi phóng to',
    qrDialogCodeLabel: 'Mã ghép đôi:',
    qrDialogHint: 'Quét mã bằng camera điện thoại hoặc trình quét QR',
    pendingTitle: 'Chờ phê duyệt',
    pendingDescPrefix: 'Đối chiếu mã yêu cầu ',
    pendingDescSuffix: ' trên thiết bị chủ phiên.',
    guestFallbackName: 'Thiết bị khách',
    requestCodeLabel: 'Mã yêu cầu:',
    approve: 'Chấp nhận',
    requestFallbackError: 'Không thể hoàn tất yêu cầu. Hãy thử lại.',
    errors: {
      INVITATION_INVALID: 'Mã mời không hợp lệ hoặc đã hết hạn. Hãy kiểm tra mã mới.',
      OWNER_REJECTED: 'Chủ phiên đã từ chối yêu cầu ghép đôi.',
      INVITATION_REFRESHED: 'Chủ phiên đã đổi mã. Hãy nhập mã mới hoặc quét lại QR.',
      SESSION_PAIRED: 'Phiên đã ghép đôi với một thiết bị khác.',
      OWNER_CLOSED: 'Chủ phiên đã đóng lời mời.',
      REQUEST_EXPIRED: 'Yêu cầu đã hết hạn. Hãy gửi lại yêu cầu ghép đôi.',
      PAIRING_RATE_LIMITED: 'Bạn đã thử quá nhiều lần. Hãy chờ một phút rồi thử lại.',
      PENDING_CAPACITY: 'Có quá nhiều yêu cầu đang chờ. Hãy thử lại sau.',
      ACTOR_CAPACITY: 'Máy chủ đang đủ số thiết bị. Hãy thử lại sau.',
      SESSION_CAPACITY: 'Máy chủ đang đủ số phiên. Hãy thử lại sau.',
      SIGNALING_UNAVAILABLE: 'Chưa thể kết nối với máy chủ điều phối. Hãy thử lại.',
      NETWORK_ERROR: 'Mất kết nối với máy chủ điều phối. Hãy thử kết nối lại.',
      SESSION_EXPIRED: 'Phiên điều phối đã hết hạn. Hãy ghép đôi lại khi cần kết nối mới.',
      CREDENTIAL_EXPIRED: 'Phiên trình duyệt đã hết hạn. Hãy kết nối lại.',
      CREDENTIAL_ROTATED: 'Thông tin phiên đã được làm mới. Đang kết nối lại.',
      CONNECTION_REPLACED: 'Một tab khác đang sử dụng phiên điều phối của trình duyệt này.',
      SELF_JOIN: 'Mã này thuộc thiết bị của bạn. Hãy dùng mã hoặc QR của thiết bị còn lại.',
      QR_INVITATION_INVALID: 'QR này không chứa lời mời hợp lệ của PeerDrop tại địa chỉ hiện tại.',
      CAMERA_UNAVAILABLE:
        'Trang này không mở được camera. Hãy nhập mã hoặc dùng app camera của thiết bị để mở liên kết.',
      DEVICE_LABEL_TOO_LONG: 'Tên thiết bị tối đa 64 ký tự.',
      CSRF_REJECTED: 'Không thể xác thực yêu cầu. Hãy tải lại trang và thử lại.',
      HOST_REJECTED:
        'Địa chỉ truy cập không khớp cấu hình máy chủ. Hãy truy cập đúng địa chỉ (ví dụ: http://localhost:8080).',
      ORIGIN_REJECTED: 'Địa chỉ nguồn không hợp lệ. Hãy kiểm tra URL trên thanh địa chỉ.'
    }
  },
  connection: {
    cardAria: 'Kết nối trực tiếp',
    defaultPeerName: 'Thiết bị đã ghép đôi',
    states: {
      idle: 'Đang chuẩn bị kết nối',
      negotiating: 'Đang kết nối',
      connected: 'Sẵn sàng',
      recovering: 'Đang khôi phục kết nối',
      failed: 'Không thể kết nối trực tiếp. Hãy kiểm tra mạng rồi thử lại.',
      closed: 'Kết nối đã đóng'
    },
    transferring: 'Đang truyền dữ liệu',
    recoveringCountdown: 'Đang chờ kết nối lại... ({seconds}s)',
    routes: {
      LAN: 'Wi-Fi cùng mạng',
      P2P: 'Internet P2P',
      TURN: 'Qua máy chủ trung gian (tối đa 300 MB)'
    },
    turnRelayNotice:
      'Kết nối đang đi qua máy chủ trung gian (TURN) nên chậm hơn và giới hạn {limit} mỗi file. Mạng Wi‑Fi có thể đang chặn kết nối trực tiếp giữa các thiết bị.',
    closeSession: 'Đóng phiên',
    disconnect: 'Ngắt kết nối',
    disconnectAria: 'Ngắt kết nối với thiết bị',
    retryDirect: 'Thử lại kết nối trực tiếp'
  },
  diagnostics: {
    defaultSummary: 'Chi tiết lỗi',
    privacyNote:
      'Chỉ các chỉ số được liệt kê dưới đây được xuất khi bạn chọn tải. Dữ liệu này được tạo tại thiết bị của bạn.',
    connectionState: 'Trạng thái kết nối',
    iceState: 'Trạng thái ICE',
    candidateTypes: 'Candidate cục bộ / từ xa',
    protocolRtt: 'Giao thức / RTT',
    engineBuffer: 'Buffer của engine / bytes chưa ACK',
    stageDuration: 'Thời gian ở giai đoạn hiện tại',
    secondsSuffix: ' giây',
    noData: 'Chưa có dữ liệu',
    scopeViolation:
      'Phát hiện relay candidate; đường kết nối này vượt phạm vi STUN-only đã cấu hình.',
    downloadButton: 'Tải diagnostics',
    timing: {
      title: 'Thời gian truyền',
      note: 'Thời gian của các bước là tổng công việc và có thể chạy chồng lên nhau, nên có thể lớn hơn thời gian đã chạy. Phần này không có trong file tải về.',
      throughput: 'Tốc độ',
      perSecondSuffix: '/giây',
      elapsed: 'Thời gian đã chạy',
      sourceReadMs: 'Đọc file nguồn',
      blockHashMs: 'Hash block',
      sendWaitMs: 'Chờ gửi mạng',
      creditWaitMs: 'Chờ credit',
      commitMs: 'Ghi bên nhận',
      storageHashMs: 'Hash khi lưu',
      storageWriteMs: 'Ghi vào bộ nhớ',
      storageFlushMs: 'Flush bộ nhớ',
      journalMs: 'Ghi journal',
      journalTransactions: 'Số giao dịch journal'
    }
  },
  dropzone: {
    compactAdd: '+ Thêm hoặc kéo thả thêm file',
    promptStrong: 'Kéo thả file vào đây',
    promptTail: ' hoặc bấm để chọn file',
    subtext: 'Gửi ảnh, video, tài liệu không giới hạn dung lượng',
    fileInputAria: 'Chọn file gửi',
    selectedCount: 'Đã chọn {count} {unit}',
    removeFileAria: 'Xóa {name}',
    clearList: 'Xóa danh sách',
    sendNow: 'Gửi {count} {unit} ngay',
    sendFiles: 'Gửi file'
  },
  textShare: {
    newBadge: 'Tin mới',
    copied: 'Đã chép! ✓',
    copy: 'Sao chép',
    copyWithIcon: 'Sao chép 📋',
    title: '⚡ Chia sẻ văn bản & Clipboard',
    charCount: '{count} ký tự',
    inputAria: 'Nội dung tin nhắn cần gửi',
    placeholder: 'Nhập hoặc dán văn bản / liên kết cần gửi trực tiếp...',
    sendAria: 'Gửi văn bản',
    sending: 'Đang gửi...',
    sendButton: '⚡ Bắn văn bản',
    shortcutHint: 'Ctrl+Enter / ⌘+Enter để gửi',
    dismissToastAria: 'Đóng thông báo',
    sendFailedFallback: 'Gửi văn bản thất bại',
    receivedLabel: 'Văn bản vừa nhận:'
  },
  workspace: {
    unpairedAria: 'Khôi phục file tải dở',
    transferAria: 'Lượt gửi file',
    tabsAria: 'Chọn loại nội dung gửi',
    fileTab: '📁 Gửi File',
    textTab: '💬 Gửi Tin nhắn',
    incomingFallbackPeer: 'Thiết bị kia',
    incomingTitle: '{peer} muốn gửi {count} {unit}',
    incomingTotalSize: 'Tổng dung lượng: {size}',
    incomingMore: '+ {count} file khác...',
    mobileSizeWarning:
      '⚠️ Lượt này lớn hơn 500 MB trên trình duyệt không chọn thư mục trực tiếp. Hãy đảm bảo máy còn đủ bộ nhớ trống.',
    acceptChooseDir: 'Chọn thư mục lưu & Nhận',
    acceptDownload: 'Nhận và tải về máy'
  },
  activeCard: {
    defaultFileName: 'Tệp đang truyền',
    waitingSenderResume: '⏳ Đang chờ {peer} chọn lại file...',
    waitingSenderFallback: 'thiết bị gửi',
    pausedBatchHeadline: '⏸ Đang tạm dừng · {done} / {total} file',
    activeBatchSendHeadline: '⬆ Đang gửi · {done} / {total} file',
    activeBatchReceiveHeadline: '⬇ Đang nhận · {done} / {total} file',
    doneSummarySend: '{done}/{total} file đã gửi · {size}',
    doneSummaryReceive: '{done}/{total} file đã nhận · {size}',
    saveFolderNote: 'Lưu tại: {folder}',
    sendProgressAria: 'Tiến trình gửi',
    receiveProgressAria: 'Tiến trình nhận',
    waitingSenderDetail: 'Đã giữ an toàn {bytes}. Tự động tải tiếp ngay khi máy kia chọn lại file.',
    speedDashed: 'Tốc độ: —',
    pausedLabel: 'Đang tạm dừng',
    previewItemAria: 'Xem {name}',
    viewShort: '👁 Xem',
    collapseList: 'Thu gọn danh sách ▴',
    expandList: 'Xem tất cả {count} file ▾',
    previewButton: '👁 Xem trước',
    cancelConfirmAria: 'Xác nhận hủy',
    cancelConfirmTitle: 'Dừng truyền giữa chừng?',
    cancelConfirmDesc:
      'Đã truyền được {percent}%. Bạn có muốn giữ phần đã nhận để tải tiếp lần sau không?',
    cancelKeepPartial: 'Dừng & giữ phần tải dở',
    cancelDiscardAll: 'Hủy và xóa hẳn',
    cancelBack: 'Quay lại',
    resumeBtn: '▶ Tiếp tục',
    pauseBtn: '⏸ Tạm dừng',
    cancelResumeBtn: 'Hủy tải tiếp',
    retrySaveBtn: 'Chọn lại thư mục & lưu',
    resumeQueueBtn: 'Tiếp tục lượt gửi',
    startNewBtn: 'Gửi hoặc nhận lượt mới'
  },
  resumeBanner: {
    badge: '⏳ File tải dở từ lần trước',
    receivedProgress: 'Đã nhận {percent}% ({received} / {total})',
    unpairedHint: '👉 Hãy ghép đôi lại với máy gửi để tải tiếp phần còn lại.',
    continueBtn: 'Tiếp tục tải',
    deleteBtn: 'Xóa',
    remoteBadge: 'ℹ️ Máy kia đang có {count} {unit} tải dở',
    remoteItemMeta: ' · Đã nhận {percent}% — Chờ máy kia bấm Tiếp tục',
    remoteMore: '+ {count} file khác'
  },
  resumePrompt: {
    regionAria: 'Yêu cầu chọn lại file nguồn',
    eyebrow: '🔁 Chọn lại file để gửi tiếp',
    descBeforePct: 'Máy kia đã nhận được ',
    descMiddle:
      ' từ lần trước. Bạn chỉ cần chọn lại đúng file này — hệ thống sẽ tự kiểm tra và gửi tiếp ',
    descRemaining: '{percent}% còn lại',
    checking: 'Đang kiểm tra file để tiếp tục...',
    pickButton: '📂 Bấm để chọn lại “{name}”',
    dropHint: 'Hoặc kéo thả file vào đây · Tự động gửi tiếp ngay sau khi chọn',
    inputAria: 'Chọn lại file để gửi tiếp',
    cancelResume: 'Không tiếp tục'
  },
  mediaPreview: {
    closeButton: '✕ Đóng',
    unsupported: 'Định dạng file này không hỗ trợ xem trước trực tiếp.',
    tooLarge: 'File văn bản quá lớn để xem trước (> 1 MB).',
    readFailed: 'Không thể đọc nội dung tệp văn bản này.',
    downloadFallback: 'Tải file xuống'
  },
  errorBoundary: {
    sectionTitle: 'Không thể hiển thị phần này',
    sectionDescription: 'Đã xảy ra lỗi giao diện ngoài ý muốn. Lượt truyền đang chạy vẫn được giữ.',
    reloadSection: 'Tải lại phần này',
    reloadPageHint: 'Vẫn không thể tải phần này. Hãy thử tải lại trang.',
    rootTitle: 'Đã xảy ra sự cố',
    rootDescription: 'PeerDrop gặp lỗi giao diện ngoài ý muốn.',
    reloadApp: 'Tải lại ứng dụng'
  },
  progress: {
    technicalStages: {
      idle: 'Chưa chọn file',
      preparing: 'Đang chuẩn bị và tính SHA-256',
      'awaiting-consent': 'Chờ đồng ý',
      transferring: 'Đang truyền',
      recovering: 'Đang kiểm tra dữ liệu để tiếp tục',
      paused: 'Đã tạm dừng',
      verifying: 'Đang xác minh toàn bộ file',
      verified: 'Đã xác minh',
      exporting: 'Đang xuất file',
      'export-pending': 'Chờ xác nhận đã lưu',
      saved: 'Đã lưu',
      cancelled: 'Đã dừng',
      failed: 'Truyền file thất bại'
    },
    userSenderStages: {
      idle: 'Sẵn sàng',
      preparing: 'Đang chuẩn bị file...',
      'awaiting-consent': 'Đang chờ máy kia xác nhận...',
      transferring: 'Đang gửi',
      recovering: 'Đang kết nối lại...',
      paused: 'Đang tạm dừng',
      verifying: 'Đang hoàn tất phía người nhận...',
      verified: 'Đang hoàn tất phía người nhận...',
      exporting: 'Đang hoàn tất phía người nhận...',
      'export-pending': 'Đang hoàn tất phía người nhận...',
      saved: 'Đã gửi xong',
      cancelled: 'Đã hủy',
      failed: 'Gián đoạn'
    },
    userReceiverStages: {
      idle: 'Sẵn sàng',
      preparing: 'Đang chuẩn bị nhận...',
      'awaiting-consent': 'Đang chờ chọn nơi lưu...',
      transferring: 'Đang nhận',
      recovering: 'Đang chuẩn bị tải tiếp...',
      paused: 'Đang tạm dừng',
      verifying: 'Đang hoàn tất & lưu file...',
      verified: 'Đang hoàn tất & lưu file...',
      exporting: 'Đang hoàn tất & lưu file...',
      'export-pending': 'Đang hoàn tất & lưu file...',
      saved: 'Đã lưu',
      cancelled: 'Đã hủy',
      failed: 'Gián đoạn'
    },
    etaSeconds: 'Còn khoảng {seconds} giây',
    etaMinutes: 'Còn khoảng {minutes} phút',
    etaMinutesSeconds: 'Còn khoảng {minutes} phút {seconds} giây',
    etaTechnicalSeconds: 'Khoảng {seconds} giây'
  },
  batchUi: {
    stagesReceiver: {
      authorizing: 'Đang chuẩn bị nhận...',
      'awaiting-consent': 'Đang chờ chọn nơi lưu...',
      'choosing-directory': 'Đang chọn nơi lưu...',
      transferring: 'Đang nhận',
      stopped: 'Đang tạm dừng',
      done: 'Đã nhận xong toàn bộ',
      cancelled: 'Đã hủy',
      rejected: 'Lượt truyền đã kết thúc'
    },
    stagesSender: {
      authorizing: 'Đang chuẩn bị file...',
      'awaiting-consent': 'Đang chờ máy kia xác nhận...',
      'choosing-directory': 'Đang chờ máy kia xác nhận...',
      transferring: 'Đang gửi',
      stopped: 'Đang tạm dừng',
      done: 'Đã gửi xong toàn bộ',
      cancelled: 'Đã hủy',
      rejected: 'Lượt truyền đã kết thúc'
    },
    itemsReceiver: {
      queued: 'Đang chờ',
      transferring: 'Đang nhận',
      verified: 'Đang hoàn tất...',
      saving: 'Đang lưu...',
      saved: 'Đã lưu',
      failed: 'Gián đoạn'
    },
    itemsSender: {
      queued: 'Đang chờ',
      transferring: 'Đang gửi',
      verified: 'Đã gửi',
      saving: 'Đã gửi',
      saved: 'Đã gửi',
      failed: 'Gián đoạn'
    },
    rootFolder: 'Thư mục gốc ổ đĩa (\\)'
  },
  errors: {
    defaultMessage:
      'Không thể hoàn tất thao tác. Hãy kiểm tra kết nối hoặc dung lượng máy rồi thử lại.',
    codes: {
      CONTROL_UNAVAILABLE:
        'Kết nối điều phối tạm gián đoạn. File đang gửi vẫn có thể hoàn tất nếu 2 máy còn nối trực tiếp.',
      DIRECTORY_PICKER_UNSUPPORTED: 'Trình duyệt không hỗ trợ chọn thư mục ở địa chỉ này.',
      DIRECTORY_PERMISSION_DENIED:
        'Trình duyệt chưa được cấp quyền lưu vào thư mục này. Hãy chọn lại thư mục khác.',
      EXPORT_PERMISSION_DENIED:
        'Không thể ghi file vào thư mục đã chọn. Dữ liệu đã tải vẫn được giữ an toàn.',
      EXPORT_QUOTA_EXCEEDED:
        'Thư mục lưu đã hết dung lượng trống. Dữ liệu đã tải vẫn được giữ an toàn.',
      PARTIAL_FILE_MISSING: 'Dữ liệu tải dở không còn trên trình duyệt nên không thể tải tiếp.',
      PARTIAL_NOT_FOUND: 'Dữ liệu tải dở không còn trên trình duyệt nên không thể tải tiếp.',
      STORAGE_LOCKED: 'Một tab khác đang giữ file này. Hãy đóng tab đó rồi thử lại.',
      STORAGE_QUOTA_EXCEEDED:
        'Trình duyệt đã hết dung lượng lưu trữ tạm. Hãy giải phóng dung lượng rồi thử lại.',
      STORAGE_UNSUPPORTED: 'Trình duyệt hiện tại không hỗ trợ lưu file tải dở an toàn.',
      STORAGE_CLOSED: 'Bộ nhớ tạm của trình duyệt đã bị đóng. Hãy tải lại trang rồi thử lại.',
      STORAGE_INTERRUPTED:
        'Quá trình lưu dữ liệu tạm bị gián đoạn. Phần đã lưu vẫn được giữ lại để tiếp tục sau.',
      STORAGE_WORKER_FAILED:
        'Trình xử lý lưu trữ của trình duyệt gặp sự cố. Hãy tải lại trang rồi thử lại.',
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
      CHANNEL_CLOSED:
        'Kết nối giữa hai thiết bị tạm thời bị ngắt. Phần dữ liệu đã truyền vẫn được giữ an toàn.',
      PEER_OFFLINE: 'Thiết bị kia đã ngắt kết nối hoặc ngoại tuyến.',
      FILE_INTERRUPTED:
        'Quá trình truyền file bị gián đoạn. Phần đã tải được giữ lại để tiếp tục sau.',
      FILE_START_FAILED: 'Không thể bắt đầu gửi file. Hãy kiểm tra kết nối giữa hai máy.',
      EXPORT_FAILED: 'Không thể lưu file vào thư mục đích.',
      RELAY_LIMIT_EXCEEDED:
        'Tổng dung lượng vượt quá giới hạn 300 MB khi truyền qua mạng từ xa (máy chủ trung gian). Hãy nối cùng mạng Wi-Fi hoặc chia nhỏ file.',
      RELAY_NOT_ALLOWED: 'Không cho phép truyền qua máy chủ trung gian.',
      PERMIT_INVALID: 'Phiên cấp quyền không hợp lệ hoặc đồng hồ thiết bị bị lệch giờ.',
      PERMIT_MISSING: 'Thiếu xác thực từ máy chủ. Hãy thử lại.',
      BATCH_OFFER_FAILED: 'Không thể gửi yêu cầu truyền file. Hãy kiểm tra kết nối.',
      BATCH_FAILED: 'Quá trình truyền gặp sự cố. Hãy thử lại.',
      PEER_UNAVAILABLE: 'Thiết bị kia không phản hồi. Hãy kiểm tra kết nối.',
      PROTOCOL_UNSUPPORTED:
        'Hai máy đang dùng phiên bản khác nhau. Hãy tải lại trang trên cả hai thiết bị.',
      PEER_CANCELLED: 'Thiết bị kia đã hủy lượt truyền.',
      DISK_BUSY: 'Bộ nhớ hoặc thư mục lưu đang bận xử lý file trước. Hãy thử lại sau giây lát.',
      DIRECTORY_PICK_FAILED: 'Không thể chọn thư mục lưu. Hãy thử chọn lại thư mục khác.'
    },
    sourceMismatchSameName:
      'File "{wrongFileName}" có cùng tên nhưng nội dung hoặc thông tin không khớp với bản gốc "{expectedName}" ({expectedSize}). Hãy chọn lại đúng file ban đầu.',
    sourceMismatchDifferentName:
      'File vừa chọn không khớp với bản gốc. Bạn vừa chọn "{wrongFileName}", nhưng máy kia cần "{expectedName}" ({expectedSize}).',
    sourceMismatchExpectedOnly:
      'File vừa chọn không khớp với bản gốc. Máy kia cần "{expectedName}" ({expectedSize}).',
    sourceMismatchGeneric: 'File vừa chọn không khớp với bản gốc. Hãy chọn lại đúng file ban đầu.'
  }
};
