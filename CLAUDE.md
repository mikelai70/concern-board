# CLAUDE.md｜concern-board（關注點共編投票工具）

## 你在做什麼
為 PrMC「3.成案期決策演練工作坊」（2026/12/11）開發一個即時共編與投票的網頁工具，並保留日後重複使用、改成其他活動的彈性。
**唯一的規格來源：`docs/spec.md`**（關注點共編投票工具_規格_v1.0）。動手前先讀 Part B。
工作坊設計方提出的需求文件（例如 `docs/concern-board_v0.5_交接需求.md`）是**需求輸入**，不是規格：經 Mike 確認後先寫進 `docs/spec.md` 的決策紀錄，之後一律以 spec 為準。

## 鐵則
1. **決策紀錄 T1～T30、R1～R6 不得自行重新詮釋。** 發現規格有問題時，停下來向 Mike 說明並提出建議，經同意後先改 `docs/spec.md` 的決策紀錄，再改程式。
2. 業務規則只能寫在 `logic.js`（純函式），畫面只能呼叫它。
3. PIN 不能出現在任何能被讀到的路徑，也不能存進 localStorage。JSON 匯出不包含 `access` 和 `secrets`。
4. 不新增外部網域。只能使用：gstatic（Firebase SDK 10.12.0）、cdn.sheetjs.com（0.20.3）、`*.firebaseio.com`、googleapis。QR code 套件要內嵌。
5. 不需要 build：靜態的 `index.html`、`app.js`、`logic.js`，直接用 GitHub Pages 發布。
6. 介面用繁體中文（台灣用語）。

## 專案結構
```
index.html            # 畫面骨架與樣式；依 #/ 路由切換畫面
app.js                # 畫面邏輯、Firebase 讀寫、即時存檔、匯出入
logic.js              # 純函式：tally、rankCompetition、maxVotes、mergeItems、unmerge、validateConfig、匯出入轉換、nextPhase、dupNameWarnings
vendor/qrcode.js      # 內嵌的 QR code 套件
config/templates/prmc-workshop.json
config/templates/prmc-workshop.rehearsal.json  # 彩排示範題目（假資料）
database.rules.json   # 安全規則；OWNER_UID 由 Mike 提供
firebase.json, .firebaserc
firebase.test.json    # 權限測試專用的 emulator 連接埠（19000／19099），不會和 npm run dev 衝突
tests/golden.test.js  # G1～G17
tools/                # dev.js（本機練習環境）、serve.js、sim-helpers.js、sim-voters.js
tests/rules.test.js   # 權限測試（emulator）
docs/spec.md          # 規格
docs/release-notes.md # 每個版本的 release note
docs/handover-v0.4.md # 交接給工作坊設計 package v0.9.9 的操作文件；工具行為改變時一併更新
docs/concern-board_v0.5_交接需求.md  # 工作坊設計 v0.9.15 提出的 v0.5 需求（U1～U10、T31～T42、驗收 A1～A12）；需求輸入，不是規格
```

## 常用指令
```bash
npm install                                   # 只安裝測試用的 dev 依賴
npm run test:golden                           # golden test
npm run test:rules                            # 權限測試（自動啟動 emulator，需要 Java）
npm run dev                                   # 本機預覽：emulator＋示範場次 TEST26＋網頁 http://localhost:8000/
node tools/sim-helpers.js                     # （npm run dev 執行中）模擬 5 位小幫手同時輸入
node tools/sim-voters.js                      # （npm run dev 執行中）模擬 30 人投票，比對 G1、G2
npx firebase deploy --only database           # 部署安全規則（要先經 Mike 同意）
```
- 給 Mike 的本機練習步驟（帳號、PIN、要檢查的畫面、常見問題）寫在 `README.md`；改動 `tools/dev.js` 時一併更新。
- 在 localhost 開啟時預設連 emulator；網址加 `?prod`（例如 `http://localhost:8000/?prod#/admin`）才連正式 Firebase。

## 工作流程
- 依 `docs/spec.md` B9 的分版開發，**一次一個版本**，每個版本開一個分支（`v0.1`、`v0.2`…）。
- 每個版本完成後：
  1. 跑 golden test 和權限測試，全部通過；
  2. 依 B8 做實機檢查（多分頁、手機尺寸）；
  3. 在 `docs/release-notes.md` 寫 release note（新增、修改、已知限制、驗證結果）；
  4. 向 Mike 報告，**經同意後**才合併進 main、`git push`、部署安全規則。
- 刪除檔案、強制推送、更動 Firebase 專案設定之前，一律先問 Mike。

## v0.5 開發流程（2026/12/02 Mike 指示；需求：`docs/concern-board_v0.5_交接需求.md`）
時程：12/4 前完成並驗收；12/8 建立正式場次前再測一次。12/8 前沒完成的項目，工作坊改走備案。

**開工前（先不要寫程式）**
1. 讀本檔、交接需求，以及 `docs/` 裡的 spec、handover-v0.4、release-notes；看過現有程式碼。
2. 回覆 Mike：
   - (a) 對 U1～U10 的理解，每項一句話；
   - (b) 需求和現有規格、程式之間的矛盾、做不到或需要 Mike 決定的地方（附建議做法）；
   - (c) 會動到哪些檔案、Firebase rules 要不要改；
   - (d) 分批計畫與每批的驗證方式（順序見下）。
3. Mike 確認後：**先把 T31～T42 和 Mike 對 (b) 的決定寫進 `docs/spec.md`**（鐵則 1），再從 main 開分支 `v0.5` 寫程式。

**分批順序**（交接需求第 0 段，調整：模擬資料的題目部分提前，讓每一批都能用同一份資料驗證）
1. U8 題目資料（「加入模擬資料」：全場輪流問答 20 題、小組關注點 26 題）＋ U1 ＋ U5（含 U7）
2. U9 大組分享組別按鈕
3. U2、U3 合併來源條列
4. U8 模擬投票（「產生模擬投票」按鈕）
5. U4 投影版面自動調整

**每批完成後**
- 跑 golden test、權限測試（全部通過），以及交接需求第 7 節對應的驗收 A1～A12，附結果。
- 用「加入模擬資料」建一個測試場次（本機練習環境），實際操作這一批對應的投影畫面，附截圖或描述。
- 附這一批的 release note（白話繁體中文），累積到 `docs/release-notes.md` 的 v0.5。
- 交接需求有 U10（同組兩台裝置同時登入）等需要實機的項目，無法在本機驗證時要寫明。

**全部完成後**
- 補齊 spec 的驗證方式與分版（B8、B9）、release notes v0.5，並更新交接文件（工具行為改變時）。
- 告訴 Mike：怎麼部署（含 Firebase rules）、怎麼合併到 main、12/8 預演要看哪些畫面。合併、推送、部署規則仍要先經 Mike 同意。

## 環境資訊（由 Mike 在設定步驟中提供）
- Firebase 專案：`concern-board`（Realtime Database 在 asia-southeast1：`https://concern-board-default-rtdb.asia-southeast1.firebasedatabase.app`）
- Firebase config：已貼在 `app.js` 開頭的 `FIREBASE_CONFIG`（Web API key 本來就公開，不是密鑰）
  ```js
  {
    apiKey: "AIzaSyAE0B9DeyIRA4FhZxc_SoHXb_f_EjtVcr0",
    authDomain: "concern-board.firebaseapp.com",
    databaseURL: "https://concern-board-default-rtdb.asia-southeast1.firebasedatabase.app",
    projectId: "concern-board",
    storageBucket: "concern-board.firebasestorage.app",
    messagingSenderId: "959094466354",
    appId: "1:959094466354:web:3f9c1acd6ebb775c45192b"
  }
  ```
- OWNER_UID：`BkEeFSDkL9YW98rv5qxFTgG06Lu1`（已替換進 `database.rules.json`）
- GitHub repo：`https://github.com/mikelai70/concern-board/`
- GitHub Pages 網址：`https://mikelai70.github.io/concern-board/`（需在 repo 的 Settings → Pages 開啟，來源選 main 分支根目錄）
- 本機開發環境（2026/11/20）：Node.js 26 LTS、Java 21（Temurin，emulator 需要）、firebase-tools 裝在專案的 devDependencies，用 `npx firebase` 執行
- 注意：資料庫網址不是 `*.firebaseio.com`，而是 `*.asia-southeast1.firebasedatabase.app`（Firebase 新區域的網域）。公司網路需確認這個網域也能連線
- 公司網路已驗證（2026/11/19）：github.io、gstatic、firebaseio、googleapis、cdn.sheetjs.com 都能連線，即時連線也正常
