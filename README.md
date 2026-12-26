# 🎯 Notion「coding course」演算法與程式實作建議指南

本指南整合自 Notion 課程「**coding course**」實戰講義中收錄的關鍵優化技巧、防禦性程式設計（Defensive Programming）觀念，以及演算法競賽的避坑指南。以下依據不同演算法與資料結構模組整理出核心建議內容：

---

## 📂 核心建議內容

### 1. 前綴和與差分 (Prefix Sums & Difference)
*   **強烈建議使用 1-based 索引**：將前綴和與差分陣列設計為 $1$-indexed（長度為 $N+1$），並將 `pref[0]` 初始化為 `0`。
    *   *原因*：在處理區間端點 $L=0$ 時，`pref[R] - pref[0]` 不會發生陣列索引越界（Out of Bounds）的執行期錯誤（Runtime Error），能大幅簡化邊界條件判定。

### 2. 模擬與矩陣幾何 (Simulation & Matrix Geometry)
*   **統一變數命名規範**：在實作二維矩陣或網格模擬題時，一律使用 `r` (Row) 和 `c` (Column) 來命名變數，避免混用 `x` 與 `y`。
    *   *原因*：混用 `x` 與 `y` 極易在進行轉置（Transpose）或邊界判定時引發錯位 Bug。
*   **複雜狀態轉移設計**：在面對複雜的狀態模擬時，**建議在草稿紙上先畫出狀態轉移的流程圖**再動筆寫程式，切忌一邊想一邊寫。

### 3. 二分搜尋法 (Binary Search)
*   **實數二分搜尋的精確度防禦**：進行浮點數二分搜尋時，為了保險起見，**強烈建議直接使用固定次數的迴圈（如 100 次）**，而非依賴精度差值（`r - l > eps`）作為終止條件。
    *   *原因*：這能保證完美的精確度與執行效率，徹底杜絕因浮點數精度限制導致的死鎖或無窮迴圈問題。

### 4. 雜湊與碰撞防禦 (Hashing & Collisions)
*   **生日悖論與雙雜湊防禦**：單雜湊的碰撞概率在資料量 $N \approx \sqrt{M}$ 時會大幅上升。
    *   *原因*：為了在競賽中防止被刻意設計的測資卡掉，**建議採用雙雜湊**（例如開兩個不同的模數如 $10^9+7$ 和 $10^9+9$）進行防禦。

### 5. 樹與動態節點優化 (Tree & Dynamic Node Optimization)
*   **記憶體池優化 (Memory Pool)**：在 C++ 中動態使用 `new` 節點會引發大量記憶體碎片與嚴重的常數時間延遲。
    *   *原因*：為了優化效能，建議在實戰中使用**靜態陣列分配器模擬指標**（即手寫靜態記憶體池）來分配節點空間。

### 6. 點集與映射 (Sets & Maps)
*   **I/O 效能優化**：在涉及大量資料結構（如 `set`、`map`）的操作與頻繁輸出入時，競賽中建議開啟 **Fast I/O** 以提高 I/O 效率。
    *   *範例*：
        ```cpp
        ios::sync_with_stdio(0);
        cin.tie(0);
        ```
*   **指定初始容量**：針對大數據量的自訂 Hash Map 等資料結構，初始化時建議指定初始容量以優化效能並避免頻繁的 Rehash。

### 7. 貪婪演算法極值處理 (Greedy Algorithms)
*   **負數邊界值初始化**：在貪婪選擇中，若區間或數值可能為負數，直接初始化為 `0` 會導致負數區間被錯誤過濾。
    *   *建議*：在 C++ 中建議使用 `numeric_limits<int>::min()` 或 `-2e9`，Java 中使用 `Integer.MIN_VALUE`，Python 中使用 `-float('inf')`。

### 8. 位元運算與符號防禦 (Bitwise Operations)
*   **符號位元防禦**：在實作位元遮罩時，`mask` 應被視為無符號的狀態字。
    *   *建議*：建議使用 `>>>`（無符號右移，如 Java/JS）或確保 `mask` 為非負整數以防符號位元干擾位元運算。

---

## 🛠️ 專案說明與同步機制
本專案的 `tutorials/` 目錄下存放了與 Notion 課程同步的講義 Markdown 檔案，可執行 `scripts/` 下的指令進行同步：
- `python3 scripts/sync_notion_tutorials.py`：將緩存的 Notion 課程講義套用至 `tutorials/*.md`。

## Coding Course 獨立 Notion API

課程網站使用自己的 Vercel API（`/api/coding-course/catalog`、`/api/coding-course/page/:id`）。
GitHub Pages 靜態版本使用同一個 taiwan-cp-guide Vercel API。兩者不依賴個人 Blog。
Notion 原始資料庫為 Coding Course 的 Topics 與 Domains；只展示課程既有的 lecture / assignment 類型。

預設讀取公開 Notion 資料並保留上一次已知的課程清單；公開 view 無法保證完整性，回傳 `complete: false` 時不會把暫時缺少的資料當成刪除。
若需完整、分頁式的官方 Notion API：
1. 建立獨立的只讀 Notion integration，僅分享 Coding Course 的 Topics / Domains（請確認其中 lecture / assignment 是預期公開的內容）。
2. 在 taiwan-cp-guide 的 Vercel Settings → Environment Variables 增加 `CODING_COURSE_NOTION_TOKEN`，選擇 Production 與 Preview。
3. 重新部署，檢查 catalog 的 `source: "notion-official"`、`complete: true`。
4. 官方 API 也可為已確認屬於課程目錄的頁面提供 Markdown 備援；公開 Notion blockMap 仍優先用於完整排版。
不得將 token 放入 front-end、GitHub 檔案或公開紀錄。

測試：`npm test`；部署後 `python3 scripts/production_smoke.py`。
