# Thư mục bộ cài offline cho Windows (tùy chọn)

GitHub giới hạn tối đa **100 MB / file** trong Git repository, vì vậy không thể push trực tiếp bộ cài Windows của **Tizen Studio Web CLI** (~356 MB) vào `.git`.

Khi bạn nhấn đúp **`setup-windows.bat`** trên Windows, script sẽ **tự động** tìm và cài theo thứ tự ưu tiên sau (không cần bấm chọn):

1. **Bộ cài có sẵn trong thư mục `installers/` này** (nếu bạn copy sẵn file `.exe` / `.msi` vào đây — chạy được cả khi offline):
   - `web-cli_Tizen_SDK_10.0_windows-64.exe` (hoặc bất kỳ file `*Tizen*windows*.exe` nào)
   - `node-*-x64.msi` (tùy chọn, nếu máy chưa cài Node.js >= 18)
2. **GitHub Releases mirror của chính repo này** (tag `windows-tools`, hỗ trợ file tới 2 GB):
   - `https://github.com/Long23112002/youtube-premium/releases/download/windows-tools/web-cli_Tizen_SDK_10.0_windows-64.exe`
   - `https://github.com/Long23112002/youtube-premium/releases/download/windows-tools/node-v22-x64.msi`
   - Để tạo/cập nhật mirror này chỉ với 1 click: mở tab **Actions** trên GitHub → chọn **Publish Windows Tools Release** → bấm **Run workflow**.
3. **Trang CDN chính thức** (fallback tự động nếu chưa tạo Release mirror):
   - Samsung Tizen: `download.tizen.org` (`web-cli_Tizen_SDK_10.0_windows-64.exe` / `web-cli_Tizen_Studio_6.1_windows-64.exe`)
   - Node.js LTS: `winget` hoặc `nodejs.org/dist/latest-v22.x/` (có xác thực SHA-256)

> Các file `*.exe`, `*.msi`, `*.bin`, `*.zip` trong thư mục này đã được thêm vào `.gitignore` để tránh lỗi push quá giới hạn 100 MB của GitHub.
