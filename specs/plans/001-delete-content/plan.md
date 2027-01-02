# 系統分析規劃 — 刪除內容（001-delete-content）

> **已實作並提交（Shipped, `dbcd3bc`）。** 本文件是實作前的規劃紀錄，內文的「未提交工作樹實作」與未建立的 `contracts/`、`tasks.md` 均已過時；功能已上線（`content.deleted_at`、migration 0017、`DELETE /api/content/:id`）。下列決策紀錄（`decisions.md`）中仍未修的缺口（clip pending 未排除已刪項目、PATCH 缺 `isNull` 守衛、UI G1/G2）保留於該文件末節，不要視為已完成。Live guidance: `CLAUDE.md` "Delete content"。

> 來源 truth：
>
> - 根目錄 `plan.md`（RUDRM 設計/建置計畫，唯一既有設計文件；§8 分享與稽核、§3 租約時間限制）
> - `CLAUDE.md`（「Creator & admin console」中「Delete content」段落：既有 invariants、milestone 8 慣例）
> - `TODO.md:40`「how to delete content from my list?」（本功能需求原文，未提交 diff 已將其勾選 `- [x]`）
> - 未提交工作樹實作：`server/server/api/content/[id].delete.ts`、`server/drizzle/0017_*`、`server/server/db/schema.ts:166` `content.deletedAt`
>
> 本輪限制（Phase 1 對齊結果）：
>
> - 本 repo 無 `specs/` plan package、無 `specs/truth/**`、無 `.agents/constitution/**`。依 skill SOP Phase 1.4：本 skill 不建立/修改 truth，故不建立 `specs/truth/**`，而以根目錄 `plan.md` + `CLAUDE.md` 為 truth 基線。
> - 無 `spec.md` / `research.md` / `truth-delta.md` 既有檔案（全 repo glob 無結果）；差異直接由未提交 diff 與上述兩份文件推導。
> - 無 `work-route` skill 可讀（`C:\Users\peste\.claude\skills\work-route` 不存在），故 clade 覆寫規則不適用；其餘照 skill 原文執行。

## 專案結構

### 文件結構（本功能）

```text
specs/plans/001-delete-content/
├── plan.md
├── decisions.md        （data-plan / api-plan 依 Wave 產出，見「委派」節）
├── contracts/
│   └── delete-content-api.md   （api-plan 主產物）
└── tasks.md            （Phase 4 後由 /tasks 或後續 planner 產出）
```

### 原始碼結構（儲存庫根目錄）

```text
server/
├── app/
│   └── pages/content/
│       ├── index.vue          （My content 列表 + Delete 按鈕）
│       └── [id].vue           （項目頁 Delete item…）
├── server/
│   ├── api/content/
│   │   ├── [id].delete.ts     （DELETE /api/content/:id）
│   │   ├── [id].get.ts        （詳情，tombstone → 404）
│   │   ├── [id]/access.get.ts （存取檢視，tombstone → 404）
│   │   ├── index.get.ts       （My content 列表，排除 deleted）
│   │   └── received.get.ts    （Shared with me 列表，排除 deleted）
│   ├── db/
│   │   ├── schema.ts          （content.deletedAt, migration 0017）
│   │   └── seed.ts
│   └── utils/
│       ├── access.ts          （getEffectiveAccess：tombstone → null）
│       ├── revoke.ts          （reconcileContentAccess 復用）
│       └── s3.ts              （deleteObject）
└── drizzle/
    └── 0017_adorable_robbie_robertson.sql

tests/
├── api/p8-creator-admin.test.ts   （P8-61..P8-64）
└── unit/rate-content-sse.test.ts  （DELETE → revoke rate group）

site/verify/test-plan.md           （Phase 8 delete 手測步驟 + P8-01…P8-64 表）
```

**結構決策**: 沿用既有 Nuxt 4 分層 — UI 在 `server/app/pages/content/`、API 在 `server/server/api/content/`、共用 invariant 在 `server/server/utils/`（`access.ts` 唯一存取判準、`revoke.ts` 唯一撤銷路徑）、資料在 Drizzle schema + migration、blob 在 RustFS（S3）。不新增 package、不新增第二條存取路徑（CLAUDE.md 明文禁止）。

## 分析流程規劃

### 系統介面的盤點

本次需求共盤點出 `5` 個系統介面。

1. `刪除內容持久化介面`
   - 端點類型：`資料庫端點`
   - 主要介面：`content.deleted_at` tombstone 與 `status` 的生命週期、冪等重複刪除、刪除後列表/詳情/Requests 過濾的查詢邊界（`isNull(content.deletedAt)`）
   - 需求原文依據：TODO「how to delete content from my list?」；CLAUDE.md「The row stays as a tombstone (`content.deleted_at`, status revoked - migration 0017) because the audit log and licenses point at it」；`schema.ts:163-166` 註解明示 tombstone 理由。

2. `刪除內容 API 介面`
   - 端點類型：`後端端點`
   - 主要介面：`DELETE /api/content/:id` 的 creator-only 授權、狀態碼語意（403 非 creator / 404 未知或已刪 / 502 blob 清除失敗可重試）、提交順序（tombstone+audit → `reconcileContentAccess` → blob 刪除）、rate-limit 分組
   - 需求原文依據：TODO「how to delete content from my list?」隱含「只有 creator 能刪」；既有慣例「A Share can never be broader than its source」與 CLAUDE.md「Delete content (2026-12-21): `DELETE /api/content/:id` (creator only…)」。

3. `刪除連動撤銷與事件介面`
   - 端點類型：`後端端點`
   - 主要介面：刪除時經 `reconcileContentAccess` 撤銷 live licenses/shares 的稽核寫入（同一 transaction）、SSE `revoke` 推播使開啟中的 viewer/agent 空白化、後續 lease/license 拒絕的檢查點（`access.ts` tombstone → `null`）
   - 需求原文依據：`plan.md` §3「Revocation is immediate: the server stops renewing leases, and an SSE channel /api/events pushes a revoke so clients wipe right away」；CLAUDE.md「live licenses and shares are revoked via `reconcileContentAccess`」；`revoke.ts` 為「the one place licenses and shares are revoked」。

4. `加密 blob 清除介面`
   - 端點類型：`資料庫端點`（物件儲存子系統；與介面 1 同屬資料責任，但運作邊界與失敗模式獨立，故依 Rule 3 拆分）
   - 主要介面：RustFS/S3 的 `deleteObject`（缺失 key 視為成功、冪等）、`Promise.allSettled` 彙總失敗數、502 後重打 DELETE 續清、`s3_delete` metrics timed op
   - 需求原文依據：CLAUDE.md「the segment blobs are deleted from RustFS (`s3.ts` `deleteObject`)」與「a blob-store failure answers 502 after the tombstone has committed」；`[id].delete.ts:61-68`。

5. `Creator console 刪除介面`
   - 端點類型：`前端端點`
   - 主要介面：My content 列表的 **Delete**、項目頁的 **Delete item…**（含已 revoked 項目）、不可逆確認文案（「removed from your list and everyone else's, open copies will go blank… This can't be undone — revoking keeps the item listed as revoked instead」）
   - 需求原文依據：TODO「how to delete content from my list?」—「from my list」定位為 creator 列表操作；CLAUDE.md「**Delete** in My Content, **Delete item…** on the item page - also on already-revoked items」。

> 盤點說明（避免過碎，Rule 3）：列表過濾（介面 5 的對端）不另立介面 — 其查詢責任與 tombstone 生命週期同屬介面 1，介面 5 只負責「使用者在哪裡觸發與確認」。

### 分析流程的安排

#### Wave 1

- 平行分析介面：
  - `刪除內容持久化介面`
  - `Creator console 刪除介面`
- 分析重點：
  - 持久化：確認 tombstone 欄位與 migration 0017 的形狀、冪等（重複 DELETE 不重寫 audit）、所有列表/詳情/Requests 查詢是否一致排除 `deletedAt`（含 `pending-count`）、稽核鏈 FK 不被破壞。
  - Console：確認兩個觸發點（列表 Delete、項目頁 Delete item…）的可見性規則（僅 creator、revoked 項目也顯示）、確認對話文案與「revoke vs delete」差異的揭露、刪除後列表刷新與路由行為。
- 安排理由：兩者是本功能的兩個「外圍收斂面」— 資料如何留下墓碑記錄、使用者在畫面上如何觸發與理解不可逆性。彼此不需要等待對方產出即可各自盤點既有程式碼與文件；但它們的結果（欄位語意與觸發入口）是 Wave 2 API 契約與撤銷時序的輸入。

#### Wave 2

- 平行分析介面：
  - `刪除內容 API 介面`
  - `刪除連動撤銷與事件介面`
  - `加密 blob 清除介面`
- 分析重點：
  - API：creator-only 授權與 401/403/404/400/502 語意、tombstone+audit 同 transaction 提交、與既有 `access.ts`/`revoke.ts` 慣例的對齊、rate-limit 群組歸類（revoke）。
  - 撤銷與事件：`reconcileContentAccess` 固定點邏輯在 tombstone 下的行為、SSE 推播時機（commit 後）、license/lease/clip 後續拒絕路徑、稽核事件 `content.deleted` 的欄位。
  - Blob 清除：`deleteObject` 冪等性、`allSettled` 失敗彙總與 502 重試語意、`s3_delete` 指標標籤不含個資（CLAUDE.md Monitoring 規則）。
- 安排理由：三者都依賴 Wave 1 已收斂的 tombstone 語意與 console 觸發入口；三者之間可平行 — API 契約定義形狀、撤銷/事件定義即時性責任、blob 定義失敗補償責任，皆以 Wave 1 結論為輸入、互不等待具體產出。共用主產物邊界：API + 撤銷事件同屬 `contracts/delete-content-api.md` 的契約面，blob 的 502 語意併入同一份契約文件（見委派合併規則）。

#### Wave 3

- 平行分析介面：
  - （整合驗證，無新介面）`刪除內容持久化介面` × `刪除內容 API 介面` × `加密 blob 清除介面` × `Creator console 刪除介面`
- 分析重點：
  - 交叉核對：每個列表端點（My content / received / shares inbox / extension-requests / print-requests / pending-count）是否都排除 tombstone；license/lease/clip/segment 路徑是否都經 `getEffectiveAccess` 拒絕。
  - 驗證對應：P8-61..P8-64 與 `site/verify/test-plan.md` Phase 8 手測步驟是否覆蓋本功能的可觀察行為；audit 鏈完整性（P8-64）。
- 安排理由：整合核對必須等 Wave 1（資料/畫面面）與 Wave 2（契約面）都收斂後才能進行，屬依賴鏈末端；此波不產新契約，只確認無遺漏端點與測試缺口。

## 委派（Phase 4）

委派對象依分析責任邊界決定（`分析介面委派與planner對應判準.md` Rule 2）：

| Wave | 介面                                                                  | 委派                                            | 主產物                                                           | Handoff 必含                                                                                              |
| ---- | --------------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 1    | `刪除內容持久化介面`                                                  | `/data-plan`                                    | `specs/plans/001-delete-content/decisions.md`（data 段落）       | plan package path、truth root（`plan.md`+`CLAUDE.md`）、truth-delta（無，見文首限制）、介面名稱、分析重點 |
| 1    | `Creator console 刪除介面`                                            | `/ui-plan`                                      | `specs/plans/001-delete-content/decisions.md`（ui 段落）         | 同上                                                                                                      |
| 2    | `刪除內容 API 介面` + `刪除連動撤銷與事件介面` + `加密 blob 清除介面` | `/api-plan`（單次合併委派，三介面同寫一份契約） | `specs/plans/001-delete-content/contracts/delete-content-api.md` | 同上 + 三介面各自分析重點 + 共享產物邊界聲明                                                              |
| 3    | 整合驗證（全部介面）                                                  | `system-analysis` 自行核對                      | 本檔 Wave 3 結論回填                                             | —                                                                                                         |

執行現況註記（2026-12-21 本輪）：

- 本機未安裝 `/api-plan`、`/data-plan`、`/ui-plan`、`/dsl-refine`、`/clarify` skill（已掃 `C:\Users\peste\.claude\skills`、`S:\DRM\.claude\skills`、`S:\DRM\.agents\skills` 無此三者目錄）。依 skill「缺口會改變介面邊界才呼叫 `/clarify`」— 本次介面邊界已由既有程式碼與文件收斂，不需 clarify。
- Wave 1/Wave 2 的 planner 分析以 `task` 子代理代行（prompt 皆含上表 handoff 五要素），產出回填 `decisions.md` 與 `contracts/delete-content-api.md`；子代理結論若與工作樹實作或 CLAUDE.md invariants 衝突，以實作與 invariants 為準並於產物中標註差異。

## 是否可進入下一步

- `/dsl-refine`：本 repo 無此 skill，且本功能契約已由既有程式碼具象化（非 DSL 抽象階段）→ 不適用，跳過。
- `/tasks`：本 repo 無此 skill；Wave 1–3 分析完成、產物回填後，可直接以 `decisions.md` + `contracts/delete-content-api.md` 為輸入進入實作核對/測試階段（既有 P8-61..P8-64 已覆蓋主要行為）。
