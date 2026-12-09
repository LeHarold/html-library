# 藏頁 · PAGEKEEP

適用於 Android、iPhone、iPad 與電腦的繁體中文 HTML 書庫 PWA。每本書可自行編輯、下載與設定分享權限。

## 本機試用

在專案資料夾執行：

```sh
python3 -m http.server 3000 --directory web
```

開啟 `http://localhost:3000`。可同時匯入多個 UTF-8 HTML 檔案，每個檔案最多 4 MB。書庫存於目前瀏覽器的 IndexedDB。首次成功載入後，可離線使用本機書庫。Android 與支援安裝的電腦瀏覽器可從瀏覽器選單安裝。iOS Safari 使用「分享 → 加入主畫面」。

HTML 原始碼模式可保留原始結構。修改視覺編輯器內文時，內文會儲存為可編輯的基本格式，包含段落、標題、清單及粗體等。需保留自訂標記、樣式或外部圖片時，請使用原始碼模式。閱讀器在隔離沙盒內允許本機與分享書頁執行腳本，並支援內嵌樣式與 HTTPS 圖片。匯入包含相對路徑素材的書頁時，請先把素材內嵌或改用 HTTPS 網址。

## GitHub Pages

1. 將整個專案推送到 `LeHarold/html-library` 的 `main` 分支。
2. 到儲存庫 **Settings → Pages** 將來源設為 **GitHub Actions**，再執行 **Publish GitHub Pages**。
3. 網址為 `https://leharold.github.io/html-library/`。雲端功能尚未設定時，本機功能可正常使用。
4. 在 **Settings → Secrets and variables → Actions → Variables** 設定分享服務的 `PAGEKEEP_API_URL`，再執行一次部署。現有工作流程已包含正式站使用的公開 OAuth Client ID。更換 OAuth 用戶端時，可用 `PAGEKEEP_GOOGLE_ID` 覆寫。

## Google Drive 與分享服務

1. 建立 Google Cloud 專案並啟用 Google Drive API。設定 OAuth 同意畫面，建立 **Web application** OAuth Client ID。Authorized JavaScript origins 新增 `https://leharold.github.io`。在本機使用 OAuth 時，須另外新增 `http://localhost:3000`。OAuth 應用仍在測試模式時，依 Google Cloud 設定加入測試帳號。
2. 登入 Cloudflare 並在其帳號下建立 D1 資料庫。把資料庫 ID 填入 `api/wrangler.toml`。檔案已設定正式站的 OAuth Client ID 和來源。預覽或本機測試若須連到 Worker，請把來源加入 `ALLOWED_ORIGINS`，以逗號分隔。
3. 進入 `api` 資料夾，執行下列命令，再把 Worker 網址填入 GitHub Actions 的 `PAGEKEEP_API_URL`。

```sh
npx wrangler d1 create pagekeep
# 將上一行取得的資料庫 ID 填入 wrangler.toml
npx wrangler d1 execute pagekeep --remote --file schema.sql
npx wrangler deploy
```

本機測試雲端功能時，可暫時填寫 `web/config.js`。這是公開設定檔，只放 OAuth Client ID 與 API 網址。

## 資料存放與權限

- 本機書庫綁定首次連接備份的 Google 帳號。多人共用裝置時，各自使用瀏覽器的使用者設定檔或 OS 帳號。
- Drive 備份位於帳號的應用程式資料空間。開啟自動備份後，網站會在連線且 Google 授權有效時備份變更。關閉網站或授權到期後，重新開啟並連接 Google 才會繼續。使用「合併雲端備份」可取回其他裝置的資料，同一本書以最近修改時間合併。
- 分享服務儲存已發布的內容，支援持連結可讀、僅指定 Google 帳號可讀和撤回分享。指定帳號是唯讀權限。將書頁改回私人或刪除時，服務會清除分享內容。相同書頁再次分享時會沿用原連結。
- GitHub 儲存網站程式、部署流程與資料庫結構 `api/schema.sql`。讀者名單、私人書頁、Drive 備份及上線資料庫中的書頁內容，由各服務依權限管理。

## 書庫整理與本機備份

- 搜尋會檢查書名與可抽取的 HTML 內文。可用標籤與最愛縮小結果，或切換清單檢視、多選匯出、加標籤及刪除。
- 「書庫設定」可查看站點儲存估計、切換主題、匯出整庫 JSON，以及合併本機備份。從 JSON 匯入的書頁預設為私人，既有分享連結需要透過原書頁管理。
- 閱讀器「操作」選單提供閱讀設定。選擇原始版面可保留書頁的原有字體和配色。

## 快速操作與版本歷史

- Ctrl+K 或 Cmd+K 開啟快速指令。斜線鍵可直接聚焦書庫搜尋。貼上 HTML 可從剪貼簿建頁，若瀏覽器未提供剪貼簿讀取，可手動貼入。
- 「書庫設定」可管理標籤、匯出 JSON 或將原始書頁打包為 HTML ZIP。JSON 適合合併還原，ZIP 內的 HTML 可獨立開啟。
- 編輯器保留最近五個先前版本。選取版本後會載入草稿，按儲存才會套用。閱讀器也可開啟停用腳本的純淨分頁，使用瀏覽器列印或另存 PDF。
