# LiveVoice — Real-Time Tab Audio Translator & AI Dubbing

> **Ngôn ngữ / Language:** [🇻🇳 Tiếng Việt](#tiếng-việt) · [🇬🇧 English](#english)

Chrome Extension (Manifest V3) that captures live audio from **any browser tab** (YouTube, livestreams, online courses, podcasts, videos without subtitles), transcribes speech locally with **Moonshine / Whisper AI (WebGPU / WASM)**, translates with **Google Translate or Context-Aware AI (Gemini, Groq, OpenAI, OpenRouter, DeepSeek, Ollama)**, and speaks natural real-time dubbing with automatic volume ducking.

---

<a id="tiếng-việt"></a>
## 🇻🇳 Tiếng Việt

### 1. LiveVoice hoạt động như thế nào?

Toàn bộ luồng dịch trực tiếp đi qua **4 bước theo thời gian thực**:

1. **Thu âm thanh tab & tách câu thông minh (`tabCapture` + `AudioWorklet` + VAD):**
   Bắt trực tiếp âm thanh từ tab đang mở, tự động cân bằng âm lượng (AGC) và cắt đoạn giọng nói theo nhịp nghỉ tự nhiên (kể cả khi có nhạc nền).
2. **Nhận diện giọng nói ngay trên máy (Local STT — miễn phí 100%):**
   Dùng **Moonshine** (cho tiếng Anh — nhanh gấp nhiều lần) hoặc **Whisper** (cho đa ngôn ngữ: Nhật, Trung, Hàn, Pháp, Đức, Tây Ban Nha, Nga, Thái, Indonesia) chạy hoàn toàn trên máy qua **WebGPU** (tự lùi về **WASM** nếu máy không hỗ trợ).
3. **Dịch thuật theo ngữ cảnh (Google Translate hoặc AI LLM):**
   - **Mặc định:** Dùng **Google Translate** (miễn phí 100%, không cần API key), dự phòng Chrome Built-in Translator và MyMemory.
   - **Nâng cao (AI theo ngữ cảnh):** Khi bạn chọn nhà cung cấp AI và nhập API key (hoặc nối Ollama cục bộ), LiveVoice tự động gửi kèm **tiêu đề tab/video** + **5 câu hội thoại gần nhất** để:
     - Dịch thoát ý, tự nhiên theo văn nói, giữ đúng chủ đề và đại từ xưng hô.
     - Tự sửa nhẹ các lỗi nghe nhầm từ đồng âm hoặc tên riêng của bộ nhận diện giọng nói.
     - Tự động dự phòng về **Google Translate** nếu AI quá tải (`429`), sai key (`401`/`403`) hoặc phản hồi chậm (`> 4.5s`), đảm bảo không bao giờ bị mất tiếng.
4. **Lồng tiếng & Auto-duck (TTS):**
   Đọc bản dịch theo thời gian thực (Google TTS tự nhiên hoặc giọng hệ thống macOS/Chrome) và tự động hạ âm lượng gốc của video xuống `20%` khi giọng dịch đang đọc.

---

### 2. Cài đặt & Build vào Chrome

#### Yêu cầu
- **Node.js** (v18+ khuyến nghị)
- **Google Chrome** (hoặc trình duyệt nhân Chromium)

#### Bước 1: Clone dự án và build thư mục `dist/`

```bash
git clone https://github.com/chuducnam706/LiveVoice.git
cd LiveVoice
npm install
npm test
npm run build
```

Sau khi chạy `npm run build`, toàn bộ mã tiện ích đã đóng gói nằm trong thư mục `dist/`.

#### Bước 2: Nạp tiện ích vào Chrome
1. Mở Chrome và truy cập: `chrome://extensions`
2. Bật công tắc **Developer mode** *(Chế độ dành cho nhà phát triển)* ở góc trên bên phải.
3. Bấm **Load unpacked** *(Tải tiện ích đã giải nén)* → chọn thư mục **`dist`** bên trong project `LiveVoice`.
4. *(Khuyên dùng)* Bấm biểu tượng mảnh ghép 🧩 trên thanh công cụ Chrome → ghim **LiveVoice** để bật nhanh.
5. *(Khi cập nhật code mới)* Chạy lại `npm run build`, sau đó vào `chrome://extensions` bấm nút **Reload (↻)** ở thẻ **LiveVoice**.

---

### 3. Hướng dẫn thêm tác vụ AI (Dịch sát nghĩa & tự nhiên hơn)

Mở Popup **LiveVoice** → tìm mục **Động cơ dịch (AI theo ngữ cảnh)**.

#### So sánh các động cơ dịch được hỗ trợ

| Động cơ dịch | Model mặc định | Cần API Key? | Phù hợp cho |
| :--- | :--- | :---: | :--- |
| **Google Translate** | *(mặc định)* | Không | Dùng ngay miễn phí 100%, không cần cấu hình |
| **Google Gemini AI** | `gemini-3.5-flash-lite` | Có *(có Free Tier)* | Dịch tiếng Việt rất tự nhiên, sát nghĩa, có gói miễn phí |
| **Groq AI** | `llama-3.3-70b-versatile` *(hoặc `llama-3.1-8b-instant`)* | Có *(có Free Tier)* | Phản hồi siêu nhanh; `llama-3.1-8b-instant` có hạn mức ngày lớn (~2,5–3,5h/ngày) |
| **OpenAI** | `gpt-4.1-nano` | Có *(trả phí)* | Ổn định, chi phí rất thấp (~$0.02–$0.05/giờ) |
| **Custom OpenAI-Compatible** | `qwen2.5:7b` *(hoặc `gemma3:4b`)* | Tùy chọn | Dùng cho **OpenRouter, DeepSeek**, hoặc **Ollama / LM Studio** chạy cục bộ 24/24 |

#### Cách 1: Lấy API Key miễn phí — Google Gemini
1. Truy cập https://aistudio.google.com/apikey và đăng nhập bằng Gmail.
2. Bấm **Create API key** → tạo khóa mới.
3. Copy chuỗi ở cột **API key** bắt đầu bằng **`AIza...`** *(dài ~39 ký tự)*.
   > **Lưu ý:** Không copy nhầm cột **Project** có dạng `gen-lang-client-...` (đó là tên Project, không phải API key).
4. Trong LiveVoice: chọn **Google Gemini AI** → dán key vào ô **API Key** → bấm **Kiểm tra kết nối**.
   *(Nếu tài khoản/khu vực báo lỗi 404 với model mặc định, có thể đổi ô **Model AI** sang `gemini-2.5-flash-lite`.)*

#### Cách 2: Lấy API Key miễn phí — Groq AI (siêu nhanh, lâu hết lượt)
1. Truy cập https://console.groq.com/keys và đăng nhập bằng Google/GitHub.
2. Bấm **Create API Key** → đặt tên (ví dụ `LiveVoice`) → **Submit**.
3. Copy ngay chuỗi bắt đầu bằng **`gsk_...`** *(chỉ hiển thị 1 lần)*.
4. Trong LiveVoice: chọn **Groq AI** → dán key vào ô **API Key**.
   - Giữ `llama-3.3-70b-versatile` để dịch mượt nhất (~30–45 phút/ngày).
   - Hoặc đổi sang `llama-3.1-8b-instant` để dịch lâu nhất (~2,5–3,5 tiếng/ngày).
5. Bấm **Kiểm tra kết nối** (khi thành công, LiveVoice tự động lưu cấu hình).

> **Mẹo cộng dồn miễn phí:** Bạn có thể nhập sẵn key cho cả **Gemini** và **Groq** — LiveVoice lưu key tách biệt cho từng hãng. Hết lượt bên này chỉ cần đổi dropdown sang hãng kia.

#### Cách 3: Dịch AI 24/24 miễn phí không giới hạn bằng Ollama (chạy trên máy)
1. Cài **Ollama** tại https://ollama.com/download (hoặc `brew install --cask ollama` trên macOS).
2. Tải 1 model nhẹ có tiếng Việt tốt:
   ```bash
   ollama pull gemma3:4b     # Nhẹ (~3.3 GB), nhanh, hợp máy 16GB RAM
   # hoặc:
   ollama pull qwen2.5:7b    # Dịch sâu hơn (~4.7 GB)
   ```
3. **Mở quyền cho Chrome Extension gọi Ollama (bắt buộc để tránh lỗi `403`):**
   - Trên **macOS**:
     ```bash
     launchctl setenv OLLAMA_ORIGINS "chrome-extension://*"
     ```
     Sau đó **Quit hẳn app Ollama** trên thanh menu bar rồi **mở lại**.
   - Hoặc chạy trực tiếp từ Terminal:
     ```bash
     OLLAMA_ORIGINS="chrome-extension://*" ollama serve
     ```
4. Trong LiveVoice: chọn **Custom OpenAI-Compatible** → để trống **API Key**, điền **Model AI** là `gemma3:4b`, giữ **Base URL** là `http://localhost:11434/v1` → bấm **Kiểm tra kết nối**.

---

### 4. Giải thích chi tiết các cài đặt trong Popup

- **Ngôn ngữ gốc / Dịch sang:** Chọn ngôn ngữ âm thanh trong video và ngôn ngữ đầu ra (`Tiếng Việt` hoặc `Tiếng Anh`).
- **Chế độ AI nghe (Local STT):**
  - *Siêu nhanh (~50–60 MB):* `Moonshine Tiny` (EN) / `Whisper Tiny` — nhẹ nhất, hợp máy yếu.
  - *Cân bằng · khuyên dùng (~100–120 MB):* `Moonshine Base` (EN) / `Whisper Base` — cân bằng tốt giữa tốc độ và độ chính xác.
  - *Chính xác cao (~550 MB):* `Whisper Small` — nghe rõ tên riêng/giọng khó, nên dùng trên máy có WebGPU mạnh.
- **Động cơ dịch & Model AI:** Chọn nhà cung cấp dịch và tên model tùy chỉnh.
- **Phong cách dịch:**
  - *Tự nhiên · lồng tiếng (khuyên dùng):* Thoát ý, văn nói trôi chảy, câu gọn vừa nhịp đọc video.
  - *Sát nghĩa · kỹ thuật / học thuật:* Ưu tiên độ chính xác thuật ngữ và đầy đủ ý nghĩa.
- **Đọc lồng tiếng (TTS) & Giọng đọc:**
  - *Tự nhiên (Google TTS · dự phòng giọng máy):* Dùng giọng đọc Google tự nhiên, tự lùi về giọng hệ thống khi cần.
  - *Chỉ dùng giọng máy (macOS / Chrome):* Đọc offline bằng giọng có sẵn của máy (ưu tiên giọng `Linh`).
- **Tốc độ đọc (`0.8x` – `1.8x`):** Mặc định `1.3x` để kịp nhịp video tiếng Anh nói nhanh; app cũng tự tăng nhẹ tốc độ khi hàng đợi bị trễ.
- **Tiếng gốc khi đang đọc (Auto-duck):** Tự giảm âm lượng gốc của tab xuống mức này (mặc định `20%`) khi giọng Việt đang phát và tăng lại êm ái khi ngừng đọc.
- **Hiện chữ nổi trên video:** Tắt mặc định; bật nếu muốn xem thêm phụ đề nổi ở đáy video.

---

### 5. Bảo mật & Cơ chế dự phòng

- **Lưu trữ cục bộ & tách biệt:** API key chỉ lưu trên máy bạn trong `chrome.storage.local`, tách riêng theo từng nhà cung cấp (`gemini`, `groq`, `openai`, `custom`), không bao giờ gửi key của hãng này sang hãng khác và không lộ sang nội dung trang web (`content.js`).
- **Xác thực qua Header & kiểm tra đầu vào:** Gemini dùng header `x-goog-api-key` (không gắn key lên URL); OpenAI-compatible dùng header `Authorization: Bearer`. Custom Base URL chỉ chấp nhận `https://` (chỉ cho phép `http://` với `localhost` / `127.0.0.1`). Key được lọc bỏ khỏi mọi thông báo lỗi.
- **Không gián đoạn khi AI lỗi / hết lượt:** Khi gặp lỗi `429` (tạm nghỉ AI 8 giây), lỗi `401`/`403`/`404` (tạm nghỉ AI 30 giây), hoặc quá thời gian chờ (`4.5s`), LiveVoice tự động lùi về **Google Translate** và hiển thị rõ lý do ở dòng trạng thái.

---

### 6. Xử lý lỗi thường gặp

| Triệu chứng / Lỗi | Nguyên nhân & Cách khắc phục |
| :--- | :--- |
| `API key not valid (400)` trên Gemini | Bạn đang dán nhầm **Project ID** (`gen-lang-client-...`). Hãy copy đúng mã **API key** bắt đầu bằng `AIza...`. |
| `Không tìm thấy Model (404)` | Tên model chưa hỗ trợ trên tài khoản/khu vực của bạn. Thử đổi sang `gemini-2.5-flash-lite` (Gemini) hoặc `llama-3.1-8b-instant` (Groq). |
| Lỗi `403` khi kết nối Ollama | Chưa mở `OLLAMA_ORIGINS="chrome-extension://*"` hoặc chưa khởi động lại app Ollama sau khi đặt biến môi trường. |
| `Vượt giới hạn gọi AI (429)` | Đạt giới hạn phút/ngày của Free Tier. App đã tự dự phòng Google Translate; bạn có thể chờ reset hoặc đổi sang hãng khác. |
| Không thu âm thanh ở tab hệ thống | Chrome chặn `tabCapture` trên `chrome://`, `chrome-extension://`, Chrome Web Store. Hãy chuyển sang tab YouTube / trang video thông thường. |

---
---

<a id="english"></a>
## 🇬🇧 English

### 1. How LiveVoice Works

LiveVoice runs a **4-stage real-time pipeline** directly inside Chrome:

1. **Tab Audio Capture & Adaptive VAD (`tabCapture` + `AudioWorklet`):**
   Captures audio from the active tab, normalizes quiet volumes via Automatic Gain Control (AGC), and slices speech at natural pauses or vocal energy dips (even over background music).
2. **On-Device Speech-to-Text (100% Free Local STT):**
   Uses **Moonshine** (for fast English recognition) or **Whisper** (for Japanese, Chinese, Korean, French, German, Spanish, Russian, Thai, Indonesian) running locally via **WebGPU** with automatic **WASM** fallback.
3. **Context-Aware Translation (Google Translate or AI LLM):**
   - **Default:** Zero-config **Google Translate** (free, no API key), with Chrome Built-in Translator and MyMemory fallbacks.
   - **Optional AI Mode:** When configured with an API key (or local Ollama), LiveVoice sends the **active tab/video title** plus a **5-turn rolling conversation window** so the LLM:
     - Produces natural, spoken-style translations with consistent tone and pronouns.
     - Gently corrects minor STT homophone or proper-noun misrecognitions from context.
     - Automatically falls back to **Google Translate** on rate limits (`429`), invalid keys (`401`/`403`), or timeouts (`> 4.5s`) so playback never stalls.
4. **Real-Time Dubbing & Auto-Ducking (TTS):**
   Speaks translated phrases via natural Google TTS or OS system voices and smoothly ducks original tab audio down to `20%` while dubbing plays.

---

### 2. Installation & Chrome Setup

#### Prerequisites
- **Node.js** (v18+ recommended)
- **Google Chrome** (or Chromium-based browser)

#### Step 1: Clone, Test & Build

```bash
git clone https://github.com/chuducnam706/LiveVoice.git
cd LiveVoice
npm install
npm test
npm run build
```

This generates the ready-to-load Chrome extension bundle inside `dist/`.

#### Step 2: Load into Chrome
1. Open Chrome and navigate to `chrome://extensions`.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the **`dist`** folder inside the `LiveVoice` directory.
4. *(Recommended)* Click the puzzle icon 🧩 in Chrome's toolbar and pin **LiveVoice**.
5. *(After code updates)* Run `npm run build`, then click the **Reload (↻)** button on the **LiveVoice** card in `chrome://extensions`.

---

### 3. Adding AI Translation Providers

Open the **LiveVoice** popup and expand **Động cơ dịch (AI theo ngữ cảnh)** *(Translation Engine)*.

#### Supported Providers

| Provider | Default Model | API Key Required? | Best For |
| :--- | :--- | :---: | :--- |
| **Google Translate** | *(built-in)* | No | Instant 100% free use with zero configuration |
| **Google Gemini AI** | `gemini-3.5-flash-lite` | Yes *(Free Tier available)* | Natural, context-aware Vietnamese & multilingual dubbing |
| **Groq AI** | `llama-3.3-70b-versatile` *(or `llama-3.1-8b-instant`)* | Yes *(Free Tier available)* | Ultra-low latency; `llama-3.1-8b-instant` offers high daily free quota (~2.5–3.5 hrs/day) |
| **OpenAI** | `gpt-4.1-nano` | Yes *(paid)* | Reliable, ultra-low cost (~$0.02–$0.05/hour) |
| **Custom OpenAI-Compatible** | `qwen2.5:7b` *(or `gemma3:4b`)* | Optional | **OpenRouter, DeepSeek**, or unlimited 24/7 local **Ollama / LM Studio** |

#### Option A: Free Google Gemini API Key
1. Go to https://aistudio.google.com/apikey and sign in with Google.
2. Click **Create API key**.
3. Copy the key string from the **API key** column starting with **`AIza...`** (~39 chars).
   > **Note:** Do not copy the **Project ID** (`gen-lang-client-...`) — that is the project name, not the API key.
4. In LiveVoice, select **Google Gemini AI**, paste your `AIza...` key, and click **Kiểm tra kết nối** *(Test Connection)*.
   *(If your account/region returns HTTP 404 for the default model, switch **Model AI** to `gemini-2.5-flash-lite`.)*

#### Option B: Free Groq API Key (Ultra-Fast, Generous Daily Quota)
1. Go to https://console.groq.com/keys and sign in with Google or GitHub.
2. Click **Create API Key**, give it a name (e.g., `LiveVoice`), and submit.
3. Copy the **`gsk_...`** key immediately *(shown once)*.
4. In LiveVoice, select **Groq AI** and paste your key:
   - Keep `llama-3.3-70b-versatile` for top translation quality (~30–45 min/day free).
   - Switch to `llama-3.1-8b-instant` for maximum free duration (~2.5–3.5 hrs/day free).
5. Click **Kiểm tra kết nối** *(Test Connection)* — a successful test automatically saves the configuration.

#### Option C: Unlimited 24/7 Local AI with Ollama (No API Key)
1. Install **Ollama** from https://ollama.com/download (or `brew install --cask ollama` on macOS).
2. Pull a fast multilingual model:
   ```bash
   ollama pull gemma3:4b     # Lightweight (~3.3 GB), fast on 16GB Apple Silicon
   # or:
   ollama pull qwen2.5:7b    # Higher translation nuance (~4.7 GB)
   ```
3. **Allow Chrome Extension origins (required to prevent HTTP `403`):**
   - On **macOS**:
     ```bash
     launchctl setenv OLLAMA_ORIGINS "chrome-extension://*"
     ```
     Then **Quit** the Ollama menu-bar app completely and reopen it.
   - Or launch manually from terminal:
     ```bash
     OLLAMA_ORIGINS="chrome-extension://*" ollama serve
     ```
4. In LiveVoice, select **Custom OpenAI-Compatible**, leave **API Key** blank, set **Model AI** to `gemma3:4b`, keep **Base URL** as `http://localhost:11434/v1`, and click **Kiểm tra kết nối**.

---

### 4. Settings Reference

- **Source / Target Language:** Spoken language in the tab and output dubbing language (`Vietnamese` or `English`).
- **Local STT Model (`whisperModel`):**
  - *Fast (~50–60 MB):* `Moonshine Tiny` (EN) / `Whisper Tiny` — lowest resource usage.
  - *Balanced (~100–120 MB):* `Moonshine Base` (EN) / `Whisper Base` — recommended default.
  - *Accurate (~550 MB):* `Whisper Small` — best recognition for accents and technical terms.
- **Translation Engine & Model ID:** Switch between Google Translate and any configured AI provider without losing saved keys for other providers.
- **Translation Tone (`aiTone`):**
  - *Natural · Dubbing (default):* Concise, conversational phrasing timed cleanly for spoken audio.
  - *Accurate · Technical / Academic:* Prioritizes fidelity and domain terminology.
- **TTS & Voice Provider:** Automatic Google TTS with OS voice fallback, or local system voice only.
- **Speech Rate (`0.8x` – `1.8x`):** Default `1.3x` with dynamic lag catch-up.
- **Auto-Duck Original Volume:** Lowers original tab volume (default `20%`) while translated audio plays and ramps back smoothly afterward.
- **Floating Video Overlay:** Off by default; enable to show translated captions at the bottom of the page.

---

### 5. Security & Reliability Design

- **Per-Provider Isolated Storage:** API keys are stored strictly locally in `chrome.storage.local`, scoped per provider (`gemini`, `groq`, `openai`, `custom`) to prevent cross-provider credential leakage, and are never exposed to webpage content scripts (`content.js`).
- **Header Auth & Input Validation:** Gemini uses the `x-goog-api-key` header (never URL query strings); OpenAI-compatible endpoints use `Authorization: Bearer`. Custom Base URLs strictly require `https://` for remote hosts (`http://` is permitted only for `localhost` / `127.0.0.1`). Model IDs are validated against path/query injection, and keys are scrubbed from error messages.
- **Graceful Fallback & Cooldown:** On `429` rate limits (8s cooldown), `401`/`403`/`404` config errors (30s cooldown), or `4.5s` timeouts, LiveVoice seamlessly falls back to **Google Translate** and surfaces the reason in the popup status bar.

---

### 6. Troubleshooting

| Issue / Error | Cause & Fix |
| :--- | :--- |
| `API key not valid (400)` on Gemini | Pasted a Google Cloud **Project ID** (`gen-lang-client-...`) instead of the actual **API key** (`AIza...`). |
| `Model / Endpoint not found (404)` | The entered model ID is unavailable for your account/region. Try `gemini-2.5-flash-lite` (Gemini) or `llama-3.1-8b-instant` (Groq). |
| `403 Forbidden` with Ollama | `OLLAMA_ORIGINS` does not allow `chrome-extension://*`. Set the env var and restart Ollama. |
| `Rate limit exceeded (429)` | Free tier minute/day quota reached. LiveVoice automatically falls back to Google Translate; wait for reset or switch providers. |
| Cannot capture system pages | Chrome restricts `tabCapture` on `chrome://`, `chrome-extension://`, and Chrome Web Store tabs. Switch to a regular video tab. |

---

### 7. Development & Testing

```bash
npm install        # Install dependencies
npm test           # Run unit & integration tests (Node built-in test runner)
npm run build      # Bundle extension into dist/ (Vite + ORT assets + icons)
```
