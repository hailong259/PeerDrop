# PeerDrop Focused Transfer UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans for inline execution. Use checkboxes to record verified steps.

**Goal:** Đặt nhập mã cạnh camera QR và dành màn hình chính cho ghép đôi, gửi nhận file và tiếp tục file nhận dở.

**Architecture:** PairingPanel dùng chung đường gửi yêu cầu cho mã, link và camera. BatchTransferPanel chứa tiến trình và khôi phục, dùng danh sách OPFS cho nút tiếp tục và quản lý thu gọn. DiagnosticsPanel xuất hiện cạnh lỗi kết nối.

**Tech Stack:** React, TypeScript, Vitest, Playwright.

**Spec:** [Giao diện tập trung vào gửi nhận file](../specs/2026-11-18-peerdrop-focused-transfer-ui-design.md).

## Ràng buộc

- Mã 5 ký tự theo bộ ký tự hiện có. Chủ phiên duyệt yêu cầu từ cả ba đường tham gia.
- Hiện **Tiếp tục file chưa hoàn tất** khi có bản nhận dở. Luồng tiếp tục chọn thư mục và xác minh nguồn, checkpoint và file đầu ra.
- Các gate dùng automation với Chromium desktop và mobile mô phỏng, ảnh QR mô phỏng và directory handle sandbox.

## Review Focus

1. Mã sai định dạng hoặc Enter khi chưa sẵn sàng không gửi yêu cầu. Mã hợp lệ đã hết hạn cho phép sửa và thử lại.
2. Gửi mã khi camera chờ quyền chỉ tạo một yêu cầu và giải phóng luồng camera trả về muộn.
3. Chọn đúng một trong nhiều bản nhận dở sau reload. Luồng báo lỗi khi dữ liệu bị xóa ở tab khác và cho thử lại khi hủy chọn thư mục.
4. Giữ kết quả khi tiến trình và thao tác tạm dừng, dừng, lưu lỗi hoặc signaling gián đoạn chuyển vào khung chính.
5. Chẩn đoán chỉ mở cạnh lỗi kết nối, lọc dữ liệu xuất và dừng polling khi đóng.

## Task 1 · Mã thủ công

**Files:** `src/web/src/features/pairing/{invitation-link.ts,invitation-link.test.ts,PairingPanel.tsx}`, `src/web/src/app.css` và `src/web/tests/e2e/focused-transfer-ui.spec.ts`.

- [x] Thêm ca E2E hai lựa chọn, mã sai, mã hết hạn và gửi Enter khi dán mã chữ thường. Chạy để thấy thiếu ô mã. Thêm unit cho `normalizePairingCode(value: string): string | null`.
- [x] Nối form vào `join` hiện có. Hủy camera khi gửi mã hợp lệ và đặt lỗi mã cạnh form.

## Task 2 · Khung gửi nhận và khôi phục

**Files:** `src/web/src/App.tsx`, `src/web/src/features/transfer/{BatchTransferPanel.tsx,TransferPanel.tsx}`, `src/web/src/features/storage/HistoryPanel.tsx`, `src/web/src/features/connection/DiagnosticsPanel.tsx`, CSS, E2E và local runbook.

- [x] Thêm E2E màn hình trống, tiến trình trong khung gửi nhận, và chọn đúng file trong hai file nhận dở. Thêm assertion **Chi tiết lỗi** vào ca lỗi ICE. Chạy RED giao diện.
- [x] Gộp tiến trình, lỗi lưu và khôi phục trong khung gửi nhận. Thêm quản lý cục bộ thu gọn và gắn chẩn đoán vào thông báo lỗi. Giữ luồng engine, lưu, hash và checkpoint hiện có.
- [x] Đổi các điểm vào E2E cũ sang nút khôi phục và mục quản lý. Giữ test nguồn, hash, lưu phần đã nhận, redaction và dừng polling.
- [x] Chạy typecheck, unit, `scripts/Test-Local.ps1 -Layer All` và `scripts/Test-Compose.ps1` lần lượt. Rà soát diff và ghi lại bằng chứng.
