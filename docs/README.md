# Tài liệu kỹ thuật — YouTube Premium (Samsung Tizen TV)

- **Tác giả:** Nguyễn Hải Long
- **Repository:** https://github.com/Long23112002/youtube-premium

## 1. Kiến trúc ứng dụng

Ứng dụng được đóng gói thành một file `.wgt` duy nhất (`standalone/`) gồm 2 thành phần:

1. **Cobalt Frontend (`standalone/config.xml`):**
   - Khởi chạy engine Cobalt (`com.samsung.tv.cobalt`) của TV Samsung trỏ tới `https://www.youtube.com/tv` thông qua proxy nội bộ `http://127.0.0.2:8101`.
   - Bật sẵn `html5.4k.support=true`, `multiview_support=true`, và `microphone.support=1`.
2. **Hardened Local Proxy Service (`standalone/service/`):**
   - Chạy nền như một Tizen Web Service (`ytp9X2mK71.StandaloneService`).
   - Tự tạo và cache CA/host certificate trong `/home/owner/share/`.
   - Phục vụ trực tiếp `userScript.js` đã được build và nhúng cục bộ tại `/__ytp_local/userScript.js`, không phụ thuộc CDN bên ngoài.

## 2. Tùy biến & Build

- **Đổi tên / ID / cấu hình TV:** chỉnh `standalone/config.xml`.
- **Thay icon ứng dụng:**
  - `standalone/icon.png` (`1024×1024` PNG)
  - `standalone/icon_16b9.png` (`1920×1080` PNG)
- **Đổi Certificate Profile khi build:**
  ```bash
  TIZEN_PROFILE=TV01 npm run build
  ```
- **Chạy kiểm thử cục bộ trên macOS:**
  ```bash
  npm run test:verify
  npm run test:local
  ```

## 3. Cập nhật lên TV Samsung

```bash
npm run build
npm run deploy:tv -- <IP_TV>
```

Nếu gặp lỗi chứng chỉ khi cài lên TV thật, hãy kiểm tra **Samsung Certificate Manager** để đảm bảo DUID của TV đã được thêm vào Distributor Certificate của profile đang dùng, sau đó chạy lại `npm run build`.
