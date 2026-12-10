import {
  DEFAULT_BRIDGE_HOST_PATTERN,
  DEFAULT_BRIDGE_ORIGIN,
  discoverBridgeOrigin,
  getDeclaredBridgeHostPattern,
  getDeclaredBridgeHostPatterns,
} from './bridge-origin.mjs';

export const BRIDGE_ORIGIN = DEFAULT_BRIDGE_ORIGIN;
export const BRIDGE_HOST_PATTERN = DEFAULT_BRIDGE_HOST_PATTERN;
export const BRIDGE_ZIP_URL = 'https://github.com/Spartina-Technology/agent-continue/releases/latest/download/agent-continue-windows-bridge.zip';
export const INSTALL_PS1_URL = 'https://github.com/Spartina-Technology/agent-continue/releases/latest/download/install-bridge.ps1';
export const CHATGPT_CONNECTORS_URL = 'https://chatgpt.com/#settings/Connectors';

export function resolveConnectLocale(storedUiLanguage, navigatorLanguage = '') {
  if (storedUiLanguage === 'zh_CN' || storedUiLanguage === 'zh-CN') return 'zh_CN';
  if (storedUiLanguage === 'en') return 'en';
  const nav = String(navigatorLanguage || '').toLowerCase();
  return nav.startsWith('zh') ? 'zh_CN' : 'en';
}

export function generatePairCode() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function buildInstallCommand(pairCode) {
  return `powershell -NoP -EP Bypass -c "try{$env:AC_PAIR='${pairCode}';irm ${INSTALL_PS1_URL}|iex}catch{''+$_|tee ~\\ac.log;pause}"`;
}

export function buildCmdInstallerScript(pairCode) {
  const safeCode = String(pairCode || '').replace(/[^A-Za-z0-9_-]/g, '');
  return [
    '@echo off',
    'setlocal',
    'echo Starting Agent Continue Bridge installer...',
    `set "AC_PAIR=${safeCode}"`,
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "try{[Net.ServicePointManager]::SecurityProtocol=3072;irm '${INSTALL_PS1_URL}'|iex}catch{''+$_|tee ~\\ac.log;pause;exit 1}"`,
    'if errorlevel 1 pause',
  ].join('\r\n') + '\r\n';
}

export function isPublicEndpointActive(pe) {
  if (!pe || typeof pe !== 'object') return false;
  const state = String(pe.state || pe.status || '').toLowerCase();
  const primaryUrl = String(pe.mcpUrl || pe.url || '').trim();
  const backupUrl = pe.backup?.activeFailover === true
    ? String(pe.backup?.mcpUrl || pe.backup?.url || '').trim()
    : '';
  return Boolean(primaryUrl || backupUrl) && (state === 'running' || state === 'failover_active' || pe.backup?.activeFailover === true);
}

export function isBridgeStatusReady(status) {
  if (!status || status.ok !== true || status.security?.paused === true) return false;
  if (isPublicEndpointActive(status.publicEndpoint)) return true;
  if (status.tunnelHealth && typeof status.tunnelHealth === 'object') {
    return Boolean(status.tunnelHealth.ready || status.tunnelHealth.healthy)
      && (status.tunnelMode !== 'openai' || Boolean(status.officialProfile?.valid));
  }
  if (status.oneClick) {
    return status.oneClick.ok === true || status.oneClick.tunnelReady === true;
  }
  return Boolean(status.officialProfile?.valid && status.tunnelMode);
}

export function hasVerifiedStartupRegistration(status) {
  if (status?.ok !== true) return false;
  if (Object.hasOwn(status, 'startupRegistrationVerified')) return status.startupRegistrationVerified === true;
  return status.oneClick?.persistenceRegistrationVerified === true;
}

export function buildBearerMcpSnippet(mcpUrl, bearerToken = '') {
  return JSON.stringify({
    mcpServers: {
      'windows-bridge': {
        type: 'http',
        url: mcpUrl || `${BRIDGE_ORIGIN}/mcp`,
        headers: {
          Authorization: `Bearer ${bearerToken || '<TOKEN>'}`,
        },
      },
    },
  }, null, 2);
}

export function sanitizeConnectDiagString(value, maxLen = 180) {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (!text) return '';
  const redacted = text
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]')
    .replace(/(?:sk-[a-zA-Z0-9_-]{8,}|ghp_[a-zA-Z0-9]{10,}|eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+)/g, '[REDACTED]')
    .replace(/(\$env:AC_PAIR\s*=\s*['"])[^'"]{4,}(['"])/gi, '$1[REDACTED]$2')
    .replace(/((?:AC_PAIR|x-bridge-local-token|x-agent-continue-ext-token|apiKey|pairCode|pin|operatorPin|relaySecret|cloudflareToken)\s*[:=]\s*["']?)([^\s"',;}{]+)(["']?)/gi, '$1[REDACTED]$3')
    .replace(/\b([A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4})\b/g, '[REDACTED]')
    .replace(/\b[a-f0-9]{48,64}\b/gi, '[REDACTED]')
    .replace(/[\r\n\t]+/g, ' ')
    .trim();
  return redacted.length > maxLen ? `${redacted.slice(0, maxLen)}...` : redacted;
}

const I18N = {
  zh_CN: {
    connectEyebrow: '本地接入 · 03 步',
    themeToDark: '深色',
    themeToLight: '浅色',
    pageSubtitle: '3 步从浏览器连接本地 Windows · 支持 ChatGPT、Gemini、Claude 与 CLI / Agent',
    langToggle: 'English',
    lblConnector: '连接器',
    lblTunnel: '隧道 / 通道',
    lblTools: 'MCP 工具',
    lblPersist: '启动注册',
    repairBtn: '一键修复',
    offlineTitle: '电脑上的连接器没有运行',
    offlineDesc: '如果电脑刚重启恢复中或尚未启动后台连接器，请复制修复命令并按 Win + R → Ctrl + V → Enter 重新唤醒。',
    repairCopyCmdBtn: '复制修复命令',
    step1Title: '安装本机连接器',
    step1Desc: '授予本地连接权限并复制一键安装命令（免 Git、免手动装 Node、自动配置开机自启和重启自愈）。',
    copyInstallBtn: '一键复制安装命令',
    cmdFallbackLink: '下载 .cmd 安装脚本',
    cmdDownloadedToast: '已下载安装脚本（install-agent-continue-bridge.cmd），运行后本页将自动完成配对。',
    zipFallbackLink: '下载安装包 (ZIP)',
    kbd1Label: '打开“运行”框',
    kbd2Label: '粘贴命令',
    kbd3Label: '回车自动装好并回连本页',
    step2Title: '填入你的 OpenAI API Key',
    step2Desc: '连接器配对完成后，只需填入你自己的 API Key，即可全自动完成客户端安装、隧道创建、26 工具 MCP（PowerShell + SSH + Computer Use）校验与官方 Doctor 体检。',
    lblApiKey: 'OpenAI API Key',
    adminKeyLink: '获取 Admin Key ↗',
    apiKeyPlaceholder: 'sk-admin-... 或 sk-proj-...',
    configureBtn: '一键配置并接通',
    apiKeyHint: 'Admin Key 可全自动创建隧道；普通 Key 需再填一次 Tunnel ID（密钥仅通过本地安全文件传给你的隧道进程，扩展不持久化保存）。',
    lblTunnelId: 'OpenAI Tunnel ID',
    tunnelsLink: '打开 OpenAI Tunnels ↗',
    tunnelIdHint: '填入已有 Tunnel ID 后再次点击“一键配置并接通”。',
    step3Title: '在 AI 助手完成连接与授权',
    step3Desc: '支持 ChatGPT / Dot（OpenAI 官方托管隧道）、Google Gemini、Anthropic Claude，以及 DeepSeek / Kimi / GLM / MiniMax CLI 与 Agent 客户端。',
    accentSwatchesAria: '主题强调色',
    statusBarAria: '实时状态栏',
    diagFilterGroupAria: '日志筛选',
    tabChatgptTitle: 'ChatGPT / Dot',
    tabChatgptDesc: 'OpenAI 官方托管隧道 · 26 工具直连 Windows',
    tabChatgptCmd: 'OPENAI TUNNEL',
    tabGeminiTitle: 'Google Gemini',
    tabGeminiDesc: 'OAuth 2.1 自动接入 · Custom Connectors',
    tabGeminiCmd: 'HTTPS MCP · PKCE',
    tabClaudeTitle: 'Anthropic Claude',
    tabClaudeDesc: '远程自定义连接器 · 自动 PKCE 授权回调',
    tabClaudeCmd: 'CLAUDE CONNECTOR',
    tabCustomMcpTitle: 'DeepSeek · Kimi · GLM · MiniMax',
    tabCustomMcpDesc: '本机回环直连与标准 Bearer JSON 片段',
    tabCustomMcpCmd: 'LOCAL HTTP MCP',
    lblCurrentTunnel: '当前 Tunnel ID：',
    copyTunnelIdBtn: '复制',
    chk1: '打开 ChatGPT 设置 → <strong>Connectors（连接器）</strong> → 开启 <strong>Developer mode（开发者模式）</strong>',
    chk2: '点击 <strong>Create（创建）</strong> → 类型选择 <strong>Tunnel（隧道）</strong>',
    chk3: '选中上方显示的 <strong>Tunnel ID</strong>',
    chk4: '点击 <strong>Save（保存）</strong> 完成授权',
    openChatGptBtn: '打开 ChatGPT 连接器设置',
    copyDotPromptBtn: '复制交接提示词给 Dot/ChatGPT',
    lblPublicStatus: '公网 HTTPS MCP 状态',
    lblPublicMcpUrl: '公网 MCP 地址：',
    copyPublicMcpUrlBtn: '复制 URL',
    publicProviderLabel: '公网穿透方式（不开启则默认仅本机回环 + OpenAI 官方隧道）',
    optCloudflareQuick: 'Cloudflare Quick Tunnel（零配置 · trycloudflare.com 临时地址）',
    optCloudflareWorker: 'Cloudflare Workers 自建中转（推荐 · 永久固定 HTTPS 网址）',
    optCloudflareNamed: 'Cloudflare Named Tunnel（固定域名 · 填入 Token 与域名）',
    optTailscaleFunnel: 'Tailscale Funnel（固定 *.ts.net · 需已登录 Tailscale）',
    publicEphemeralWarn: '提示：Quick Tunnel 在每次重启后会生成新域名，需在 Gemini / Claude 重新添加连接器；如需固定地址请选用 Cloudflare Workers 自建中转、Cloudflare Named Tunnel 或 Tailscale Funnel。',
    lblPublicWorkerUrl: 'Cloudflare Worker 固定地址 (URL)',
    publicWorkerUrlPlaceholder: 'https://agent-continue-relay.subdomain.workers.dev',
    lblPublicWorkerSecret: 'Worker RELAY_SECRET（仅传给本机桥接器保存，不存入扩展）',
    publicWorkerSecretPlaceholder: '32+ 位 RELAY_SECRET（已保存可留空）',
    lblPublicHostname: '固定域名 (Hostname)',
    publicHostnamePlaceholder: 'mcp.yourdomain.com',
    lblPublicToken: 'Cloudflare Tunnel Token（仅传给本机桥接器，不存入扩展）',
    enablePublicEndpointBtn: '开启公网 HTTPS MCP',
    restartPublicEndpointBtn: '重启 / 切换公网通道',
    disablePublicEndpointBtn: '关闭公网端口',
    backupProviderLabel: '备用 / 自动容灾通道（零配额防断线）',
    optBackupNone: '不启用备线（仅主通道）',
    optBackupQuick: '自动容灾：Cloudflare Quick Tunnel（主线 429 / 断连自动顶上，恢复自动收起）',
    optBackupTailscale: '双活永久备线：Tailscale Funnel（零 Cloudflare 配额）',
    optBackupNamed: '双活永久备线：Cloudflare Named Tunnel（零 Workers 配额）',
    lblBackupHostname: '备线固定域名 (Hostname)',
    backupHostnamePlaceholder: 'backup-mcp.yourdomain.com',
    lblBackupToken: '备线 Cloudflare Tunnel Token（仅传给本机桥接器，不存入扩展）',
    lblBackupStatus: '备线状态：',
    copyBackupMcpUrlBtn: '复制备线 URL',
    backupStateStandby: '已待命',
    backupStateStarting: '切换启动中…',
    backupStateRunning: '已激活在线',
    backupStateFailoverActive: '自动容灾已接管',
    backupStateError: '备线异常',
    backupStateStopped: '未启用',
    copiedBackupUrl: '已复制备线 MCP URL。',
    publicStateStopped: '已停止',
    publicStateStarting: '启动中…',
    publicStateRunning: '已在线',
    publicStateError: '启动失败',
    publicStableOn: '固定 HTTPS URL',
    publicStableOff: '临时链接（重启会变化）',
    geminiChecklistTitle: 'Google Gemini 连接步骤（Connectors → + Custom → Connect to an MCP server）',
    gemChk1: '上方开启公网 HTTPS MCP，等待出现 <code>https://.../mcp</code> 并点击 <strong>复制 URL</strong>。',
    gemChk2: '打开 Gemini → <strong>Connectors → + Custom → Connect to an MCP server</strong>，粘贴到 <strong>MCP Server URL</strong>。',
    gemChk3: '<strong>Additional settings</strong>（Client ID / Secret）留空即可，直接点击 <strong>Next</strong>（自动使用 OAuth 2.1 DCR + PKCE）。',
    gemChk4: '在弹出的本机授权页中输入下方显示的 <strong>Operator PIN</strong> 完成授权。',
    openGeminiBtn: '打开 Google Gemini ↗',
    claudeChecklistTitle: 'Anthropic Claude 连接步骤（Settings → Connectors → Add custom connector）',
    cldChk1: '上方开启公网 HTTPS MCP，复制生成的 <code>https://.../mcp</code> 地址。',
    cldChk2: '打开 Claude → <strong>Settings → Connectors → Add custom connector</strong>，粘贴 <strong>MCP Server URL</strong>（已内置允许回调 <code>https://claude.ai/api/mcp/auth_callback</code>）。',
    cldChk3: '点击连接并完成 OAuth 2.1 DCR（无需手动填写 Client Secret）。',
    cldChk4: '在弹出的授权页输入下方 <strong>Operator PIN</strong> 允许 Claude 访问你的 Windows 工具。',
    openClaudeBtn: '打开 Claude 连接器设置 ↗',
    lblOptionalSitePerm: '扩展自动发送权限：',
    optSiteGranted: '已授权扩展访问',
    optSiteMissing: '尚未授权扩展',
    enableGeminiSiteBtn: '授权扩展访问 Gemini',
    enableClaudeSiteBtn: '授权扩展访问 Claude',
    optSiteGrantedGeminiToast: '已授权扩展访问 Google Gemini（可在主面板绑定已有对话）。',
    optSiteGrantedClaudeToast: '已授权扩展访问 Claude（可在主面板绑定已有对话）。',
    optSiteDeniedToast: '未授予该站点权限；仍可正常使用 MCP 连接。',
    optSiteUnavailable: '当前浏览器环境不支持请求扩展主机权限。',
    customMcpHonestTitle: 'DeepSeek · Kimi · GLM (Z.ai) · MiniMax（CLI / API / Agent 客户端接入）',
    customMcpHonestDesc: '说明：DeepSeek / Kimi / GLM / MiniMax 的大众网页聊天框目前并不统一提供自定义远程 MCP 弹窗。请通过其官方 CLI、API、Agent 宿主或兼容 MCP 客户端（Claude Code / OpenCode / Cursor / Cherry Studio 等）接入下方 Streamable HTTP 地址。',
    lblLocalMcpUrl: '本机回环地址（同一台电脑 CLI/Agent 直连，无需开公网）：',
    copyLocalMcpUrlBtn: '复制',
    secretsTitle: '授权凭据（仅内存临时显示，不写入扩展存储）',
    secretsHint: '连接 Gemini / Claude 弹窗需要输入 Operator PIN；CLI / Agent 客户端则可使用 Bearer Token JSON 配置。',
    revealSecretsBtn: '显示 PIN / Bearer 配置',
    hideSecretsBtn: '隐藏并清除',
    lblOperatorPin: 'Operator PIN：',
    copyOperatorPinBtn: '复制 PIN',
    lblBearerSnippet: '标准 mcpServers JSON 片段（Bearer 认证）：',
    copyBearerSnippetBtn: '复制 JSON',
    publicEnabledMsg: '公网 HTTPS MCP 已就绪：{0}',
    publicStartingMsg: '正在启动公网 HTTPS 通道…',
    publicDisabledMsg: '公网 HTTPS 通道已关闭（本机回环与 OpenAI 隧道不受影响）。',
    copiedPublicUrl: '已复制公网 MCP URL。',
    copiedLocalUrl: '已复制本机 MCP URL。',
    copiedPin: '已复制 Operator PIN。',
    copiedSnippet: '已复制 Bearer mcpServers JSON 配置。',
    badgeHttpsReady: '公网已就绪',
    badgeScopePublicOn: '公网 HTTPS 已开启',
    badgeScopePublicOff: '公网 HTTPS 未开启',
    publicErrorNamedHostname: '请填写有效的固定域名，例如 mcp.yourdomain.com。',
    publicErrorNamedToken: '请填入你的 Cloudflare Tunnel Token（不会保存进扩展存储）。',
    publicErrorWorkerUrl: '请填写有效的 https:// Cloudflare Worker 地址，例如 https://agent-continue-relay.subdomain.workers.dev。',
    publicErrorWorkerSecret: '请填写至少 32 位的 Worker RELAY_SECRET（与 Cloudflare Dashboard Secret 一致）。',
    publicErrorWorkerAuth: 'Worker 拒绝了 RELAY_SECRET（HTTP 401），请核对与 Cloudflare 变量中一致后重试。',
    publicErrorWorkerQuota: 'Cloudflare Workers 达到免费限额 / 限流（HTTP 429），已尝试或建议切换自动容灾备线。',
    publicErrorBackupSame: '备用隧道不能与主隧道选择相同的穿透方式，请更换另一条零配额备线。',
    publicErrorTailscale: '本机未安装或未登录 Tailscale，可安装并登录 Tailscale，或改选 Cloudflare Quick Tunnel。',
    statusChecking: '检测中',
    statusOnline: '已在线',
    statusPairing: '等待运行命令',
    statusOffline: '未运行',
    statusNeedPerm: '待授权',
    statusReady: '已接通',
    statusNeedKey: '待配置 Key',
    statusDegraded: '需修复',
    badgePending: '待安装',
    badgeDone: '已完成',
    badgeNeedConfig: '待配置',
    badgeWaitAuth: '去授权',
    persistActive: '上次已确认',
    persistUnknown: '未确认',
    toolsUnit: '{0} 个工具',
    waitPolling: '命令已复制到剪贴板！请按 Win+R → Ctrl+V → Enter，安装完成后这里会自动变成“已完成”。',
    permissionMissingHint: '当前尚未授予访问本机连接器（http://127.0.0.1:39140..39150）的浏览器权限。请点击上方“一键复制安装命令”或“检测 / 连接已安装的连接器”，并在弹窗中选择“允许”。',
    permissionDenied: '需要先允许访问本机连接器地址（http://127.0.0.1:39140），请点击重试并选择“允许”。',
    enterKeyPrompt: '请先输入你的 OpenAI API Key（sk-admin-... 或 sk-proj-...）。',
    pairingSuccess: '本机连接器已自动配对！现在填入 API Key 并点击“一键配置并接通”即可。',
    repairing: '正在执行一键自检与修复…',
    configuring: '正在全自动安装隧道客户端、配置 26 工具 MCP（含 Computer Use）并运行官方 Doctor…',
    copiedTunnelId: '已复制 Tunnel ID。',
    copiedPrompt: '已复制交接提示词，可直接粘贴发送给 Dot / ChatGPT 验证 26 个 Windows + Computer Use 工具。',
    statusPaused: '已急停暂停',
    scopeTitle: '授权范围与本机安全控制',
    scopeDesc: '严格以当前登录的 Windows 用户身份运行（无静默提权），可随时按类别关闭 Computer Use、急停暂停或立即撤销全部授权。',
    badgeScopeAuthorized: '已授权',
    badgeScopePaused: '急停生效中',
    badgeScopeShell: 'PowerShell & 文件',
    badgeScopeSsh: 'SSH 跳板',
    badgeScopeCuOn: '桌面 Computer Use (8 工具)',
    badgeScopeCuOff: '桌面 Computer Use (已关闭)',
    badgeScopeHeal: '开机常驻自愈',
    disableCuBtn: '关闭 Computer Use',
    enableCuBtn: '开启 Computer Use',
    pauseBtn: '急停暂停',
    resumeBtn: '恢复远程访问',
    revokeBtn: '撤销全部授权',
    cuDisabledMsg: '已关闭桌面 Computer Use 工具（保留 PowerShell / 文件 / SSH）。',
    cuEnabledMsg: '已开启桌面 Computer Use 工具（26 工具全部就绪）。',
    pausedMsg: '已触发急停暂停：所有远程 MCP 调用均已被拦截。',
    resumedMsg: '已恢复远程 MCP 工具访问。',
    revokedMsg: '已撤销全部扩展与 OAuth 授权并触发急停暂停，如需使用请重新配对。',
    detectBridgeBtn: '检测 / 连接已安装的连接器',
    existingBridgeDesc: '检测到本机连接器已在后台运行，但当前浏览器配置文件尚未配对。点击下方“打开本机控制台获取配对码”，在本地控制台生成 3 分钟一次性配对码后粘贴到此处即可直接接通：',
    manualPairPlaceholder: '粘贴本机控制台生成的配对码...',
    submitManualPairBtn: '验证并配对',
    openLocalUiLink: '打开本机控制台获取配对码 ↗',
    statusRunningNeedPair: '已运行 · 待配对',
    badgeRunningNeedPair: '已运行 · 待配对',
    detectOnlineToast: '已连接正在运行的本机连接器。',
    detectNeedPairToast: '检测到本机连接器正在运行，请生成或粘贴一次性配对码完成配对。',
    detectOfflineToast: '未检测到本地连接器进程；请点击“一键复制安装命令”完成安装。',
    manualPairEmptyErr: '请先输入或粘贴从本机控制台获取的配对码。',
    manualPairFailedErr: msg => `配对失败：${msg}（请确认配对码在 3 分钟有效期内）`,
    pausedActionBlocked: '当前处于急停暂停状态，请先在下方点击“恢复访问”。',
    diagTitle: '后台运行日志与诊断（Doctor · 多账号队列 · 审计）',
    diagSummaryLine: '展开后加载最新后台日志（离线状态仍可查看本页探针并导出诊断）；导出文件仅保留非敏感状态。',
    copyDiagSummaryBtn: '复制诊断摘要 (MD)',
    refreshDiagLogsBtn: '刷新日志',
    exportDiagLogsBtn: '导出非敏感诊断 JSON',
    diagFilterAll: '全部日志',
    diagFilterWarn: '仅告警与错误',
    diagFilterSystem: '安装与守护进程',
    diagSearchPlaceholder: '筛选事件代码或关键词...',
    diagDoctorTitle: '官方 CLI 体检（tunnel-client doctor --json）',
    diagFleetTitle: '多 Profile 平行守护状态',
    diagSystemTitle: '安装、Win+R 与守护进程日志（ac.log · install.log · daemon.log · 浏览器探针）',
    diagEventsTitle: '后台自愈与桥接事件（最近 150 条）',
    diagAuditTitle: 'MCP 工具调用审计',
    diagBadgeUnpaired: '离线 / 未配对',
    diagBadgeOk: '健康',
    diagNoDoctor: '尚未运行官方 Doctor 体检。',
    diagNoFleet: '未发现额外独立多账号 Profile。',
    diagNoSystemLogs: '暂无 install.log / daemon.log / Win+R 错误日志。如刚在全新 Windows 失败，请查看 %USERPROFILE%\\ac.log 或 %LOCALAPPDATA%\\AgentContinueBridge\\install.log。',
    diagNoEvents: '当前暂无匹配筛选条件的后台事件。',
    diagNoAudit: '当前暂无 MCP 工具审计记录。',
    diagNoRelay: '当前未启用公网 HTTPS 中转 / 备线。',
    diagRefreshedToast: '已刷新后台诊断日志。',
    diagCopiedSummaryToast: '已复制脱敏诊断摘要（可直接贴给 Dot 或 GitHub Issue）。',
    diagExportedToast: '已导出非敏感诊断 JSON 文件。',
    diagExportUnavailable: '暂无可导出的诊断数据。',
    diagExpectedPathsHint: 'Windows 本机日志位置：%USERPROFILE%\\ac.log · %LOCALAPPDATA%\\AgentContinueBridge\\{install.log, daemon.log, tray.log} · %TEMP%\\agent-continue-install.log',
    stepStatus: { pass: '通过', fixed: '已修复', action_needed: '待输入', warn: '注意', fail: '失败' },
  },
  en: {
    connectEyebrow: 'CONNECT · 03 STEPS',
    themeToDark: 'Dark',
    themeToLight: 'Light',
    pageSubtitle: '3-step browser-guided Windows setup — ChatGPT, Gemini, Claude & MCP clients',
    langToggle: '简体中文',
    lblConnector: 'Connector',
    lblTunnel: 'Tunnel / Channel',
    lblTools: 'MCP Tools',
    lblPersist: 'Startup Setup',
    repairBtn: 'One-Click Repair',
    offlineTitle: 'Local connector is not running',
    offlineDesc: 'If your PC is restarting or the background connector stopped, copy the repair command and press Win + R → Ctrl + V → Enter.',
    repairCopyCmdBtn: 'Copy Repair Command',
    step1Title: 'Install the local connector',
    step1Desc: 'Grant local connector access and copy the 1-line setup command (zero Git, portable Node, OS auto-start & self-heal).',
    copyInstallBtn: 'Copy Install Command',
    cmdFallbackLink: 'Download .cmd Installer',
    cmdDownloadedToast: 'Downloaded install-agent-continue-bridge.cmd. Run it to install and auto-pair with this page.',
    zipFallbackLink: 'Download ZIP Installer',
    kbd1Label: 'Open Run box',
    kbd2Label: 'Paste command',
    kbd3Label: 'Auto-install & pair',
    step2Title: 'Enter your OpenAI API key',
    step2Desc: 'Once paired, enter your own OpenAI API key to install tunnel-client, auto-create/verify the tunnel, configure 26-tool MCP (Shell + SSH + Computer Use), and run official Doctor.',
    lblApiKey: 'OpenAI API Key',
    adminKeyLink: 'Get Admin Key ↗',
    apiKeyPlaceholder: 'sk-admin-... or sk-proj-...',
    configureBtn: 'One-Click Setup & Connect',
    apiKeyHint: 'An Admin Key (sk-admin-...) auto-creates your tunnel; a regular Project Key also needs an existing Tunnel ID. Your key is never saved in extension storage.',
    lblTunnelId: 'OpenAI Tunnel ID',
    tunnelsLink: 'Open OpenAI Tunnels ↗',
    tunnelIdHint: 'Enter an existing Tunnel ID, then click "One-Click Setup & Connect" again.',
    step3Title: 'Connect AI assistants & authorize',
    step3Desc: 'Attach ChatGPT / Dot (OpenAI Managed Tunnel), Google Gemini, Anthropic Claude, or DeepSeek / Kimi / GLM / MiniMax CLI & MCP hosts.',
    accentSwatchesAria: 'Color accent',
    statusBarAria: 'Live status bar',
    diagFilterGroupAria: 'Log filter',
    tabChatgptTitle: 'ChatGPT / Dot',
    tabChatgptDesc: 'OpenAI Managed Tunnel · 26 Windows & SSH tools',
    tabChatgptCmd: 'OPENAI TUNNEL',
    tabGeminiTitle: 'Google Gemini',
    tabGeminiDesc: 'OAuth 2.1 DCR · Custom Connectors setup',
    tabGeminiCmd: 'HTTPS MCP · PKCE',
    tabClaudeTitle: 'Anthropic Claude',
    tabClaudeDesc: 'Remote custom connector · PKCE auth callback',
    tabClaudeCmd: 'CLAUDE CONNECTOR',
    tabCustomMcpTitle: 'DeepSeek · Kimi · GLM · MiniMax',
    tabCustomMcpDesc: 'Local loopback MCP & Bearer JSON snippet',
    tabCustomMcpCmd: 'LOCAL HTTP MCP',
    lblCurrentTunnel: 'Tunnel ID:',
    copyTunnelIdBtn: 'Copy',
    chk1: 'Open ChatGPT Settings → <strong>Connectors</strong> → enable <strong>Developer mode</strong>',
    chk2: 'Click <strong>Create</strong> → choose type <strong>Tunnel</strong>',
    chk3: 'Select the <strong>Tunnel ID</strong> shown above',
    chk4: 'Click <strong>Save</strong> to finish authorization',
    openChatGptBtn: 'Open ChatGPT Connector Settings',
    copyDotPromptBtn: 'Copy Handoff Prompt for Dot / ChatGPT',
    lblPublicStatus: 'Public HTTPS MCP Status',
    lblPublicMcpUrl: 'Public MCP URL:',
    copyPublicMcpUrlBtn: 'Copy URL',
    publicProviderLabel: 'Public HTTPS provider (off by default; loopback + OpenAI tunnel only)',
    optCloudflareQuick: 'Cloudflare Quick Tunnel (Zero-config · Ephemeral trycloudflare.com URL)',
    optCloudflareWorker: 'Cloudflare Workers Relay (Recommended · Permanent HTTPS URL)',
    optCloudflareNamed: 'Cloudflare Named Tunnel (Fixed hostname + Tunnel token)',
    optTailscaleFunnel: 'Tailscale Funnel (Fixed *.ts.net · Requires Tailscale login)',
    publicEphemeralWarn: 'Heads up: Quick Tunnel URLs change on every restart, so you must re-add the connector in Gemini/Claude after a reboot. Choose Cloudflare Workers Relay, Cloudflare Named Tunnel, or Tailscale Funnel for a permanent URL.',
    lblPublicWorkerUrl: 'Cloudflare Worker Permanent URL',
    publicWorkerUrlPlaceholder: 'https://agent-continue-relay.subdomain.workers.dev',
    lblPublicWorkerSecret: 'Worker RELAY_SECRET (saved locally with ACL, never saved in extension)',
    publicWorkerSecretPlaceholder: '32+ char RELAY_SECRET (blank to keep saved)',
    lblPublicHostname: 'Fixed Hostname',
    publicHostnamePlaceholder: 'mcp.yourdomain.com',
    lblPublicToken: 'Cloudflare Tunnel Token (forwarded to local bridge only, never saved in extension)',
    enablePublicEndpointBtn: 'Enable Public HTTPS MCP',
    restartPublicEndpointBtn: 'Restart / Apply Provider',
    disablePublicEndpointBtn: 'Disable Public Endpoint',
    backupProviderLabel: 'Standby / Auto-Failover Backup Tunnel (zero-quota resilience)',
    optBackupNone: 'None (Primary only)',
    optBackupQuick: 'Auto-Failover: Cloudflare Quick Tunnel (engages on HTTP 429 / drops)',
    optBackupTailscale: 'Dual-Active Permanent: Tailscale Funnel (zero Cloudflare quota)',
    optBackupNamed: 'Dual-Active Permanent: Cloudflare Named Tunnel (zero Workers quota)',
    lblBackupHostname: 'Backup Hostname',
    backupHostnamePlaceholder: 'backup-mcp.yourdomain.com',
    lblBackupToken: 'Backup Tunnel Token (forwarded locally only, never saved in extension)',
    lblBackupStatus: 'Backup Status:',
    copyBackupMcpUrlBtn: 'Copy Backup URL',
    backupStateStandby: 'Standby Ready',
    backupStateStarting: 'Failover Starting...',
    backupStateRunning: 'Online (Dual-Active)',
    backupStateFailoverActive: 'Failover Active',
    backupStateError: 'Backup Error',
    backupStateStopped: 'Disabled',
    copiedBackupUrl: 'Backup MCP URL copied.',
    publicStateStopped: 'Stopped',
    publicStateStarting: 'Starting...',
    publicStateRunning: 'Online',
    publicStateError: 'Error',
    publicStableOn: 'Permanent HTTPS URL',
    publicStableOff: 'Ephemeral URL (changes on restart)',
    geminiChecklistTitle: 'Google Gemini Setup (Connectors → + Custom → Connect to an MCP server)',
    gemChk1: 'Enable Public HTTPS MCP above, wait for <code>https://.../mcp</code>, and click <strong>Copy URL</strong>.',
    gemChk2: 'Open Gemini → <strong>Connectors → + Custom → Connect to an MCP server</strong>, and paste into <strong>MCP Server URL</strong>.',
    gemChk3: 'Leave <strong>Additional settings</strong> (Client ID / Client secret) blank and click <strong>Next</strong> (automatic OAuth 2.1 DCR + PKCE).',
    gemChk4: 'Enter the <strong>Operator PIN</strong> revealed below in the consent popup to finish connecting.',
    openGeminiBtn: 'Open Google Gemini ↗',
    claudeChecklistTitle: 'Anthropic Claude Setup (Settings → Connectors → Add custom connector)',
    cldChk1: 'Enable Public HTTPS MCP above and copy the generated <code>https://.../mcp</code> URL.',
    cldChk2: 'Open Claude → <strong>Settings → Connectors → Add custom connector</strong> and paste <strong>MCP Server URL</strong> (<code>https://claude.ai/api/mcp/auth_callback</code> is pre-allowlisted).',
    cldChk3: 'Click Connect to complete OAuth 2.1 DCR + PKCE (no manual Client Secret needed).',
    cldChk4: 'Enter your <strong>Operator PIN</strong> in the local consent prompt to authorize.',
    openClaudeBtn: 'Open Claude Connector Settings ↗',
    lblOptionalSitePerm: 'Extension scheduler site access:',
    optSiteGranted: 'Site access granted',
    optSiteMissing: 'Not authorized',
    enableGeminiSiteBtn: 'Authorize Gemini for Extension',
    enableClaudeSiteBtn: 'Authorize Claude for Extension',
    optSiteGrantedGeminiToast: 'Granted extension access for Google Gemini. Bind open conversations in the main console.',
    optSiteGrantedClaudeToast: 'Granted extension access for Claude. Bind open conversations in the main console.',
    optSiteDeniedToast: 'Site access was not granted; MCP connector setup remains available.',
    optSiteUnavailable: 'Host permission requests are unavailable in this browser context.',
    customMcpHonestTitle: 'DeepSeek · Kimi · GLM (Z.ai) · MiniMax (CLI / API / Agent Hosts)',
    customMcpHonestDesc: 'Honest note: Consumer web chats for DeepSeek, Kimi, GLM, and MiniMax do not uniformly offer custom remote MCP dialogs. Connect their official CLIs, APIs, or compatible MCP agent hosts (Claude Code, OpenCode, Cursor, Cherry Studio, etc.) using the Streamable HTTP URL below.',
    lblLocalMcpUrl: 'Local loopback URL (same-PC CLI/agent, no public tunnel needed):',
    copyLocalMcpUrlBtn: 'Copy',
    secretsTitle: 'Operator Credentials (Memory-Only, Never Saved in Extension)',
    secretsHint: 'Use the Operator PIN in Gemini/Claude OAuth prompts, or copy the Bearer mcpServers JSON snippet for CLI/agent hosts.',
    revealSecretsBtn: 'Reveal PIN / Bearer JSON',
    hideSecretsBtn: 'Hide & Clear',
    lblOperatorPin: 'Operator PIN:',
    copyOperatorPinBtn: 'Copy PIN',
    lblBearerSnippet: 'Standard mcpServers JSON Snippet (Bearer Auth):',
    copyBearerSnippetBtn: 'Copy JSON',
    publicEnabledMsg: 'Public HTTPS MCP ready: {0}',
    publicStartingMsg: 'Starting public HTTPS MCP endpoint...',
    publicDisabledMsg: 'Public HTTPS endpoint disabled (loopback & OpenAI tunnel unaffected).',
    copiedPublicUrl: 'Public MCP URL copied.',
    copiedLocalUrl: 'Local MCP URL copied.',
    copiedPin: 'Operator PIN copied.',
    copiedSnippet: 'Bearer mcpServers JSON snippet copied.',
    badgeHttpsReady: 'HTTPS Ready',
    badgeScopePublicOn: 'Public Endpoint On',
    badgeScopePublicOff: 'Public Endpoint Off',
    publicErrorNamedHostname: 'Enter a valid hostname such as mcp.yourdomain.com.',
    publicErrorNamedToken: 'Enter your Cloudflare Tunnel Token (never stored in extension storage).',
    publicErrorWorkerUrl: 'Enter a valid https:// Cloudflare Worker URL such as https://agent-continue-relay.subdomain.workers.dev.',
    publicErrorWorkerSecret: 'Enter a Worker RELAY_SECRET of at least 32 characters (matching your Cloudflare Secret).',
    publicErrorWorkerAuth: 'Worker rejected RELAY_SECRET (HTTP 401). Double-check the secret configured on Cloudflare.',
    publicErrorWorkerQuota: 'Cloudflare Workers hit a quota/rate limit (HTTP 429). Auto-failover or an independent zero-quota backup is recommended.',
    publicErrorBackupSame: 'Backup tunnel must use a different provider than the primary tunnel.',
    publicErrorTailscale: 'Tailscale is not installed or signed in. Install & log in to Tailscale, or switch to Cloudflare Quick Tunnel.',
    statusChecking: 'Checking',
    statusOnline: 'Online',
    statusPairing: 'Waiting for command',
    statusOffline: 'Not running',
    statusNeedPerm: 'Grant Access',
    statusReady: 'Connected',
    statusNeedKey: 'Needs Key',
    statusDegraded: 'Needs repair',
    badgePending: 'Pending',
    badgeDone: 'Connected',
    badgeNeedConfig: 'Pending',
    badgeWaitAuth: 'Ready to link',
    persistActive: 'Last checked: OK',
    persistUnknown: 'Not verified',
    toolsUnit: '{0} tools',
    waitPolling: 'Command copied! Press Win+R → Ctrl+V → Enter. This step will complete automatically.',
    permissionMissingHint: 'Local connector host access (http://127.0.0.1:39140..39150) has not been granted yet. Click "Copy Install Command" or "Detect / Connect Existing Connector" above and click "Allow" to finish linking.',
    permissionDenied: 'Permission to access http://127.0.0.1:39140 is required. Click the button again and allow access.',
    enterKeyPrompt: 'Enter your OpenAI API Key first (sk-admin-... or sk-proj-...).',
    pairingSuccess: 'Local connector paired automatically! Enter your API Key and click "One-Click Setup & Connect".',
    repairing: 'Running one-click self-check and repair...',
    configuring: 'Installing tunnel-client, configuring 26-tool MCP (with Computer Use), and running official doctor...',
    copiedTunnelId: 'Tunnel ID copied.',
    copiedPrompt: 'Handoff prompt copied — paste into Dot or ChatGPT to verify Windows + Computer Use control.',
    statusPaused: 'Paused',
    scopeTitle: 'Authorized Scope & Local Safety Controls',
    scopeDesc: 'Runs strictly as the current logged-in Windows user (zero silent privilege elevation). Toggle Computer Use, engage Kill Switch pause, or revoke all access anytime.',
    badgeScopeAuthorized: 'Authorized',
    badgeScopePaused: 'Kill Switch Active',
    badgeScopeShell: 'PowerShell & Files',
    badgeScopeSsh: 'SSH Jump Host',
    badgeScopeCuOn: 'Desktop Computer Use (8 tools)',
    badgeScopeCuOff: 'Desktop Computer Use (Off)',
    badgeScopeHeal: 'Reboot Self-Heal',
    disableCuBtn: 'Disable Computer Use',
    enableCuBtn: 'Enable Computer Use',
    pauseBtn: 'Pause (Kill Switch)',
    resumeBtn: 'Resume Access',
    revokeBtn: 'Revoke All Access',
    cuDisabledMsg: 'Desktop Computer Use tools disabled (PowerShell, files & SSH stay active).',
    cuEnabledMsg: 'Desktop Computer Use tools enabled (all 26 tools ready).',
    pausedMsg: 'Kill Switch active: all remote MCP tool calls are blocked.',
    resumedMsg: 'Remote MCP tool access resumed.',
    revokedMsg: 'Revoked extension & OAuth tokens and engaged Kill Switch. Re-pair to reconnect.',
    detectBridgeBtn: 'Detect / Connect Existing Connector',
    existingBridgeDesc: 'The local connector daemon is already running on this PC, but this browser profile is not paired yet. Open the local console to generate a 3-minute one-time pair code and paste it below:',
    manualPairPlaceholder: 'Paste one-time pair code from local console...',
    submitManualPairBtn: 'Verify & Pair',
    openLocalUiLink: 'Open Local Console for Pair Code ↗',
    statusRunningNeedPair: 'Running · Needs Pair',
    badgeRunningNeedPair: 'Running · Pair',
    detectOnlineToast: 'Connected to the running local connector.',
    detectNeedPairToast: 'Local connector is running; generate or paste a one-time pair code to link this browser.',
    detectOfflineToast: 'No local connector daemon detected yet; use Copy Install Command to install it.',
    manualPairEmptyErr: 'Paste the one-time pair code generated in your local console first.',
    manualPairFailedErr: msg => `Pairing failed: ${msg} (ensure the 3-minute code is valid).`,
    pausedActionBlocked: 'Kill Switch is active. Click Resume Access below first.',
    diagTitle: 'Background Logs & Diagnostics (Doctor · Multi-Profile Fleet · Audit)',
    diagSummaryLine: 'Loads live daemon telemetry on open (browser probe timeline & JSON export also work offline); sanitized with zero secrets.',
    copyDiagSummaryBtn: 'Copy Diagnostics (MD)',
    refreshDiagLogsBtn: 'Refresh Logs',
    exportDiagLogsBtn: 'Export Sanitized JSON',
    diagFilterAll: 'All Logs',
    diagFilterWarn: 'Warn & Error',
    diagFilterSystem: 'Install & Daemon',
    diagSearchPlaceholder: 'Filter event code or keyword...',
    diagDoctorTitle: 'Official CLI Check (tunnel-client doctor --json)',
    diagFleetTitle: 'Multi-Profile Parallel Fleet Status',
    diagSystemTitle: 'Install, Win+R & Daemon Logs (ac.log · install.log · daemon.log · Browser Probes)',
    diagEventsTitle: 'Background Auto-Heal & Bridge Events (latest 150)',
    diagAuditTitle: 'MCP Tool Call Audit',
    diagBadgeUnpaired: 'Offline / Unpaired',
    diagBadgeOk: 'Healthy',
    diagNoDoctor: 'Official doctor has not run yet.',
    diagNoFleet: 'No secondary standalone profiles discovered.',
    diagNoSystemLogs: 'No install.log / daemon.log / ac.log lines yet. If Win+R failed on a fresh PC, inspect %USERPROFILE%\\ac.log or %LOCALAPPDATA%\\AgentContinueBridge\\install.log.',
    diagNoEvents: 'No connector or auto-heal events match the active filter.',
    diagNoAudit: 'No MCP tool audit entries yet.',
    diagNoRelay: 'Public HTTPS relay / backup is disabled.',
    diagRefreshedToast: 'Refreshed background diagnostic logs.',
    diagCopiedSummaryToast: 'Copied sanitized diagnostic Markdown summary.',
    diagExportedToast: 'Exported sanitized diagnostics JSON.',
    diagExportUnavailable: 'No diagnostic telemetry available to export.',
    diagExpectedPathsHint: 'Windows log files: %USERPROFILE%\\ac.log · %LOCALAPPDATA%\\AgentContinueBridge\\{install.log, daemon.log, tray.log} · %TEMP%\\agent-continue-install.log',
    stepStatus: { pass: 'PASS', fixed: 'FIXED', action_needed: 'INPUT', warn: 'WARN', fail: 'FAIL' },
  },
};

const DEFAULT_DOT_PROMPT_ZH = [
  '请立即检查并维持这台 Windows 电脑上的 Agent Continue Windows Bridge 26 工具连接（PowerShell + OpenSSH + Computer Use）：',
  '1. 先调用 `windows_status` 确认主机名、当前登录 Windows 用户名及 PowerShell 可用状态。',
  '2. 调用 `windows_powershell` 执行 `$PSVersionTable.PSVersion; Get-Location` 与 `Get-Command ssh`，验证 PowerShell 全权限执行与 OpenSSH 跳板能力（后续可使用 `ssh_exec` / `research_ssh` 连接远程 Linux 服务器）。',
  '3. 若桌面 Computer Use 已开启，可在当前登录桌面中按需调用 `desktop_list_windows`、`desktop_screenshot`、`desktop_ui_tree`、`desktop_browser_open` 完成可视化协同操作。',
  '4. 若工具调用遇到连接或 409 初始化门控异常：使用官方 `tunnel-client doctor --json` 检查现有 profile，确认 `mcp.stdio_send_initialized_notification: true` 与唯一客户端进程，严禁覆盖现有 profile、改动现有 VPN / SSH 跳板路由或绕过暂停开关；更新工具后提示用户在 ChatGPT Plugins 中点击 Refresh。',
  '5. 在报告结果前，逐项简明汇报实际观测到的 26 工具 Windows + SSH + Computer Use 与官方隧道健康回执。',
].join('\n');

const DEFAULT_DOT_PROMPT = [
  'Please verify our Agent Continue Windows Bridge MCP connection right now (26-tool Windows + SSH + Computer Use):',
  '1. Call `windows_status` to confirm hostname, current Windows username, and PowerShell availability.',
  '2. Call `windows_powershell` with `$PSVersionTable.PSVersion; Get-Location`.',
  '3. Verify OpenSSH availability via `windows_powershell` (`Get-Command ssh`).',
  '4. When enabled by the user, verify Computer Use (`desktop_list_windows`, `desktop_screenshot`, `desktop_ui_tree`, `desktop_browser_open`) in the interactive Windows session.',
].join('\n');

function initConnectPage() {
  const $ = id => document.getElementById(id);
  let lang = resolveConnectLocale(undefined, typeof navigator !== 'undefined' ? navigator.language : 'en');
  let uiTheme = 'system';
  let uiAccent = 'ikb';
  let activeBridgeOrigin = DEFAULT_BRIDGE_ORIGIN;
  let activeBridgePort = null;
  let extToken = '';
  let lastStatus = null;
  let lastHello = null;
  let lastLogsData = null;
  let probeLog = [];
  let diagFilterMode = 'all';
  let diagSearchQuery = '';
  let lastReachableState = null;
  let diagPollTimer = null;
  let pollTimer = null;
  let pairingInFlight = false;
  let busy = false;
  let activeAssistant = 'chatgpt';
  let revealedSecrets = null;
  let lastPublicError = '';
  let userSelectedProvider = false;
  let userSelectedBackup = false;
  const OPTIONAL_SITE_PATTERNS = {
    gemini: 'https://gemini.google.com/*',
    claude: 'https://claude.ai/*',
  };
  let optionalSitePerms = { gemini: false, claude: false };

  async function refreshOptionalSitePermissions() {
    if (typeof chrome === 'undefined' || typeof chrome.permissions?.contains !== 'function') return;
    let changed = false;
    for (const [kind, origin] of Object.entries(OPTIONAL_SITE_PATTERNS)) {
      let granted = false;
      try { granted = (await chrome.permissions.contains({ origins: [origin] })) === true; }
      catch { granted = false; }
      if (optionalSitePerms[kind] !== granted) {
        optionalSitePerms[kind] = granted;
        changed = true;
      }
    }
    if (changed) renderState();
  }

  const t = (key, ...args) => {
    const table = I18N[lang] || I18N.en;
    let val = table[key] ?? I18N.en[key] ?? key;
    if (typeof val === 'string' && args.length) {
      val = val.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? ''));
    }
    return val;
  };

  function showToast(msg, isError = false) {
    const el = $('toast');
    if (!msg) { el.hidden = true; return; }
    el.textContent = msg;
    el.classList.toggle('error', isError);
    el.hidden = false;
  }

  function applyStaticCopy() {
    document.documentElement.lang = lang === 'zh_CN' ? 'zh-CN' : 'en';
    const textIds = [
      'connectEyebrow', 'pageSubtitle', 'langToggle', 'lblConnector', 'lblTunnel', 'lblTools', 'lblPersist',
      'repairBtn', 'offlineTitle', 'offlineDesc', 'repairCopyCmdBtn', 'step1Title', 'step1Desc',
      'copyInstallBtn', 'detectBridgeBtn', 'cmdFallbackLink', 'zipFallbackLink', 'kbd1Label', 'kbd2Label', 'kbd3Label',
      'existingBridgeDesc', 'submitManualPairBtn', 'openLocalUiLink',
      'step2Title', 'step2Desc', 'lblApiKey', 'adminKeyLink', 'configureBtn', 'apiKeyHint',
      'lblTunnelId', 'tunnelsLink', 'tunnelIdHint', 'step3Title', 'step3Desc',
      'tabChatgptTitle', 'tabChatgptDesc', 'tabChatgptCmd',
      'tabGeminiTitle', 'tabGeminiDesc', 'tabGeminiCmd',
      'tabClaudeTitle', 'tabClaudeDesc', 'tabClaudeCmd',
      'tabCustomMcpTitle', 'tabCustomMcpDesc', 'tabCustomMcpCmd',
      'lblCurrentTunnel', 'copyTunnelIdBtn', 'openChatGptBtn', 'copyDotPromptBtn',
      'lblPublicStatus', 'lblPublicMcpUrl', 'copyPublicMcpUrlBtn', 'publicProviderLabel',
      'optCloudflareQuick', 'optCloudflareWorker', 'optCloudflareNamed', 'optTailscaleFunnel',
      'publicEphemeralWarn', 'lblPublicWorkerUrl', 'lblPublicWorkerSecret', 'lblPublicHostname', 'lblPublicToken',
      'backupProviderLabel', 'optBackupNone', 'optBackupQuick', 'optBackupTailscale', 'optBackupNamed',
      'lblBackupHostname', 'lblBackupToken', 'lblBackupStatus', 'copyBackupMcpUrlBtn',
      'disablePublicEndpointBtn', 'geminiChecklistTitle', 'openGeminiBtn',
      'claudeChecklistTitle', 'openClaudeBtn', 'lblOptionalSitePerm', 'customMcpHonestTitle', 'customMcpHonestDesc',
      'lblLocalMcpUrl', 'copyLocalMcpUrlBtn', 'secretsTitle', 'secretsHint',
      'revealSecretsBtn', 'hideSecretsBtn', 'lblOperatorPin', 'copyOperatorPinBtn',
      'lblBearerSnippet', 'copyBearerSnippetBtn',
      'scopeTitle', 'scopeDesc', 'badgeScopeShell', 'badgeScopeSsh', 'badgeScopeHeal', 'revokeBtn',
      'diagTitle', 'diagSummaryLine', 'copyDiagSummaryBtn', 'refreshDiagLogsBtn', 'exportDiagLogsBtn',
      'diagFilterAll', 'diagFilterWarn', 'diagFilterSystem',
      'diagDoctorTitle', 'diagFleetTitle', 'diagSystemTitle', 'diagEventsTitle', 'diagAuditTitle',
    ];
    for (const id of textIds) {
      const el = $(id);
      if (el) el.textContent = t(id);
    }
    const diagSearchEl = $('diagSearchInput');
    if (diagSearchEl) diagSearchEl.placeholder = t('diagSearchPlaceholder');
    const pairInput = $('manualPairCodeInput');
    if (pairInput) pairInput.placeholder = t('manualPairPlaceholder');
    for (const id of ['chk1', 'chk2', 'chk3', 'chk4', 'gemChk1', 'gemChk2', 'gemChk3', 'gemChk4', 'cldChk1', 'cldChk2', 'cldChk3', 'cldChk4']) {
      const el = $(id);
      if (el) el.innerHTML = t(id);
    }
    const keyInput = $('apiKeyInput');
    if (keyInput) keyInput.placeholder = t('apiKeyPlaceholder');
    const hostInput = $('publicHostnameInput');
    if (hostInput) hostInput.placeholder = t('publicHostnamePlaceholder');
    const workerUrlInput = $('publicWorkerUrlInput');
    if (workerUrlInput) workerUrlInput.placeholder = t('publicWorkerUrlPlaceholder');
    const workerSecretInput = $('publicWorkerSecretInput');
    if (workerSecretInput) workerSecretInput.placeholder = t('publicWorkerSecretPlaceholder');
    const backupHostInput = $('backupHostnameInput');
    if (backupHostInput) backupHostInput.placeholder = t('backupHostnamePlaceholder');
    $('accentSwatches')?.setAttribute('aria-label', t('accentSwatchesAria'));
    $('statusBarSection')?.setAttribute('aria-label', t('statusBarAria'));
    $('diagFilterGroup')?.setAttribute('aria-label', t('diagFilterGroupAria'));
    applyConnectTheme(uiTheme);
    applyConnectAccent(uiAccent);
    renderState();
  }

  function applyConnectAccent(accentPref) {
    uiAccent = ['ikb', 'safety-orange', 'lemon-green', 'lemon'].includes(accentPref) ? accentPref : 'ikb';
    document.documentElement.dataset.accent = uiAccent;
    document.querySelectorAll('[data-accent-pick]').forEach(btn => {
      const match = btn.dataset.accentPick === uiAccent;
      btn.classList.toggle('active', match);
      btn.setAttribute('aria-pressed', match ? 'true' : 'false');
    });
  }

  function mountAssistantBanners() {
    const GLYPHS = ' .·:-=+*#';
    const reduceMotion = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    document.querySelectorAll('.tab-btn.banner').forEach((banner, idx) => {
      const art = banner.querySelector('.b-art');
      const canvas = banner.querySelector('.b-canvas');
      if (!art || !canvas || typeof canvas.getContext !== 'function') return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const seed = idx + 1;
      const cell = 8;
      const rnd = i => {
        const x = Math.sin(seed * 97.13 + i * 12.9898) * 43758.5453;
        return x - Math.floor(x);
      };
      const blobs = Array.from({ length: 5 }, (_, i) => ({
        bx: 0.25 + rnd(i) * 0.5,
        by: 0.3 + rnd(i + 9) * 0.45,
        ax: 0.12 + rnd(i + 3) * 0.14,
        ay: 0.12 + rnd(i + 5) * 0.16,
        sp: 0.35 + rnd(i + 7) * 0.45,
        ph: rnd(i + 11) * 6.28,
        r: 0.11 + rnd(i + 13) * 0.07,
      }));
      let phase = 4 + seed * 2.3;
      let speed = 0;
      let target = 0;
      let raf = 0;
      let lastTs = 0;
      let w = 0;
      let h = 0;
      let dpr = 1;
      let rgb = [255, 255, 255];

      function measure() {
        const rect = art.getBoundingClientRect();
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        w = Math.round(rect.width);
        h = Math.round(rect.height);
        if (!w || !h) return;
        canvas.width = w * dpr;
        canvas.height = h * dpr;
        const hex = (getComputedStyle(banner).getPropertyValue('--banner-fg').trim() || '#ffffff').replace('#', '');
        if (/^[0-9a-f]{6}$/i.test(hex)) {
          rgb = [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
        }
      }

      function draw() {
        if (!w || !h) return;
        const scale = Math.min(w, h * 1.6);
        const pts = blobs.map(b => [
          w * (b.bx + b.ax * Math.sin(phase * b.sp + b.ph)),
          h * (b.by + b.ay * Math.cos(phase * b.sp * 0.8 + b.ph * 1.3)),
          (b.r * scale) ** 2,
        ]);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        ctx.font = '500 8px "JetBrains Mono", Consolas, ui-monospace, monospace';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        for (let y = cell / 2; y < h; y += cell) {
          for (let x = cell / 2; x < w; x += cell) {
            let f = 0;
            for (const [bx, by, r2] of pts) {
              const dx = x - bx;
              const dy = y - by;
              f += r2 / (dx * dx + dy * dy + 1);
            }
            if (f < 0.58) continue;
            const v = Math.min(1, (f - 0.58) / 2.5);
            ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${(0.35 + v * 0.6).toFixed(3)})`;
            const gi = 1 + Math.min(GLYPHS.length - 2, Math.floor(Math.sqrt(v) * (GLYPHS.length - 1)));
            ctx.fillText(GLYPHS[gi], x, y);
          }
        }
      }

      function loop(now) {
        const dt = lastTs ? Math.min(0.05, (now - lastTs) / 1000) : 0;
        lastTs = now;
        speed += (target - speed) * Math.min(1, dt * 4);
        phase += dt * speed;
        draw();
        if (target > 0 || speed > 0.01) {
          raf = requestAnimationFrame(loop);
        } else {
          raf = 0;
          lastTs = 0;
        }
      }

      const activate = on => {
        if (reduceMotion) return;
        target = on ? 1 : 0;
        if (!raf) {
          lastTs = 0;
          raf = requestAnimationFrame(loop);
        }
      };

      banner.addEventListener('mouseenter', () => activate(true));
      banner.addEventListener('mouseleave', () => activate(false));
      banner.addEventListener('focus', () => activate(true));
      banner.addEventListener('blur', () => activate(false));
      if (typeof ResizeObserver !== 'undefined') {
        new ResizeObserver(() => { measure(); draw(); }).observe(art);
      }
      measure();
      draw();
    });
  }

  function resolveEffectiveDark(themePref) {
    if (themePref === 'dark') return true;
    if (themePref === 'light') return false;
    return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  }

  function applyConnectTheme(themePref) {
    uiTheme = ['system', 'light', 'dark'].includes(themePref) ? themePref : 'system';
    const root = document.documentElement;
    if (uiTheme === 'light' || uiTheme === 'dark') {
      root.dataset.theme = uiTheme;
      if (document.body) document.body.dataset.theme = uiTheme;
      root.style.colorScheme = uiTheme;
    } else {
      delete root.dataset.theme;
      if (document.body) delete document.body.dataset.theme;
      root.style.colorScheme = 'light dark';
    }
    const themeBtn = $('themeToggle');
    if (themeBtn) {
      const dark = resolveEffectiveDark(uiTheme);
      themeBtn.textContent = dark ? t('themeToLight') : t('themeToDark');
      themeBtn.setAttribute('aria-pressed', dark ? 'true' : 'false');
    }
  }

  async function hasHostPermission() {
    if (!chrome.permissions?.contains) return true;
    try {
      const patterns = getDeclaredBridgeHostPatterns();
      if ((await chrome.permissions.contains({ origins: patterns })) === true) return true;
      return (await chrome.permissions.contains({ origins: [getDeclaredBridgeHostPattern()] })) === true;
    } catch { return false; }
  }

  async function requestHostPermission() {
    if (!chrome.permissions?.request) return true;
    try {
      const patterns = getDeclaredBridgeHostPatterns();
      const granted = (await chrome.permissions.request({ origins: patterns })) === true;
      const label = patterns.length > 1 ? `${patterns[0]} (${patterns.length} ports)` : patterns[0];
      void recordProbeEvent(granted ? 'info' : 'warn', granted ? 'host_perm.granted' : 'host_perm.denied', granted ? `Localhost connector permission granted (${label}).` : `Localhost connector permission denied (${label}).`);
      return granted;
    } catch (err) {
      void recordProbeEvent('warn', 'host_perm.error', sanitizeConnectDiagString(err?.message || 'Permission request failed.', 120));
      return false;
    }
  }

  async function recordProbeEvent(level, code, message) {
    const cleanCode = sanitizeConnectDiagString(code, 48) || 'probe';
    const cleanMsg = sanitizeConnectDiagString(message, 180) || cleanCode;
    const nowIso = new Date().toISOString();
    const last = probeLog[probeLog.length - 1];
    if (last && last.code === cleanCode && last.level === level && (Date.now() - Date.parse(last.at || 0)) < 3000) {
      return;
    }
    probeLog = [...probeLog, { at: nowIso, level: ['info', 'warn', 'error'].includes(level) ? level : 'info', code: cleanCode, message: cleanMsg }].slice(-40);
    await chrome.storage?.local?.set?.({ acConnectProbeLog: probeLog })?.catch?.(() => undefined);
    if ($('diagDrawer')?.open) {
      renderDiagLogs(lastLogsData);
    }
  }

  async function fetchBridge(pathname, { method = 'GET', token = '', body } = {}) {
    const headers = {};
    if (token) headers['X-Agent-Continue-Ext-Token'] = token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(`${activeBridgeOrigin}${pathname}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(
        pathname.includes('one-click') || pathname.includes('repair') || pathname.includes('public-endpoint')
          ? 90000
          : 6000
      ),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, data };
  }

  function setDot(id, color) {
    const el = $(id);
    if (el) el.className = `dot dot-${color}`;
  }

  function renderOneClick(oc) {
    const wrap = $('pipelineWrap');
    if (!oc || !Array.isArray(oc.steps) || !oc.steps.length) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    $('pipelineSummary').textContent = (lang === 'zh_CN' && oc.summaryZh) ? oc.summaryZh : (oc.summary || '');
    const list = $('pipelineSteps');
    list.replaceChildren();
    const labels = I18N[lang].stepStatus;
    for (const step of oc.steps) {
      const li = document.createElement('li');
      li.className = 'pipeline-step';
      const tag = document.createElement('span');
      const st = String(step.status || 'warn');
      tag.className = `pipe-tag pipe-${st}`;
      tag.textContent = labels[st] || st.toUpperCase();
      const body = document.createElement('div');
      const strong = document.createElement('strong');
      strong.textContent = (lang === 'zh_CN' && step.titleZh) ? step.titleZh : (step.title || step.id);
      const detail = document.createElement('span');
      detail.textContent = step.detail ? ` — ${step.detail}` : '';
      body.append(strong, detail);
      li.append(tag, body);
      list.append(li);
    }
  }

  function renderState({ hello = null, unreachable = false, permissionMissing = false } = {}) {
    if (unreachable) {
      lastHello = null;
    } else if (hello !== null) {
      lastHello = hello;
    }
    const effectiveHello = unreachable ? null : (hello !== null ? hello : lastHello);
    const connected = Boolean(extToken && lastStatus?.ok);
    const oc = lastStatus?.oneClick || null;
    const prof = lastStatus?.officialProfile || null;
    const cap = lastStatus?.capabilities || null;
    const sec = lastStatus?.security || null;
    const isPaused = Boolean(cap?.paused ?? sec?.paused);
    const cuEnabled = cap ? cap.computerUseEnabled !== false : (sec?.computerUseEnabled !== false);
    const tunnelId = oc?.tunnelId || prof?.tunnelId || '';
    const toolsCount = isPaused
      ? 0
      : (Number.isInteger(cap?.activeTools) ? cap.activeTools : (oc?.mcpTools || (prof?.hasFullMcp ? (cuEnabled ? 26 : 18) : 0)));
    const tunnelOk = connected && !isPaused && isBridgeStatusReady(lastStatus);

    // Status bar
    if (unreachable) {
      setDot('dotConnector', extToken ? 'amber' : 'muted');
      $('valConnector').textContent = t('statusOffline');
    } else if (permissionMissing && !connected) {
      setDot('dotConnector', 'amber');
      $('valConnector').textContent = t('statusNeedPerm');
    } else if (connected && isPaused) {
      setDot('dotConnector', 'amber');
      $('valConnector').textContent = t('statusPaused');
    } else if (connected) {
      setDot('dotConnector', 'green');
      $('valConnector').textContent = t('statusOnline');
    } else if (effectiveHello?.bridge && effectiveHello.pairingOpen) {
      setDot('dotConnector', 'amber');
      $('valConnector').textContent = t('statusPairing');
    } else if (effectiveHello?.bridge) {
      setDot('dotConnector', 'amber');
      $('valConnector').textContent = t('statusRunningNeedPair');
    } else {
      setDot('dotConnector', 'muted');
      $('valConnector').textContent = t('badgePending');
    }

    if (connected && isPaused) {
      setDot('dotTunnel', 'amber');
      $('valTunnel').textContent = t('statusPaused');
    } else if (tunnelOk) {
      setDot('dotTunnel', 'green');
      $('valTunnel').textContent = t('statusReady');
    } else if (connected && oc && oc.ok === false) {
      setDot('dotTunnel', 'amber');
      $('valTunnel').textContent = oc.needsInput ? t('statusNeedKey') : t('statusDegraded');
    } else {
      setDot('dotTunnel', 'muted');
      $('valTunnel').textContent = t('statusNeedKey');
    }

    setDot('dotTools', toolsCount >= 26 ? 'green' : (toolsCount >= 18 ? 'amber' : 'muted'));
    $('valTools').textContent = connected || toolsCount ? t('toolsUnit', toolsCount) : '--';

    const persistActive = connected && hasVerifiedStartupRegistration(lastStatus);
    setDot('dotPersist', persistActive ? 'green' : 'muted');
    $('valPersist').textContent = persistActive ? t('persistActive') : t('persistUnknown');

    // Offline recovery banner when previously paired
    $('offlineNotice').hidden = !(unreachable && Boolean(extToken));

    // Step 1
    const showRepairBox = Boolean(!unreachable && !connected && effectiveHello?.bridge && !extToken);
    if ($('existingBridgeRepairBox')) $('existingBridgeRepairBox').hidden = !showRepairBox;
    if ($('step1WaitHint') && $('cmdPreviewWrap')?.hidden !== false) {
      if (permissionMissing && !connected) {
        $('step1WaitHint').textContent = t('permissionMissingHint');
      } else if ($('step1WaitHint').textContent === I18N.zh_CN.permissionMissingHint || $('step1WaitHint').textContent === I18N.en.permissionMissingHint) {
        $('step1WaitHint').textContent = '';
      }
    }
    $('cardStep1').classList.toggle('is-done', connected);
    $('badgeStep1').className = `step-badge ${connected ? 'done' : (showRepairBox ? 'warn' : 'pending')}`;
    $('badgeStep1').textContent = connected ? t('badgeDone') : (showRepairBox ? t('badgeRunningNeedPair') : t('badgePending'));
    if ($('diagBadge')) {
      const errCnt = Number(lastLogsData?.summary?.errorCount || 0);
      const warnCnt = Number(lastLogsData?.summary?.warnCount || 0);
      if (!connected) {
        $('diagBadge').textContent = probeLog.length ? `${t('diagBadgeUnpaired')} · ${probeLog.length}` : t('diagBadgeUnpaired');
      } else if (errCnt > 0 || warnCnt > 0) {
        $('diagBadge').textContent = lang === 'zh_CN' ? `${errCnt} 错误 · ${warnCnt} 告警` : `${errCnt} err · ${warnCnt} warn`;
      } else {
        $('diagBadge').textContent = isPaused ? t('statusPaused') : (tunnelOk ? t('diagBadgeOk') : t('statusDegraded'));
      }
    }
    if (!lastLogsData && $('diagRelaySummary') && !$('diagRelaySummary').textContent) {
      $('diagRelaySummary').textContent = t('diagNoRelay');
    }

    // Step 2
    $('cardStep2').classList.toggle('is-done', tunnelOk);
    $('badgeStep2').className = `step-badge ${tunnelOk ? 'done' : (connected ? 'warn' : 'pending')}`;
    $('badgeStep2').textContent = tunnelOk ? t('badgeDone') : t('badgeNeedConfig');
    $('configureBtn').disabled = !connected || busy;
    $('repairBtn').disabled = !connected || busy;

    // Step 3 Tabs & Multi-Assistant Hub
    const tabMap = {
      chatgpt: $('tabChatgpt'),
      gemini: $('tabGemini'),
      claude: $('tabClaude'),
      'custom-mcp': $('tabCustomMcp'),
    };
    for (const [key, btn] of Object.entries(tabMap)) {
      if (!btn) continue;
      const isSelected = activeAssistant === key;
      btn.classList.toggle('active', isSelected);
      btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
    }
    const isChatgptTab = activeAssistant === 'chatgpt';
    if ($('panelChatgpt')) $('panelChatgpt').hidden = !isChatgptTab;
    if ($('panelPublicHub')) $('panelPublicHub').hidden = isChatgptTab;
    if ($('guideGemini')) $('guideGemini').hidden = activeAssistant !== 'gemini';
    if ($('guideClaude')) $('guideClaude').hidden = activeAssistant !== 'claude';
    if ($('guideCustomMcp')) $('guideCustomMcp').hidden = activeAssistant !== 'custom-mcp';
    const showOptionalBar = activeAssistant === 'gemini' || activeAssistant === 'claude';
    if ($('optionalSitesBar')) $('optionalSitesBar').hidden = !showOptionalBar;
    if (showOptionalBar && $('optionalSiteStatusPill') && $('enableOptionalSitesConnect')) {
      const granted = optionalSitePerms[activeAssistant] === true;
      $('optionalSiteStatusPill').className = `scope-pill ${granted ? 'active' : 'off'}`;
      $('optionalSiteStatusPill').textContent = t(granted ? 'optSiteGranted' : 'optSiteMissing');
      $('enableOptionalSitesConnect').hidden = granted;
      $('enableOptionalSitesConnect').disabled = granted || busy;
      $('enableOptionalSitesConnect').textContent = t(activeAssistant === 'gemini' ? 'enableGeminiSiteBtn' : 'enableClaudeSiteBtn');
    }

    const pe = lastStatus?.publicEndpoint || {};
    const bk = pe.backup || {};
    const peState = String(pe.state || (pe.enabled ? 'starting' : 'stopped'));
    const peRunning = Boolean(pe.enabled && peState === 'running' && pe.mcpUrl);
    if (pe.provider && $('publicProviderSelect') && !userSelectedProvider && pe.enabled) {
      $('publicProviderSelect').value = pe.provider;
    }
    if ($('backupProviderSelect') && !userSelectedBackup && pe.enabled) {
      $('backupProviderSelect').value = bk.enabled ? (bk.provider || '') : '';
    }
    const activeProvider = $('publicProviderSelect')?.value || 'cloudflare-quick';
    const selectedBackup = $('backupProviderSelect')?.value || '';
    if ($('publicEphemeralWarn')) $('publicEphemeralWarn').hidden = activeProvider !== 'cloudflare-quick';
    if ($('publicWorkerFields')) $('publicWorkerFields').hidden = activeProvider !== 'cloudflare-worker';
    if ($('publicNamedFields')) $('publicNamedFields').hidden = activeProvider !== 'cloudflare-named';
    if ($('backupNamedFields')) $('backupNamedFields').hidden = selectedBackup !== 'cloudflare-named';
    if (pe.provider === 'cloudflare-worker' && pe.url && $('publicWorkerUrlInput') && $('publicWorkerUrlInput') !== document.activeElement && !$('publicWorkerUrlInput').value) {
      $('publicWorkerUrlInput').value = pe.url;
    }
    if (bk.provider === 'cloudflare-named' && bk.hostname && $('backupHostnameInput') && $('backupHostnameInput') !== document.activeElement && !$('backupHostnameInput').value) {
      $('backupHostnameInput').value = bk.hostname;
    }

    const bkState = String(bk.state || 'stopped');
    const bkActive = Boolean(bk.enabled || bkState === 'error');
    if ($('backupStatusRow')) $('backupStatusRow').hidden = !bkActive;
    if ($('backupStatePill')) {
      let bkLabel = t('backupStateStopped');
      let bkCls = 'scope-pill off';
      if (bkState === 'running') {
        bkLabel = bk.activeFailover ? t('backupStateFailoverActive') : t('backupStateRunning');
        bkCls = bk.activeFailover ? 'scope-pill paused' : 'scope-pill active';
      } else if (bkState === 'starting') {
        bkLabel = t('backupStateStarting');
        bkCls = 'scope-pill paused';
      } else if (bkState === 'standby') {
        bkLabel = t('backupStateStandby');
        bkCls = 'scope-pill active';
      } else if (bkState === 'error') {
        bkLabel = t('backupStateError');
        bkCls = 'scope-pill paused';
      }
      $('backupStatePill').textContent = bkLabel;
      $('backupStatePill').className = bkCls;
    }
    if ($('backupMcpUrlCode')) $('backupMcpUrlCode').textContent = bk.mcpUrl || '--';
    if ($('copyBackupMcpUrlBtn')) $('copyBackupMcpUrlBtn').disabled = !bk.mcpUrl;

    setDot('dotPublicEndpoint', peRunning ? 'green' : ((pe.enabled || peState === 'error' || lastPublicError) ? 'amber' : 'muted'));
    if ($('valPublicEndpoint')) {
      $('valPublicEndpoint').textContent = peState === 'running'
        ? t('publicStateRunning')
        : (peState === 'starting' ? t('publicStateStarting') : (peState === 'error' ? t('publicStateError') : t('publicStateStopped')));
    }
    const isStable = pe.enabled ? Boolean(pe.stable) : (activeProvider !== 'cloudflare-quick');
    if ($('publicStablePill')) {
      $('publicStablePill').textContent = isStable ? t('publicStableOn') : t('publicStableOff');
      $('publicStablePill').className = `scope-pill ${isStable ? 'active' : 'off'}`;
    }
    if ($('publicMcpUrlCode')) $('publicMcpUrlCode').textContent = pe.mcpUrl || '--';
    if ($('copyPublicMcpUrlBtn')) $('copyPublicMcpUrlBtn').disabled = !pe.mcpUrl;
    if ($('localMcpUrlCode')) $('localMcpUrlCode').textContent = lastStatus?.localMcpUrl || `${activeBridgeOrigin}/mcp`;
    if ($('openLocalUiLink')) $('openLocalUiLink').href = `${activeBridgeOrigin}/ui`;
    if ($('enablePublicEndpointBtn')) {
      $('enablePublicEndpointBtn').disabled = !connected || busy;
      $('enablePublicEndpointBtn').textContent = pe.enabled ? t('restartPublicEndpointBtn') : t('enablePublicEndpointBtn');
    }
    if ($('disablePublicEndpointBtn')) $('disablePublicEndpointBtn').disabled = !connected || busy || !pe.enabled;
    const errText = lastPublicError || pe.error || '';
    if ($('publicEndpointError')) {
      $('publicEndpointError').hidden = !errText;
      $('publicEndpointError').textContent = errText;
    }

    // Step 3 ChatGPT panel & badge
    $('step3TunnelId').textContent = tunnelId || '--';
    $('copyTunnelIdBtn').disabled = !tunnelId;
    if (peRunning && !isChatgptTab) {
      $('badgeStep3').className = 'step-badge done';
      $('badgeStep3').textContent = t('badgeHttpsReady');
    } else {
      $('badgeStep3').className = `step-badge ${tunnelId ? 'done' : 'pending'}`;
      $('badgeStep3').textContent = tunnelId ? t('badgeWaitAuth') : t('badgePending');
    }

    // Secrets reveal box (memory-only)
    if ($('revealSecretsBtn')) $('revealSecretsBtn').disabled = !connected || busy;
    if ($('secretsBody')) {
      const hasSecrets = Boolean(connected && revealedSecrets);
      $('secretsBody').hidden = !hasSecrets;
      if ($('hideSecretsBtn')) $('hideSecretsBtn').hidden = !hasSecrets;
      if ($('revealedPinCode')) $('revealedPinCode').textContent = hasSecrets ? (revealedSecrets.operatorPin || '••••') : '••••';
      if ($('bearerConfigSnippet')) {
        $('bearerConfigSnippet').textContent = hasSecrets
          ? buildBearerMcpSnippet(revealedSecrets.mcpUrl || pe.mcpUrl || lastStatus?.localMcpUrl || `${activeBridgeOrigin}/mcp`, revealedSecrets.staticBearerToken)
          : '';
      }
    }

    // Authorized Scope & Safety Controls
    const scopePanel = $('scopePanel');
    if (scopePanel) {
      scopePanel.hidden = !connected;
      $('badgeScopeStatus').className = `step-badge ${isPaused ? 'warn' : 'done'}`;
      $('badgeScopeStatus').textContent = isPaused ? t('badgeScopePaused') : t('badgeScopeAuthorized');
      $('badgeScopeShell').className = `scope-pill ${isPaused ? 'paused' : 'active'}`;
      $('badgeScopeSsh').className = `scope-pill ${isPaused ? 'paused' : 'active'}`;
      $('badgeScopeCu').className = `scope-pill ${isPaused ? 'paused' : (cuEnabled ? 'active' : 'off')}`;
      $('badgeScopeCu').textContent = cuEnabled ? t('badgeScopeCuOn') : t('badgeScopeCuOff');
      if ($('badgeScopePublic')) {
        $('badgeScopePublic').className = `scope-pill ${isPaused ? 'paused' : (peRunning ? 'active' : 'off')}`;
        $('badgeScopePublic').textContent = peRunning ? t('badgeScopePublicOn') : t('badgeScopePublicOff');
      }
      $('toggleComputerUseBtn').textContent = cuEnabled ? t('disableCuBtn') : t('enableCuBtn');
      $('toggleComputerUseBtn').disabled = !connected || busy;
      $('togglePauseBtn').textContent = isPaused ? t('resumeBtn') : t('pauseBtn');
      $('togglePauseBtn').disabled = !connected || busy;
      $('revokeBtn').disabled = !connected || busy;
    }

    if (oc) renderOneClick(oc);
  }

  async function persistBridgeHealthFromStatus(statusData) {
    if (!statusData || statusData.ok !== true) return;
    const state = statusData.security?.paused === true
      ? 'paused'
      : (isBridgeStatusReady(statusData) ? 'ok' : 'degraded');
    await chrome.storage.local.set({
      acBridgeHealth: {
        state,
        checkedAt: Date.now(),
        tunnelId: statusData.officialProfile?.tunnelId || statusData.oneClick?.tunnelId || null,
        activeTools: statusData.capabilities?.activeTools || 26,
      },
    }).catch(() => undefined);
  }

  function renderDiagList(listEl, items, emptyText, formatItem) {
    if (!listEl) return;
    listEl.replaceChildren();
    if (!Array.isArray(items) || !items.length) {
      const li = document.createElement('li');
      li.className = 'diag-item';
      li.textContent = emptyText;
      listEl.append(li);
      return;
    }
    for (const item of items) {
      const { level = 'info', left = '', right = '', body = '' } = formatItem(item);
      const li = document.createElement('li');
      li.className = `diag-item${level === 'error' ? ' error' : level === 'warn' ? ' warn' : ''}`;
      if (left || right) {
        const head = document.createElement('div');
        head.className = 'diag-item-head';
        const lSpan = document.createElement('span');
        lSpan.textContent = left;
        const rSpan = document.createElement('span');
        rSpan.textContent = right;
        head.append(lSpan, rSpan);
        li.append(head);
      }
      if (body) {
        const bodyEl = document.createElement('div');
        bodyEl.className = 'diag-item-body';
        bodyEl.textContent = body;
        li.append(bodyEl);
      }
      listEl.append(li);
    }
  }

  function matchesDiagFilter(level, ...texts) {
    if (diagFilterMode === 'warn' && level !== 'warn' && level !== 'error') return false;
    if (!diagSearchQuery) return true;
    const needle = diagSearchQuery.toLowerCase();
    return texts.some(item => String(item || '').toLowerCase().includes(needle));
  }

  function renderDiagLogs(logsData = lastLogsData) {
    if (logsData && logsData.ok === true) lastLogsData = logsData;
    const d = logsData && logsData.ok === true ? logsData : lastLogsData;

    $('diagFilterAll')?.classList.toggle('active', diagFilterMode === 'all');
    $('diagFilterWarn')?.classList.toggle('active', diagFilterMode === 'warn');
    $('diagFilterSystem')?.classList.toggle('active', diagFilterMode === 'system');
    if ($('diagSystemPanel')) $('diagSystemPanel').hidden = false;
    if ($('diagEventsPanel')) $('diagEventsPanel').hidden = diagFilterMode === 'system';
    if ($('diagAuditPanel')) $('diagAuditPanel').hidden = diagFilterMode === 'system';

    const checks = Array.isArray(d?.doctor?.checks) ? d.doctor.checks : [];
    renderDiagList($('diagDoctorList'), checks, t('diagNoDoctor'), chk => ({
      level: String(chk.status || '').toLowerCase() === 'fail' ? 'error' : (String(chk.status || '').toLowerCase() === 'warn' ? 'warn' : 'info'),
      left: String(chk.id || 'check'),
      right: String(chk.status || '').toUpperCase(),
      body: String(chk.detail || ''),
    }));

    const fleetProfiles = Array.isArray(d?.fleet?.profiles) ? d.fleet.profiles : [];
    renderDiagList($('diagFleetList'), fleetProfiles, t('diagNoFleet'), p => ({
      level: p.paused ? 'warn' : (p.healthy ? 'info' : 'warn'),
      left: String(p.alias || 'profile'),
      right: p.paused ? 'PAUSED' : (p.healthy ? 'READY' : 'UNHEALTHY'),
      body: [
        p.tunnelId ? `tunnel: ${p.tunnelId}` : 'tunnel: none',
        p.hasFullMcp ? 'MCP: 26-tool' : 'MCP: missing',
        p.managed ? 'managed' : (p.externalPid ? `external PID ${p.externalPid}` : 'standby'),
      ].join(' · '),
    }));

    if ($('diagRelaySummary')) {
      const pe = d?.publicEndpoint || lastStatus?.publicEndpoint || {};
      const parts = [];
      if (pe.enabled) parts.push(`Primary: ${pe.provider || ''} (${pe.state || 'unknown'})`);
      if (pe.backup?.enabled || pe.backup?.provider) {
        parts.push(`Backup: ${pe.backup.provider || ''} (${pe.backup.state || 'standby'})`);
      }
      if (d?.runtime?.nodeVersion) {
        parts.push(`Node ${d.runtime.nodeVersion} · PID ${d.runtime.pid || '--'} · Uptime ${d.runtime.uptimeSec ?? 0}s`);
      }
      $('diagRelaySummary').textContent = parts.length ? parts.join(' | ') : t('diagNoRelay');
    }

    const sysItems = [];
    if (!d) {
      sysItems.push({ level: 'warn', left: 'paths', right: 'WINDOWS', body: t('diagExpectedPathsHint') });
    }
    const installLines = Array.isArray(d?.installLog) ? d.installLog : [];
    const daemonLines = Array.isArray(d?.daemonLog) ? d.daemonLog : [];
    for (const line of [...installLines].reverse()) {
      const lv = /\bERROR\b|FAILED/i.test(line) ? 'error' : (/\bWARN\b/i.test(line) ? 'warn' : 'info');
      sysItems.push({ level: lv, left: line.startsWith('[ac.log]') ? 'Win+R ac.log' : 'install.log', right: '', body: line });
    }
    for (const line of [...daemonLines].reverse()) {
      const lv = /\bERROR\b|Fatal/i.test(line) ? 'error' : (/\bWARN\b/i.test(line) ? 'warn' : 'info');
      sysItems.push({ level: lv, left: 'daemon.log', right: '', body: line });
    }
    for (const p of [...probeLog].reverse()) {
      sysItems.push({
        level: p.level || 'info',
        left: `[browser] ${p.code}`,
        right: p.at ? new Date(p.at).toLocaleTimeString([], { hour12: false }) : '',
        body: p.message || '',
      });
    }
    const filteredSys = sysItems.filter(it => matchesDiagFilter(it.level, it.left, it.body));
    renderDiagList($('diagSystemLogList'), filteredSys.slice(0, 100), t('diagNoSystemLogs'), it => it);

    const rawEvents = d ? (Array.isArray(d.events) ? d.events.slice(-150).reverse() : []) : [...probeLog].reverse();
    const filteredEvents = rawEvents.filter(ev => matchesDiagFilter(ev.level || 'info', ev.category, ev.code, ev.message, ev.detail));
    renderDiagList($('diagEventList'), filteredEvents, t('diagNoEvents'), ev => ({
      level: ev.level || 'info',
      left: `[${String(ev.category || 'browser')}] ${String(ev.code || '')}`,
      right: ev.at ? new Date(ev.at).toLocaleTimeString([], { hour12: false }) : '',
      body: String(ev.message || '') + (ev.detail ? ` — ${String(ev.detail)}` : ''),
    }));

    const rawAudit = Array.isArray(d?.audit) ? d.audit.slice(0, 100) : [];
    const filteredAudit = rawAudit.filter(entry => {
      const lv = entry.outcome === 'error' ? 'error' : ((entry.allowed === false || entry.outcome === 'blocked') ? 'warn' : 'info');
      return matchesDiagFilter(lv, entry.tool, entry.outcome, entry.summary, entry.reason);
    });
    renderDiagList($('diagAuditList'), filteredAudit, t('diagNoAudit'), entry => ({
      level: entry.outcome === 'error' ? 'error' : ((entry.allowed === false || entry.outcome === 'blocked') ? 'warn' : 'info'),
      left: `${String(entry.tool || 'tool')} (${String(entry.outcome || '')})`,
      right: entry.at ? new Date(entry.at).toLocaleTimeString([], { hour12: false }) : '',
      body: String(entry.summary || entry.reason || entry.outcome || ''),
    }));
  }

  async function fetchDiagLogs() {
    if (!extToken || !(await hasHostPermission())) {
      renderDiagLogs(null);
      return null;
    }
    try {
      const res = await fetchBridge('/ext/logs?limit=150', { token: extToken });
      if (res.ok && res.data?.ok) {
        renderDiagLogs(res.data);
        return res.data;
      }
      renderDiagLogs(null);
    } catch {
      renderDiagLogs(null);
    }
    return null;
  }

  function buildDiagSummaryMarkdown() {
    const d = lastLogsData;
    const lines = [
      `## Agent Continue Bridge Diagnostics (v${d?.version || '5.6.0'})`,
      `- Generated: ${new Date().toISOString()}`,
      `- Mode: ${d?.tunnelMode || lastStatus?.tunnelMode || 'offline'} | Ready: ${Boolean(d?.tunnelHealth?.ready ?? lastStatus?.tunnelHealth?.ready)}`,
      d?.runtime ? `- Runtime: Node ${d.runtime.nodeVersion} · PID ${d.runtime.pid} · Uptime ${d.runtime.uptimeSec}s` : '- Runtime: Daemon unreachable from browser',
      d?.summary ? `- Alerts: errors=${d.summary.errorCount || 0}, warns=${d.summary.warnCount || 0}, events=${d.summary.eventTotal || 0}, audit=${d.summary.auditTotal || 0}` : `- Browser probes recorded: ${probeLog.length}`,
    ];
    if (d?.installLog?.length) {
      lines.push('', '### Install / Win+R Log Tail', ...d.installLog.slice(-6).map(x => `- ${x}`));
    }
    if (d?.daemonLog?.length) {
      lines.push('', '### Daemon Log Tail', ...d.daemonLog.slice(-6).map(x => `- ${x}`));
    }
    const evs = (d?.events || probeLog || []).slice(-10);
    if (evs.length) {
      lines.push('', '### Recent Events', ...evs.map(e => `- [${e.level || 'info'}][${e.category || 'browser'}] ${e.code}: ${e.message}`));
    }
    if (!d) {
      lines.push('', `### Expected Log Paths`, `- ${t('diagExpectedPathsHint')}`);
    }
    return lines.join('\n');
  }

  function sanitizePublicEndpointForExport(pe) {
    if (!pe || typeof pe !== 'object') return null;
    return {
      enabled: Boolean(pe.enabled),
      provider: pe.provider || null,
      hostname: pe.hostname || null,
      url: pe.url || null,
      state: pe.state || null,
      error: pe.error || null,
      detail: pe.detail || null,
      backup: pe.backup && typeof pe.backup === 'object'
        ? {
            enabled: Boolean(pe.backup.enabled),
            provider: pe.backup.provider || null,
            hostname: pe.backup.hostname || null,
            url: pe.backup.url || null,
            state: pe.backup.state || null,
            error: pe.backup.error || null,
            detail: pe.backup.detail || null,
          }
        : null,
    };
  }

  async function exportDiagLogs() {
    let d = lastLogsData;
    if (!d && extToken) d = await fetchDiagLogs();
    const permitted = await hasHostPermission();
    const payload = d
      ? {
          format: 'agent-continue-bridge-diagnostics',
          exportedAt: new Date().toISOString(),
          online: true,
          version: d.version || '5.6.0',
          generatedAt: d.generatedAt || new Date().toISOString(),
          tunnelMode: d.tunnelMode || null,
          tunnelDetail: d.tunnelDetail || null,
          tunnelHealth: d.tunnelHealth || null,
          runtime: d.runtime || null,
          summary: d.summary || null,
          doctor: d.doctor || null,
          fleet: d.fleet || null,
          officialProfile: d.officialProfile || null,
          publicEndpoint: sanitizePublicEndpointForExport(d.publicEndpoint),
          capabilities: d.capabilities || null,
          security: d.security || null,
          probeTimeline: probeLog,
          installLog: Array.isArray(d.installLog) ? d.installLog : [],
          daemonLog: Array.isArray(d.daemonLog) ? d.daemonLog : [],
          events: Array.isArray(d.events) ? d.events : [],
          audit: Array.isArray(d.audit) ? d.audit : [],
        }
      : {
          format: 'agent-continue-bridge-diagnostics',
          exportedAt: new Date().toISOString(),
          online: false,
          version: '5.6.0',
          hostPermission: permitted,
          lastHello: lastHello ? { bridge: Boolean(lastHello.bridge), version: lastHello.version || null, paired: Boolean(lastHello.paired), pairingOpen: Boolean(lastHello.pairingOpen) } : null,
          probeTimeline: probeLog,
          expectedLogPaths: [
            '%USERPROFILE%\\ac.log',
            '%LOCALAPPDATA%\\AgentContinueBridge\\install.log',
            '%LOCALAPPDATA%\\AgentContinueBridge\\daemon.log',
            '%LOCALAPPDATA%\\AgentContinueBridge\\tray.log',
            '%TEMP%\\agent-continue-install.log',
          ],
        };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'agent-continue-bridge-diagnostics.json';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(t('diagExportedToast'));
  }

  async function tryAutoPair() {
    if (pairingInFlight) return false;
    const stored = await chrome.storage.local.get(['acPairCode', 'acPairCreatedAt']);
    const pairCode = stored?.acPairCode;
    if (typeof pairCode !== 'string' || !pairCode) return false;
    if (Date.now() - Number(stored.acPairCreatedAt || 0) > 30 * 60 * 1000) {
      await chrome.storage.local.remove(['acPairCode', 'acPairCreatedAt']).catch(() => undefined);
      return false;
    }
    pairingInFlight = true;
    try {
      const res = await fetchBridge('/ext/pair', { method: 'POST', body: { pairCode } });
      if (res.ok && res.data?.token) {
        extToken = res.data.token;
        await chrome.storage.local.set({ acExtToken: extToken });
        await chrome.storage.local.remove(['acPairCode', 'acPairCreatedAt']);
        try { await chrome.alarms?.create?.('ac-bridge-heal', { periodInMinutes: 5 }); } catch { /* ignore */ }
        $('step1WaitHint').textContent = '';
        showToast(t('pairingSuccess'));
        void recordProbeEvent('info', 'pair.auto_ok', 'Auto-paired extension with local Windows Bridge.');
        const statusRes = await fetchBridge('/ext/status', { token: extToken });
        if (statusRes.ok && statusRes.data?.ok) {
          lastStatus = statusRes.data;
          await persistBridgeHealthFromStatus(statusRes.data);
        }
        void fetchDiagLogs();
        return true;
      }
      if (res.status === 403) {
        void recordProbeEvent('warn', 'pair.auto_rejected', 'Pending pair code rejected (HTTP 403); cleared stale code.');
        await chrome.storage.local.remove(['acPairCode', 'acPairCreatedAt']).catch(() => undefined);
      }
      return false;
    } finally {
      pairingInFlight = false;
    }
  }

  async function refreshBridgeState() {
    const permitted = await hasHostPermission();
    if (!permitted) {
      renderState({ unreachable: false, permissionMissing: true });
      return;
    }
    try {
      const discovery = await discoverBridgeOrigin(activeBridgePort ? { cachedPort: activeBridgePort } : {});
      if (discovery.ok && discovery.origin) {
        activeBridgeOrigin = discovery.origin;
        activeBridgePort = discovery.port;
      }
      const helloRes = discovery.ok && discovery.data
        ? { ok: true, status: discovery.status || 200, data: discovery.data }
        : { ok: false, status: discovery.status || 0, data: discovery.data || {} };
      if (!helloRes.ok || !helloRes.data?.bridge) {
        if (lastReachableState !== false) {
          lastReachableState = false;
          void recordProbeEvent('warn', 'bridge.unreachable', `Loopback probe failed on ${activeBridgeOrigin}/ext/hello (HTTP ${helloRes.status || 0}).`);
        }
        renderState({ unreachable: true });
        return;
      }
      if (lastReachableState !== true) {
        lastReachableState = true;
        void recordProbeEvent('info', 'bridge.reachable', `Bridge v${helloRes.data.version || '?'} reachable (paired=${Boolean(helloRes.data.paired)}, pairingOpen=${Boolean(helloRes.data.pairingOpen)}).`);
      }
      lastHello = helloRes.data;
      if (helloRes.data.pairingOpen) {
        const pairedNow = await tryAutoPair();
        if (pairedNow) stopPolling();
      }
      if (extToken) {
        const statusRes = await fetchBridge('/ext/status', { token: extToken });
        if (statusRes.ok && statusRes.data?.ok) {
          lastStatus = statusRes.data;
          await persistBridgeHealthFromStatus(statusRes.data);
          const pe = statusRes.data.publicEndpoint;
          if (pe?.enabled && pe.state === 'starting') {
            startPolling();
          } else {
            stopPolling();
          }
          renderState({ hello: helloRes.data, unreachable: false });
          return;
        }
        if (statusRes.status === 401 || statusRes.status === 403) {
          extToken = '';
          lastStatus = null;
          revealedSecrets = null;
          lastLogsData = null;
          await chrome.storage.local.remove(['acExtToken', 'acBridgeHealth', 'acPairCode', 'acPairCreatedAt']).catch(() => undefined);
          renderState({ hello: helloRes.data, unreachable: false });
          return;
        }
      }
      renderState({ hello: helloRes.data, unreachable: false });
    } catch (err) {
      if (lastReachableState !== false) {
        lastReachableState = false;
        void recordProbeEvent('warn', 'bridge.offline', `Bridge offline: ${sanitizeConnectDiagString(err?.message || 'connection refused', 120)}`);
      }
      renderState({ unreachable: Boolean(extToken) });
    }
  }

  async function detectExistingBridge() {
    const granted = await requestHostPermission();
    if (!granted) {
      showToast(t('permissionDenied'), true);
      return;
    }
    await refreshBridgeState();
    if (extToken && lastStatus?.ok) {
      showToast(t('detectOnlineToast'));
    } else if (lastHello?.bridge) {
      showToast(t('detectNeedPairToast'));
      $('manualPairCodeInput')?.focus();
    } else {
      showToast(t('detectOfflineToast'), true);
    }
  }

  async function submitManualPair() {
    const pairCode = $('manualPairCodeInput')?.value?.trim() || '';
    if (!pairCode) {
      if ($('manualPairFeedback')) {
        $('manualPairFeedback').textContent = t('manualPairEmptyErr');
        $('manualPairFeedback').hidden = false;
      }
      $('manualPairCodeInput')?.focus();
      return;
    }
    if (pairingInFlight) return;
    const granted = await requestHostPermission();
    if (!granted) {
      showToast(t('permissionDenied'), true);
      return;
    }
    pairingInFlight = true;
    if ($('manualPairFeedback')) $('manualPairFeedback').hidden = true;
    await chrome.storage.local.remove(['acPairCode', 'acPairCreatedAt']).catch(() => undefined);
    try {
      const res = await fetchBridge('/ext/pair', { method: 'POST', body: { pairCode } });
      if (res.ok && res.data?.token) {
        extToken = res.data.token;
        if ($('manualPairCodeInput')) $('manualPairCodeInput').value = '';
        await chrome.storage.local.set({ acExtToken: extToken });
        try { await chrome.alarms?.create?.('ac-bridge-heal', { periodInMinutes: 5 }); } catch { /* ignore */ }
        $('step1WaitHint').textContent = '';
        await refreshBridgeState();
        await fetchDiagLogs();
        void recordProbeEvent('info', 'pair.manual_ok', 'Manually paired browser extension via one-time code.');
        showToast(t('pairingSuccess'));
        return;
      }
      const errMsg = res.data?.error || `HTTP ${res.status}`;
      void recordProbeEvent('warn', 'pair.manual_failed', `Manual pairing rejected: ${errMsg}`);
      if ($('manualPairFeedback')) {
        $('manualPairFeedback').textContent = t('manualPairFailedErr', errMsg);
        $('manualPairFeedback').hidden = false;
      }
      showToast(t('manualPairFailedErr', errMsg), true);
    } finally {
      pairingInFlight = false;
    }
  }

  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(() => { void refreshBridgeState(); }, 2000);
  }
  function stopPolling() {
    if (!pollTimer) return;
    clearInterval(pollTimer);
    pollTimer = null;
  }

  async function copyPairInstallCommand() {
    const granted = await requestHostPermission();
    if (!granted) {
      showToast(t('permissionDenied'), true);
      return;
    }
    const pairCode = generatePairCode();
    const cmd = buildInstallCommand(pairCode);
    await chrome.storage.local.set({ acPairCode: pairCode, acPairCreatedAt: Date.now() });
    $('cmdPreviewCode').textContent = cmd;
    $('cmdPreviewWrap').hidden = false;
    $('step1WaitHint').textContent = t('waitPolling');
    void recordProbeEvent('info', 'install.cmd_copied', 'Copied Win+R one-line install command to clipboard.');
    try {
      await navigator.clipboard.writeText(cmd);
      showToast(t('waitPolling'));
    } catch {
      showToast(t('waitPolling'));
    }
    startPolling();
    void refreshBridgeState();
  }

  async function runConfigure(useEmptyRepair = false) {
    if (!extToken || busy) return;
    const apiKey = useEmptyRepair ? '' : $('apiKeyInput').value.trim();
    const tunnelId = useEmptyRepair ? '' : $('tunnelIdInput').value.trim();
    if (!useEmptyRepair && !apiKey && !lastStatus?.officialProfile?.hasApiKeyRef) {
      showToast(t('enterKeyPrompt'), true);
      $('apiKeyInput').focus();
      return;
    }
    busy = true;
    renderState();
    showToast(useEmptyRepair ? t('repairing') : t('configuring'));
    try {
      const endpoint = useEmptyRepair ? '/ext/repair' : '/ext/one-click';
      const body = useEmptyRepair ? undefined : { apiKey, tunnelId };
      const res = await fetchBridge(endpoint, { method: 'POST', token: extToken, body });
      if (res.status === 423) {
        showToast(t('pausedActionBlocked'), true);
        await refreshBridgeState();
        await fetchDiagLogs();
        return;
      }
      if (res.data?.steps) {
        lastStatus = {
          ...(lastStatus || { ok: true }),
          officialProfile: {
            ...(lastStatus?.officialProfile || {}),
            tunnelId: res.data.tunnelId || lastStatus?.officialProfile?.tunnelId || null,
            hasApiKeyRef: res.data.ok || lastStatus?.officialProfile?.hasApiKeyRef,
            valid: res.data.ok || lastStatus?.officialProfile?.valid,
          },
          oneClick: res.data,
        };
      }
      if (res.data?.needsInput && Array.isArray(res.data.needs) && res.data.needs.includes('tunnelId')) {
        $('tunnelIdRow').hidden = false;
        $('tunnelIdInput').focus();
      }
      if (res.data?.ok) {
        // Never keep raw API key in DOM or extension storage after success
        $('apiKeyInput').value = '';
        $('tunnelIdRow').hidden = true;
        void recordProbeEvent('info', useEmptyRepair ? 'bridge.repair_ok' : 'bridge.one_click_ok', res.data.summary || 'One-click setup completed.');
        showToast((lang === 'zh_CN' && res.data.summaryZh) ? res.data.summaryZh : (res.data.summary || 'OK'));
      } else {
        void recordProbeEvent('warn', useEmptyRepair ? 'bridge.repair_warn' : 'bridge.one_click_warn', res.data?.summary || res.data?.error || 'One-click setup reported warnings.');
        showToast((lang === 'zh_CN' && res.data?.summaryZh) ? res.data.summaryZh : (res.data?.summary || res.data?.error || 'Action needed'), true);
      }
      await refreshBridgeState();
      await fetchDiagLogs();
    } catch (err) {
      showToast(String(err?.message || err), true);
    } finally {
      busy = false;
      renderState();
    }
  }

  async function runControlAction(pathname, body, successMsg) {
    if (!extToken || busy) return;
    busy = true;
    renderState();
    try {
      const res = await fetchBridge(pathname, { method: 'POST', token: extToken, body });
      if (!res.ok || !res.data?.ok) {
        showToast(res.data?.error || `HTTP ${res.status}`, true);
        return;
      }
      if (res.data.revoked) {
        extToken = '';
        lastStatus = null;
        revealedSecrets = null;
        lastLogsData = null;
        lastPublicError = '';
        userSelectedProvider = false;
        userSelectedBackup = false;
        if ($('publicWorkerSecretInput')) $('publicWorkerSecretInput').value = '';
        if ($('publicTokenInput')) $('publicTokenInput').value = '';
        if ($('backupTokenInput')) $('backupTokenInput').value = '';
        if ($('apiKeyInput')) $('apiKeyInput').value = '';
        await chrome.storage.local.remove(['acExtToken', 'acBridgeHealth', 'acPairCode', 'acPairCreatedAt']).catch(() => undefined);
        showToast(successMsg);
        await refreshBridgeState();
        return;
      }
      lastStatus = {
        ...(lastStatus || { ok: true }),
        ...(res.data.security ? { security: res.data.security } : {}),
        ...(res.data.capabilities ? { capabilities: res.data.capabilities } : {}),
      };
      showToast(successMsg);
      await refreshBridgeState();
      if ($('diagDrawer')?.open) await fetchDiagLogs();
    } catch (err) {
      showToast(String(err?.message || err), true);
    } finally {
      busy = false;
      renderState();
    }
  }

  function formatPublicEndpointError(code, rawError) {
    if (code === 'invalid_public_hostname') return t('publicErrorNamedHostname');
    if (code === 'cloudflare_token_required') return t('publicErrorNamedToken');
    if (code === 'invalid_worker_relay_url') return t('publicErrorWorkerUrl');
    if (code === 'worker_relay_secret_required' || code === 'invalid_worker_relay_secret') return t('publicErrorWorkerSecret');
    if (code === 'worker_relay_auth_failed') return t('publicErrorWorkerAuth');
    if (code === 'worker_relay_quota_exceeded') return t('publicErrorWorkerQuota');
    if (code === 'backup_provider_matches_primary') return t('publicErrorBackupSame');
    if (code === 'tailscale_not_installed' || code === 'tailscale_not_signed_in') return t('publicErrorTailscale');
    return String(rawError || code || 'Failed');
  }

  async function enablePublicEndpoint() {
    if (!extToken || busy) return;
    const provider = $('publicProviderSelect')?.value || 'cloudflare-quick';
    const hostname = $('publicHostnameInput')?.value?.trim() || '';
    const tokenVal = $('publicTokenInput')?.value?.trim() || '';
    const workerUrl = $('publicWorkerUrlInput')?.value?.trim() || '';
    const workerSecret = $('publicWorkerSecretInput')?.value?.trim() || '';
    const backupProvider = $('backupProviderSelect')?.value || '';
    const backupHostname = $('backupHostnameInput')?.value?.trim() || '';
    const backupCloudflareToken = $('backupTokenInput')?.value?.trim() || '';
    lastPublicError = '';
    if (provider === 'cloudflare-named' && !hostname) {
      lastPublicError = t('publicErrorNamedHostname');
      renderState();
      $('publicHostnameInput')?.focus();
      return;
    }
    if (provider === 'cloudflare-worker' && !workerUrl) {
      lastPublicError = t('publicErrorWorkerUrl');
      renderState();
      $('publicWorkerUrlInput')?.focus();
      return;
    }
    if (backupProvider && backupProvider === provider) {
      lastPublicError = t('publicErrorBackupSame');
      renderState();
      $('backupProviderSelect')?.focus();
      return;
    }
    if (backupProvider === 'cloudflare-named' && !backupHostname) {
      lastPublicError = t('publicErrorNamedHostname');
      renderState();
      $('backupHostnameInput')?.focus();
      return;
    }
    busy = true;
    renderState();
    showToast(t('publicStartingMsg'));
    try {
      const payload = provider === 'cloudflare-worker'
        ? { enabled: true, provider, relayUrl: workerUrl, relaySecret: workerSecret, backupProvider, backupHostname, backupCloudflareToken }
        : { enabled: true, provider, hostname, cloudflareToken: tokenVal, backupProvider, backupHostname, backupCloudflareToken };
      const res = await fetchBridge('/ext/public-endpoint', {
        method: 'POST',
        token: extToken,
        body: payload,
      });
      if (res.status === 423) {
        lastPublicError = t('pausedActionBlocked');
        showToast(lastPublicError, true);
        await refreshBridgeState();
        return;
      }
      if (!res.ok || !res.data?.ok) {
        const msg = formatPublicEndpointError(res.data?.code, res.data?.error || `HTTP ${res.status}`);
        lastPublicError = msg;
        if (res.data?.publicEndpoint) {
          lastStatus = { ...(lastStatus || { ok: true }), publicEndpoint: res.data.publicEndpoint };
        }
        showToast(msg, true);
        return;
      }
      lastStatus = res.data;
      userSelectedProvider = false;
      userSelectedBackup = false;
      const pe = res.data.publicEndpoint || {};
      if (pe.mcpUrl) {
        showToast(t('publicEnabledMsg', pe.mcpUrl));
      } else {
        showToast(t('publicStartingMsg'));
        startPolling();
      }
      if (revealedSecrets) {
        revealedSecrets = { ...revealedSecrets, mcpUrl: pe.mcpUrl || lastStatus.mcpUrl };
      }
    } catch (err) {
      lastPublicError = String(err?.message || err);
      showToast(lastPublicError, true);
    } finally {
      if ($('publicTokenInput')) $('publicTokenInput').value = '';
      if ($('publicWorkerSecretInput')) $('publicWorkerSecretInput').value = '';
      if ($('backupTokenInput')) $('backupTokenInput').value = '';
      busy = false;
      renderState();
    }
  }

  async function disablePublicEndpoint() {
    if (!extToken || busy) return;
    busy = true;
    lastPublicError = '';
    renderState();
    try {
      const res = await fetchBridge('/ext/public-endpoint', {
        method: 'POST',
        token: extToken,
        body: { enabled: false },
      });
      if (!res.ok || !res.data?.ok) {
        showToast(res.data?.error || `HTTP ${res.status}`, true);
        return;
      }
      lastStatus = res.data;
      userSelectedProvider = false;
      userSelectedBackup = false;
      revealedSecrets = null;
      showToast(t('publicDisabledMsg'));
    } catch (err) {
      showToast(String(err?.message || err), true);
    } finally {
      if ($('publicWorkerSecretInput')) $('publicWorkerSecretInput').value = '';
      if ($('publicTokenInput')) $('publicTokenInput').value = '';
      if ($('backupTokenInput')) $('backupTokenInput').value = '';
      if ($('apiKeyInput')) $('apiKeyInput').value = '';
      busy = false;
      renderState();
    }
  }

  async function revealOperatorSecrets() {
    if (!extToken || busy) return;
    busy = true;
    renderState();
    try {
      const res = await fetchBridge('/ext/reveal-secrets', { method: 'POST', token: extToken });
      if (!res.ok || !res.data?.ok) {
        showToast(res.data?.error || `HTTP ${res.status}`, true);
        return;
      }
      revealedSecrets = {
        operatorPin: res.data.operatorPin || '',
        staticBearerToken: res.data.staticBearerToken || '',
        mcpUrl: res.data.mcpUrl || '',
        localMcpUrl: res.data.localMcpUrl || '',
      };
    } catch (err) {
      showToast(String(err?.message || err), true);
    } finally {
      busy = false;
      renderState();
    }
  }

  for (const btnId of ['tabChatgpt', 'tabGemini', 'tabClaude', 'tabCustomMcp']) {
    $(btnId)?.addEventListener('click', () => {
      const next = $(btnId)?.dataset?.assistant;
      if (!next) return;
      activeAssistant = next;
      renderState();
    });
  }
  $('publicProviderSelect')?.addEventListener('change', () => {
    userSelectedProvider = true;
    lastPublicError = '';
    renderState();
  });
  $('backupProviderSelect')?.addEventListener('change', () => {
    userSelectedBackup = true;
    lastPublicError = '';
    renderState();
  });
  $('enablePublicEndpointBtn')?.addEventListener('click', () => { void enablePublicEndpoint(); });
  $('enableOptionalSitesConnect')?.addEventListener('click', async () => {
    const targetAssistant = activeAssistant;
    if (targetAssistant !== 'gemini' && targetAssistant !== 'claude') return;
    const origin = OPTIONAL_SITE_PATTERNS[targetAssistant];
    if (!origin || typeof chrome === 'undefined' || typeof chrome.permissions?.request !== 'function') {
      showToast(t('optSiteUnavailable'), true);
      return;
    }
    try {
      const granted = (await chrome.permissions.request({ origins: [origin] })) === true;
      optionalSitePerms[targetAssistant] = granted;
      if (granted) {
        await chrome.runtime?.sendMessage?.({ type: 'SYNC_OPTIONAL_SITE_SCRIPTS' })?.catch?.(() => undefined);
        showToast(t(targetAssistant === 'gemini' ? 'optSiteGrantedGeminiToast' : 'optSiteGrantedClaudeToast'));
      } else {
        showToast(t('optSiteDeniedToast'), true);
      }
      renderState();
    } catch (err) {
      showToast(String(err?.message || err), true);
    }
  });
  $('disablePublicEndpointBtn')?.addEventListener('click', () => { void disablePublicEndpoint(); });
  $('copyPublicMcpUrlBtn')?.addEventListener('click', async () => {
    const val = $('publicMcpUrlCode')?.textContent?.trim();
    if (!val || val === '--') return;
    await navigator.clipboard.writeText(val).catch(() => undefined);
    showToast(t('copiedPublicUrl'));
  });
  $('copyBackupMcpUrlBtn')?.addEventListener('click', async () => {
    const val = $('backupMcpUrlCode')?.textContent?.trim();
    if (!val || val === '--') return;
    await navigator.clipboard.writeText(val).catch(() => undefined);
    showToast(t('copiedBackupUrl'));
  });
  $('copyLocalMcpUrlBtn')?.addEventListener('click', async () => {
    const val = $('localMcpUrlCode')?.textContent?.trim();
    if (!val || val === '--') return;
    await navigator.clipboard.writeText(val).catch(() => undefined);
    showToast(t('copiedLocalUrl'));
  });
  $('revealSecretsBtn')?.addEventListener('click', () => { void revealOperatorSecrets(); });
  $('hideSecretsBtn')?.addEventListener('click', () => {
    revealedSecrets = null;
    renderState();
  });
  $('copyOperatorPinBtn')?.addEventListener('click', async () => {
    if (!revealedSecrets?.operatorPin) return;
    await navigator.clipboard.writeText(revealedSecrets.operatorPin).catch(() => undefined);
    showToast(t('copiedPin'));
  });
  $('copyBearerSnippetBtn')?.addEventListener('click', async () => {
    const snippet = $('bearerConfigSnippet')?.textContent;
    if (!snippet) return;
    await navigator.clipboard.writeText(snippet).catch(() => undefined);
    showToast(t('copiedSnippet'));
  });

  $('toggleComputerUseBtn')?.addEventListener('click', () => {
    const cur = (lastStatus?.capabilities?.computerUseEnabled ?? lastStatus?.security?.computerUseEnabled) !== false;
    const next = !cur;
    void runControlAction('/ext/scope', { computerUseEnabled: next }, next ? t('cuEnabledMsg') : t('cuDisabledMsg'));
  });
  $('togglePauseBtn')?.addEventListener('click', () => {
    const isPaused = Boolean(lastStatus?.capabilities?.paused ?? lastStatus?.security?.paused);
    void runControlAction(isPaused ? '/ext/resume' : '/ext/pause', undefined, isPaused ? t('resumedMsg') : t('pausedMsg'));
  });
  $('revokeBtn')?.addEventListener('click', () => {
    void runControlAction('/ext/revoke', undefined, t('revokedMsg'));
  });

  $('themeToggle')?.addEventListener('click', async () => {
    const next = resolveEffectiveDark(uiTheme) ? 'light' : 'dark';
    applyConnectTheme(next);
    await chrome.storage.local.set({ uiTheme: next }).catch(() => undefined);
  });
  document.querySelectorAll('[data-accent-pick]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const next = btn.dataset.accentPick;
      if (!next) return;
      applyConnectAccent(next);
      await chrome.storage.local.set({ uiAccent }).catch(() => undefined);
    });
  });
  $('langToggle').addEventListener('click', async () => {
    lang = lang === 'zh_CN' ? 'en' : 'zh_CN';
    await chrome.storage.local.set({ uiLanguage: lang }).catch(() => undefined);
    applyStaticCopy();
  });
  async function downloadCmdFallback(ev) {
    if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
    const granted = await requestHostPermission();
    if (!granted) {
      showToast(t('permissionDenied'), true);
      return;
    }
    const pairCode = generatePairCode();
    const cmd = buildInstallCommand(pairCode);
    await chrome.storage.local.set({ acPairCode: pairCode, acPairCreatedAt: Date.now() });
    $('cmdPreviewCode').textContent = cmd;
    $('cmdPreviewWrap').hidden = false;
    $('step1WaitHint').textContent = t('waitPolling');
    void recordProbeEvent('info', 'install.cmd_downloaded', 'Generated and downloaded install-agent-continue-bridge.cmd fallback.');
    try {
      const scriptBody = buildCmdInstallerScript(pairCode);
      const blob = new Blob([scriptBody], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'install-agent-continue-bridge.cmd';
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch { /* fallback preview still visible */ }
    showToast(t('cmdDownloadedToast'));
    startPolling();
    void refreshBridgeState();
  }

  $('copyInstallBtn').addEventListener('click', () => { void copyPairInstallCommand(); });
  $('cmdFallbackLink')?.addEventListener('click', ev => { void downloadCmdFallback(ev); });
  $('detectBridgeBtn')?.addEventListener('click', () => { void detectExistingBridge(); });
  $('submitManualPairBtn')?.addEventListener('click', () => { void submitManualPair(); });
  $('repairCopyCmdBtn').addEventListener('click', () => { void copyPairInstallCommand(); });
  $('configureBtn').addEventListener('click', () => { void runConfigure(false); });
  $('repairBtn').addEventListener('click', () => { void runConfigure(true); });
  $('diagDrawer')?.addEventListener('toggle', () => {
    const isOpen = Boolean($('diagDrawer')?.open);
    if (isOpen) {
      renderDiagLogs(lastLogsData);
      void fetchDiagLogs();
      if (!diagPollTimer) {
        diagPollTimer = setInterval(() => {
          if ($('diagDrawer')?.open) void fetchDiagLogs();
        }, 5000);
      }
    } else if (diagPollTimer) {
      clearInterval(diagPollTimer);
      diagPollTimer = null;
    }
  });
  for (const [btnId, mode] of [['diagFilterAll', 'all'], ['diagFilterWarn', 'warn'], ['diagFilterSystem', 'system']]) {
    $(btnId)?.addEventListener('click', () => {
      diagFilterMode = mode;
      renderDiagLogs(lastLogsData);
    });
  }
  $('diagSearchInput')?.addEventListener('input', event => {
    diagSearchQuery = String(event.target?.value || '').trim();
    renderDiagLogs(lastLogsData);
  });
  $('copyDiagSummaryBtn')?.addEventListener('click', async () => {
    await navigator.clipboard.writeText(buildDiagSummaryMarkdown()).catch(() => undefined);
    showToast(t('diagCopiedSummaryToast'));
  });
  $('refreshDiagLogsBtn')?.addEventListener('click', async () => {
    const loadedLogs = await fetchDiagLogs();
    showToast(loadedLogs ? t('diagRefreshedToast') : t('diagExportUnavailable'), !loadedLogs);
  });
  $('exportDiagLogsBtn')?.addEventListener('click', () => { void exportDiagLogs(); });
  window.addEventListener('pagehide', () => {
    stopPolling();
    if (diagPollTimer) {
      clearInterval(diagPollTimer);
      diagPollTimer = null;
    }
  });
  $('copyTunnelIdBtn').addEventListener('click', async () => {
    const tid = $('step3TunnelId').textContent.trim();
    if (!tid || tid === '--') return;
    await navigator.clipboard.writeText(tid).catch(() => undefined);
    showToast(t('copiedTunnelId'));
  });
  $('openChatGptBtn').addEventListener('click', async () => {
    if (chrome.tabs?.create) {
      await chrome.tabs.create({ url: CHATGPT_CONNECTORS_URL });
    }
  });
  $('copyDotPromptBtn').addEventListener('click', async () => {
    const prompt = (lang === 'zh_CN' ? (lastStatus?.dotPromptZh || lastStatus?.dotPrompt) : lastStatus?.dotPrompt)
      || (lang === 'zh_CN' ? DEFAULT_DOT_PROMPT_ZH : DEFAULT_DOT_PROMPT);
    await navigator.clipboard.writeText(prompt).catch(() => undefined);
    showToast(t('copiedPrompt'));
  });

  if (typeof chrome !== 'undefined') {
    chrome.permissions?.onAdded?.addListener?.(() => { void refreshOptionalSitePermissions(); });
    chrome.permissions?.onRemoved?.addListener?.(() => { void refreshOptionalSitePermissions(); });
    chrome.storage?.onChanged?.addListener?.((changes, area) => {
      if (area !== 'local') return;
      if (Object.hasOwn(changes, 'uiTheme')) {
        applyConnectTheme(changes.uiTheme.newValue);
      }
      if (Object.hasOwn(changes, 'uiAccent')) {
        applyConnectAccent(changes.uiAccent.newValue);
      }
      if (Object.hasOwn(changes, 'uiLanguage')) {
        lang = resolveConnectLocale(changes.uiLanguage.newValue, navigator.language);
        applyStaticCopy();
      }
    });
  }

  (async () => {
    const stored = await chrome.storage.local.get(['uiLanguage', 'uiTheme', 'uiAccent', 'acExtToken', 'acPairCode', 'acConnectProbeLog']).catch(() => ({}));
    lang = resolveConnectLocale(stored?.uiLanguage, navigator.language);
    uiTheme = ['system', 'light', 'dark'].includes(stored?.uiTheme) ? stored.uiTheme : 'system';
    uiAccent = ['ikb', 'safety-orange', 'lemon-green', 'lemon'].includes(stored?.uiAccent) ? stored.uiAccent : 'ikb';
    if (typeof stored?.acExtToken === 'string') extToken = stored.acExtToken;
    if (Array.isArray(stored?.acConnectProbeLog)) probeLog = stored.acConnectProbeLog.slice(-40);
    applyStaticCopy();
    mountAssistantBanners();
    renderDiagLogs(null);
    await Promise.all([refreshBridgeState(), refreshOptionalSitePermissions()]);
    if (typeof stored?.acPairCode === 'string' && stored.acPairCode && (!extToken || !lastStatus?.ok)) {
      startPolling();
    }
  })();
}

if (typeof document !== 'undefined' && document.getElementById('copyInstallBtn')) {
  initConnectPage();
}
