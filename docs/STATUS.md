# Trạng thái bàn giao — TAKI Virtual Phone (`docs/STATUS.md`)

- **Cập nhật lúc:** 2026-12-17 (macOS 26.5.1 arm64, 64 GB RAM, Node.js v24.22.1, pnpm 10.32.1)
- **Thư mục dự án:** `/Users/nguyenkiem/.gemini/antigravity/scratch/taki-virtual-phone`

## Tổng quan trạng thái các mốc (M0–M6)

| Mốc | Phạm vi | Trạng thái | Ghi chú & Bằng chứng |
|---|---|---|---|
| **M0 Khảo sát** | Kiểm kê repo, SDK, giấy phép, bảng tái sử dụng | **Đã chạy đạt** | Đã lập [reuse.csv](reuse.csv), [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md), chạy `pnpm doctor` lưu tại [doctor-report.json](../artifacts/doctor-report.json). |
| **M1 Mac** | Tạo, bật, tắt, kiểm tra danh tính, 2 AVD thật & 2 proxy | **Bị chặn (phần AVD thật)** / **Đã chạy đạt (Control + 2 Proxy thật)** | Máy hiện tại chưa cài Android SDK (`adb`, `emulator`, `avdmanager`), `scrcpy` và ảnh hệ thống ARM64. Phần Control Plane, phân bổ cổng độc lập (`5554`/`5556`, `8201`/`8202`) và 2 proxy HTTP thật (`qa_a`/`qa_b`) đã chạy đạt trong `pnpm test:integration`. |
| **M2 Desktop** | Lưới, điều khiển, tệp, APK, sao lưu/phục hồi, Electron | **Đã chạy đạt (Build & API)** / **Bị chặn (luồng scrcpy thật)** | 12 màn hình React tiếng Việt build sạch (`apps/web/dist`), Electron preload allowlist & main process build sạch (`apps/desktop/dist`), snapshot SHA-256 + restore test đạt. Phần mở cửa sổ `scrcpy` thật cần cài `scrcpy` + Android SDK. |
| **M3 Mạng** | Hồ sơ proxy, GOST, kiểm tra lỗi, báo cáo theo giao thức | **Đã chạy đạt** | Kiểm thử tích hợp 2 proxy HTTP thật `qa_a`/`qa_b`, đối chiếu hai chiều `correlationId`, dừng proxy A chặn tác vụ A (`502 PROXY_FAILED`) trong khi B vẫn hoạt động. Khóa `strict_isolated` trên `mac-avd`. |
| **M4 Tự động hóa** | Kịch bản, Appium, trợ lý AI tiếng Việt, hủy an toàn | **Đã chạy đạt (Planner, Schema, Jobs)** / **Bị chặn (Appium thật)** | Trợ lý AI tiếng Việt (mặc định tắt AI từ xa), schema allowlist, tạo/hủy job và `AppiumAutomationProvider` (W3C WebDriver HTTP) đã hoàn thiện và qua test. Phần chạy phiên UiAutomator2 thật cần cài `appium` + driver `uiautomator2` + 2 AVD thật. |
| **M5 Web và Linux** | Multi-worker, RBAC, drain, WebSocket `seq`, Linux provider | **Đã chạy đạt (Cụm & RBAC)** / **Bị chặn (Linux KVM/Binder thật)** | `pnpm test:e2e` kiểm chứng 2 worker (`worker-mac-01` & `worker-linux-01`), token nội bộ `403`, drain worker, RBAC `viewer` bị chặn `403`, sự kiện `seq` tăng đơn điệu. Chạy container Linux thực cần máy chủ Linux có KVM/Binder. |
| **M6 Phát hành** | Đóng gói Mac ARM64, tài liệu, nâng cấp & phục hồi DB | **Đã chạy đạt (Cấu hình & DB backup/restore)** / **Chưa ký Apple** | Đã test migration từ DB trống, backup có `PRAGMA wal_checkpoint(TRUNCATE)` và restore khớp 100% số bản ghi. Cấu hình `electron-builder.yml` tạo gói thử nội bộ ARM64 (`identity: null`), tách biệt với bản ký/công chứng Apple. |

## Kết quả chạy kiểm thử gần nhất

- `pnpm typecheck`: **Đạt** (8/8 workspace projects)
- `pnpm build`: **Đạt** (bao gồm `apps/web` Vite bundle `266.42 kB` và `apps/desktop` TypeScript build)
- `pnpm test` (`tests/contracts` + `tests/unit`): **9/9 bài đạt** (gồm bài đối soát & thu hồi cổng mồ côi sau sự cố)
- `pnpm test:integration` (`tests/integration`): **2/2 bài đạt** (gồm kiểm tra xác nhận gỡ APK, giới hạn thư mục truyền tệp, `/v1/reconcile`, 2 proxy HTTP thật `qa_a`/`qa_b`)
- `pnpm test:e2e` (`tests/e2e`): **1/1 bài đạt**
- `pnpm acceptance:m1`: **Đạt 4/4 bước tự động** (tạo A/B + 2 proxy, đối chiếu 2 chiều, dừng proxy A không ảnh hưởng B, đóng/mở lại Control Plane + đối soát)
- `pnpm bench`: **Đạt phần Control Plane** (`1000` thao tác xen kẽ A/B, `0` lỗi định tuyến, `p95 = 0.135 ms`); **Bị chặn phần 1/2/4/6 AVD thật** do thiếu Android SDK.
- Chi tiết máy đọc được: [doctor-report.json](../artifacts/doctor-report.json), [bench-report.json](../artifacts/bench-report.json), [acceptance-m1-report.json](../artifacts/acceptance-m1-report.json), [test-summary.json](../artifacts/test-summary.json).

## Lệnh chạy lại sau khi cài đủ Android SDK trên Mac

```bash
# 1. Cài công cụ Android & scrcpy trên macOS ARM64
brew install --cask android-platform-tools android-commandlinetools
brew install scrcpy gost
# Cài Android Emulator + system-images;android-34;google_apis;arm64-v8a qua Android Studio SDK Manager
export ANDROID_HOME="$HOME/Library/Android/sdk"
export PATH="$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"

# 2. Kiểm tra lại môi trường và chạy toàn bộ bộ kiểm thử
pnpm doctor
pnpm test && pnpm test:integration && pnpm test:e2e && pnpm bench

# 3. Khởi động Control Plane + Worker + Web UI (chỉ nghe 127.0.0.1)
pnpm dev
```
