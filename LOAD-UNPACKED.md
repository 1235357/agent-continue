# Agent Continue — 唯一统一安装包（Load Unpacked）

这是本项目**唯一**对外交付的浏览器扩展安装包：同一个 ZIP（或本仓库目录）在
**Chrome / Edge / Firefox** 三大浏览器上都能直接加载。没有商店包、没有独立设备页、
没有第二套安装程序。

> 用户只需要 3 步：① 加载扩展 → ② 点击「连接这台电脑」→ ③ `Win+R` 粘贴一键命令回车。
> 授权、端口发现、配对、诊断、CLI/Doctor、隧道、登录后恢复、运行时修复、多账号并行
> 全部在后台自动完成；完整轨迹只在 **日志** Tab 可见。

---

## 1. 加载扩展

### Chrome / Edge（默认，开箱即用）

1. 打开 `chrome://extensions`（Edge 为 `edge://extensions`）。
2. 打开右上角「开发者模式 / Developer mode」。
3. 点「加载已解压的扩展程序 / Load unpacked」，选择本目录（或解压后的 ZIP 根目录）。
4. 不要再单独打开任何 `connect.html` / `devices.html` / `setup.html` —— 这些已并入后台编排。

`manifest.json` 默认是 Chromium 形态：`background.service_worker`。

### Firefox（一次性切换，可逆）

Firefox 121+ 的 MV3 忽略 `background.service_worker`，改用 `background.scripts` 事件页；
因此在 `about:debugging` 加载前需要把 manifest 切到 Firefox 形态：

```bash
node scripts/switch-manifest.mjs firefox     # 切换到 Firefox
node scripts/switch-manifest.mjs chromium    # 切回 Chrome / Edge
node scripts/switch-manifest.mjs status      # 查看当前形态
```

切换后：

1. 打开 `about:debugging` → 「此 Firefox / This Firefox」。
2. 点「临时载入附加组件 / Load Temporary Add-on」，选择目录内任意文件（如 `manifest.json`）。
3. 想再用 Chrome/Edge 加载同一目录时，先执行 `... chromium` 切回。

> 说明：Firefox 的 match pattern 不支持端口号（MDN bug 1362809 / 1468162），因此
> Firefox 使用 `http://127.0.0.1/*` 形态的通配权限；扩展内的 `bridge-origin.mjs`
> 会自动按浏览器选择合法形态（依据 `moz-extension://` 与 `chrome-extension://`），
> 无需手动改 manifest。CSP 是另一套语法，`connect-src http://127.0.0.1:*` 的通配端口
> 在三大浏览器都合法，保持不变。
>
> 设计取舍：MDN 也记载了「一个 manifest 同时写 `service_worker` 与 `scripts`」的
> 跨浏览器写法（Chrome 121+ 忽略 `scripts`，Firefox 121+ 忽略 `service_worker`）。
> 但本项目在实机排查中遇到过两者并存导致的 `chrome-error` 加载失败，且用户环境
> 对 reload 稳定性要求最高，因此选择「默认 Chromium manifest + 一次性可逆切换」，
> 而不是把两个 key 塞进同一个 manifest。切换脚本只写 `manifest.json` 与
> `manifest.chromium.json`，不复制扩展包，也不需要第二套 release asset。

---

## 2. 一键打通本机（3 步）

1. 点击扩展弹窗顶部的 **「连接这台电脑」**（设置页 / 日志页里的按钮同样指向后台编排）。
2. 浏览器可能弹出一次「允许访问 127.0.0.1」确认 —— 允许即可，**只此一次**。
3. 扩展会自动把一键安装命令复制到剪贴板并给出提示：
   - `Win+R` → 粘贴（`Ctrl+V`）→ 回车。
   - 命令形如 `powershell -NoP -EP Bypass -c "irm <install-bridge.ps1> | iex"`，
     会自动写入配对码、下载并校验 Windows Bridge、启动守护进程、回连扩展。

完成后弹窗状态变为「已配对」，日志 Tab 开始显示实时事件。

### 后台自动完成（无需用户操作）

- **端口协商**：守护进程优先 `39140`；若被占用（例如被其它本地进程持有）自动回退
  `39141`–`39150`，并把实际端口写入 `bridge-port.json`；扩展端 `discoverBridgeOrigin()`
  自动跟随，无需改配置。
- **授权 / 配对**：`chrome.permissions` 通配 loopback 权限、配对码生成与 30 分钟复用。
- **安装命令生成**：`AC_PAIR` 注入、`AC_NONINTERACTIVE`、SHA-256 校验。
- **自愈 / Doctor / 隧道 / 登录后恢复 / 运行时修复 / 多账号并行**：由 `background.js`
  的 `autoConnectOrchestrator()` 与 `scheduleAndRunBridgeHealIfPaired()` 编排。
- **全链路日志**：每一步写入 `logEvent('bridge-auto', ...)`，并转发到守护进程
  `/ext/logs`；弹窗「日志」Tab 与安装日志 `install.log` 可查看。

---

## 3. 本地镜像测试（可选，离线 / 未发版时）

发布前想验证最新 bridge 而不依赖 GitHub release，可用本地静态镜像：

```bash
# 1) 生成本地交付物（见下）
python scripts/package.py --windows-bridge --output-dir <dir>
# 把 install-bridge.ps1 / agent-continue-windows-bridge.zip / SHA256SUMS 放进 <dir>

# 2) 起一个本地静态服务
cd <dir> && python -m http.server 8795

# 3) 在扩展内部设置测试镜像（或由构建脚本注入）
#    AC_TEST_BASE_URL = http://127.0.0.1:8795
```

`buildAutoInstallCommand()` / `install-bridge.ps1` 检测到 `AC_TEST_BASE_URL` 匹配
`http://127.0.0.1:<port>` 时，会改用镜像里的 `install-bridge.ps1` 与 bridge ZIP，
其余流程与线上完全一致。

> **重要**：`https://github.com/1235357/agent-continue/releases/latest/download/`
> 的资产必须同步更新，否则 `Ctrl+V` 默认仍会拉到旧 bridge。这是「一键」闭环的最后一环。

---

## 4. 验证清单

```bash
node --check background.js
node --check popup.js
node --check connect.js
node --check bridge-origin.mjs
node --check scripts/switch-manifest.mjs
python -m py_compile scripts/package.py
python scripts/package.py --dev-unpacked --output-dir <out>
python -m unittest discover -s tests -p "test_package.py"
```

打包后 ZIP 应包含：`manifest.json`、`manifest.firefox.json`、`scripts/switch-manifest.mjs`、
`LOAD-UNPACKED.md`、`bridge-origin.mjs`、完整 `RUNTIME_FILES`（含后台自动化模块），
且 **不**含被剥离的 `@cws-device` 标记。

---

## 5. 交付物

| 资产 | 用途 |
| --- | --- |
| `agent-continue-<version>.zip` | 唯一统一浏览器扩展安装包（Load unpacked） |
| `agent-continue-windows-bridge.zip` | Ctrl+V 命令下载的 Windows Bridge 守护进程 |
| `install-bridge.ps1` | Ctrl+V 命令入口（`irm ... \| iex`） |
| `SHA256SUMS` | 上述资产的校验和 |

除以上四项外，GitHub release 不再保留其它扩展包。
