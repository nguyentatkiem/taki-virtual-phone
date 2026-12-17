import fs from "node:fs";
import path from "node:path";

const openApiDoc = `openapi: 3.1.0
info:
  title: TAKI Virtual Phone API
  version: 1.0.0
  description: >
    Đặc tả OpenAPI cho TAKI Virtual Phone Control Plane (tiền tố /v1).
    Mọi lỗi trả về dạng { code, message, requestId, retryable, details? }.
servers:
  - url: http://127.0.0.1:4010/v1
    description: Loopback cục bộ mặc định
paths:
  /health:
    get:
      summary: Kiểm tra sức khỏe dịch vụ điều phối
      responses:
        "200":
          description: Dịch vụ sẵn sàng
  /environment:
    get:
      summary: Quét môi trường Android SDK, emulator, adb, scrcpy, gost, appium
      responses:
        "200":
          description: Báo cáo môi trường
  /devices:
    get:
      summary: Danh sách điện thoại ảo (hỗ trợ lọc & phân trang)
      parameters:
        - name: state
          in: query
          schema: { type: string }
        - name: provider
          in: query
          schema: { type: string }
        - name: q
          in: query
          schema: { type: string }
        - name: limit
          in: query
          schema: { type: integer, default: 50 }
        - name: offset
          in: query
          schema: { type: integer, default: 0 }
      responses:
        "200":
          description: Danh sách thiết bị
    post:
      summary: Tạo điện thoại ảo mới
      responses:
        "202":
          description: Đã nhận yêu cầu tạo máy (deviceId, jobId)
        "409":
          description: Trùng mã hoặc tên runtime
        "422":
          description: Cấu hình sai
  /devices/{id}:
    get:
      summary: Chi tiết một điện thoại ảo
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        "200":
          description: Thông tin thiết bị, quyền giữ và lịch sử đo proxy
        "404":
          description: Không tìm thấy thiết bị
    delete:
      summary: Xóa thiết bị (từ chối nếu đang chạy, yêu cầu revision khớp)
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
        - name: revision
          in: query
          required: true
          schema: { type: integer }
      responses:
        "200":
          description: Kết quả xóa cấu hình và dữ liệu riêng biệt
        "403":
          description: Thiếu quyền admin
        "409":
          description: Phiên bản cũ hoặc thiết bị đang chạy
  /devices/{id}/actions:
    post:
      summary: Gửi lệnh start, stop hoặc restart kèm revision và Idempotency-Key
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
        - name: Idempotency-Key
          in: header
          required: false
          schema: { type: string }
      responses:
        "202":
          description: Tác vụ đã vào hàng đợi
        "409":
          description: Phiên bản cũ (STALE_REVISION)
        "503":
          description: Worker không sẵn sàng
  /devices/{id}/leases:
    post:
      summary: Xin quyền xem (view) hoặc điều khiển (control)
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        "201":
          description: Đã cấp quyền giữ máy kèm token
        "409":
          description: Đã có người khác giữ quyền điều khiển
  /leases/{id}:
    delete:
      summary: Trả quyền giữ máy và đóng kênh nhập
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        "200":
          description: Đã trả quyền
  /devices/{id}/input:
    post:
      summary: Gửi cú chạm / kéo / phím / văn bản chuẩn hóa
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        "200":
          description: Biên nhận sự kiện kèm requestId
        "403":
          description: Token quyền điều khiển không hợp lệ
        "409":
          description: Sai generation (phiên chạy cũ)
  /network-profiles:
    get:
      summary: Danh sách hồ sơ mạng / proxy
      responses:
        "200":
          description: Danh sách hồ sơ
    post:
      summary: Tạo hồ sơ proxy mới (lưu bí mật vào kho riêng)
      responses:
        "201":
          description: Đã tạo hồ sơ
  /devices/{id}/network:
    put:
      summary: Gán hồ sơ mạng cho thiết bị kèm chính sách lỗi
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        "200":
          description: Đã gán hồ sơ (báo pendingRestart nếu máy đang chạy)
  /devices/{id}/probe:
    post:
      summary: Kiểm tra đường truyền mạng qua proxy và ghi bằng chứng
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        "200":
          description: Kết quả đo theo từng giao thức (http, https, udp, dns, ipv6)
  /devices/{id}/snapshots:
    post:
      summary: Tạo bản lưu có checksum SHA-256
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        "201":
          description: Đã tạo bản lưu
  /snapshots/{id}/restore:
    post:
      summary: Phục hồi bản lưu vào máy đích (có bản sao dự phòng & xác nhận ghi đè)
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        "200":
          description: Phục hồi thành công
  /runs:
    post:
      summary: Tạo lần chạy kịch bản tự động đã xác thực schema
      responses:
        "202":
          description: Đã tạo tác vụ chạy
  /jobs/{id}:
    get:
      summary: Xem tiến độ và kết quả từng bước của tác vụ
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        "200":
          description: Thông tin tác vụ và danh sách bước
  /jobs/{id}/cancel:
    post:
      summary: Hủy tác vụ an toàn
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        "200":
          description: Đã hủy tác vụ
  /ai/plan:
    post:
      summary: Chuyển câu lệnh tiếng Việt thành kế hoạch kiểm thử có cấu trúc
      responses:
        "200":
          description: Kế hoạch đề xuất kèm dữ liệu đã che bí mật
  /audit:
    get:
      summary: Tra cứu hoặc xuất CSV/JSON nhật ký kiểm toán đã che bí mật
      responses:
        "200":
          description: Dữ liệu nhật ký
  /workers/register:
    post:
      summary: Worker đăng ký danh tính và tài nguyên với Control Plane
      responses:
        "201":
          description: Worker đã đăng ký
  /reconcile:
    post:
      summary: Đối soát tiến trình và phiên chạy thực, thu hồi cổng mồ côi
      responses:
        "200":
          description: Danh sách phiên giữ lại, phiên đã dọn và máy đánh dấu UNKNOWN
  /devices/{id}/apps:
    post:
      summary: Cài, mở hoặc gỡ ứng dụng APK (yêu cầu confirmDataLoss=true khi gỡ)
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        "200":
          description: Kết quả thao tác APK
        "422":
          description: Thiếu tham số hoặc thiếu xác nhận gỡ dữ liệu
  /devices/{id}/files:
    post:
      summary: Tải tệp lên/xuống máy ảo trong thư mục được phép (/sdcard/Download/ hoặc /data/local/tmp/taki/)
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        "200":
          description: Kết quả truyền tệp
        "422":
          description: Đường dẫn ngoài vùng cho phép hoặc tệp vượt giới hạn
  /devices/{id}/clipboard:
    post:
      summary: Đồng bộ clipboard chủ động cho đúng máy đích đã chọn
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        "200":
          description: Đã đồng bộ clipboard
`;

const outPath = path.resolve(process.cwd(), "docs/openapi.yaml");
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, openApiDoc, "utf8");
console.log(`[openapi:gen] Đã xuất đặc tả OpenAPI 3.1 tại ${outPath}`);
