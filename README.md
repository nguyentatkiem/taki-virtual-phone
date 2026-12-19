# TAKI Virtual Phone

> Bản tài liệu chi tiết tiếng Việt: [README.vi.md](README.vi.md) • Trạng thái bàn giao: [docs/STATUS.md](docs/STATUS.md) • Đặc tả API: [docs/openapi.yaml](docs/openapi.yaml)

Ứng dụng quản lý điện thoại Android ảo phục vụ kiểm thử phần mềm được phép — hỗ trợ **chạy và điều khiển đồng bộ nhiều màn hình Android 14 ARM64 thật nhúng trực tiếp trong 1 màn hình quản trị duy nhất**, proxy độc lập từng máy, kiểm thử tự động Appium, trợ lý AI tiếng Việt (mặc định tắt AI từ xa) và cụm nhiều worker Linux.

## Giao diện thực tế

### Tường điều khiển nhiều màn hình Android 14 thật (4 máy nhúng trong 1 giao diện)
![Điều khiển nhiều màn hình Android 14 thật](docs/images/01-multi-control-4-live-android.png)

### Tổng quan & Thao tác nhanh 1 chạm
![02 Tổng quan](docs/images/02-overview.png)

### Lưới điện thoại & Thao tác hàng loạt
![03 Lưới điện thoại](docs/images/03-grid.png)

### Điều khiển chi tiết 1 máy (4 khu vực đánh số)
![05 Điều khiển 1 máy](docs/images/05-control.png)

### Trợ lý AI tiếng Việt (Mặc định tắt AI từ xa)
![10 Trợ lý AI](docs/images/10-ai-assistant.png)

### Mô phỏng môi trường QA (GPS, Mạng, Pin, Xoay, FPS) áp dụng đồng loạt cho 4 máy
![Môi trường QA đồng loạt](docs/images/06-multi-control-qa-env.png)

### Kéo-thả cài APK hàng loạt & Đồng bộ Thư viện ảnh Gallery
![07 Ứng dụng và Tệp](docs/images/07-apps-batch-apk.png)

### Màn hình Hướng dẫn sử dụng tích hợp sẵn trong ứng dụng
Trong thanh điều hướng trái có mục **Hướng dẫn sử dụng** trình bày quy trình 4 bước từ máy sạch, bảng thao tác chuột & bàn phím trực tiếp (`Click`, `Giữ lâu ≥ 0.5s`, `Kéo vuốt`, `Cuộn con lăn chuột`, `⌨️ Bàn phím trực tiếp`), hướng dẫn ghép điện thoại Android thật qua USB/Wi-Fi và nút nhảy nhanh tới từng màn hình chức năng.

---

## Khởi chạy nhanh

```bash
cp .env.example .env
pnpm install
pnpm run doctor
pnpm test && pnpm test:integration && pnpm test:e2e
pnpm dev
```

Xem đầy đủ hướng dẫn cài đặt, kiến trúc, danh mục lệnh và bảo mật trong [README.vi.md](README.vi.md).
