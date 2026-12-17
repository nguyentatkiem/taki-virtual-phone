# ADR-001: Kiến trúc monorepo TypeScript, SQLite cục bộ và ranh giới xử lý

- **Ngày:** 2026-12-17
- **Trạng thái:** Đã phê duyệt và triển khai

## Bối cảnh
TAKI Virtual Phone cần chạy ổn định trên Mac M4 RAM 48 GB với tối thiểu hai máy ảo Android ARM64 độc lập, đồng thời mở rộng được sang giao diện Web và cụm nhiều Worker Linux mà không phải viết lại giao thức.

## Quyết định
1. **Monorepo TypeScript dùng pnpm workspace** gồm `@taki/contracts`, `@taki/providers`, `@taki/control`, `@taki/worker`, `@taki/web`, `@taki/desktop`.
2. **Tách Control Plane và Worker**: Control Plane quản lý trạng thái bền vững, quyền giữ máy (`control_leases`), cấp phát cổng (`resource_leases`), sự kiện có `seq` đơn điệu và nhật ký kiểm toán. Worker chỉ thực thi lệnh trên máy chủ gắn thiết bị thật và xác thực qua `x-worker-token`.
3. **Lưu bền vững bằng `node:sqlite` (Node 24 built-in)** cho triển khai đơn máy (không cần biên dịch native addon trên macOS ARM64), đi kèm migration phiên bản và bản SQL PostgreSQL cho cụm nhiều worker.
4. **Bảo mật mặc định**:
   - Control Plane và Worker chỉ lắng nghe trên `127.0.0.1`.
   - Mật khẩu proxy lưu trong macOS Keychain (dự phòng AES-256-GCM 0600), không ghi vào DB, log hay dòng lệnh.
   - AI từ xa mặc định TẮT (`TAKI_AI_REMOTE_ENABLED=false`), mọi kế hoạch phải qua schema allowlist và duyệt thủ công.
   - Chế độ `strict_isolated` bị khóa trên `mac-avd` vì không có network namespace tầng nhân Linux.

## Hệ quả
- Dễ kiểm thử hợp đồng, tích hợp và E2E hoàn toàn độc lập trên máy sạch.
- Khi có Android SDK / scrcpy / Appium / GOST trên host, Worker kích hoạt ngay không cần thay đổi API hay giao diện.
