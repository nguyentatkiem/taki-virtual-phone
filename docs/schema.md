# Sơ đồ dữ liệu — TAKI Virtual Phone

## 1. Quan hệ thực thể (ER)

```mermaid
erDiagram
    workers ||--o{ devices : hosts
    devices ||--o{ runtime_sessions : runs
    runtime_sessions ||--o{ resource_leases : holds
    network_profiles ||--o{ device_network_bindings : assigned_to
    devices ||--o| device_network_bindings : binds
    devices ||--o{ network_probes : probed_by
    devices ||--o{ control_leases : leased_by
    devices ||--o{ jobs : executes
    jobs ||--o{ job_steps : contains
    devices ||--o{ snapshots : backed_up_as
```

## 2. Danh sách bảng và ràng buộc chính

| Bảng | Khóa chính | Ràng buộc chính | Mục đích |
|---|---|---|---|
| `devices` | `id` | `UNIQUE(worker_id, runtime_name)` | Danh tính cố định (`deviceId`), cấu hình, trạng thái máy, `network_health`, `generation`, `revision` |
| `runtime_sessions` | `id` | Unique index `device_id WHERE ended_at IS NULL` | Đảm bảo tối đa 1 phiên đang chạy cho mỗi thiết bị; lưu `serial`, `pid`, `console_port`, `uiautomator_port` |
| `resource_leases` | `id` | `UNIQUE(worker_id, resource_type, value)` | Cấm hai phiên đang sống giữ cùng cổng trên một worker |
| `network_profiles` | `id` | Không lưu mật khẩu trần, chỉ lưu `secret_ref` | Hồ sơ proxy HTTP/HTTPS/SOCKS5/direct |
| `device_network_bindings` | `device_id` | FK tới `devices` và `network_profiles` | Phân biệt `desired_revision`, `applied_revision`, `fail_policy`, `pending_restart` |
| `network_probes` | `id` | FK tới `devices` | Lưu bằng chứng đo proxy (`correlation_id`, `observed_ip`, `protocols_json`) |
| `control_leases` | `id` | Lưu `token_hash` (SHA-256), tối đa 1 `control` còn hạn | Một quyền ghi (`control`), nhiều quyền xem (`view`) |
| `jobs` & `job_steps` | `id` | Unique index `dedupe_key` (Idempotency-Key) | Hàng đợi tác vụ, bước kiểm thử tự động và kết quả từng lần thử |
| `snapshots` | `id` | Lưu `checksum` SHA-256, `provider`, `system_image_version` | Kiểm tra tương thích trước khi phục hồi |
| `audit_logs` | `id` | Thời gian UTC, đã che bí mật | Nhật ký kiểm toán xuất JSON/CSV |
| `workers` | `id` | Heartbeat & cờ `draining` | Quản lý cụm nhiều máy chủ Mac/Linux |

## 3. Chiến lược lưu bền vững

- **Một máy (macOS/Linux cục bộ):** SQLite (`node:sqlite`, WAL mode, `PRAGMA foreign_keys = ON`) với migration đánh số phiên bản (`001_initial_schema`, `002_workers_and_network_probes`).
- **Nhiều worker (cụm Linux):** PostgreSQL với tệp migration tương đương tại `services/control/src/db/postgres/001_initial.sql`.
