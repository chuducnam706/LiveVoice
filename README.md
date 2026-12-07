# LiveVoice — Chrome Extension Dịch Giọng Nói Trực Tiếp (100% Miễn Phí)

Extension Chrome (Manifest V3) bắt trực tiếp âm thanh từ **bất kỳ tab nào** (YouTube, livestream, khóa học, video không có phụ đề...), nhận diện giọng nói bằng **Whisper AI chạy ngay trên máy (WebGPU/WASM)**, dịch sang tiếng Việt và **đọc lồng tiếng tự nhiên** — **không cần phụ đề, không cần API key, không tốn phí**.

## Cài đặt vào Chrome (3 bước)

1. Mở Chrome và truy cập: `chrome://extensions`
2. Bật công tắc **Developer mode** (Chế độ dành cho nhà phát triển) ở góc trên bên phải.
3. Bấm **Load unpacked** (Tải tiện ích đã giải nén) → chọn thư mục **`dist`** bên trong project này:
   `/Users/namcd/Documents/live-voice-translator/dist`
4. *(Khuyên dùng)* Bấm biểu tượng mảnh ghép 🧩 trên thanh công cụ Chrome → ghim **LiveVoice** để bấm nhanh.

## Cách sử dụng

1. Mở tab có video/audio (YouTube, Twitch, podcast, web bất kỳ…).
2. Bấm icon **LiveVoice** trên thanh công cụ Chrome.
3. Chọn **Ngôn ngữ gốc** của video (mặc định `Tiếng Anh`) và mô hình AI (mặc định `Cân bằng — Base`).
4. Bấm **▶ Bắt đầu dịch tab này**.
   - *Lần đầu tiên*, extension tự tải mô hình Whisper (~120 MB với bản Base) vào bộ nhớ đệm trình duyệt (chỉ tải 1 lần).
   - Khi giọng Việt bắt đầu đọc, âm lượng gốc của video sẽ tự động giảm êm xuống `22%` (Auto-duck) để bạn nghe rõ tiếng dịch.

## Phát triển & Build lại

```bash
npm install
npm test
npm run build
```
