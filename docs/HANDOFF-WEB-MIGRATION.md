# Web 化改造交接文档

> 本文档面向接手继续改造的模型/开发者。当前进度：**阶段 1、2、3 已完成并验证，阶段 4（部署文档）已完成。**

## 项目背景

这是一个 Electron + Next.js 14 桌面应用（Palworld Server Manager），要改造成能在远程 Linux VPS 上用浏览器访问的网页版，让管理器接管帕鲁服务端的启动/停止。

- **技术栈**：Electron 37 + Next.js 14 (App Router) + React 18 + Tailwind。后端纯 Node.js，SQLite 用 node-sqlite3-wasm（WASM backend）。
- **硬性约束**：管理器必须和帕鲁服务端跑在同一台 VPS 上（要用 `child_process.spawn` 拉起游戏进程、读写本地 INI/存档、用 `127.0.0.1` 调游戏 REST API）。
- **核心策略**：**不破坏桌面版**。Electron 壳保留，新增一条平行的 Web 启动路径。

---

## 一、当前阶段如何验证（阶段 1 + 2 已完成）

### 验证步骤

```bash
# 1. 安装依赖（如果没装过）
npm install

# 2. 构建 standalone web 产物
npm run build:web
# 这会跑 next build + scripts/prepare-standalone.js，产物在 dist-standalone/

# 3. 用一个临时数据目录启动（避免污染项目目录）
rm -rf /tmp/psm-test-data
PALWORLD_MANAGER_DATA_DIR=/tmp/psm-test-data npm run start:web
# 看到 [start-web] listening: http://0.0.0.0:4317 即启动成功

# 4. 另开一个终端，跑认证流程验证（9 个场景）
```

### 认证流程验证脚本（已跑通）

```bash
BASE=http://127.0.0.1:4317

# 场景1: 全新状态访问首页 -> 应 302 重定向到 /login
curl -sS -o /dev/null -w "HTTP %{http_code} -> %{redirect_url}\n" $BASE/

# 场景2: 未认证访问受保护 API -> 应 401 JSON
curl -sS -w "\n[HTTP %{http_code}]\n" $BASE/api/worlds

# 场景3: 查询 setup 状态 -> 应 {"ok":true,"passwordSet":false}
curl -sS $BASE/api/setup/status

# 场景4: 设置管理员密码（首次）-> 应 ok + Set-Cookie
curl -sS -D /tmp/h.txt -o /tmp/b.json -X POST $BASE/api/setup \
  -H "Content-Type: application/json" -d '{"password":"testtest123"}'
grep -i "set-cookie" /tmp/h.txt
cat /tmp/b.json

# 场景5: 带 cookie 访问受保护 API -> 应 200
COOKIE=$(grep -i "set-cookie" /tmp/h.txt | sed 's/^[Ss]et-[Cc]ookie: //;s/;.*//')
curl -sS -w "\n[HTTP %{http_code}]\n" -b "$COOKIE" $BASE/api/worlds

# 场景6: 带 cookie 访问首页 -> 应 200（不再重定向）
curl -sS -o /dev/null -w "HTTP %{http_code}\n" -b "$COOKIE" $BASE/

# 场景7: 重复 setup -> 应 403
curl -sS -w "\n[HTTP %{http_code}]\n" -X POST $BASE/api/setup \
  -H "Content-Type: application/json" -d '{"password":"another"}'

# 场景8: logout -> 应清除 cookie
curl -sS -D /tmp/h2.txt -o /dev/null -X POST -b "$COOKIE" $BASE/api/logout
grep -i "set-cookie" /tmp/h2.txt  # 应 Max-Age=0

# 场景9: 错误密码登录 -> 应 401；正确密码 -> 应 ok
curl -sS -w "\n[HTTP %{http_code}]\n" -X POST $BASE/api/login \
  -H "Content-Type: application/json" -d '{"password":"wrong"}'
curl -sS -D /tmp/h3.txt -o /tmp/b3.json -X POST $BASE/api/login \
  -H "Content-Type: application/json" -d '{"password":"testtest123"}'
grep -i "set-cookie" /tmp/h3.txt
cat /tmp/b3.json
```

### 浏览器验证

启动后浏览器访问 `http://localhost:4317`：
1. 应自动跳转到 `/login`
2. 首次访问（无密码）应显示"Set admin password"表单
3. 设置密码后自动登录，跳回首页，能看到侧边栏和 worlds 列表
4. 侧边栏底部应有"退出登录"按钮（仅 Web 模式显示，Electron 模式不显示）

### 清理

```bash
# 停掉服务器（Ctrl+C 或 kill）
rm -rf /tmp/psm-test-data /tmp/h*.txt /tmp/b*.json
```

---

## 二、已完成的改造（阶段 1 + 2）

### 阶段 1：Web 启动入口（已完成，已验证）

**目标**：新增不依赖 Electron 的启动路径，与桌面版共存。

**新增文件**：
- `scripts/start-web.js` — 轻量启动器。校验 `dist-standalone/server.js` 存在，设置环境变量（`PALWORLD_MANAGER_DATA_DIR`、`PALWORLD_SQLITE_BACKEND=wasm`、`HOSTNAME=0.0.0.0`、`PORT=4317`），spawn Next standalone server。转发 SIGINT/SIGTERM。**启动时调用 `lib/ensure-secret.js` 确保会话密钥就位**。
- `lib/ensure-secret.js` — 在启动 Next server 前，从 `<dataDir>/session-secret` 文件读取（或生成并持久化）HMAC 密钥，设到 `process.env.PSM_SESSION_SECRET`。**关键：不打开 DB**（WASM backend 的 close 不会释放 OS 文件描述符，会阻塞子进程打开同一个 DB）。

**修改文件**：
- `package.json` — 新增三个脚本：
  - `"build:web": "npm run build:next && npm run prepare:standalone"`
  - `"start:web": "node scripts/start-web.js"`
  - `"dev:web": "next dev -p 4317 -H 0.0.0.0"`

**未动**：`electron/`、`dist`、`dist:win`、`dist:linux` 等桌面版脚本。

### 阶段 2：认证层（已完成，已验证）

**目标**：VPS 公网暴露必须加认证。现状是所有 `/api/*` 裸奔。

**架构决策**（重要，接手者必读）：
1. **单管理员密码模型**：无用户列表、无角色。桌面版原本无认证，目标是"防止陌生人控制服务器"。
2. **密码哈希**：`node:crypto` 的 `scryptSync`，存为 `scrypt:<saltHex>:<hashHex>` 格式。
3. **会话 token**：签名 cookie（无状态），格式 `<expEpochMs>.<hmacHex>`。重启不踢人，7 天过期。
4. **会话密钥**：独立文件 `<dataDir>/session-secret`（**不是 DB**）。原因见上。
5. **middleware 跑在 Edge runtime**（Next.js 14 约束，middleware 不能用 Node runtime）。因此 middleware **不能 import 任何 Node 模块**（`node:crypto`、SQLite 都不行），只用 WebCrypto（异步）+ `process.env`。
6. **middleware 不查 DB**：无法判断"是否已设密码"。策略：无有效 session 一律重定向到 `/login`。`/login` 页面自己查 `/api/setup/status`（Node runtime 路由）决定渲染哪种表单。

**新增文件**：
- `lib/auth.js` — 密码哈希（scrypt）+ 会话 token（HMAC 签名 cookie）。核心函数：`hashPassword`、`verifyPassword`、`verifyLogin`、`setPassword`、`isPasswordSet`、`createSessionToken`、`verifySessionToken`、`cookieValue`、`clearedCookieValue`、`isAuthenticated`。会话密钥优先从 `process.env.PSM_SESSION_SECRET` 读，fallback 到 `<dataDir>/session-secret` 文件。
- `middleware.js` — Edge runtime。用 WebCrypto 异步验签 cookie。**关键坑（已解决）**：`lib/auth.js` 用 `crypto.createHmac("sha256", secretString)`，Node 把 hex 字符串的 **UTF-8 字节**（96 字节）作为 key；middleware 的 `verifyToken` 必须用 `new TextEncoder().encode(secretHex)` 喂给 `importKey`，**不能 hex 解码**（解码成 48 字节会导致 key material 不一致，验签永远失败）。
- `app/api/setup/route.js` — 首次设置密码（Node runtime）。仅当 DB 无密码时允许，否则 403。设密码后自动签发 session cookie。
- `app/api/setup/status/route.js` — 返回 `{passwordSet: bool}`，供登录页判断渲染哪种表单。
- `app/api/login/route.js` — 验证密码，签发 cookie。`Secure` 标记根据 `x-forwarded-proto` 判断（反代上 HTTPS 时才加）。
- `app/api/logout/route.js` — 清除 cookie。
- `app/login/page.jsx` — 登录/首次设置页。**用 Suspense 包住 `useSearchParams`**（Next 14 要求，否则构建报错）。登录页不套 Shell（Shell 在 `/login` 路径下短路，只渲染 children）。

**修改文件**：
- `lib/db.js` — 在 `migrate()` 的建表语句里新增 `auth` 表（单行，`id=1`，`CHECK(id=1)`）。用 `CREATE TABLE IF NOT EXISTS`，幂等。
- `components/Shell.jsx` — 三处改动：(1) `/login` 路径下不渲染侧边栏/toasts/版本检查（避免未认证时触发 401 的 `/api/*`）；(2) 加 `isWeb` 判断（`!window.desktop?.isElectron`）；(3) 侧边栏 footer 加退出登录按钮（仅 Web 模式）。
- `public/locales/en.json` — 新增 12 个 `auth.*` 翻译键。

---

## 三、接下来要做的改造（阶段 3 + 4）

### 阶段 3：补齐 `pickZip` 浏览器替代方案（已完成）

**问题**：`pickZip()` 在非 Electron 下返回 toast 报错，导致 mod 导入、UE4SS 安装、PalSchema 安装、存档导入在浏览器里不可用。

**新增文件**：
- `lib/upload.js` — 处理 multipart 上传，把 zip 存到 `P.staging()` 下的临时文件（`<staging>/<uuid>.zip`），返回临时路径。大小限制 500MB。
- `app/api/upload/route.js` — POST 接收 multipart FormData，调 `saveUpload()`，返回 `{ ok: true, path }`。
- `components/useZipUpload.js` — 共享 hook。渲染隐藏的 `<input type="file" accept=".zip">`，点击按钮触发，上传到 `/api/upload`，返回临时路径。

**修改的 4 个组件**（模式一致）：
- `components/ModsPanel.jsx` — `importZip()` 改用 `isElectron ? window.desktop.pickZip() : uploadZip()`
- `components/PalSchemaPanel.jsx` — `installFramework(fromZip)` + `importMod()` 同上
- `components/Ue4ssPanel.jsx` — `installUe4ss()` + `importMod()` 同上
- `components/BackupsPanel.jsx` — `importSave()` 同上

每个组件：(1) import `useZipUpload`；(2) 加 hook 调用；(3) 加隐藏 `<input ref={inputRef} type="file" accept=".zip" style={{display:"none"}} />`；(4) 把 `if (!isElectron) return toast(...)` 改成三元选择。

**验证结果**：
- ✅ 上传 zip → `{"ok":true,"path":"...uuid.zip"}`
- ✅ 非 zip 文件 → 400
- ✅ 未认证 → 401
- ✅ 文件写入 staging 目录

### 阶段 4：部署文档（已完成）

- `docs/WEB-DEPLOY.md` — 完整部署指南：Node 要求、构建、systemd 服务、Nginx 反代 + HTTPS、防火墙、首次访问、接管现有帕鲁服务器流程、回滚方案、环境变量、安全说明。

---

## 四、关键代码导航

### 认证流程数据流
```
浏览器
  │ POST /api/setup {password}     （首次，Node runtime 路由）
  │ POST /api/login  {password}    （后续，Node runtime 路由）
  ▼
app/api/setup/route.js 或 app/api/login/route.js
  │ auth.setPassword() / auth.verifyLogin()
  │ auth.createSessionToken()  →  生成 "<exp>.<hmac>"
  │ Set-Cookie: psm_session=<token>; HttpOnly; SameSite=Strict; [Secure]
  ▼
浏览器后续请求带 cookie
  │
  ▼
middleware.js (Edge runtime)
  │ verifyToken(token, process.env.PSM_SESSION_SECRET)  ← WebCrypto 异步验签
  │ 通过 → 放行；不通过 → API 401 / 页面 302 到 /login
  ▼
app/api/*/route.js (Node runtime，正常业务逻辑)
```

### 会话密钥流转
```
scripts/start-web.js 启动时
  │ require("../lib/ensure-secret").ensureSecret()
  ▼
lib/ensure-secret.js
  │ 读 <dataDir>/session-secret 文件（没有就生成 + 持久化，mode 0o600）
  │ process.env.PSM_SESSION_SECRET = secret
  ▼
spawn Next server（子进程继承 env）
  │
  ├→ middleware.js (Edge) 读 process.env.PSM_SESSION_SECRET（验签用）
  └→ lib/auth.js (Node) 的 sessionSecret() 优先读 env，fallback 读文件（签发用）
```

### 重要文件清单
| 文件 | 作用 | 备注 |
|---|---|---|
| `scripts/start-web.js` | Web 启动器 | 替代 electron/main.js |
| `lib/ensure-secret.js` | 启动时准备会话密钥 | 不开 DB，只用文件 |
| `lib/auth.js` | 密码哈希 + 会话 token | Node runtime |
| `middleware.js` | Edge runtime 会话校验 | 只用 WebCrypto + env |
| `app/api/setup/route.js` | 首次设密码 | Node runtime |
| `app/api/setup/status/route.js` | 查询是否已设密码 | 给登录页用 |
| `app/api/login/route.js` | 登录 | Node runtime |
| `app/api/logout/route.js` | 登出 | 清 cookie |
| `app/login/page.jsx` | 登录/设密码页 | Suspense 包 useSearchParams |
| `lib/db.js` | 新增 auth 表迁移 | `migrate()` 里 |
| `components/Shell.jsx` | /login 短路 + 退出按钮 | isWeb 判断 |
| `lib/upload.js` | zip 文件上传处理 | staging 目录 |
| `app/api/upload/route.js` | 上传 API | multipart FormData |
| `components/useZipUpload.js` | 浏览器文件选择 hook | 替代 pickZip |

---

## 五、踩过的坑（接手者必读）

1. **middleware 不能用 Node runtime**：Next.js 14 的 middleware 强制 Edge runtime。`export const config = { runtime: "nodejs" }` 无效，会报 `Cannot redefine property: __import_unsupported`。middleware 必须只用 WebCrypto（异步）+ `process.env`，不能 import `node:crypto` 或任何会 require SQLite 的模块。

2. **会话密钥不能存 DB**：`lib/ensure-secret.js` 原本从 DB 读密钥，但父进程（start-web.js）打开 DB 后，WASM backend 的 `close()` 不会释放 OS 文件描述符，导致子进程（Next server）打开同一个 DB 时报 `unable to open database file`。改用独立文件解决。

3. **WebCrypto 的 HMAC key material 必须和 Node createHmac 一致**：`lib/auth.js` 用 `crypto.createHmac("sha256", secretString)`，Node 把 hex 字符串的 **UTF-8 字节**作为 key。middleware 用 `crypto.subtle.importKey("raw", ...)` 时，必须传 `new TextEncoder().encode(secretHex)`（96 字节），**不能 hex 解码**（48 字节），否则 key material 不匹配，验签永远失败。

4. **useSearchParams 必须 Suspense 包裹**：`app/login/page.jsx` 用了 `useSearchParams()`，Next 14 构建时会报错要求 Suspense 边界。拆成外层 page + 内层 LoginForm，外层用 `<Suspense>` 包住内层。

5. **package.json 不支持注释**：JSON 严格格式，不能加 `//` 注释。

6. **bash 工作目录会残留**：用 `cd` 进入子目录后，后续命令的工作目录会保持在那。构建时如果报 "Couldn't find any pages or app directory"，确认在项目根目录跑 `npm run build:web`。

---

## 六、阶段 3 验证方法（做完后）

阶段 3 完成后，验证浏览器上传 zip 功能：

```bash
# 启动（已设密码的状态下）
PALWORLD_MANAGER_DATA_DIR=/tmp/psm-test-data npm run start:web

# 浏览器登录后，进入某个 world 的 Mods / UE4SS / PalSchema / Backups 面板
# 点"导入"按钮，应能弹出文件选择器（HTML input type=file）
# 选一个 .zip 文件，应上传成功并继续后续业务流程

# API 层验证上传端点
COOKIE="..."  # 登录后的 cookie
echo "test" > /tmp/test.zip
curl -sS -b "$COOKIE" -X POST http://127.0.0.1:4317/api/upload \
  -F "file=@/tmp/test.zip"
# 应返回 {"ok":true,"path":"/tmp/psm-test-data/staging/<uuid>.zip"}
```

---

## 七、git 状态

当前所有改动**未提交**。建议接手者先建分支再继续：

```bash
git checkout -b feature/web-deployment
git add -A
git commit -m "WIP: web deployment (stages 1-2 done, auth verified)"
```

已完成阶段 1+2+3 的文件：
- 新增：`scripts/start-web.js`、`lib/auth.js`、`lib/ensure-secret.js`、`lib/upload.js`、`middleware.js`、`app/api/setup/route.js`、`app/api/setup/status/route.js`、`app/api/login/route.js`、`app/api/logout/route.js`、`app/api/upload/route.js`、`app/login/page.jsx`、`components/useZipUpload.js`
- 修改：`package.json`、`lib/db.js`、`components/Shell.jsx`、`components/ModsPanel.jsx`、`components/PalSchemaPanel.jsx`、`components/Ue4ssPanel.jsx`、`components/BackupsPanel.jsx`、`public/locales/en.json`
- 文档：`docs/WEB-DEPLOY.md`、`docs/HANDOFF-WEB-MIGRATION.md`
