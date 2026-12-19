# YouTube Premium (Samsung Tizen TV Standalone)

Ứng dụng **YouTube Premium** chạy độc lập trên **Samsung Smart TV (Tizen OS)** — không phụ thuộc TizenBrew, không phụ thuộc CDN ngoài, hỗ trợ đăng nhập tài khoản Google đầy đủ, phát 4K/HDR qua engine Cobalt và chặn quảng cáo tự động.

- **Tác giả:** Nguyễn Hải Long
- **Repository:** https://github.com/Long23112002/youtube-premium
- **Package ID:** `ytp9X2mK71.YouTubePremium`

## Tính năng chính

- **Chạy độc lập 100% (Standalone `.wgt`):** Không cần cài TizenBrew hay chạy máy tính kèm theo.
- **Đăng nhập tài khoản Google đầy đủ:** Chạy trực tiếp trên YouTube TV (Cobalt engine), giữ nguyên kênh đăng ký, lịch sử xem, playlist và hỗ trợ phát **1080p / 4K HDR**.
- **Chặn quảng cáo & SponsorBlock:** Tự động chặn quảng cáo video/banner, bỏ qua đoạn tài trợ, hỗ trợ DeArrow, chỉnh tốc độ phát, tắt màn hình khi nghe nhạc (`Screen Off`) và tùy biến giao diện.
- **Logo YouTube Premium & giao diện sạch:** Đổi logo header thành **YouTube Premium**, gỡ bỏ các mục donate/mạng xã hội và bộ check update ngoài.
- **Gói ứng dụng siêu nhẹ & khởi động nhanh:**
  - `dist/userScript.js` & `ota/userScript.js`: **~350 KB** raw (**~107 KB** gzip + `ETag`/`304 Not Modified`, giảm **48%** raw / **84%** băng thông).
  - `standalone/service/dist/index.js`: **~1.51 MB** (giảm **67%** so với bản 4.57 MB trước đây).
  - `release/YouTubePremium.wgt`: **~734 KB** (giảm **~81%** so với bản ~3.8 MB trước đây).
- **Proxy service được gia cố chống crash:**
  - Tái sử dụng `tls.Server` và `http.Server` (khắc phục rò rỉ RAM trên TV).
  - Cache chứng chỉ host xuống bộ nhớ TV giúp khởi động nhanh (~100 ms warm-boot).
  - Đóng gói sẵn `userScript.js` cục bộ trong app (không phụ thuộc `cdn.jsdelivr.net`).
  - Xử lý đầy đủ lỗi socket, timeout và Keep-Alive.

## Yêu cầu môi trường (Windows 10/11, macOS, Linux)

- **Hệ điều hành:** **Windows 10 / 11 (64-bit)**, **macOS**, hoặc **Linux** (toàn bộ CLI & Control Center chạy thuần Node.js, không cần `bash` hay `unzip`).
- **Node.js** `>= 18` (LTS)
- **Tizen Studio CLI** + **Samsung Certificate Extension** (chỉ bắt buộc khi đóng gói `.wgt` có chữ ký và cài lên TV Samsung thật; có thể chạy Test Local & `npm run build:mods` ngay mà không cần Tizen Studio):
  - **Windows:** `C:\tizen-studio` (hoặc `%USERPROFILE%\tizen-studio`, `D:\tizen-studio`)
  - **macOS / Linux:** `~/tizen-studio` (hoặc đặt biến môi trường `TIZEN_STUDIO_DIR`)
- **Samsung Certificate Profile** gồm đủ `author.p12` và `distributor.p12` (đã thêm DUID của TV Samsung trong **Certificate Manager**; mặc định tự nhận profile đang `active` trong `profiles.xml`, có thể chỉ định qua biến `TIZEN_PROFILE`).

> **Lưu ý bảo mật:** Không bao giờ chia sẻ hoặc commit các tệp chứng chỉ riêng (`*.p12`, `*.pri`, `*.crt`, `*.key`) lên Git. Samsung yêu cầu bạn tự đăng nhập tài khoản Samsung miễn phí và dán **DUID của TV** trong **Certificate Manager**.

## Cài đặt nhanh trên Windows (1-Click)

1. **Cập nhật mã nguồn mới nhất:**
   ```bat
   git pull
   ```
2. **Chạy cài đặt tự động hoàn toàn (Zero-Prompt):** Nhấn đúp chuột vào file **`setup-windows.bat`** ở thư mục gốc dự án (hoặc chạy `npm run setup:win`). Script chạy **100% tự động không cần bấm chọn**:
   - Tự kiểm tra & cài **Node.js LTS (>= 18)** (ưu tiên file `.msi` trong `installers/`, sau đó `winget --silent`, cuối cùng tự tải `node-v22-x64.msi` từ GitHub Release mirror / `nodejs.org` kèm kiểm tra SHA-256) và làm mới `PATH`. Tự cài thêm Git nếu thiếu và có `winget`.
   - Tự tìm/tải & cài **Tizen Studio Web CLI** vào `C:\tizen-studio` (ưu tiên file sẵn trong `installers/` → GitHub Release mirror `windows-tools` → CDN chính thức `download.tizen.org`), sau đó chạy `node scripts/install-tizen-cert.js` để tự cài **Certificate Manager**, **Samsung Certificate Extension**, **TV Extensions** và **SDB**.
   - Cài đặt thư viện trong `mods/`, `service/`, `standalone/service/`.
   - Kiểm tra **Samsung Certificate Profile** và tự động mở **Certificate Manager** nếu chưa có chứng chỉ đầy đủ.
   - Build sẵn gói test cục bộ (`npm run build:mods` + `service` + `standalone/service`) và tự khởi động **Local Control Center** tại `http://127.0.0.1:8188`.
   - *(Lưu ý: do GitHub giới hạn 100 MB/file nên không thể commit trực tiếp file `.exe` 356 MB vào `.git`. Bạn có thể vào tab **Actions → Publish Windows Tools Release → Run workflow** để mirror sẵn bộ cài Windows lên GitHub Releases của repo, hoặc chép sẵn file `.exe`/`.msi` vào thư mục `installers/` để cài offline — xem `installers/README.md`.)*
   - *(Các cờ tùy chọn cho PowerShell: `-Interactive` để hiện menu hỏi từng bước, `-SkipTizen`, `-SkipBuild`, `-NoLaunch`, `-CertOnly`.)*
3. **Các lần mở sau:** Chỉ cần nhấn đúp chuột vào **`start-windows.bat`** để mở ngay **Local Control Center** (`http://127.0.0.1:8188`).

### Lấy DUID TV & Tạo Samsung Certificate Profile (Windows / macOS / Linux)

1. Trên **Samsung Smart TV**: mở mục **Apps** → nhập `12345` trên điều khiển để bật **Developer Mode** → nhập **Host PC IP** hiển thị trên Control Center → khởi động lại TV.
2. Trong **Control Center** (`http://127.0.0.1:8188`):
   - Bấm **Quét Wi-Fi tìm TV** (hoặc nhập IP TV) → bấm **Kết nối SDB & Lấy DUID** (DUID tự động copy vào Clipboard).
   - Nếu máy chưa có Certificate Manager / Samsung Certificate Extension, bấm **Cài Samsung Cert Ext** (hoặc chạy `npm run cert:install`).
   - Bấm **Mở Certificate Manager** (đã tự copy DUID sẵn để dán bằng `Ctrl+V` trên Windows / `Cmd+V` trên macOS):
     1. Bấm dấu **(+)** → chọn **Samsung** *(không chọn Tizen)*.
     2. Chọn loại thiết bị **TV** → đặt tên Profile (ví dụ: `TV01`).
     3. Tạo **Author Certificate** bằng tài khoản Samsung miễn phí.
     4. Ở bước **Distributor Certificate**, dán **DUID của TV** vừa lấy → hoàn tất.
3. Quay lại Control Center → bấm **Làm mới** (trạng thái chuyển sang **Sẵn sàng**) → bấm **Tự động Build & Cài lên TV**.

## Hướng dẫn sử dụng nhanh (CLI & Control Center)

### 0. Mở giao diện Control Center (Khuyên dùng — Đa nền tảng)

```bash
npm run ui
# Hoặc trên Windows: nhấn đúp start-windows.bat
```

Tự động mở trình duyệt tại `http://127.0.0.1:8188`:
- Card **Môi trường & Chứng chỉ Samsung**: hiển thị trạng thái OS, Node, Tizen CLI, SDB, Certificate Manager, Samsung Cert Profile, gói `.wgt` (đã ký / chưa ký) và nút 1-click **Cài Samsung Cert Ext**, **Mở Certificate Manager**, **Mở Package Manager**.
- Tự quét mạng Wi-Fi tìm tất cả TV Samsung đang bật và hiển thị sẵn **Host PC IP** của máy tính (tự lọc bỏ adapter ảo WSL/Hyper-V/Docker/VPN).
- 1 click **Bật/Dừng Local Proxy (`:8100`)**, **Test trên Chrome (chế độ TV)**, **Build Mods nhanh**, **Build .wgt**, **Kết nối SDB & Lấy DUID**, **Tự động Build & Cài lên TV**, và **Publish OTA lên GitHub**.

### 1. Test trực tiếp trên máy tính trước khi đẩy lên TV (Không cần Tizen Studio)

```bash
# Chạy server test local (HTTP proxy :8100 & Cobalt MITM proxy :8101)
npm run test:local
```

Sau đó mở trình duyệt:
- Mở nhanh: `http://127.0.0.1:8100/tv`
- Hoặc mở Chrome / Edge mô phỏng TV Samsung qua proxy `127.0.0.1:8101` (lệnh phù hợp Windows/macOS/Linux được in sẵn trong Terminal, hoặc bấm nút **Test trên Chrome** trong Control Center).

Chạy bài kiểm tra tự động (smoke test):
```bash
npm run test:verify
```

### 2. Build mods nhanh & đóng gói file `.wgt`

```bash
# Build nhanh chỉ mods + đồng bộ ota/ (khoảng 3-4 giây, KHÔNG cần Tizen Studio)
npm run build:mods

# Build đầy đủ + đóng gói & xác thực chữ ký release/YouTubePremium.wgt
npm run build
```

File đầu ra: `release/YouTubePremium.wgt` (~734 KB, đã xác thực đủ `author-signature.xml` + `signature1.xml` từ Samsung Certificate Profile).

Kiểm tra hoặc cài bổ sung Samsung Certificate Extension qua CLI:
```bash
# Kiểm tra trạng thái (chỉ đọc)
node scripts/install-tizen-cert.js --check

# Cài đặt tự động Certificate Manager + Samsung Certificate Extension + TV Extensions
npm run cert:install
```

### 3. Cài đặt / Cập nhật trực tiếp lên TV Samsung

1. Bật **Developer Mode** trên Samsung Smart TV và nhập IP máy tính vào mục **Host PC IP**, sau đó khởi động lại TV.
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

Lệnh này chạy `npm run build:mods` để cập nhật `ota/userScript.js` (~350 KB) + `ota/version.json` kèm mã SHA-256 và push lên nhánh `main` — TV sẽ tự nhận bản mới ở lần mở app tiếp theo.

## Cấu trúc dự án

- `setup-windows.bat` & `start-windows.bat` — Bộ khởi chạy 1-Click trên Windows (cài đặt môi trường & mở Control Center).
- `dashboard/` — Local Control Center (`server.js`, `index.html`) chạy đa nền tảng tại `http://127.0.0.1:8188`.
- `mods/` — Mã nguồn mod giao diện, chặn quảng cáo, SponsorBlock, Screen Off, logo Premium (`dist/userScript.js`).
- `standalone/` — Cấu hình Tizen TV (`config.xml`), màn hình chờ (`index.html`), icon tối ưu (`icon.png`, `icon_16b9.png`), và background proxy service (`standalone/service/`).
- `service/` — Dịch vụ DIAL hỗ trợ cast cho các đời TV không dùng Cobalt.
- `scripts/` — Bộ công cụ Node.js & PowerShell đa nền tảng:
  - `scripts/lib/tizen-env.js` — Tự phát hiện Tizen Studio / Certificate / Chrome / mạng LAN trên Windows, macOS, Linux.
  - `scripts/setup-windows.ps1` — Script PowerShell cài đặt 1-Click cho Windows 10/11 (tương thích PS 5.1 & PS 7+).
  - `scripts/install-tizen-cert.js` — Cài đặt & kiểm tra Samsung Certificate Extension / Certificate Manager / TV Extensions.
  - `scripts/build.js`, `scripts/deploy-tv.js`, `scripts/test-local.js`, `scripts/verify-local.js`, `scripts/ota-publish.js`.

## Ghi nhận

Dự án được tùy biến, gia cố ổn định và đóng gói độc lập dựa trên nền tảng mã nguồn mở GPL-3.0.
