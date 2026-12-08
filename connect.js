export const BRIDGE_ORIGIN = 'http://127.0.0.1:39140';
export const BRIDGE_HOST_PATTERN = 'http://127.0.0.1:39140/*';
export const BRIDGE_ZIP_URL = 'https://github.com/1235357/agent-continue/releases/latest/download/agent-continue-windows-bridge.zip';
export const INSTALL_PS1_URL = 'https://github.com/1235357/agent-continue/releases/latest/download/install-bridge.ps1';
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
  return `powershell -NoP -EP Bypass -c "$env:AC_PAIR='${pairCode}';irm ${INSTALL_PS1_URL}|iex"`;
}

export function isBridgeStatusReady(status) {
  if (!status || status.ok !== true) return false;
  if (status.oneClick) {
    return status.oneClick.ok === true || status.oneClick.tunnelReady === true;
  }
  return Boolean(status.officialProfile?.valid && status.tunnelMode);
}

const I18N = {
  zh_CN: {
    pageSubtitle: '3 步从浏览器一键打通本地 Windows · 只需填入你自己的 OpenAI API Key',
    langToggle: 'English',
    lblConnector: '连接器',
    lblTunnel: 'OpenAI 隧道',
    lblTools: 'MCP 工具',
    lblPersist: '开机常驻',
    repairBtn: '一键修复',
    offlineTitle: '电脑上的连接器没有运行',
    offlineDesc: '如果电脑刚重启恢复中或尚未启动后台连接器，请复制修复命令并按 Win + R → Ctrl + V → Enter 重新唤醒。',
    repairCopyCmdBtn: '复制修复命令',
    step1Title: '安装本机连接器',
    step1Desc: '授予本地连接权限并复制一键安装命令（免 Git、免手动装 Node、自动配置开机自启和重启自愈）。',
    copyInstallBtn: '一键复制安装命令',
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
    step3Title: '在 ChatGPT 完成授权',
    step3Desc: '将你的新隧道绑定到 ChatGPT / Dot 连接器后，即可直接在对话里操控当前 Windows 电脑并远程管理服务器。',
    lblCurrentTunnel: '当前 Tunnel ID：',
    copyTunnelIdBtn: '复制',
    chk1: '打开 ChatGPT 设置 → <strong>Connectors（连接器）</strong> → 开启 <strong>Developer mode（开发者模式）</strong>',
    chk2: '点击 <strong>Create（创建）</strong> → 类型选择 <strong>Tunnel（隧道）</strong>',
    chk3: '选中上方显示的 <strong>Tunnel ID</strong>',
    chk4: '点击 <strong>Save（保存）</strong> 完成授权',
    openChatGptBtn: '打开 ChatGPT 连接器设置',
    copyDotPromptBtn: '复制交接提示词给 Dot/ChatGPT',
    statusChecking: '检测中',
    statusOnline: '已在线',
    statusPairing: '等待运行命令',
    statusOffline: '未运行',
    statusReady: '已接通',
    statusNeedKey: '待配置 Key',
    statusDegraded: '需修复',
    badgePending: '待安装',
    badgeDone: '已完成',
    badgeNeedConfig: '待配置',
    badgeWaitAuth: '去授权',
    persistActive: '已启用',
    persistUnknown: '未确认',
    toolsUnit: '{0} 个工具',
    waitPolling: '命令已复制到剪贴板！请按 Win+R → Ctrl+V → Enter，安装完成后这里会自动变成“已完成”。',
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
    stepStatus: { pass: '通过', fixed: '已修复', action_needed: '待输入', warn: '注意', fail: '失败' },
  },
  en: {
    pageSubtitle: '3-step browser-guided Windows setup — just enter your own OpenAI API Key',
    langToggle: '简体中文',
    lblConnector: 'Connector',
    lblTunnel: 'OpenAI Tunnel',
    lblTools: 'MCP Tools',
    lblPersist: 'Reboot Service',
    repairBtn: 'One-Click Repair',
    offlineTitle: 'Local connector is not running',
    offlineDesc: 'If your PC is restarting or the background connector stopped, copy the repair command and press Win + R → Ctrl + V → Enter.',
    repairCopyCmdBtn: 'Copy Repair Command',
    step1Title: 'Install the local connector',
    step1Desc: 'Grant local connector access and copy the 1-line setup command (zero Git, portable Node, OS auto-start & self-heal).',
    copyInstallBtn: 'Copy Install Command',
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
    step3Title: 'Authorize in ChatGPT',
    step3Desc: 'Attach this tunnel in ChatGPT Connector settings to grant your conversation Windows & OpenSSH control.',
    lblCurrentTunnel: 'Tunnel ID:',
    copyTunnelIdBtn: 'Copy',
    chk1: 'Open ChatGPT Settings → <strong>Connectors</strong> → enable <strong>Developer mode</strong>',
    chk2: 'Click <strong>Create</strong> → choose type <strong>Tunnel</strong>',
    chk3: 'Select the <strong>Tunnel ID</strong> shown above',
    chk4: 'Click <strong>Save</strong> to finish authorization',
    openChatGptBtn: 'Open ChatGPT Connector Settings',
    copyDotPromptBtn: 'Copy Handoff Prompt for Dot / ChatGPT',
    statusChecking: 'Checking',
    statusOnline: 'Online',
    statusPairing: 'Waiting for command',
    statusOffline: 'Not running',
    statusReady: 'Connected',
    statusNeedKey: 'Needs Key',
    statusDegraded: 'Needs repair',
    badgePending: 'Pending',
    badgeDone: 'Connected',
    badgeNeedConfig: 'Pending',
    badgeWaitAuth: 'Ready to link',
    persistActive: 'Active',
    persistUnknown: 'Not verified',
    toolsUnit: '{0} tools',
    waitPolling: 'Command copied! Press Win+R → Ctrl+V → Enter. This step will complete automatically.',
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
    stepStatus: { pass: 'PASS', fixed: 'FIXED', action_needed: 'INPUT', warn: 'WARN', fail: 'FAIL' },
  },
};

const DEFAULT_DOT_PROMPT = [
  'Please verify our Agent Continue Windows Bridge MCP connection right now (26-tool Windows + SSH + Computer Use):',
  '1. Call `windows_status` to confirm hostname, current Windows username, and PowerShell availability.',
  '2. Call `windows_powershell` with `$PSVersionTable.PSVersion; Get-Location`.',
  '3. Verify OpenSSH availability via `windows_powershell` (`Get-Command ssh`).',
  '4. When enabled by the user, verify Computer Use (`desktop_list_windows`, `desktop_screenshot`, `desktop_ui_tree`, `desktop_browser_open`) in the interactive Windows session.',
].join('\n');

function initConnectPage() {
  const $ = id => document.getElementById(id);
  let lang = 'zh_CN';
  let extToken = '';
  let lastStatus = null;
  let pollTimer = null;
  let pairingInFlight = false;
  let busy = false;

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
      'pageSubtitle', 'langToggle', 'lblConnector', 'lblTunnel', 'lblTools', 'lblPersist',
      'repairBtn', 'offlineTitle', 'offlineDesc', 'repairCopyCmdBtn', 'step1Title', 'step1Desc',
      'copyInstallBtn', 'zipFallbackLink', 'kbd1Label', 'kbd2Label', 'kbd3Label',
      'step2Title', 'step2Desc', 'lblApiKey', 'adminKeyLink', 'configureBtn', 'apiKeyHint',
      'lblTunnelId', 'tunnelsLink', 'tunnelIdHint', 'step3Title', 'step3Desc',
      'lblCurrentTunnel', 'copyTunnelIdBtn', 'openChatGptBtn', 'copyDotPromptBtn',
      'scopeTitle', 'scopeDesc', 'badgeScopeShell', 'badgeScopeSsh', 'badgeScopeHeal', 'revokeBtn',
    ];
    for (const id of textIds) {
      const el = $(id);
      if (el) el.textContent = t(id);
    }
    for (const id of ['chk1', 'chk2', 'chk3', 'chk4']) {
      const el = $(id);
      if (el) el.innerHTML = t(id);
    }
    const keyInput = $('apiKeyInput');
    if (keyInput) keyInput.placeholder = t('apiKeyPlaceholder');
    renderState();
  }

  async function hasHostPermission() {
    if (!chrome.permissions?.contains) return true;
    try {
      return (await chrome.permissions.contains({ origins: [BRIDGE_HOST_PATTERN] })) === true;
    } catch { return false; }
  }

  async function requestHostPermission() {
    if (!chrome.permissions?.request) return true;
    try {
      return (await chrome.permissions.request({ origins: [BRIDGE_HOST_PATTERN] })) === true;
    } catch { return false; }
  }

  async function fetchBridge(pathname, { method = 'GET', token = '', body } = {}) {
    const headers = {};
    if (token) headers['X-Agent-Continue-Ext-Token'] = token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${BRIDGE_ORIGIN}${pathname}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(pathname.includes('one-click') || pathname.includes('repair') ? 90000 : 6000),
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

  function renderState({ hello = null, unreachable = false } = {}) {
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
    } else if (connected && isPaused) {
      setDot('dotConnector', 'amber');
      $('valConnector').textContent = t('statusPaused');
    } else if (connected) {
      setDot('dotConnector', 'green');
      $('valConnector').textContent = t('statusOnline');
    } else if (hello?.bridge) {
      setDot('dotConnector', 'amber');
      $('valConnector').textContent = t('statusPairing');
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

    const persistActive = Boolean(oc?.persistenceState && !/Missing|Unknown|Skipped/i.test(oc.persistenceState)) || Boolean(connected && prof?.valid);
    setDot('dotPersist', persistActive ? 'green' : 'muted');
    $('valPersist').textContent = persistActive ? t('persistActive') : t('persistUnknown');

    // Offline recovery banner when previously paired
    $('offlineNotice').hidden = !(unreachable && Boolean(extToken));

    // Step 1
    $('cardStep1').classList.toggle('is-done', connected);
    $('badgeStep1').className = `step-badge ${connected ? 'done' : 'pending'}`;
    $('badgeStep1').textContent = connected ? t('badgeDone') : t('badgePending');

    // Step 2
    $('cardStep2').classList.toggle('is-done', tunnelOk);
    $('badgeStep2').className = `step-badge ${tunnelOk ? 'done' : (connected ? 'warn' : 'pending')}`;
    $('badgeStep2').textContent = tunnelOk ? t('badgeDone') : t('badgeNeedConfig');
    $('configureBtn').disabled = !connected || busy;
    $('repairBtn').disabled = !connected || busy;

    // Step 3
    $('step3TunnelId').textContent = tunnelId || '--';
    $('copyTunnelIdBtn').disabled = !tunnelId;
    $('badgeStep3').className = `step-badge ${tunnelId ? 'done' : 'pending'}`;
    $('badgeStep3').textContent = tunnelId ? t('badgeWaitAuth') : t('badgePending');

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
      $('toggleComputerUseBtn').textContent = cuEnabled ? t('disableCuBtn') : t('enableCuBtn');
      $('toggleComputerUseBtn').disabled = !connected || busy;
      $('togglePauseBtn').textContent = isPaused ? t('resumeBtn') : t('pauseBtn');
      $('togglePauseBtn').disabled = !connected || busy;
      $('revokeBtn').disabled = !connected || busy;
    }

    if (oc) renderOneClick(oc);
  }

  async function tryAutoPair() {
    if (pairingInFlight) return false;
    const stored = await chrome.storage.local.get(['acPairCode', 'acPairCreatedAt']);
    const pairCode = stored?.acPairCode;
    if (typeof pairCode !== 'string' || !pairCode) return false;
    if (Date.now() - Number(stored.acPairCreatedAt || 0) > 35 * 60 * 1000) return false;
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
        return true;
      }
      return false;
    } finally {
      pairingInFlight = false;
    }
  }

  async function refreshBridgeState() {
    const permitted = await hasHostPermission();
    if (!permitted) {
      renderState({ unreachable: false });
      return;
    }
    try {
      const helloRes = await fetchBridge('/ext/hello');
      if (!helloRes.ok || !helloRes.data?.bridge) {
        renderState({ unreachable: true });
        return;
      }
      if (helloRes.data.pairingOpen) {
        const pairedNow = await tryAutoPair();
        if (pairedNow) stopPolling();
      }
      if (extToken) {
        const statusRes = await fetchBridge('/ext/status', { token: extToken });
        if (statusRes.ok && statusRes.data?.ok) {
          lastStatus = statusRes.data;
          stopPolling();
          renderState({ hello: helloRes.data, unreachable: false });
          return;
        }
        if (statusRes.status === 403) {
          lastStatus = null;
          renderState({ hello: helloRes.data, unreachable: false });
          return;
        }
      }
      renderState({ hello: helloRes.data, unreachable: false });
    } catch {
      renderState({ unreachable: Boolean(extToken) });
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
        showToast((lang === 'zh_CN' && res.data.summaryZh) ? res.data.summaryZh : (res.data.summary || 'OK'));
      } else {
        showToast((lang === 'zh_CN' && res.data?.summaryZh) ? res.data.summaryZh : (res.data?.summary || res.data?.error || 'Action needed'), true);
      }
      await refreshBridgeState();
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
        await chrome.storage.local.remove(['acExtToken', 'acBridgeHealth']).catch(() => undefined);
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
    } catch (err) {
      showToast(String(err?.message || err), true);
    } finally {
      busy = false;
      renderState();
    }
  }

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

  $('langToggle').addEventListener('click', async () => {
    lang = lang === 'zh_CN' ? 'en' : 'zh_CN';
    await chrome.storage.local.set({ uiLanguage: lang }).catch(() => undefined);
    applyStaticCopy();
  });
  $('copyInstallBtn').addEventListener('click', () => { void copyPairInstallCommand(); });
  $('repairCopyCmdBtn').addEventListener('click', () => { void copyPairInstallCommand(); });
  $('configureBtn').addEventListener('click', () => { void runConfigure(false); });
  $('repairBtn').addEventListener('click', () => { void runConfigure(true); });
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
    const prompt = lastStatus?.dotPrompt || DEFAULT_DOT_PROMPT;
    await navigator.clipboard.writeText(prompt).catch(() => undefined);
    showToast(t('copiedPrompt'));
  });

  (async () => {
    const stored = await chrome.storage.local.get(['uiLanguage', 'acExtToken', 'acPairCode']).catch(() => ({}));
    lang = resolveConnectLocale(stored?.uiLanguage, navigator.language);
    if (typeof stored?.acExtToken === 'string') extToken = stored.acExtToken;
    applyStaticCopy();
    await refreshBridgeState();
    if (typeof stored?.acPairCode === 'string' && stored.acPairCode && (!extToken || !lastStatus?.ok)) {
      startPolling();
    }
  })();
}

if (typeof document !== 'undefined' && document.getElementById('copyInstallBtn')) {
  initConnectPage();
}
