# 分析決策紀錄 — 001-delete-content

> 委派執行註記：本機無 `/api-plan`、`/data-plan`、`/ui-plan` skill（已掃 `C:\Users\peste\.claude\skills`、`S:\DRM\.claude\skills`、`S:\DRM\.agents\skills`），故以 `task` 子代理代行，prompt 皆含 plan.md Phase 4 要求的 handoff 五要素。分析結論若與工作樹實作或 CLAUDE.md invariants 衝突，以實作與 invariants 為準。

## Wave 1 — 刪除內容持久化介面（data-plan 代行）

結論：持久化面可接受。tombstone 與稽核同 transaction 原子提交、重複 DELETE 冪等、audit FK 因保留墓碑列而完整；主要列表/詳情/Requests 一致排除 `deletedAt`。

證據要點：

- `server/server/db/schema.ts:166` `deletedAt` 可空無 default；`server/drizzle/0017_*.sql:1` 與 journal tag、snapshot 三者形狀一致。
- 唯一寫入 `deletedAt` 處：`server/server/api/content/[id].delete.ts:47`，與 `status="revoked"` 同一 UPDATE 原子寫入。
- 冪等：外層 `if (!item.deletedAt)`（`:42`）+ 條件 UPDATE（`:48`）+ `if (!updated) return`（`:52`）三重守衛，audit 只寫一次（P8-63 驗證 `count=1`）；blob 重清靠 `segments` 列保留反推 `objectKey`（`:38-40`），`s3.ts:36-38` 刪缺失 key 亦成功。
- 排除一致（rows 與 total 兩處）：My content（`index.get.ts:13,51`）、received（`received.get.ts:37,70`，total 同時修正為 join 後 count）、shares inbox（`inbox.get.ts:46,69`）、詳情/存取檢視 404（`[id].get.ts:29`、`access.get.ts:20`）、extension/print 列表與 pending-count（皆 `isNull(content.deletedAt)`）。
- 其餘單筆路徑經 `status !== "active"` 或 `getEffectiveAccess`（`access.ts:40` tombstone → `null`）間接受拒，含 license/lease-core/clip/share/print/extension 端點；quota 以 `ne(status,"revoked")` 計，自動涵蓋已刪。
- 稽核原子性：`[id].delete.ts:44-54` tombstone 與 `content.deleted` 同 tx；`appendAudit` advisory lock 串行化（`audit.ts:71-72`）；SSE 在 commit 後推（`revoke.ts:36`，T-13）。

缺口（低嚴重度，待修，見 Wave 3 整合）：

1. `server/server/api/clip/pending.post.ts:38-46` — join `content` 取 title 卻無 `isNull(content.deletedAt)`，已刪項目的未兌換 grant 仍出現在 Authorized clips 面板（redeem 端有 status 檢查，不洩漏內容）。
2. `server/server/api/content/[id].patch.ts:155-159` — UPDATE where 無 `isNull(deletedAt)` 守衛，PATCH×DELETE 競態可產生 `deletedAt≠null 且 status="active"` 的墓碑（危害近乎無，但違反 tombstone 不變量；quota 計算會誤計）。
3. 防禦縱深（低優先）：`lease/[id]/font.get.ts` 不查 `licenseRow.revokedAt`；`segment/[id].get.ts` 不查 `content`，完全依賴 reconcile 已執行，暴露窗 ≤ lease TTL（與既有 PATCH revoke 殘餘風險同型）。
4. 殘留觀察：502 後 creator 不重打則 RustFS blob 無 sweeper 回收；已刪項目的 pending extension/print/clip 列永久 pending（列表已隱藏，無害）。

## Wave 1 — Creator console 刪除介面（ui-plan 代行）

結論：UI 面可接受，但 502 矛盾文案（G1）與 badge 不刷新（G2）應修後才算完整。

證據要點：

- 觸發可見性：列表 Delete 與項目頁 Delete item… 僅 creator 可見，含 revoked 項目（項目頁 Revoke 區段隱藏時刪除仍在）；符合 CLAUDE.md「also on already-revoked items」。
- 確認文案核心揭露齊全：不可逆、他人列表同步消失、開啟中副本空白化、加密檔案刪除（`index.vue` 與 `[id].vue` 兩處）。
- 成功路徑：列表 `finally reload()`（含刪光整頁時自動回退頁碼，`usePagedList.ts:15-19`）；項目頁 toast + `navigateTo("/content")`。
- 慣例一致：頁面皆 `onMounted` + `api()` fetch、日期 `<ClientOnly>`，無 SSR 取數。

缺口：

- **G1（重要）** 502 時 summary「Not deleted」與 detail「item deleted…」矛盾，且列表 reload 後重試入口遺失；項目頁則停留在舊畫面，兩頁行為不一致。建議：`e.status === 502` 分支顯示「Item deleted, but cleanup incomplete」並保留可重試入口。
- **G2** 刪除成功未呼叫 `refreshPendingRequests()`，同一 SPA session 內 badge 殘留舊值至整頁重載。建議成功後呼叫既有匯出（`useDrmEvents.ts:17-24`，無新機制）。
- G3 列表確認文案缺「vs Revoke 區別與稽核留痕」一句（項目頁已有）。
- G4 項目頁「revoking (above)」在已 revoked 項目上指不到按鈕，宜改無方位詞文案。
- G5 列表 Delete 按鈕建議加 `aria-label` 帶項目名。
- G6 收件匣未監聽 SSE `revoke` 事件，刪除後列表要等下次載入才消失（viewer 頁有監聽會空白化）。建議在 `connectDrmEvents` 監聽 `revoke` 後遞增 counters 觸發 reload。

## Wave 2 — API 契約（api-plan 代行，單次合併委派）

（待填：`contracts/delete-content-api.md`）

## 收尾註記（2026-12-23 doc cleanup）

- 本功能已實作並提交（`dbcd3bc`）；上列 Wave 2 的 `contracts/delete-content-api.md` 從未建立，
  功能未等待該契約文件即已上線——該待填項就此結案，不再補寫。
- 仍未修的缺口（已於 2026-12-23 複驗仍存在，保留原文於上）：
  1. `server/server/api/clip/pending.post.ts` join 無 `isNull(content.deletedAt)`；
  2. `server/server/api/content/[id].patch.ts` UPDATE where 缺 `isNull` 守衛；
  3. G1：`pages/content/index.vue` 與 `[id].vue` 在 502 時 summary 仍為 "Not deleted"；
  4. G2：刪除成功未呼叫 `refreshPendingRequests()`，badge 殘留舊值。
