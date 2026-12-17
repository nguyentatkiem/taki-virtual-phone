# Danh mục thành phần — TAKI Virtual Phone

| Gói / Thư mục | Tên gói | Trách nhiệm | Giao diện / Đầu ra |
|---|---|---|---|
| `packages/contracts` | `@taki/contracts` | Kiểu dữ liệu, schema Zod, mã lỗi chuẩn `TakiError`, hợp đồng Runtime/Display/Network/Automation, dữ liệu mẫu Bảng 01 | TypeScript types & Zod schemas |
| `packages/providers` | `@taki/providers` | Bộ kết nối AVD, Linux container, scrcpy + quy đổi tọa độ, Proxy/GOST, Appium UiAutomator2, Kho bí mật Keychain/AES-256-GCM, Trợ lý AI tiếng Việt | Provider classes & `probeEnvironment` |
| `services/control` | `@taki/control` | Control Plane Fastify (loopback `127.0.0.1:4010`), SQLite migrations, RBAC, Idempotency-Key, optimistic lock, WebSocket `/v1/events` | REST `/v1` + WS `/v1/events` |
| `services/worker` | `@taki/worker` | Worker Fastify (loopback `127.0.0.1:4020`), đăng ký & heartbeat, quản lý vòng đời AVD/scrcpy/proxy/Appium, xác thực `x-worker-token` | Internal API `/internal/*` |
| `apps/web` | `@taki/web` | Giao diện React + Vite tiếng Việt, nền sáng + xanh TAKI, đủ 12 màn hình theo Mục 08 | SPA (`dist/`) |
| `apps/desktop` | `@taki/desktop` | Ứng dụng Electron macOS ARM64, preload allowlist, tự quản lý vòng đời Control/Worker | `release/` (internal unsigned build) |
| `fixtures/sample-app` | `vn.taki.sampleapp` | Ứng dụng Android mẫu (bộ đếm bền vững, ô văn bản, nút gửi probe HTTP, nhãn phiên) | Mã nguồn Kotlin + Manifest |
| `fixtures/test-proxy` | `@taki/fixture-test-proxy` | Proxy HTTP/CONNECT thử nghiệm (`qa_a`, `qa_b`) ghi log theo `correlationId` | Node HTTP proxy server |
| `fixtures/test-server` | `@taki/fixture-test-server` | Máy chủ đích kiểm tra mạng ghi nhận `proxyId`, `deviceId`, `correlationId`, `observedIp` | Node HTTP probe server |
