/**
 * 后台协调器
 * - 打开并复用视频标签页
 * - 查找并复用已打开的 Qwen 标签页（油猴做不到、必须靠扩展的核心能力）
 * - 在网盘页与 Qwen 页之间转发消息
 */

const QWEN_URL = 'https://chat.qwen.ai/p/d319c066-686a-4dec-97eb-a5c10f7adfd8';
const QWEN_PATTERN = 'https://chat.qwen.ai/*';
const VIDEO_PATTERN = 'https://pan.baidu.com/pfile/video*';

// taskId -> 发起任务的网盘标签页 id
const videoOwners = new Map();

// 切前台前处于激活状态的标签页，任务结束后切回
let prevActiveTabId = null;

// Qwen 页必须可见才能正常输入和发送，任务开始时强切前台
async function activateTab(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab) return;
    if (!tab.active) {
      if (prevActiveTabId == null) {
        const [cur] = await chrome.tabs.query({ windowId: tab.windowId, active: true });
        if (cur && cur.id !== tabId) prevActiveTabId = cur.id;
      }
      await chrome.tabs.update(tabId, { active: true });
    }
    if (tab.windowId != null) {
      try { await chrome.windows.update(tab.windowId, { focused: true }); } catch (e) { /* 忽略 */ }
    }
  } catch (e) { /* 忽略 */ }
}

async function handleFocusTab(sender) {
  const tab = sender.tab;
  if (!tab || !tab.id) return { ok: false };
  await activateTab(tab.id);
  return { ok: true };
}

function restorePrevTab() {
  if (prevActiveTabId == null) return;
  const id = prevActiveTabId;
  prevActiveTabId = null;
  try {
    const p = chrome.tabs.update(id, { active: true });
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (e) { /* 忽略 */ }
}

function safeSend(tabId, msg) {
  try {
    const p = chrome.tabs.sendMessage(tabId, msg);
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (e) { /* 忽略 */ }
}

function safeRemove(tabId) {
  try {
    const p = chrome.tabs.remove(tabId);
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (e) { /* 忽略 */ }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === 'openVideo') {
    handleOpenVideo(msg, sender).then(sendResponse).catch((e) => sendResponse({ ok: false, reason: e.message }));
    return true;
  }

  if (msg.type === 'videoDone') {
    const panTabId = videoOwners.get(msg.taskId);
    videoOwners.delete(msg.taskId);
    if (panTabId) {
      safeSend(panTabId, {
        type: 'videoDone', taskId: msg.taskId, ok: msg.ok, reason: msg.reason || '', text: msg.text || '',
      });
    }
    // 不关播放页：保持为空闲复用标签。关掉会给下一个视频制造「关闭中标签」竞态，
    // 表现为第二个视频打不开，而清单体模式因为中间要等 Qwen 才碰巧躲过
    return;
  }

  if (msg.type === 'askQwen') {
    handleAskQwen(msg, sender).then(sendResponse).catch((e) => sendResponse({ ok: false, reason: e.message }));
    return true;
  }

  if (msg.type === 'qwenDone') {
    if (msg.panTabId) {
      safeSend(msg.panTabId, {
        type: 'qwenDone', taskId: msg.taskId, ok: msg.ok, reason: msg.reason || '', text: msg.text || '',
      });
    }
    return;
  }

  // 转发 Qwen 页的阶段进度，避免网盘页长时间无反馈
  if (msg.type === 'qwenProgress') {
    if (msg.panTabId) {
      safeSend(msg.panTabId, { type: 'qwenProgress', taskId: msg.taskId, stage: msg.stage || '' });
    }
    return;
  }

  // 播放页 / Qwen 页的执行日志回传给发起任务的网盘页，合成一份本轮日志
  if (msg.type === 'extLog') {
    const panTabId = msg.panTabId || (msg.taskId ? videoOwners.get(msg.taskId) : null);
    if (panTabId && msg.line) safeSend(panTabId, { type: 'extLog', line: String(msg.line) });
    return;
  }

  // 停止或开新一轮：让所有 Qwen 标签页立刻作废当前任务，避免残留任务串到下一轮
  if (msg.type === 'qwenCancel') {
    chrome.tabs.query({ url: QWEN_PATTERN }).then((tabs) => {
      tabs.forEach((t) => { if (t.id) safeSend(t.id, { type: 'qwenCancel' }); });
    }).catch(() => {});
    return;
  }

  // 取剪贴板需要标签页有焦点：临时切到前台，取完再切回
  if (msg.type === 'focusTab') {
    handleFocusTab(sender).then(sendResponse).catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === 'restoreTab') {
    restorePrevTab();
    return;
  }

  // 用户点停止：立即关掉播放页，避免它继续占资源、也避免下次复用出错
  if (msg.type === 'stopVideo') {
    chrome.tabs.query({ url: VIDEO_PATTERN }).then((tabs) => {
      tabs.forEach((t) => { if (t.id) safeRemove(t.id); });
    }).catch(() => {});
    return;
  }

  if (msg.type === 'closeTab' && msg.tabId) {
    safeRemove(msg.tabId);
    return;
  }
});

async function handleOpenVideo(msg, sender) {
  const panTabId = sender.tab && sender.tab.id;
  if (panTabId) videoOwners.set(msg.taskId, panTabId);

  // 视频页固定复用一个标签页，避免开一堆窗口
  const existing = (await chrome.tabs.query({ url: VIDEO_PATTERN }))
    .filter((t) => t.id && t.status !== 'unloaded');
  const tab = existing[0];

  if (tab && tab.id) {
    try {
      await chrome.tabs.update(tab.id, { url: msg.url, active: false });
      // 标签可能正在关闭：update 不报错但导航会被丢弃，必须复查
      await new Promise((r) => setTimeout(r, 300));
      const now = await chrome.tabs.get(tab.id);
      if (now && (now.url || '').indexOf('/pfile/video') >= 0) return { ok: true, tabId: tab.id };
    } catch (e) { /* 标签已关闭，落到下面新建 */ }
  }

  const created = await chrome.tabs.create({ url: msg.url, active: false });
  return { ok: true, tabId: created.id };
}

async function handleAskQwen(msg, sender) {
  // 旧轮次积压的请求可能在队列里排了很久，投递前过期即丢弃，避免它晚到后和新任务抢输入框
  if (msg.deadline && Date.now() > msg.deadline) {
    return { ok: false, reason: '旧轮次任务已过期，已丢弃' };
  }
  const panTabId = sender.tab && sender.tab.id;
  const tabId = await ensureQwenTab();
  await ensureSessionUrl(tabId);
  await ensureContentReady(tabId);
  try {
    if (msg.deadline && Date.now() > msg.deadline) throw new Error('旧轮次任务已过期，已丢弃');
    await activateTab(tabId); // Qwen 页不可见时输入/发送会失败
    await waitComposerReady(tabId, 25000); // 刚切前台时页面要重新渲染，等输入框真正可用
    await chrome.tabs.sendMessage(tabId, {
      type: 'qwenTask', taskId: msg.taskId, text: msg.text, panTabId, log: !!msg.log,
    });
  } catch (e) {
    restorePrevTab();
    throw e;
  }
  return { ok: true, tabId };
}

// 复用已存在的 Qwen 标签页；没有则新建
async function ensureQwenTab() {
  const tabs = await chrome.tabs.query({ url: QWEN_PATTERN });
  if (!tabs.length) {
    const created = await chrome.tabs.create({ url: QWEN_URL, active: false });
    return created.id;
  }

  // 优先用「用户正在看的那一个」Qwen 会话页，避免把任务投递到另一窗口的隐藏标签
  let focusWinId = null;
  try { focusWinId = (await chrome.windows.getLastFocused()).id; } catch (e) { /* 忽略 */ }
  const isSession = (t) => (t.url || '').indexOf('/p/') >= 0;
  const target =
    tabs.find((t) => t.windowId === focusWinId && t.active && isSession(t)) ||
    tabs.find((t) => t.windowId === focusWinId && isSession(t)) ||
    tabs.find((t) => t.active && isSession(t)) ||
    tabs.find(isSession) ||
    tabs[0];

  if (!isSession(target)) {
    try { await chrome.tabs.update(target.id, { url: QWEN_URL }); } catch (e) { /* 忽略 */ }
  }
  return target.id;
}

// 确保标签页停在会话页（/p/xxx）；导航后等到真的落地，避免重复导航把页面打断
async function ensureSessionUrl(tabId) {
  let tab;
  try { tab = await chrome.tabs.get(tabId); } catch (e) { return; }
  if (tab && /\/p\//.test(tab.url || '')) return;

  try { await chrome.tabs.update(tabId, { url: QWEN_URL }); } catch (e) { /* 正在导航，忽略 */ }
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 400));
    try {
      const t = await chrome.tabs.get(tabId);
      if (t && /\/p\//.test(t.url || '')) return;
    } catch (e) { return; }
  }
}

// 等输入框真正渲染出来（首次切前台时最明显）
async function waitComposerReady(tabId, timeout) {
  const end = Date.now() + timeout;
  let reloaded = false;
  while (Date.now() < end) {
    try {
      const res = await chrome.tabs.sendMessage(tabId, { type: 'ready' });
      if (res && res.ok) return true;
    } catch (e) { /* 页面还没注入脚本 */ }
    if (!reloaded && Date.now() > end - timeout * 0.4) {
      reloaded = true;
      let loading = false;
      try {
        const t = await chrome.tabs.get(tabId);
        loading = !!(t && t.status === 'loading');
      } catch (e) { /* 忽略 */ }
      if (!loading) {
        try { await chrome.tabs.reload(tabId); } catch (e) { /* 正在导航，忽略 */ }
      }
    }
    await new Promise((r) => setTimeout(r, 600));
  }
  throw new Error('Qwen 输入框未就绪（已尝试刷新一次），请稍后重试');
}

// 扩展重载后旧标签页里的脚本会失效（ping 不通）→ 刷新一次重新注入
// 注意：页面正在加载时刷新会被 Chrome 拒绝（Navigation rejected），必须先判断状态
async function ensureContentReady(tabId) {
  try {
    await waitContentReady(tabId, 20000);
    return;
  } catch (e) { /* ping 不通，看看是不是孤儿脚本 */ }

  let loading = false;
  try {
    const t = await chrome.tabs.get(tabId);
    loading = !!(t && t.status === 'loading');
  } catch (e) { /* 标签不存在，交给下面的等待报错 */ }

  if (!loading) {
    try { await chrome.tabs.reload(tabId); } catch (e) { /* Navigation rejected 等多半是正在导航，忽略 */ }
    await new Promise((r) => setTimeout(r, 1200));
  }
  await waitContentReady(tabId, 45000);
}

async function waitContentReady(tabId, timeout) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const res = await chrome.tabs.sendMessage(tabId, { type: 'ping' });
      if (res && res.ok) return true;
    } catch (e) { /* content 还没注入 */ }
    await new Promise((r) => setTimeout(r, 800));
  }
  throw new Error('Qwen 页脚本未就绪（已尝试刷新一次），请手动刷新该标签页后重试');
}
