# TAKI Virtual Phone

Ứng dụng quản lý điện thoại Android ảo phục vụ kiểm thử phần mềm được phép: mỗi máy có thư mục dữ liệu, màn hình, quyền điều khiển và cấu hình mạng proxy độc lập; hỗ trợ **điều khiển đồng bộ nhiều màn hình Android thật nhúng trực tiếp trong 1 giao diện quản trị duy nhất**, ứng dụng Desktop macOS ARM64, kiểm thử tự động Appium, trợ lý AI tiếng Việt (mặc định tắt AI từ xa) và cụm nhiều worker Linux.

---

## Mô tả giao diện bằng hình ảnh

### 1. Điều khiển nhiều màn hình Android 14 thật trong 1 giao diện duy nhất
Cả 4 máy ảo Android 14 ARM64 (`TAKI-01` → `TAKI-04`, `emulator-5554` → `emulator-5560`) chạy ẩn (`-no-window`, không mở cửa sổ ngoài), luồng hình ảnh trực tiếp vào tường quản trị. Hỗ trợ chọn nhóm máy (`2 / 3 / 4 / 6 máy/hàng`), giữ/trả quyền đồng loạt, chạm/vuốt/gõ tiếng Việt phát song song sang mọi máy đã chọn.

![Điều khiển nhiều màn hình Android 14 thật nhúng trong 1 giao diện quản trị](docs/images/01-multi-control-4-live-android.png)

### 2. Tổng quan & Thanh thao tác nhanh 1 chạm
Hiển thị KPI máy sẵn sàng, máy lỗi, cảnh báo proxy, RAM máy chủ và thanh thao tác nhanh cỡ lớn (`Tạo điện thoại mới`, `Điều khiển nhiều máy cùng lúc`, `Tạo nhanh TAKI-01 & TAKI-02`, `Bật/Tắt/Đo mạng tất cả`).

![Màn hình 02 Tổng quan](docs/images/02-overview.png)

### 3. Lưới điện thoại & Thao tác hàng loạt
Tìm kiếm theo tên/mã máy, lọc trạng thái, tùy chỉnh số cột và chọn nhiều máy để Bật / Tắt / Đo proxy hàng loạt kèm báo cáo kết quả riêng từng máy.

![Màn hình 03 Lưới điện thoại](docs/images/03-grid.png)

### 4. Điều khiển chi tiết 1 máy (4 khu vực đánh số)
Bố cục trực quan gồm: `1. Quyền giữ máy & Nguồn`, `2. Phím điều hướng Android` cỡ lớn (`Quay lại`, `Màn hình chính`, `Đa nhiệm`), `3. Nhập văn bản tiếng Việt`, `4. Lối tắt quản lý máy` (Đo mạng, Cài APK & Tệp, Tạo bản lưu).

![Màn hình 05 Điều khiển 1 máy](docs/images/05-control.png)

### 5. Trợ lý AI tiếng Việt (Mặc định tắt AI từ xa)
Chuyển câu lệnh tiếng Việt thành kế hoạch kiểm thử có cấu trúc JSON (chỉ chấp nhận thao tác allowlist và gói ứng dụng được phép), hiển thị trước dữ liệu đã che bí mật để người vận hành duyệt trước khi chạy.

![Màn hình 10 Trợ lý AI tiếng Việt](docs/images/10-ai-assistant.png)

### 6. Mô phỏng môi trường QA đồng loạt (GPS, Mạng, Pin, Xoay, Luồng MJPEG)
Áp dụng GPS (Hà Nội/TP.HCM/Đà Nẵng/Singapore), tốc độ mạng (Wi-Fi/4G/3G/2G), pin/sạc, xoay màn hình và luồng video liên tục `multipart/x-mixed-replace` trực tiếp xuống toàn bộ máy đang chọn.

![Môi trường QA áp dụng đồng loạt cho 4 máy Android thật](docs/images/06-multi-control-qa-env.png)

### 7. Kéo-thả cài APK hàng loạt & Đồng bộ Thư viện ảnh Gallery
Kéo thả tệp `.apk` để cài song song lên nhiều máy hoặc kéo thả ảnh/video (`.jpg/.png/.mp4`) đẩy thẳng vào `/sdcard/Pictures/TAKI/` kèm `MEDIA_SCANNER_SCAN_FILE` để hiện ngay trong ứng dụng Ảnh Android.

![Màn hình 07 Ứng dụng và Tệp](docs/images/07-apps-batch-apk.png)

### 8. Màn hình Hướng dẫn sử dụng tích hợp sẵn
Mục **Hướng dẫn sử dụng** ngay trong thanh điều hướng trái hướng dẫn 4 bước bắt đầu nhanh, bảng thao tác chuột & bàn phím trực tiếp (`Long-Press`, `Wheel Scroll`, `⌨️ Bàn phím trực tiếp`), cách bật USB Debugging / Wireless Debugging ghép điện thoại Android thật và nút mở nhanh từng khu vực.

---

## Kiến trúc thư mục

- `apps/desktop`: Ứng dụng Electron macOS ARM64 (khởi động dịch vụ cục bộ, preload allowlist, cấu hình đóng gói `electron-builder.yml`).
- `apps/web`: Giao diện React + Vite tiếng Việt, nền sáng, màu xanh TAKI, đủ 12 màn hình theo Mục 08 + màn hình **Điều khiển nhiều máy**.
- `services/control`: Máy chủ điều phối Fastify (mặc định chỉ nghe `127.0.0.1:4010`), SQLite (`node:sqlite`, WAL mode + migration phiên bản) & bản SQL PostgreSQL, REST `/v1`, WebSocket `/v1/events`, luồng khung hình `/v1/devices/:id/frame`, RBAC, `Idempotency-Key`, optimistic locking và đối soát `/v1/reconcile`.
- `services/worker`: Dịch vụ worker mỗi máy chủ (`127.0.0.1:4020`), đăng ký & heartbeat, thực thi AVD/scrcpy/proxy/Appium và chụp khung hình có bộ đệm 250ms.
- `packages/contracts`: Schema Zod, `TakiError`, hợp đồng Runtime/Display/Network/Automation, dữ liệu mẫu chuẩn Mục 01.
- `packages/providers`: Bộ kết nối AVD (`-no-window` mặc định), Linux container, scrcpy + quy đổi tọa độ, Proxy/GOST, Appium W3C WebDriver, kho bí mật Keychain/AES-256-GCM, trợ lý AI tiếng Việt.
- `fixtures/`: Ứng dụng Android mẫu Gradle (`fixtures/sample-app`), proxy thử nghiệm `qa_a`/`qa_b` (`fixtures/test-proxy`), máy chủ kiểm tra mạng (`fixtures/test-server`).
- `deploy/linux/`: Docker Compose cụm nhiều worker Linux (Control Plane + PostgreSQL + Linux KVM Worker).
- `docs/`: [STATUS.md](docs/STATUS.md), [reuse.csv](docs/reuse.csv), [openapi.yaml](docs/openapi.yaml), [schema.md](docs/schema.md), [components.md](docs/components.md), [ADR-001](docs/adr/ADR-001-architecture.md).

## Hướng dẫn cài đặt từ máy sạch (macOS ARM64)

### Yêu cầu tối thiểu
- Node.js >= 22 và `pnpm` >= 9.
- Để chạy máy ảo Android thật: Java JDK 17, Android SDK (`adb`, `emulator`, `avdmanager`, ảnh `system-images;android-34;google_apis;arm64-v8a`), `scrcpy`, `gost` (tùy chọn `appium` + `uiautomator2`).

### Cài đặt & chạy nhanh
```bash
cp .env.example .env
pnpm install
pnpm run doctor
pnpm dev
```

## Danh mục lệnh chính

| Lệnh | Mục đích |
|---|---|
| `pnpm run doctor` | Quét Android SDK, `adb`, `emulator`, `avdmanager`, `scrcpy`, `gost`, `appium`, RAM/ổ trống |
| `pnpm dev` | Chạy đồng thời Control Plane (`127.0.0.1:4010`), Worker (`127.0.0.1:4020`) và Web UI (`127.0.0.1:5173`) |
| `pnpm test` | Kiểm thử hợp đồng (`tests/contracts`) và đơn vị SQLite (`tests/unit`) |
| `pnpm test:integration` | Kiểm thử tích hợp Control Plane + 2 proxy HTTP thật (`qa_a`, `qa_b`) + RBAC/Snapshot/AI |
| `pnpm test:e2e` | Kiểm thử cụm 2 worker (Mac & Linux), xác thực token nội bộ, drain và sự kiện `seq` |
| `pnpm acceptance:m1` | Kịch bản nghiệm thu M1 tự động (2 máy, 2 proxy, đối chiếu 2 chiều, đối soát sau khởi động lại) |
| `pnpm bench` | Đo 1.000 thao tác định tuyến/quyền xen kẽ A/B (`p95 = 0.135 ms`, `0` lỗi định tuyến) |
| `pnpm openapi:gen` | Xuất lại đặc tả OpenAPI 3.1 vào `docs/openapi.yaml` |
| `pnpm package:mac` | Build Web UI và đóng gói Electron macOS ARM64 (gói thử nội bộ chưa ký `identity: null`) |

## Nguyên tắc bảo mật mặc định

- Chỉ lắng nghe trên `127.0.0.1` theo mặc định; không công khai cổng ADB, Appium hay kênh video thô.
- Mật khẩu proxy lưu trong macOS Keychain (hoặc kho AES-256-GCM quyền `0600`), không ghi vào SQLite, dòng lệnh hay nhật ký xuất CSV/JSON.
- Trợ lý AI từ xa mặc định **TẮT** (`TAKI_AI_REMOTE_ENABLED=false`); bộ thực thi chỉ chấp nhận tập lệnh allowlist và gói ứng dụng được phép.
