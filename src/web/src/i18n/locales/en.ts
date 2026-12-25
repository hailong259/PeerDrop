import type { TranslationDictionary } from '../types';

export const en: TranslationDictionary = {
  common: {
    understood: 'Got it',
    close: 'Close',
    cancel: 'Cancel',
    reject: 'Decline',
    accept: 'Accept',
    remove: 'Remove',
    retry: 'Retry',
    preview: 'Preview',
    loading: 'Loading…',
    unknownError: 'Something went wrong. Please check your connection and try again.',
    languageToggleAria: 'Switch language',
    languageCode: 'EN'
  },
  app: {
    subtitle: 'Direct peer-to-peer transfer • E2E encrypted',
    defaultDeviceLabel: 'My Device',
    renameDeviceTitle: 'Click to rename your device',
    renameDeviceInputAria: 'Edit device name',
    saveDeviceNameAria: 'Save device name',
    installApp: '📲 Install app',
    installAppTitle: 'Install PeerDrop as an app',
    installAppAria: 'Install PeerDrop app',
    themeToggleAria: 'Switch color theme',
    themes: {
      system: '🌓 Auto',
      dark: '🌙 Dark',
      light: '☀️ Light'
    },
    standbyTitle: 'Direct File Transfer Workspace',
    standbyDescription:
      'Pair with another device above to send and receive files directly over WebRTC at full local network speed.',
    standbyTags: {
      direct: '⚡ Zero server storage',
      encrypted: '🔒 E2E encrypted',
      unlimited: '📁 No file size limit',
      autoCleanup: '🧹 Auto temp cleanup'
    },
    footerNotice: 'Keep this page open while transferring · Direct P2P without server storage',
    footerDiagnosticsLabel: 'Connection details',
    autoResumedNotice: 'Connection restored — resuming automatically from {percent}%'
  },
  inAppBanner: {
    messagePrefix:
      'You are opening PeerDrop inside an in-app browser (Zalo, Facebook, etc.). WebRTC and file saving may be restricted. Tap ',
    menuHint: '•••',
    openInBrowser: 'Open in Browser',
    closeAria: 'Dismiss warning'
  },
  pairing: {
    regionAria: 'Device pairing',
    phases: {
      idle: 'Ready to pair',
      inviting: 'Waiting for peer',
      pending: 'Waiting for host approval',
      paired: 'Paired',
      closed: 'Session closed'
    },
    controlConnected: 'Signaling connected',
    controlDisconnected: 'Signaling disconnected',
    webrtcUnsupported: 'This browser does not support WebRTC DataChannels required for transfers.',
    retryInvite: 'Retry invitation',
    retryConnection: 'Reconnect',
    resetControl: 'Start new pairing session',
    resetControlBusyNote:
      'Current file can still finish. You can start a new session once it completes or the direct link closes.',
    inviteTitle: 'Invite Device',
    inviteSubtitle: 'Generate a code or QR link to invite another device.',
    qrZoomAria: 'Enlarge QR code',
    qrZoomHint: '🔍 Enlarge',
    qrImgAlt: 'Invitation QR code',
    invitationLink: 'Invitation link',
    copyCode: '📋 Copy code',
    copyLink: '🔗 Copy link',
    expiresAt: 'Expires at {time}',
    refreshCode: 'Refresh code',
    quickPairTitle: 'Quick pair',
    quickPairBadgeOn: 'Auto-approve',
    quickPairBadgeOff: 'Ask first',
    quickPairDescOn: 'Peers join immediately when entering the code or scanning QR.',
    quickPairDescOff: 'Host must click Accept before pairing completes.',
    createSession: 'Create Session',
    joinTitle: 'Join',
    deviceLabel: 'Device name',
    deviceLabelPlaceholder: 'e.g. Personal Laptop',
    manualCodeLabel: 'Enter 5-character code',
    manualCodePlaceholder: 'e.g. ABC12',
    joinSubmit: 'Join',
    cancelScan: 'Cancel scan',
    scanQrButton: 'Scan QR with camera',
    cameraAria: 'QR scanner camera',
    scannerTitle: 'Scan pairing QR',
    scannerSubtitle: 'Point your camera at the QR code on the other device',
    cameraPermissionPending:
      'Waiting for camera permission. You can also enter the 5-character code above.',
    cameraStarting: 'Starting camera…',
    scannerGuide: 'Align the QR code inside the frame',
    qrInvalidContinue:
      'This QR code is not a PeerDrop invitation for this address — keep scanning to try another.',
    switchToManual: 'Enter 5-character code instead',
    escToCloseHint: 'Press Esc to close',
    expandScannerAria: 'Expand scanner to fullscreen',
    collapseScannerAria: 'Collapse scanner sheet',
    cameraHints: {
      permission: 'Camera access was denied in browser settings.',
      notFound: 'No usable camera was detected on this device.',
      inUse: 'Camera is currently in use by another app or tab.'
    },
    qrDialogAria: 'Pairing QR code',
    qrDialogImgAlt: 'Enlarged pairing QR code',
    qrDialogCodeLabel: 'Pairing code:',
    qrDialogHint: 'Scan this code with your phone camera or a QR scanner',
    pendingTitle: 'Waiting for approval',
    pendingDescPrefix: 'Verify request code ',
    pendingDescSuffix: ' on the host device.',
    guestFallbackName: 'Guest device',
    requestCodeLabel: 'Request code:',
    approve: 'Accept',
    requestFallbackError: 'Could not complete the request. Please try again.',
    errors: {
      INVITATION_INVALID: 'Invitation code is invalid or expired. Please check the latest code.',
      OWNER_REJECTED: 'The host declined the pairing request.',
      INVITATION_REFRESHED: 'The host refreshed the code. Enter the new code or scan the new QR.',
      SESSION_PAIRED: 'This session is already paired with another device.',
      OWNER_CLOSED: 'The host closed this invitation.',
      REQUEST_EXPIRED: 'Pairing request expired. Please send a new request.',
      PAIRING_RATE_LIMITED: 'Too many attempts. Please wait a minute and try again.',
      PENDING_CAPACITY: 'Too many pending requests. Please try again shortly.',
      ACTOR_CAPACITY: 'Server reached active device capacity. Please try again shortly.',
      SESSION_CAPACITY: 'Server reached active session capacity. Please try again shortly.',
      SIGNALING_UNAVAILABLE: 'Unable to reach the signaling server. Please retry.',
      NETWORK_ERROR: 'Lost connection to the signaling server. Please reconnect.',
      SESSION_EXPIRED: 'Signaling session expired. Pair again when starting a new transfer.',
      CREDENTIAL_EXPIRED: 'Browser session expired. Please reconnect.',
      CREDENTIAL_ROTATED: 'Session credentials refreshed. Reconnecting...',
      CONNECTION_REPLACED: 'Another tab took over this browser signaling session.',
      SELF_JOIN: 'This code belongs to your own device. Use the code or QR from the other device.',
      QR_INVITATION_INVALID:
        'This QR code does not contain a valid PeerDrop invitation for this origin.',
      CAMERA_UNAVAILABLE:
        'Could not open the camera here. Enter the code manually or open the link with your device camera app.',
      DEVICE_LABEL_TOO_LONG: 'Device name must be 64 characters or fewer.',
      CSRF_REJECTED: 'Request authentication failed. Reload the page and try again.',
      HOST_REJECTED: 'Access host does not match server PublicOrigin configuration.',
      ORIGIN_REJECTED: 'Invalid request origin. Check the URL in the address bar.'
    }
  },
  connection: {
    cardAria: 'Direct connection',
    defaultPeerName: 'Paired Device',
    states: {
      idle: 'Preparing connection',
      negotiating: 'Connecting',
      connected: 'Ready',
      recovering: 'Restoring connection',
      failed: 'Direct connection failed. Check your network and try again.',
      closed: 'Connection closed'
    },
    transferring: 'Transferring data',
    recoveringCountdown: 'Waiting to reconnect... ({seconds}s)',
    routes: {
      LAN: 'Same-network Wi-Fi',
      P2P: 'Internet P2P',
      TURN: 'Via TURN relay (max 300 MB)'
    },
    turnRelayNotice:
      'This connection goes through a relay server (TURN), so it is slower and limited to {limit} per file. The Wi‑Fi network may be blocking direct connections between devices.',
    closeSession: 'Close session',
    disconnect: 'Disconnect',
    disconnectAria: 'Disconnect from peer',
    retryDirect: 'Retry direct connection'
  },
  diagnostics: {
    defaultSummary: 'Error details',
    privacyNote:
      'Only the counters listed below are exported when you download diagnostics. Generated locally on your device.',
    connectionState: 'Connection state',
    iceState: 'ICE state',
    candidateTypes: 'Local / remote candidate',
    protocolRtt: 'Protocol / RTT',
    engineBuffer: 'Engine buffer / unacked bytes',
    stageDuration: 'Time in current stage',
    secondsSuffix: 's',
    noData: 'No data',
    scopeViolation: 'Relay candidate detected; this path exceeds the configured STUN-only policy.',
    downloadButton: 'Download diagnostics',
    timing: {
      title: 'Transfer timing',
      note: 'Stage times add up work that can overlap, so they may exceed the elapsed time. This section is not included in the download.',
      throughput: 'Speed',
      perSecondSuffix: '/s',
      elapsed: 'Elapsed',
      sourceReadMs: 'Reading source file',
      blockHashMs: 'Hashing blocks',
      sendWaitMs: 'Waiting to send',
      creditWaitMs: 'Waiting for credit',
      commitMs: 'Receiver commit',
      storageHashMs: 'Storage hashing',
      storageWriteMs: 'Storage write',
      storageFlushMs: 'Storage flush',
      journalMs: 'Journal write',
      journalTransactions: 'Journal transactions'
    }
  },
  dropzone: {
    compactAdd: '+ Add or drop more files',
    promptStrong: 'Drop files here',
    promptTail: ' or click to browse',
    subtext: 'Send photos, videos, and documents with no size limit',
    fileInputAria: 'Choose files to send',
    selectedCount: '{count} {unit} selected',
    removeFileAria: 'Remove {name}',
    clearList: 'Clear list',
    sendNow: 'Send {count} {unit} now',
    sendFiles: 'Send files'
  },
  textShare: {
    newBadge: 'New message',
    copied: 'Copied! ✓',
    copy: 'Copy',
    copyWithIcon: 'Copy 📋',
    title: '⚡ Text & Clipboard Share',
    charCount: '{count} chars',
    inputAria: 'Message text to send',
    placeholder: 'Type or paste text / link to send directly...',
    sendAria: 'Send text',
    sending: 'Sending...',
    sendButton: '⚡ Send Text',
    shortcutHint: 'Ctrl+Enter / ⌘+Enter to send',
    dismissToastAria: 'Dismiss message',
    sendFailedFallback: 'Failed to send text',
    receivedLabel: 'Last received text:'
  },
  workspace: {
    unpairedAria: 'Resume incomplete files',
    transferAria: 'File transfer',
    tabsAria: 'Choose content type to send',
    fileTab: '📁 Send Files',
    textTab: '💬 Send Message',
    incomingFallbackPeer: 'Remote peer',
    incomingTitle: '{peer} wants to send {count} {unit}',
    incomingTotalSize: 'Total size: {size}',
    incomingMore: '+ {count} more files...',
    mobileSizeWarning:
      '⚠️ This batch exceeds 500 MB in a browser without direct folder streaming. Ensure enough free storage.',
    acceptChooseDir: 'Choose Save Folder & Accept',
    acceptDownload: 'Accept & Download'
  },
  activeCard: {
    defaultFileName: 'Active file',
    waitingSenderResume: '⏳ Waiting for {peer} to re-select file...',
    waitingSenderFallback: 'sender',
    pausedBatchHeadline: '⏸ Paused · {done} / {total} files',
    activeBatchSendHeadline: '⬆ Sending · {done} / {total} files',
    activeBatchReceiveHeadline: '⬇ Receiving · {done} / {total} files',
    doneSummarySend: '{done}/{total} files sent · {size}',
    doneSummaryReceive: '{done}/{total} files received · {size}',
    saveFolderNote: 'Save folder: {folder}',
    sendProgressAria: 'Send progress',
    receiveProgressAria: 'Receive progress',
    waitingSenderDetail:
      '{bytes} safely kept. Download resumes automatically once the sender re-selects the file.',
    speedDashed: 'Speed: —',
    pausedLabel: 'Paused',
    previewItemAria: 'Preview {name}',
    viewShort: '👁 View',
    collapseList: 'Show less ▴',
    expandList: 'View all {count} files ▾',
    previewButton: '👁 Preview',
    cancelConfirmAria: 'Confirm cancel',
    cancelConfirmTitle: 'Stop transfer mid-way?',
    cancelConfirmDesc: '{percent}% transferred. Keep the received portion to resume later?',
    cancelKeepPartial: 'Stop & keep partial',
    cancelDiscardAll: 'Cancel & delete all',
    cancelBack: 'Go back',
    resumeBtn: '▶ Resume',
    pauseBtn: '⏸ Pause',
    cancelResumeBtn: 'Cancel resume',
    retrySaveBtn: 'Choose folder & save again',
    resumeQueueBtn: 'Resume batch queue',
    startNewBtn: 'Start new transfer'
  },
  resumeBanner: {
    badge: '⏳ Incomplete file from previous session',
    receivedProgress: 'Received {percent}% ({received} / {total})',
    unpairedHint: '👉 Pair again with the sender to continue the remaining transfer.',
    continueBtn: 'Resume download',
    deleteBtn: 'Delete',
    remoteBadge: 'ℹ️ Peer has {count} incomplete {unit}',
    remoteItemMeta: ' · Received {percent}% — Waiting for peer to click Resume',
    remoteMore: '+ {count} more files'
  },
  resumePrompt: {
    regionAria: 'Request to re-select source file',
    eyebrow: '🔁 Re-select file to resume sending',
    descBeforePct: 'The receiver already kept ',
    descMiddle: ' from earlier. Re-select this exact file — PeerDrop will verify it and send the ',
    descRemaining: 'remaining {percent}%',
    checking: 'Verifying file to resume...',
    pickButton: '📂 Click to re-select “{name}”',
    dropHint: 'Or drop the file here · Resumes automatically once selected',
    inputAria: 'Re-select file to resume sending',
    cancelResume: 'Decline resume'
  },
  mediaPreview: {
    closeButton: '✕ Close',
    unsupported: 'Direct preview is not supported for this file format.',
    tooLarge: 'This text file is too large to preview (> 1 MB).',
    readFailed: 'Could not read this text file.',
    downloadFallback: 'Download file'
  },
  errorBoundary: {
    sectionTitle: 'This section could not be displayed',
    sectionDescription: 'An unexpected interface error occurred. Active transfers keep running.',
    reloadSection: 'Reload section',
    reloadPageHint: 'Still could not load this section. Try reloading the page.',
    rootTitle: 'Something went wrong',
    rootDescription: 'PeerDrop ran into an unexpected interface error.',
    reloadApp: 'Reload app'
  },
  progress: {
    technicalStages: {
      idle: 'No file selected',
      preparing: 'Preparing & hashing SHA-256',
      'awaiting-consent': 'Waiting for consent',
      transferring: 'Transferring',
      recovering: 'Checking partial data to resume',
      paused: 'Paused',
      verifying: 'Verifying full file',
      verified: 'Verified',
      exporting: 'Saving file',
      'export-pending': 'Waiting for save confirmation',
      saved: 'Saved',
      cancelled: 'Stopped',
      failed: 'Transfer failed'
    },
    userSenderStages: {
      idle: 'Ready',
      preparing: 'Preparing file...',
      'awaiting-consent': 'Waiting for peer confirmation...',
      transferring: 'Sending',
      recovering: 'Reconnecting...',
      paused: 'Paused',
      verifying: 'Finalizing on receiver...',
      verified: 'Finalizing on receiver...',
      exporting: 'Finalizing on receiver...',
      'export-pending': 'Finalizing on receiver...',
      saved: 'Sent',
      cancelled: 'Cancelled',
      failed: 'Interrupted'
    },
    userReceiverStages: {
      idle: 'Ready',
      preparing: 'Preparing to receive...',
      'awaiting-consent': 'Waiting for save folder...',
      transferring: 'Receiving',
      recovering: 'Preparing to resume...',
      paused: 'Paused',
      verifying: 'Finalizing & saving file...',
      verified: 'Finalizing & saving file...',
      exporting: 'Finalizing & saving file...',
      'export-pending': 'Finalizing & saving file...',
      saved: 'Saved',
      cancelled: 'Cancelled',
      failed: 'Interrupted'
    },
    etaSeconds: '~{seconds}s left',
    etaMinutes: '~{minutes}m left',
    etaMinutesSeconds: '~{minutes}m {seconds}s left',
    etaTechnicalSeconds: '~{seconds}s'
  },
  batchUi: {
    stagesReceiver: {
      authorizing: 'Preparing to receive...',
      'awaiting-consent': 'Waiting for save folder...',
      'choosing-directory': 'Choosing save folder...',
      transferring: 'Receiving',
      stopped: 'Paused',
      done: 'All files received',
      cancelled: 'Cancelled',
      rejected: 'Transfer ended'
    },
    stagesSender: {
      authorizing: 'Preparing files...',
      'awaiting-consent': 'Waiting for peer confirmation...',
      'choosing-directory': 'Waiting for peer confirmation...',
      transferring: 'Sending',
      stopped: 'Paused',
      done: 'All files sent',
      cancelled: 'Cancelled',
      rejected: 'Transfer ended'
    },
    itemsReceiver: {
      queued: 'Queued',
      transferring: 'Receiving',
      verified: 'Finalizing...',
      saving: 'Saving...',
      saved: 'Saved',
      failed: 'Interrupted'
    },
    itemsSender: {
      queued: 'Queued',
      transferring: 'Sending',
      verified: 'Sent',
      saving: 'Sent',
      saved: 'Sent',
      failed: 'Interrupted'
    },
    rootFolder: 'Drive root (\\)'
  },
  errors: {
    defaultMessage:
      'Could not complete the operation. Check your connection or free storage and try again.',
    codes: {
      CONTROL_UNAVAILABLE:
        'Signaling connection interrupted. An active file can still finish over the direct channel.',
      DIRECTORY_PICKER_UNSUPPORTED:
        'This browser does not support picking a writable folder at this origin.',
      DIRECTORY_PERMISSION_DENIED:
        'Write permission to this folder was denied. Please choose another folder.',
      EXPORT_PERMISSION_DENIED:
        'Cannot write to the selected folder. Verified data is safely kept.',
      EXPORT_QUOTA_EXCEEDED:
        'Destination folder is out of disk space. Verified data is safely kept.',
      PARTIAL_FILE_MISSING: 'Partial data is no longer in browser storage and cannot be resumed.',
      PARTIAL_NOT_FOUND: 'Partial data is no longer in browser storage and cannot be resumed.',
      STORAGE_LOCKED: 'Another tab is holding this file. Close that tab and try again.',
      STORAGE_QUOTA_EXCEEDED: 'Browser temporary storage is full. Free up space and try again.',
      STORAGE_UNSUPPORTED:
        'This browser does not support durable storage required for safe resume.',
      STORAGE_CLOSED: 'Browser temporary storage was closed. Reload the page and try again.',
      STORAGE_INTERRUPTED:
        'Saving temporary data was interrupted. Safely written progress is kept for resume.',
      STORAGE_WORKER_FAILED:
        'Browser storage worker encountered an error. Reload the page and try again.',
      TRANSFER_BUSY: 'Another file transfer is active. Wait for it to finish first.',
      CURRENT_FILE_RESUME_REQUIRED: 'Resume the interrupted file before sending a new one.',
      MANIFEST_MISMATCH: 'File metadata does not match the previous transfer.',
      CHECKPOINT_INVALID: 'Saved checkpoint is invalid and cannot be resumed.',
      RESUME_FAILED: 'Could not resume the transfer. Try again or start a new transfer.',
      RESUME_UNSUPPORTED: 'This browser or the remote peer does not support resuming this file.',
      RESUME_NOT_REQUESTED: 'The remote peer has not requested resuming this file.',
      FILE_HASH_MISMATCH: 'Received file failed SHA-256 verification. Please try sending again.',
      FILE_SIZE_MISMATCH: 'Received file size does not match the original file.',
      SOURCE_TRUNCATED: 'The source file changed or was truncated while sending.',
      BATCH_EXPIRED: 'Timed out waiting for peer confirmation.',
      USER_REJECTED: 'The remote peer declined the transfer.',
      BATCH_BUSY: 'Another batch transfer is already running.',
      SIMULTANEOUS_OFFER: 'Handling an incoming batch offer from the host.',
      BATCH_FILE_LIMIT: 'Each batch can include at most 1,024 files.',
      BATCH_NO_VALID_FILES:
        'No valid files to send (empty 0-byte or unreadable cloud placeholder files).',
      CONTROL_TOO_LARGE: 'File list is too large for a single batch. Split into smaller batches.',
      CHANNEL_CLOSED:
        'The direct connection dropped temporarily. Safely transferred data is preserved.',
      PEER_OFFLINE: 'The remote peer disconnected or is offline.',
      FILE_INTERRUPTED: 'Transfer was interrupted. Safely written progress is kept for resume.',
      FILE_START_FAILED: 'Could not start sending file. Check the connection between devices.',
      EXPORT_FAILED: 'Could not save the file to the destination folder.',
      RELAY_LIMIT_EXCEEDED:
        'Total size exceeds the 300 MB limit over TURN relay. Connect on the same Wi-Fi or send smaller files.',
      RELAY_NOT_ALLOWED: 'TURN relay connections are not permitted by server policy.',
      PERMIT_INVALID: 'Transfer permit is invalid or device clocks are skewed.',
      PERMIT_MISSING: 'Missing transfer permit from signaling server. Please retry.',
      BATCH_OFFER_FAILED: 'Could not send batch offer. Check your connection.',
      BATCH_FAILED: 'Transfer encountered an error. Please try again.',
      PEER_UNAVAILABLE: 'The remote peer did not respond. Check your connection.',
      PROTOCOL_UNSUPPORTED:
        'Both peers are running incompatible versions. Reload PeerDrop on both devices.',
      PEER_CANCELLED: 'The remote peer cancelled the transfer.',
      DISK_BUSY: 'Storage or destination folder is busy finishing a previous file. Retry shortly.',
      DIRECTORY_PICK_FAILED: 'Could not open folder picker. Please choose another folder.'
    },
    sourceMismatchSameName:
      'File "{wrongFileName}" has the same name, but its content does not match the original "{expectedName}" ({expectedSize}). Select the exact original file.',
    sourceMismatchDifferentName:
      'Selected file does not match the original. You picked "{wrongFileName}", while the peer expects "{expectedName}" ({expectedSize}).',
    sourceMismatchExpectedOnly:
      'Selected file does not match the original. The peer expects "{expectedName}" ({expectedSize}).',
    sourceMismatchGeneric:
      'Selected file does not match the original. Please pick the exact original file.'
  }
};
