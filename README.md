# YouTube Premium (Samsung Tizen TV Standalone)

Ứng dụng **YouTube Premium** chạy độc lập trên **Samsung Smart TV (Tizen OS)** — không phụ thuộc TizenBrew, không phụ thuộc CDN ngoài, hỗ trợ đăng nhập tài khoản Google đầy đủ, phát 4K/HDR qua engine Cobalt và chặn quảng cáo tự động.

- **Tác giả:** Nguyễn Hải Long
- **Repository:** https://github.com/Long23112002/youtube-premium
- **Package ID:** `ytp9X2mK71.YouTubePremium`

## Tính năng chính

- **Chạy độc lập 100% (Standalone `.wgt`):** Không cần cài TizenBrew hay chạy máy tính kèm theo.
- **Đăng nhập tài khoản Google đầy đủ:** Chạy trực tiếp trên YouTube TV (Cobalt engine), giữ nguyên kênh đăng ký, lịch sử xem, playlist và hỗ trợ phát **1080p / 4K HDR**.
- **Chặn quảng cáo & SponsorBlock:** Tự động chặn quảng cáo video/banner, bỏ qua đoạn tài trợ, hỗ trợ DeArrow, chỉnh tốc độ phát và tùy biến giao diện.
- **Logo YouTube Premium & giao diện sạch:** Đổi logo header thành **YouTube Premium**, gỡ bỏ các mục donate/mạng xã hội và bộ check update ngoài.
- **Proxy service được gia cố chống crash:**
  - Tái sử dụng `tls.Server` và `http.Server` (khắc phục rò rỉ RAM trên TV).
  - Cache chứng chỉ host xuống bộ nhớ TV giúp khởi động nhanh.
  - Đóng gói sẵn `userScript.js` cục bộ trong app (không phụ thuộc `cdn.jsdelivr.net`).
  - Xử lý đầy đủ lỗi socket, timeout và Keep-Alive.

## Yêu cầu môi trường (macOS / Linux)

- **Node.js** `>= 18`
- **Tizen SDK CLI** đã cài tại `~/tizen-studio` (có `tizen`, `sdb`, và `Samsung Certificate Extension`)
- **Samsung Certificate Profile** đã tạo trong Certificate Manager (mặc định dùng profile `TV01`, có thể đổi qua biến `TIZEN_PROFILE`)

## Hướng dẫn sử dụng nhanh

### 0. Mở giao diện Control Center (Khuyên dùng — Tự động quét Wi-Fi & cài TV)

```bash
npm run ui
```

Tự động mở trình duyệt tại `http://127.0.0.1:8188`:
- Tự quét mạng Wi-Fi tìm tất cả TV Samsung đang bật.
- Hiển thị sẵn **Host PC IP** của máy Mac (1 click copy để nhập vào Developer Mode trên TV).
- 1 click **Kết nối SDB & Lấy DUID** (tự copy DUID vào Clipboard).
- 1 click **Add DUID (Mở Certificate Manager)**, **Tự động Build & Cài lên TV**, **Test trên Chrome**, và **Publish OTA lên GitHub**.

### 1. Test trực tiếp trên máy tính trước khi đẩy lên TV

```bash
# Chạy server test local (HTTP proxy :8100 & Cobalt MITM proxy :8101)
npm run test:local
```

Sau đó mở trình duyệt:
- Mở nhanh: `http://127.0.0.1:8100/tv`
- Hoặc mở Chrome mô phỏng TV Samsung qua proxy `127.0.0.1:8101` (lệnh in sẵn trong Terminal khi chạy `npm run test:local`).

Chạy bài kiểm tra tự động (smoke test):
```bash
npm run test:verify
```

### 2. Build & đóng gói file `.wgt`

```bash
npm run build
```

File đầu ra: `release/YouTubePremium.wgt` (đã ký sẵn bằng Samsung Certificate Profile).

### 3. Cài đặt / Cập nhật trực tiếp lên TV Samsung

1. Bật **Developer Mode** trên Samsung Smart TV và nhập IP máy Mac vào mục **Host PC IP**, sau đó khởi động lại TV.
2. Chạy lệnh (cùng mạng Wi-Fi/LAN với TV):

```bash
npm run deploy:tv -- <IP_TV>
# Ví dụ:
npm run deploy:tv -- 192.168.1.50
```

Khi cập nhật phiên bản mới, chỉ cần chạy lại `npm run build` và `npm run deploy:tv -- <IP_TV>` — TV sẽ cài đè mà **không mất đăng nhập Google hay cài đặt**.

### 4. Tự động cập nhật OTA từ GitHub (không cần cắm máy tính lên TV)

App trên TV tự kiểm tra `ota/version.json` trên repo GitHub của bạn mỗi khi mở app (và định kỳ mỗi 6 giờ), xác thực SHA-256 trước khi lưu cache, và tự fallback về bản nhúng offline nếu mất mạng.

Mỗi khi bạn sửa code trong `mods/` và muốn TV tự cập nhật:

```bash
npm run ota:publish
```

Lệnh này sẽ tự build `ota/userScript.js`, tạo `ota/version.json` kèm mã SHA-256 và push lên GitHub — TV sẽ tự nhận bản mới ở lần mở app tiếp theo.

## Cấu trúc dự án

- `mods/` — Mã nguồn mod giao diện, chặn quảng cáo, SponsorBlock, logo Premium (`dist/userScript.js`).
- `standalone/` — Cấu hình Tizen TV (`config.xml`), màn hình chờ (`index.html`), icon (`icon.png`, `icon_16b9.png`), và background proxy service (`standalone/service/`).
- `service/` — Dịch vụ DIAL hỗ trợ cast cho các đời TV không dùng Cobalt.
- `scripts/` — Bộ script tự động build (`build.sh`), test local (`test-local.sh`, `verify-local.js`), và deploy TV (`deploy-tv.sh`).

## Ghi nhận

Dự án được tùy biến, gia cố ổn định và đóng gói độc lập dựa trên nền tảng mã nguồn mở GPL-3.0.
