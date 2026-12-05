# AnimeGrid Project: Architecture Analysis & Agent Guidelines

> **Date:** 2025-12-18
> **Scope:** Architecture Review, Code Standards, Future Roadmap

---

## 1. 🚨 Mandatory Agent Guidelines (The "Iron Rules")

All agents modifying this codebase **MUST** adhere to these rules. Deviations will cause build failures, runtime errors, or data corruption.

### 1.1 Service Layer Enforcement
*   **RULE:** NEVER call `fetch()` directly inside a Vue component (`.vue`).
*   **WHY:** Authentication tokens, error handling, and API base paths are centralized in `src/services/api.ts`.
*   **ACTION:**
    *   Check `src/services/api.ts` for existing methods.
    *   If missing, add a new method in `api.ts` first, then call `api.methodName()` in the component.

### 1.2 Database & Backend (Cloudflare D1)
*   **RULE:** When modifying SQL in `functions/api/...`, strictly verify `.bind()` parameter order.
*   **WHY:** SQLite via Cloudflare D1 uses positional arguments (`?`). One extra argument or wrong order will crash the query without a clear compile-time error.
*   **RISK:** High. The backend relies on raw SQL strings.
*   **ACTION:** Always count the `?` in the query and match the `.bind(a, b, c)` arguments 1:1.

### 1.3 State Management
*   **RULE:** Use `useGridStore` (`src/stores/gridStore.ts`) for all "Grid" related data (current template, user answers).
*   **WHY:** The app uses `createGlobalState` + `useStorage` for persistence. Component-local state is lost on refresh.
*   **Forbidden:** Do not create parallel stores or use `Pinia` (unless explicitly refactoring the whole app). Stick to the existing VueUse pattern.

### 1.3b SQL 聚合：`JOIN` 之后先问「这行被放大了几倍」

*   **RULE:** 任何在 `JOIN` 的结果上做 `SUM` / `COUNT` 的地方，**先明确每一行的粒度**；
    `COUNT(DISTINCT …)` / `SUM` 只有在该粒度就是「你要数的那件事」时才成立。
*   **WHY:** `JOIN` 是一对多时会**放大行数**，而 `SUM` 会忠实地把放大的行加起来 ——
    **它不报错，只是数字变大**，而且往往只有在「答案刚好等于某个已知值」的测试里才会暴露。
*   **真实案例（2026-12-05，本仓库）：** 热榜 `其他` 桶的第一版这样写：
    ```sql
    -- 错：per_cand_user 与 agg 是一对多（一个候选有多行用户），
    -- 在 join 结果上 SUM(a.c24h) 会把每个候选按「它的用户行数」重复计票
    SELECT SUM(CASE WHEN a.c24h < 3 THEN a.c24h END) AS s24h, COUNT(DISTINCT p.uh)
    FROM per_cand_user p JOIN agg a ON a.id = p.id;
    ```
    fixture 是「2 票 + 1 票 → 合计 3」，结果跑出 `其他: 5`（2 的候选有 2 行 → 计了 4，
    1 的候选 1 行 → 计了 1）。**没有任何报错**，是新写的断言（`expect(...).toEqual([other(3)])`）
    当场逮到的。修法：把两种聚合拆成两个 CTE —— 票数合计只在**候选粒度**（`agg`）上求和，
    独立贡献者数在**join 粒度**上 `COUNT(DISTINCT uh)`。
*   **ACTION（改 SQL 前的三问）：**
    1. 这个 `JOIN` 是一对一还是一对多？（一对多 → 行被放大）
    2. 我要数的东西是「行数」还是「去重后的实体数」？（后者用 `COUNT(DISTINCT 键)`，不要 `COUNT(*)`）
    3. `SUM` 的每一项，在放大后的粒度上是否仍然只该被算一次？
*   **守门：** 这类 bug 只能靠「答案可被手算」的用例发现，所以聚合类改动必须配一个
    **小到能手算的 fixture**（例如 3 个人、2 个候选），并把期望值写死。

### 1.4 Type Safety
*   **RULE:** Shared types MUST live in `src/types/`.
*   **WHY:** Frontend and Backend share interfaces (e.g., `GridItem`).
*   **ACTION:** If you change a DB column, update `src/types/grid.ts` immediately.

---

## 2. ⚠️ Analysis of "Non-Standard" & Risky Components

These areas are identified as "Technical Debt" or "Fragile Patterns". They exist for specific reasons but need care.

### 2.1 `src/logic/templates.ts` (The Monolithic Config)
*   **Status:** A single TypeScript file containing ALL template definitions (hundreds of lines).
*   **Critique:** "Non-Standard". usually this data comes from a DB or CMS.
*   **Why it is like this:**
    *   **Speed:** Zero-latency loading (templates are bundled in JS).
    *   **Simplicity:** No need to build an Admin Panel to manage templates. Deploy = Update.
*   **Hidden Danger:** Bundle size will grow. Merge conflicts are frequent if multiple branches edit templates.
*   **Agent Advice:** When adding templates, be careful not to break the JSON structure.

### 2.2 Raw SQL in `functions/api`
*   **Status:** Usage of `env.DB.prepare('SELECT ...').bind(...)`.
*   **Critique:** Most modern apps use an ORM (Drizzle, Prisma).
*   **Why it is like this:**
    *   **Performance:** Raw SQL on D1 is the fastest execution path on Edge.
    *   **Overhead:** Avoiding the setup complexity of an ORM for a relatively simple schema.
*   **Hidden Danger:** SQL Injection is mitigated by binding, but **Parameter Mismatch** is a constant risk.
*   **Agent Advice:** Double-check every SQL change.

### 2.3 `gridStore` Persistence Strategy
*   **Status:** `useStorage` (LocalStorage) mirroring.
*   **Critique:** Aggressive sync can cause performance hit on main thread if data is huge.
*   **Why:** Provides "Offline First" feel and robustness against accidental refresh.
*   **Hidden Danger:** `localStorage` has a size limit (usually 5MB). If user saves 1000 grids locally, it might crash.
*   **Agent Advice:** Monitor data size. Future refactor should consider IndexedDB.

---

## 3. 🔮 Project Future & Roadmap

### 3.1 Immediate Next Steps (P0)
*   **Party War (Vote Stats):**
    *   Based on `saves` table data, aggregation statistics occur, and the highest frequency role in the slot is found.
    *   Backend: Aggregate `saves` table to find "Top Characters per Slot".
    *   Frontend: Show popular choices when clicking a slot.
    *   *Agent Note:* This requires complex SQL aggregation (`GROUP BY slot_id, character_id`).

### 3.2 Medium Term (P1)
*   **Candidate Pool (Prescriptive Grids):**
    *   Some templates (like "Best of 2024") should restrict choices to a specific list.
    *   Schema change: Add `pool` column to templates (or handle in code).

### 3.3 Long Term (Refactors)
*   **ORM Adoption:** Transition to Drizzle ORM to solve the SQL parameter fragility.
*   **Image Optimization:** Move away from Base64 completely (already in progress via Cloudflare R2/Cache).

---

## Summary for Agents
*   **Do:** Keep Logic Pure (`src/logic`), Keep Components Dumb (`src/components`), Keep Services Unified (`src/services`).
*   **Don't:** Write SQL without counting `?`. Don't fetch in `.vue` files. Don't add generic "utils" files if they belong in specific `src/logic` modules.
