/**
 * 内容脚本：三种角色
 * 1. chat.qwen.ai：接收文本 → 填入输入框 → 点发送 → 等回答结束
 * 2. pan.baidu.com/pfile/video：静音 → 暂停 → 点文稿 → 导出 .doc 或交出文稿文本
 * 3. pan.baidu.com 目录页：浮动按钮、扫描目录、批量调度
 */

(function () {
  'use strict';

  if (window.__jxtExtLoaded) return;
  window.__jxtExtLoaded = true;

  /* ==================== 配置 ==================== */

  const CFG = {
    WENGAO_WAIT: 5000,        // 「文稿」标签需要 <5s 出现
    TRANSCRIBE_WAIT: 1200000, // 等转写完成（导出/复制按钮出现），20 分钟
    TOAST_WAIT: 30000,        // 等「已导出至」提示
    QWEN_READY: 30000,        // 等 Qwen 输入框
    QWEN_WAIT: 600000,        // 等 Qwen 生成结束，10 分钟
    RETRY: 2,
    POLL: 300,
    VIDEO_EXT: /\.(mp4|mov|mkv|avi|flv|wmv|m4v|ts|webm)$/i,
    // 百度网盘能稳定在线播放、且能出「文稿」的容器格式
    SAFE_EXT: /\.(mp4|mov|m4v)$/i,
    QWEN_URL: 'https://chat.qwen.ai/p/d319c066-686a-4dec-97eb-a5c10f7adfd8',
    KEY_DONE: 'jxt_ext_done',
    KEY_QWEN_DONE: 'jxt_ext_qwen_done',
    KEY_MD_DONE: 'jxt_ext_md_done',
    KEY_FAIL: 'jxt_ext_fail',
    KEY_POS: 'jxt_ext_pos',
    KEY_LAST: 'jxt_ext_last_chunk',
  };

  const SEL = {
    ROW: 'tr.wp-s-pan-table__body-row',
    NAME: 'a.wp-s-pan-list__file-name-title-text',
    LIST: '.wp-s-pan-list',
    CRUMB: '.wp-s-pan-file-main__nav-item-title',
    TAB_ITEM: '.vp-tabs__header-item',
    EXPORT: '.ai-draft__export-container',
    COPY: '.ai-draft__copy-container',
    DRAFT: '.vp-ai-draft',
    PAUSE: 'i[class*="u-icon-video-pause"]',
    Q_INPUT: 'textarea.message-input-textarea',
    Q_SEND: 'button.send-button',
    Q_STOP: 'button.stop-button',
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(fn, timeout, label, checkFail, interval) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      if (checkFail) {
        const err = checkFail();
        if (err) throw new Error(err);
      }
      await sleep(interval || CFG.POLL);
    }
    throw new Error('等待超时：' + label);
  }

  function clickEl(el) {
    if (!el) return;
    const r = el.getBoundingClientRect();
    const opt = {
      bubbles: true, cancelable: true, view: window, button: 0,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
    };
    try {
      if (typeof PointerEvent === 'function') {
        const p = { pointerId: 1, pointerType: 'mouse', isPrimary: true };
        el.dispatchEvent(new PointerEvent('pointerdown', Object.assign({}, opt, p)));
        el.dispatchEvent(new PointerEvent('pointerup', Object.assign({}, opt, p)));
      }
    } catch (e) { /* 忽略 */ }
    ['mousedown', 'mouseup', 'click'].forEach((t) => {
      try { el.dispatchEvent(new MouseEvent(t, Object.assign({}, opt, { detail: 1 }))); } catch (e) { /* 忽略 */ }
    });
  }

  async function dblClickEl(el) {
    if (!el) return;
    try { el.scrollIntoView({ block: 'center' }); } catch (e) { /* 忽略 */ }
    await sleep(250);
    const r = el.getBoundingClientRect();
    const opt = {
      bubbles: true, cancelable: true, view: window, button: 0,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
    };
    for (let i = 1; i <= 2; i++) {
      ['mousedown', 'mouseup', 'click'].forEach((t) => {
        try { el.dispatchEvent(new MouseEvent(t, Object.assign({}, opt, { detail: i }))); } catch (e) { /* 忽略 */ }
      });
    }
    try { el.dispatchEvent(new MouseEvent('dblclick', Object.assign({}, opt, { detail: 2 }))); } catch (e) { /* 忽略 */ }
  }

  function toast(msg) {
    let t = document.getElementById('jxt-ext-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'jxt-ext-toast';
      Object.assign(t.style, {
        position: 'fixed', left: '50%', bottom: '180px', transform: 'translateX(-50%)',
        zIndex: '2147483600', background: 'rgba(0,0,0,.82)', color: '#fff',
        padding: '9px 16px', borderRadius: '8px', fontSize: '13px',
        transition: 'opacity .25s', pointerEvents: 'none', opacity: '0',
        maxWidth: '560px', whiteSpace: 'pre-line', lineHeight: '1.6',
      });
      (document.body || document.documentElement).appendChild(t);
    }
    t.textContent = msg;
    t.style.opacity = '1';
    clearTimeout(toast._h);
    toast._h = setTimeout(() => { t.style.opacity = '0'; }, 3200);
  }

  const loadJSON = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch (e) { return {}; } };
  const saveJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 忽略 */ } };
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  // 列表用 &nbsp; 渲染文件名，textContent 里是 U+00A0，必须还原成普通空格才能拼出真实路径
  const cleanName = (s) => String(s || '').replace(/[\u00a0\u2007\u202f\u2060\ufeff]/g, ' ').trim();
  const uid = () => 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  // 兼容旧版回调式 API：统一吞掉异常
  function sendMsg(msg) {
    try {
      const p = chrome.runtime.sendMessage(msg);
      if (p && typeof p.catch === 'function') p.catch(() => {});
      return p;
    } catch (e) { return null; }
  }

  /* ==================== 运行日志（只保留本轮） ==================== */
  // 注意：以下状态必须声明在角色分发之前。qwen 页与播放页会在下面 return 提前退出，
  // 声明若写在 return 之后会停留在暂时性死区（TDZ），报 Cannot access 'xxx' before initialization
  const KEY_LOG_ON = 'jxt_ext_log_on';
  let logOn = false;
  try { logOn = localStorage.getItem(KEY_LOG_ON) === '1'; } catch (e) { /* 忽略 */ }

  // 网盘页：本轮日志缓冲；播放页 / Qwen 页：把日志回传给网盘页合并
  let logs = [];
  let logTag = '网盘';
  let logRelay = { panTabId: null, taskId: '' };

  // 剪贴板取回答的辅助状态，同样必须放在早退分支之前
  let lastClipText = '';
  let lastClipErr = '';

  // Qwen 页任务代次：新任务/取消指令会 +1，旧任务在检查点发现代次不符即自杀
  let qwenEpoch = 0;

  function pad2(n, w) {
    let s = String(Math.floor(n));
    while (s.length < (w || 2)) s = '0' + s;
    return s;
  }

  function nowStamp() {
    const d = new Date();
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()) + '.' +
      pad2(d.getMilliseconds(), 3);
  }

  // 网盘页本地记录；开关关掉时直接丢弃，关键提示由 toast 承担
  function pushLog(line) {
    logs.push(String(line));
    if (logs.length > 3000) logs.splice(0, logs.length - 3000);
  }

  function logLine(text) {
    if (!logOn) return;
    pushLog(nowStamp() + ' [' + logTag + '] ' + String(text == null ? '' : text));
  }

  // 播放页 / Qwen 页没有日志缓冲，统一回传给网盘页合并成一份
  function logRemote(text) {
    if (!logOn) return;
    sendMsg({
      type: 'extLog',
      panTabId: logRelay.panTabId,
      taskId: logRelay.taskId,
      line: nowStamp() + ' [' + logTag + '] ' + String(text == null ? '' : text),
    });
  }

  // 被新任务接管的旧任务：抛这个错误，调用链上层静默退出，不回包也不写日志噪音
  function staleErr() {
    const e = new Error('已被新任务接管');
    e.stale = true;
    return e;
  }

  /* ==================== 角色一：Qwen 页 ==================== */

  if (/(^|\.)qwen\.ai$/i.test(location.hostname)) {
    initQwen();
    return;
  }

  function initQwen() {
    let busy = false;
    let lastTaskId = '';

    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (msg && msg.type === 'ping') { sendResponse({ ok: true }); return; }
      // 供后台确认「输入框已可用」，避免刚切前台、页面还没渲染完就投递
      if (msg && msg.type === 'ready') {
        const el = document.querySelector(SEL.Q_INPUT);
        sendResponse({ ok: !!el, visible: document.visibilityState === 'visible' });
        return;
      }
      // 网盘页停止或开新一轮时下发：立刻作废当前任务并停掉正在生成的回答
      if (msg && msg.type === 'qwenCancel') {
        qwenEpoch++;
        busy = false;
        const stopBtn = document.querySelector(SEL.Q_STOP);
        if (stopBtn) clickEl(stopBtn);
        logRemote('收到取消指令，已作废当前任务');
        badge('JXT 已取消任务', 'ok');
        sendResponse({ ok: true });
        return;
      }
      if (!msg || msg.type !== 'qwenTask' || !msg.taskId) return;
      if (msg.taskId === lastTaskId) { sendResponse({ ok: true, dup: true }); return; }
      lastTaskId = msg.taskId;

      // 同一时刻只允许一个任务：新任务接管，旧任务在检查点自杀，正在生成的先点停止
      const epoch = ++qwenEpoch;
      if (busy) {
        const stopBtn = document.querySelector(SEL.Q_STOP);
        if (stopBtn) clickEl(stopBtn);
        badge('JXT 接管旧任务', 'busy');
      }

      // 日志开关与回传目标随任务下发，避免 Qwen 页自己去猜
      logOn = !!msg.log;
      logTag = 'Qwen';
      logRelay = { panTabId: msg.panTabId || null, taskId: msg.taskId };
      logRemote('收到任务 ' + String(msg.text || '').length + ' 字');

      badge('JXT 收到任务 ' + String(msg.text || '').length + ' 字', 'busy');
      busy = true;
      const progress = (stage) => {
        badge('JXT ' + stage, 'busy');
        sendMsg({ type: 'qwenProgress', taskId: msg.taskId, panTabId: msg.panTabId, stage });
      };
      qwenSend(String(msg.text || ''), progress, epoch)
        .then((answer) => {
          if (qwenEpoch !== epoch) return;
          badge('JXT 本条完成，取到 ' + String(answer || '').length + ' 字', 'ok');
          sendMsg({ type: 'qwenDone', taskId: msg.taskId, ok: true, text: answer || '', panTabId: msg.panTabId });
        })
        .catch((err) => {
          if (err && err.stale) { badge('JXT 旧任务已放弃', 'busy'); return; }
          badge('JXT 失败：' + err.message, 'err');
          logRemote('失败：' + err.message);
          sendMsg({ type: 'qwenDone', taskId: msg.taskId, ok: false, reason: err.message, panTabId: msg.panTabId });
        })
        .then(() => { if (qwenEpoch === epoch) busy = false; });
      sendResponse({ ok: true });
    });

    const badge = (text, tone) => {
      if (!document.body) return;
      let el = document.getElementById('jxt-qwen-badge');
      if (!el) {
        el = document.createElement('div');
        el.id = 'jxt-qwen-badge';
        Object.assign(el.style, {
          position: 'fixed', right: '16px', bottom: '16px', zIndex: '2147483000',
          background: 'rgba(23,32,48,.92)', padding: '6px 10px', borderRadius: '8px',
          fontSize: '12px', fontFamily: 'Arial', pointerEvents: 'none',
          border: '1px solid rgba(120,255,220,.35)', color: '#9fe8d8',
        });
        document.body.appendChild(el);
      }
      el.textContent = text;
      el.style.color = tone === 'err' ? '#ffb4b4' : (tone === 'busy' ? '#ffd08a' : '#9fe8d8');
    };

    // 就绪徽标：确认扩展是否注入成功
    setInterval(() => {
      if (!document.body) return;
      if (!busy) badge('JXT 扩展就绪', 'ok');
    }, 3000);
  }

  function qwenSetText(el, text) {
    try {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(el, text);
    } catch (e) { el.value = text; }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // 「复制」按钮是 <use xlink:href="#qwpcicon-copy">，每条回答各一个
  function isShown(el) {
    try { return !!(el && el.getClientRects && el.getClientRects().length); } catch (e) { return false; }
  }

  // 页面上可能同时存在隐藏的镜像节点，只取真正可见的那个（后面出现的通常是当前会话的）
  function pickShown(sel, ok) {
    const list = Array.from(document.querySelectorAll(sel));
    for (let i = list.length - 1; i >= 0; i--) {
      const el = list[i];
      if (isShown(el) && (!ok || ok(el))) return el;
    }
    return null;
  }

  // 回答正文固定位置：div.response-message-content.t2t.phase-answer > div.custom-qwen-markdown
  function answerBoxes() {
    let list = Array.from(document.querySelectorAll('.response-message-content.phase-answer .custom-qwen-markdown'));
    if (!list.length) list = Array.from(document.querySelectorAll('.response-message-content .custom-qwen-markdown'));
    if (!list.length) list = Array.from(document.querySelectorAll('.custom-qwen-markdown'));
    return list.filter(isShown);
  }

  function lastAnswerBox() {
    const list = answerBoxes();
    return list.length ? list[list.length - 1] : null;
  }

  // 取锚点之后（文档顺序）的所有正文块：模板可能把一条回答拆成多块，只取最后一块会丢内容
  function boxesAfter(anchor) {
    const all = answerBoxes();
    if (!anchor) return all;
    return all.filter((el) =>
      el !== anchor && (anchor.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
  }

  // 代码块 / mermaid 图里也有复制按钮，点它只会拿到图表源码片段，必须排除
  function isBlockCopy(btn) {
    try { return !!(btn && btn.closest && btn.closest('pre, code, [class*="code-block"], [class*="mermaid"]')); } catch (e) { return false; }
  }

  function findCopyIconIn(root) {
    if (!root) return null;
    for (const u of root.querySelectorAll('use')) {
      const h = u.getAttribute('href') || u.getAttribute('xlink:href') || '';
      if (h.indexOf('#qwpcicon-copy') < 0) continue;
      const btn = u.closest('button, [role="button"], [class*="copy"]') || u.parentElement || u;
      if (isShown(btn) && !isBlockCopy(btn)) return btn;
    }
    return null;
  }

  function copyBtnOf(box) {
    let node = box;
    for (let i = 0; i < 6 && node; i++) {
      const hit = findCopyIconIn(node);
      if (hit) return hit;
      node = node.parentElement;
    }
    return null;
  }

  // 点击「复制」按钮取正文：剪贴板里是 Qwen 生成的 markdown 原文
  function lastCopyIcon() {
    const out = [];
    document.querySelectorAll('use').forEach((u) => {
      const h = u.getAttribute('href') || u.getAttribute('xlink:href') || '';
      if (h.indexOf('#qwpcicon-copy') < 0) return;
      const btn = u.closest('button, [role="button"], [class*="copy"]') || u.parentElement || u;
      if (isShown(btn) && !isBlockCopy(btn)) out.push(btn);
    });
    return out.length ? out[out.length - 1] : null;
  }

  // Qwen 生成完会自动把正文写进剪贴板，直接读即可
  async function readClipboardAnswer(say, avoid, chk) {
    lastClipErr = '';
    for (let i = 0; i < 40; i++) {
      if (chk) chk();
      try {
        const t = String((await navigator.clipboard.readText()) || '').trim();
        if (t && t.length >= 20 && t !== avoid && t !== lastClipText) { lastClipText = t; return t; }
        lastClipErr = t ? ('内容未变化(' + t.length + ' 字)') : '剪贴板为空';
      } catch (e) {
        lastClipErr = (e && e.name) || '读取异常';
      }
      await sleep(250);
    }
    return '';
  }

  async function copyAnswerViaClipboard(box, say, avoid, chk, fullText) {
    // 读剪贴板要求文档有焦点：先确保本标签页在前台并聚焦窗口
    try { await chrome.runtime.sendMessage({ type: 'focusTab' }); } catch (e) { /* 忽略 */ }
    await sleep(300);
    if (chk) chk();

    const whole = String(fullText || (box && box.innerText) || '').trim();
    // 回答里含 mermaid/代码块时，剪贴板可能只拿到块内那个复制按钮的内容（片段），
    // 此时改用正文全文，避免 1489 字的回答只写进 159 字的图表源码
    const prefer = (t) => {
      const s = String(t || '').trim();
      if (!s) return s;
      if (whole.length > s.length * 1.3 && whole.indexOf(s) >= 0) {
        logRemote('剪贴板只拿到片段（' + s.length + ' 字），改用正文全文 ' + whole.length + ' 字');
        return whole;
      }
      return s;
    };

    say('读取剪贴板…');
    let answer = await readClipboardAnswer(say, avoid, chk);
    if (answer) { logRemote('剪贴板直接命中 ' + answer.length + ' 字'); return prefer(answer); }

    const btn = copyBtnOf(box) || lastCopyIcon();
    if (btn) {
      say('剪贴板未更新，点一次复制…');
      logRemote('剪贴板未更新，补点复制按钮');
      clickEl(btn);
      answer = await readClipboardAnswer(say, avoid, chk);
      if (answer) { logRemote('点复制后取到 ' + answer.length + ' 字'); return prefer(answer); }
    }

    // 兜底：剪贴板读不到就退回正文纯文本，保证 md 仍能落盘
    if (whole.length >= 20) {
      say('剪贴板不可读（' + lastClipErr + '），改用正文文本');
      logRemote('剪贴板不可读（' + lastClipErr + '），改用正文 ' + whole.length + ' 字');
      return whole;
    }
    logRemote('剪贴板失败（' + (lastClipErr || '未知') + '）且正文为空');
    throw new Error('剪贴板读取失败（' + (lastClipErr || '未知') + '），且正文为空');
  }

  async function qwenSend(text, onStage, epoch) {
    const say = (s) => { try { if (onStage) onStage(s); } catch (e) { /* 忽略 */ } };
    const chk = () => { if (qwenEpoch !== epoch) throw staleErr(); };

    const input = await waitFor(() => {
      chk();
      return pickShown(SEL.Q_INPUT);
    }, CFG.QWEN_READY, 'Qwen 输入框');

    if (!/^\/p\//.test(location.pathname)) {
      throw new Error('Qwen 未登录或不在会话页（当前 ' + location.pathname + '）');
    }
    say('已定位输入框');
    logRemote('已定位输入框');

    // 上一条还在生成 → 先等它结束
    if (document.querySelector(SEL.Q_STOP)) {
      say('等待上一条回答结束');
      await waitFor(() => {
        chk();
        return document.querySelector(SEL.Q_STOP) ? null : 'ok';
      }, CFG.QWEN_WAIT, '上一条生成结束');
    }

    chk();
    try { input.focus(); } catch (e) { /* 忽略 */ }
    qwenSetText(input, text);
    await sleep(350);
    chk();
    say('已填入 ' + text.length + ' 字');
    logRemote('已填入 ' + text.length + ' 字');
    const anchorBox = lastAnswerBox();

    // 记录发送前的剪贴板快照，用来判断「Qwen 自动复制的新内容」而不是残留内容
    let beforeClip = '';
    try { beforeClip = String((await navigator.clipboard.readText()) || '').trim(); } catch (e) { /* 无权限时留空 */ }

    // 切前台后页面会重渲染，刚填的输入框可能被换成新节点导致发送按钮一直是灰的：
    // 每隔 2.5 秒重新定位可见输入框并补填一次，直到发送按钮可用
    let lastFill = Date.now();
    let refill = 0;
    const sendBtn = await waitFor(() => {
      chk();
      const b = pickShown(SEL.Q_SEND, (el) => !el.disabled && !/disabled/.test(String(el.className)));
      if (b) return b;
      if (Date.now() - lastFill > 2500) {
        lastFill = Date.now();
        const inp = pickShown(SEL.Q_INPUT);
        if (inp) {
          try { inp.focus(); } catch (e) { /* 忽略 */ }
          qwenSetText(inp, text);
          refill++;
          logRemote('发送按钮未亮，补填第 ' + refill + ' 次');
        }
      }
      return null;
    }, 20000, 'Qwen 发送按钮').catch((e) => {
      if (e && e.stale) throw e;
      // 失败时把现场状态记下来，下次不用猜
      try {
        const ins = document.querySelectorAll(SEL.Q_INPUT).length;
        const btns = Array.from(document.querySelectorAll(SEL.Q_SEND))
          .map((b) => (b.disabled ? '禁' : '可') + (isShown(b) ? '显' : '隐')).join('/') || '无';
        logRemote('发送按钮诊断：输入框 ' + ins + ' 个，按钮 ' + btns +
          '，停止按钮 ' + (document.querySelector(SEL.Q_STOP) ? '有' : '无') +
          '，可见输入框当前 ' + String((pickShown(SEL.Q_INPUT) || input).value || '').length + ' 字');
      } catch (err) { /* 忽略 */ }
      throw new Error('等待超时：Qwen 发送按钮');
    });

    clickEl(sendBtn);
    await sleep(700);
    chk();
    say('已点击发送，等待回答');
    logRemote('已点击发送');

    await waitFor(
      () => {
        chk();
        if (document.querySelector(SEL.Q_STOP)) return 'stop';
        const cur = pickShown(SEL.Q_INPUT) || input;
        return cur.value ? null : 'cleared';
      }, 20000, 'Qwen 开始生成'
    ).catch((e) => {
      if (e && e.stale) throw e;
      throw new Error('点击发送后无响应');
    });

    // 再确认消息真的进入了会话（防止输入框被清空、消息却没发出去而空等）
    const probe = String(text || '').replace(/\s+/g, ' ').slice(0, 12);
    if (probe) {
      await waitFor(
        () => {
          chk();
          const body = (document.body && document.body.innerText) || '';
          return body.replace(/\s+/g, ' ').indexOf(probe) >= 0 ? 'ok' : null;
        }, 8000, '发送后的用户消息'
      ).catch((e) => {
        if (e && e.stale) throw e;
        throw new Error('消息未出现在会话里（发送未生效）');
      });
    }

    // 生成长文本可能持续很久，定时回报心跳，便于网盘页判断不是卡死
    const t0 = Date.now();
    const tick = setInterval(() => {
      say('回答生成中 ' + Math.round((Date.now() - t0) / 1000) + 's');
    }, 5000);
    try {
      await waitFor(() => {
        chk();
        const stop = document.querySelector(SEL.Q_STOP);
        const send = document.querySelector(SEL.Q_SEND);
        return (!stop && send) ? 'done' : null;
      }, CFG.QWEN_WAIT, 'Qwen 生成完成');
    } finally {
      clearInterval(tick);
    }
    say('回答完成');

    // 正文块：div.response-message-content.t2t.phase-answer > div.custom-qwen-markdown
    const newBoxes = await waitFor(
      () => {
        chk();
        const l = boxesAfter(anchorBox);
        return l.length ? l : null;
      },
      15000, '回答正文块'
    ).catch((e) => {
      if (e && e.stale) throw e;
      return [];
    });
    const boxes = newBoxes.length ? newBoxes : (lastAnswerBox() ? [lastAnswerBox()] : []);
    const newBox = boxes[boxes.length - 1] || null;
    // 多条正文块拼成全文，用于识别「剪贴板只拿到图表/代码块片段」的情况
    const fullText = boxes.map((b) => String(b.innerText || '').trim()).filter(Boolean).join('\n\n');
    logRemote('正文块 ' + boxes.length + ' 个' + (newBox ? '，末块 ' + String(newBox.innerText || '').length + ' 字' : '（未找到）'));

    // Qwen 生成完会自动把正文写进剪贴板，直接读；读不到才补点一次复制
    chk();
    const answer = await copyAnswerViaClipboard(newBox, say, beforeClip, chk, fullText);
    if (!answer || answer.length < 20) {
      throw new Error('剪贴板内容异常（' + (answer ? answer.length + ' 字' : '空') + '）');
    }
    say('已取到回答 ' + answer.length + ' 字');
    logRemote('取到回答 ' + answer.length + ' 字，开头：' + answer.slice(0, 40).replace(/\s+/g, ' '));
    return answer;
  }

  /* ==================== 角色二：播放页 ==================== */

  if (/^\/pfile\/video/.test(location.pathname)) {
    const params = new URLSearchParams(location.search);
    const taskId = params.get('jxt_task');
    const mode = params.get('jxt_mode') || 'doc';
    // 日志开关随 URL 下发；回传目标由后台按 taskId 映射到网盘页
    logOn = params.get('jxt_log') === '1';
    logTag = '播放';
    logRelay = { panTabId: null, taskId: taskId || '' };
    if (taskId) {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => runVideoWorker(taskId, mode));
      } else {
        runVideoWorker(taskId, mode);
      }
    }
    return;
  }

  function findWengaoTab() {
    const items = document.querySelectorAll(SEL.TAB_ITEM);
    for (const el of items) {
      if ((el.textContent || '').trim() === '文稿' && el.offsetParent !== null) return el.querySelector('button') || el;
    }
    const btns = document.querySelectorAll('button, [role="tab"], [role="button"]');
    for (const el of btns) {
      if ((el.textContent || '').trim() === '文稿' && el.offsetParent !== null) return el;
    }
    return null;
  }

  // 注意：以下三个必须是函数声明，不能写成 const 箭头函数
  // 播放页分支在本文件上部 return 提前退出，const 声明不会执行，会导致 TDZ 报错
  function findExportBtn() {
    const el = document.querySelector(SEL.EXPORT);
    return el && el.offsetParent !== null ? el : null;
  }
  function findCopyBtn() {
    const el = document.querySelector(SEL.COPY);
    return el && el.offsetParent !== null ? el : null;
  }
  function findSuccessToast() {
    const els = document.querySelectorAll('span');
    for (const el of els) {
      if (el.children.length === 0 && /已导出至/.test(el.textContent || '')) return el;
    }
    return null;
  }
  function getDraftText() {
    const box = document.querySelector(SEL.DRAFT);
    if (!box) return '';
    const content = box.querySelector('.vp-ai-draft__content') || box;
    return (content.innerText || '').trim();
  }
  function checkDraftFail() {
    const box = document.querySelector(SEL.DRAFT);
    if (!box) return null;
    const t = box.innerText || '';
    if (/转写失败|转写异常|解析失败|视频损坏|视频过长|次数不足|额度不足|暂不支持|无法转写/.test(t)) {
      return '转写失败：' + t.replace(/\s+/g, ' ').slice(0, 50);
    }
    return null;
  }
  function findDraftGenerateBtn() {
    const box = document.querySelector(SEL.DRAFT) || document;
    const btns = box.querySelectorAll('button, [role="button"], div[class*="btn"], span[class*="btn"]');
    for (const b of btns) {
      const t = (b.textContent || '').trim();
      if (t && t.length <= 14 && /生成|转写|开始|立即/.test(t) && b.offsetParent !== null) return b;
    }
    return null;
  }
  function muteAll() {
    const mute = () => {
      document.querySelectorAll('video').forEach((v) => {
        try { v.muted = true; v.volume = 0; } catch (e) { /* 忽略 */ }
      });
    };
    mute();
    try { new MutationObserver(mute).observe(document.documentElement, { childList: true, subtree: true }); } catch (e) { /* 忽略 */ }
  }

  async function runVideoWorker(taskId, mode) {
    const report = (payload) => {
      sendMsg(Object.assign({ type: 'videoDone', taskId }, payload));
    };

    try {
      // 先探测页面是否直接报错（路径不对 / 文件不存在 / 格式不支持），避免干等 30 秒
      const ERR_RE = /视频文件不存在|文件不存在|文件已删除|已被删除|无法播放|暂不支持在线播放|播放失败|转码失败/;
      const probe = await waitFor(
        () => {
          if (document.querySelector('video')) return 'ok';
          const t = (document.body && document.body.innerText) || '';
          const m = ERR_RE.exec(t);
          return m ? m[0] : null;
        }, 15000, '视频播放器或错误提示'
      ).catch(() => null);
      if (!probe) throw new Error('播放页 15 秒内既没有播放器也没有报错，可能加载失败');
      if (probe !== 'ok') {
        logRemote('页面提示「' + probe + '」');
        throw new Error('播放页提示「' + probe + '」：路径可能不对，或该格式不支持在线播放');
      }
      logRemote('播放器已就绪');
      muteAll();

      const pauseIcon = document.querySelector(SEL.PAUSE);
      if (pauseIcon && pauseIcon.offsetParent !== null) {
        clickEl(pauseIcon);
        await sleep(300);
      }
      logRemote('已静音并暂停');

      const tab = await waitFor(findWengaoTab, CFG.WENGAO_WAIT, '「文稿」标签');
      clickEl(tab);
      logRemote('已点开「文稿」');

      // 校验转写是否启动，20 秒无动静则补点一次
      const started = await waitFor(
        () => (findExportBtn() ? 'export' : ((document.querySelector(SEL.DRAFT) || {}).innerText || '').trim() ? 'text' : null),
        20000, '文稿面板内容', checkDraftFail
      ).catch(() => null);
      if (!started) {
        logRemote('文稿面板 20 秒无动静，补点一次生成');
        const gen = findDraftGenerateBtn();
        if (gen) { clickEl(gen); await sleep(1200); }
        else { clickEl(tab.parentElement || tab); await sleep(1000); }
      }

      // 两种模式共用：先等「转写完成」的按钮出现（清单体看复制，转文字看导出），再点它
      // doc 模式走去导出；qwen / md 模式都先取到文稿原文（点复制）
      const isDoc = mode === 'doc';
      logRemote(isDoc ? '等待转写完成（导出按钮）…' : '等待转写完成（复制按钮）…');
      const doneBtn = await waitFor(
        isDoc ? findExportBtn : findCopyBtn,
        CFG.TRANSCRIBE_WAIT,
        isDoc ? '「导出」按钮（转写完成）' : '「复制」按钮（转写完成）',
        checkDraftFail
      );
      await sleep(400);

      if (!isDoc) {
        const text = getDraftText();
        if (!text || text.length < 20) throw new Error('文稿内容为空（' + text.length + ' 字）');
        logRemote('转写完成，取到文稿 ' + text.length + ' 字，点复制');
        clickEl(doneBtn);
        report({ ok: true, text });
        return;
      }

      logRemote('转写完成，点导出');
      clickEl(doneBtn);
      await waitFor(
        () => findSuccessToast() || (findExportBtn() ? null : 'btn-gone'),
        CFG.TOAST_WAIT, '「已导出至视频所在文件夹」提示', null, 150
      );
      logRemote('已出现导出成功提示');
      report({ ok: true });
    } catch (e) {
      logRemote('失败：' + e.message);
      report({ ok: false, reason: e.message });
    }
  }

  /* ==================== 角色三：目录页 ==================== */

  function isIndexPage() {
    return /^\/disk\/main/.test(location.pathname) && /#\/index/.test(location.hash);
  }

  function getPathFromUrl() {
    const h = location.hash || '';
    const qi = h.indexOf('?');
    if (qi < 0) return '';
    try { return new URLSearchParams(h.slice(qi + 1)).get('path') || ''; } catch (e) { return ''; }
  }

  let running = false;
  let stopped = false;
  let currentMode = 'doc';
  let doneSet = {};
  let failSet = {};
  let stats = { ok: 0, skip: 0, fail: 0, total: 0, handled: 0 };
  let consecutiveFails = 0;
  // 改 hash 连续失败 2 次说明这个页面不认，后面直接走点击方案，别再每次都白等
  let hashNavFails = 0;

  const ui = { root: null, main: null, main2: null, main3: null, status: null };

  // 播放页 / Qwen 页把执行日志回传到这里，合并成一份本轮日志
  chrome.runtime.onMessage.addListener((msg) => {
    if (!logOn || !msg || msg.type !== 'extLog' || !msg.line) return;
    pushLog(msg.line);
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', buildUI);
  } else {
    buildUI();
  }

  function injectStyle() {
    if (document.getElementById('jxt-ext-style')) return;
    const css = `
#jxt-ext-box{position:fixed;right:24px;bottom:130px;z-index:2147483000;width:176px;
  background:rgba(23,32,48,.95);border:1px solid rgba(120,170,255,.35);border-radius:12px;
  padding:10px 12px;box-shadow:0 8px 24px rgba(0,0,0,.35);
  font:13px/1.5 -apple-system,"Microsoft YaHei",sans-serif;color:#e8eeff;user-select:none;display:none}
#jxt-ext-main,#jxt-ext-main2,#jxt-ext-main3{cursor:move;background:linear-gradient(135deg,#2a6df5,#1a4fce);color:#fff;
  border-radius:8px;text-align:center;padding:9px 0;font-weight:600;margin-bottom:6px}
#jxt-ext-main2{background:linear-gradient(135deg,#0f9d8f,#0b7d72)}
#jxt-ext-main3{background:linear-gradient(135deg,#8a5cf5,#5f36c9)}
#jxt-ext-main:hover,#jxt-ext-main2:hover,#jxt-ext-main3:hover{filter:brightness(1.1)}
#jxt-ext-main.is-running,#jxt-ext-main2.is-running,#jxt-ext-main3.is-running{background:linear-gradient(135deg,#e05252,#b62f2f)}
.jxt-ext-disabled{opacity:.45;pointer-events:none}
#jxt-ext-status{margin-top:8px;font-size:12px;color:#9fb3d9;white-space:pre-line;word-break:break-all}
#jxt-ext-tip{margin-top:6px;font-size:11px;color:#6f7f9c}
#jxt-ext-tip span{cursor:pointer;text-decoration:underline}
#jxt-ext-logbar{margin-top:8px;padding-top:8px;border-top:1px solid rgba(120,170,255,.2);
  display:flex;align-items:center;justify-content:space-between;font-size:12px;color:#9fb3d9}
#jxt-ext-logbar label{display:flex;align-items:center;gap:5px;cursor:pointer}
#jxt-ext-logbar input{margin:0;cursor:pointer;accent-color:#2a6df5}
#jxt-ext-log{cursor:pointer;text-decoration:underline;color:#9fb3d9}
#jxt-ext-log:hover{color:#e8eeff}
#jxt-ext-mask{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:2147483100;
  display:flex;align-items:center;justify-content:center}
.jxt-ext-dialog{background:#1b2434;color:#e8eeff;border-radius:12px;padding:18px 20px;
  width:400px;max-height:70vh;overflow:auto;box-shadow:0 16px 40px rgba(0,0,0,.5);
  font:13px/1.7 -apple-system,"Microsoft YaHei",sans-serif}
.jxt-ext-dialog h3{margin:0 0 10px;font-size:15px}
.jxt-ext-dialog ul{margin:8px 0 0;padding-left:18px;color:#ffb4b4}
.jxt-ext-actions{display:flex;gap:10px;justify-content:flex-end;margin-top:14px}
.jxt-ext-actions button{border:none;border-radius:6px;padding:7px 16px;cursor:pointer;font-size:13px}
.jxt-ext-actions .ok{background:#2a6df5;color:#fff}
.jxt-ext-actions .cancel{background:#33405a;color:#cfd9ec}`;
    const s = document.createElement('style');
    s.id = 'jxt-ext-style';
    s.textContent = css;
    (document.head || document.documentElement).appendChild(s);
  }

  function buildUI() {
    if (ui.root) return;
    injectStyle();
    const box = document.createElement('div');
    box.id = 'jxt-ext-box';
    box.innerHTML =
      '<div id="jxt-ext-main">视频转doc</div>' +
      '<div id="jxt-ext-main2">视频转清单体</div>' +
      '<div id="jxt-ext-main3">视频文字汇总</div>' +
      '<div id="jxt-ext-status">就绪</div>' +
      '<div id="jxt-ext-tip">拖动可移动 · <span id="jxt-ext-clear">清空记录</span> · <span id="jxt-ext-last">最近一条</span> · <span id="jxt-ext-md">重选md</span></div>' +
      '<div id="jxt-ext-logbar"><label><input type="checkbox" id="jxt-ext-logsw">记录日志</label><span id="jxt-ext-log">日志</span></div>';
    (document.body || document.documentElement).appendChild(box);
    ui.root = box;
    ui.main = box.querySelector('#jxt-ext-main');
    ui.main2 = box.querySelector('#jxt-ext-main2');
    ui.main3 = box.querySelector('#jxt-ext-main3');
    ui.status = box.querySelector('#jxt-ext-status');

    const pos = loadJSON(CFG.KEY_POS);
    if (typeof pos.left === 'number' && typeof pos.top === 'number') {
      Object.assign(ui.root.style, { left: pos.left + 'px', top: pos.top + 'px', right: 'auto', bottom: 'auto' });
    }

    bindDrag();
    bindClick();
    refreshVisible();
    setInterval(refreshVisible, 1500);
    window.addEventListener('hashchange', refreshVisible);
  }

  function refreshVisible() {
    if (ui.root) ui.root.style.display = isIndexPage() ? 'block' : 'none';
  }

  function bindDrag() {
    let dragging = false, moved = false, offX = 0, offY = 0;
    ui.root.addEventListener('mousedown', (e) => {
      if (e.target !== ui.main && e.target !== ui.main2 && e.target !== ui.main3) return;
      dragging = true; moved = false;
      const r = ui.root.getBoundingClientRect();
      offX = e.clientX - r.left;
      offY = e.clientY - r.top;
      e.preventDefault();
    });
    document.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      moved = true;
      const left = Math.max(0, Math.min(window.innerWidth - 60, e.clientX - offX));
      const top = Math.max(0, Math.min(window.innerHeight - 40, e.clientY - offY));
      Object.assign(ui.root.style, { left: left + 'px', top: top + 'px', right: 'auto', bottom: 'auto' });
    });
    document.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      if (moved) {
        const r = ui.root.getBoundingClientRect();
        saveJSON(CFG.KEY_POS, { left: Math.round(r.left), top: Math.round(r.top) });
      }
      ui._suppressClick = moved;
    });
  }

  function bindClick() {
    ui.main.addEventListener('click', () => {
      if (ui._suppressClick) { ui._suppressClick = false; return; }
      if (running) { stopBatch(); return; }
      runBatch('doc');
    });
    ui.main2.addEventListener('click', () => {
      if (ui._suppressClick) { ui._suppressClick = false; return; }
      if (running) { stopBatch(); return; }
      runBatch('qwen');
    });
    ui.main3.addEventListener('click', () => {
      if (ui._suppressClick) { ui._suppressClick = false; return; }
      if (running) { stopBatch(); return; }
      runBatch('md');
    });
    ui.root.querySelector('#jxt-ext-clear').addEventListener('click', (e) => {
      e.stopPropagation();
      if (running) { toast('运行中不能清空记录'); return; }
      dialog('清空本地运行记录？', '将删除已完成记录与失败清单', [{ label: '取消', value: false }, { label: '确定', value: true, primary: true }])
        .then((ok) => {
          if (!ok) return;
          localStorage.removeItem(CFG.KEY_DONE);
          localStorage.removeItem(CFG.KEY_QWEN_DONE);
          localStorage.removeItem(CFG.KEY_MD_DONE);
          localStorage.removeItem(CFG.KEY_FAIL);
          setStatus('已清空本地记录');
        });
    });

    const lastEl = ui.root.querySelector('#jxt-ext-last');
    if (lastEl) lastEl.addEventListener('click', (e) => {
      e.stopPropagation();
      const last = loadJSON(CFG.KEY_LAST);
      if (!last || !last.chunk) { toast('还没有写入记录'); return; }
      const safe = String(last.chunk).slice(0, 4000)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      dialog('最近一条写入内容 · ' + (last.file || ''),
        '<div style="color:#9fb3d9;margin-bottom:6px">共 ' + (last.size || last.chunk.length) + ' 字' +
        (last.chunk.length > 4000 ? '（以下仅显示前 4000 字）' : '') + '</div>' +
        '<div style="white-space:pre-wrap;max-height:46vh;overflow:auto;font-size:12px;' +
        'background:#141c29;border-radius:6px;padding:10px">' + safe + '</div>',
        [{ label: '关闭', value: true, primary: true }]);
    });

    const mdEl = ui.root.querySelector('#jxt-ext-md');
    if (mdEl) mdEl.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (running) { toast('运行中不能更换文件'); return; }
      mdHandle = null;
      await idbSet('mdHandle', null);
      try {
        await pickMdFile();
        toast('已选用：' + mdName());
      } catch (err) {
        toast(err.message);
      }
    });

    const logSw = ui.root.querySelector('#jxt-ext-logsw');
    if (logSw) {
      logSw.checked = logOn;
      logSw.addEventListener('change', () => {
        logOn = !!logSw.checked;
        try { localStorage.setItem(KEY_LOG_ON, logOn ? '1' : '0'); } catch (e) { /* 忽略 */ }
        toast(logOn ? '日志已开启，下一轮开始记录' : '日志已关闭，仅保留关键提示');
      });
    }

    const logEl = ui.root.querySelector('#jxt-ext-log');
    if (logEl) logEl.addEventListener('click', (e) => {
      e.stopPropagation();
      showLog();
    });
  }

  // 日志只看本轮：批量开始时清空，刷新页面即丢
  function showLog() {
    if (!logs.length) {
      toast(logOn ? '本轮还没有日志' : '日志开关未开启（面板底部勾选「记录日志」）');
      return;
    }
    const text = logs.join('\n');
    const safe = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    dialog('本轮执行日志 · ' + logs.length + ' 条',
      '<pre id="jxt-ext-logpre" style="margin:0;padding:10px;background:#141c29;border-radius:6px;' +
      'max-height:52vh;overflow:auto;font:11px/1.6 Consolas,Menlo,monospace;white-space:pre-wrap;' +
      'word-break:break-all;color:#cfe0ff">' + safe + '</pre>',
      [{ label: '复制', value: 'copy' }, { label: '关闭', value: true, primary: true }])
      .then((v) => {
        if (v !== 'copy') return;
        copyText(text).then((ok) => toast(ok ? '日志已复制到剪贴板' : '复制失败，请手动选中文本'));
      });
    const pre = document.getElementById('jxt-ext-logpre');
    if (pre) pre.scrollTop = pre.scrollHeight;
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* 退回 execCommand */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      (document.body || document.documentElement).appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  const setStatus = (t) => { if (ui.status) ui.status.textContent = t; };

  function setRunningUI(on) {
    const setBtn = (el, label, mode) => {
      if (!el) return;
      el.textContent = on === mode ? '停止' : label;
      el.classList.toggle('is-running', on === mode);
      el.classList.toggle('jxt-ext-disabled', on !== null && on !== mode);
    };
    setBtn(ui.main, '视频转doc', 'doc');
    setBtn(ui.main2, '视频转清单体', 'qwen');
    setBtn(ui.main3, '视频文字汇总', 'md');
  }

  function dialog(title, body, buttons, onPick) {
    return new Promise((resolve) => {
      const mask = document.createElement('div');
      mask.id = 'jxt-ext-mask';
      const box = document.createElement('div');
      box.className = 'jxt-ext-dialog';
      box.innerHTML = '<h3>' + title + '</h3><div>' + body + '</div><div class="jxt-ext-actions"></div>';
      const bar = box.querySelector('.jxt-ext-actions');
      buttons.forEach((b) => {
        const btn = document.createElement('button');
        btn.className = b.primary ? 'ok' : 'cancel';
        btn.textContent = b.label;
        btn.addEventListener('click', () => {
          if (onPick) { try { onPick(box); } catch (e) { /* 忽略 */ } }
          mask.remove();
          resolve(b.value);
        });
        bar.appendChild(btn);
      });
      mask.appendChild(box);
      (document.body || document.documentElement).appendChild(mask);
    });
  }

  /* ---------- 扫描 ---------- */

  function findScrollers() {
    const out = [];
    let el = document.querySelector(SEL.ROW);
    el = el ? el.parentElement : null;
    while (el && el !== document.documentElement) {
      try {
        const st = getComputedStyle(el);
        if (/(auto|scroll)/.test(st.overflowY) && el.scrollHeight > el.clientHeight + 10) out.push(el);
      } catch (e) { /* 忽略 */ }
      el = el.parentElement;
    }
    out.push(document.scrollingElement || document.documentElement);
    return out;
  }

  async function waitListReady(label) {
    await waitFor(
      () => (document.querySelector(SEL.ROW) || document.querySelector(SEL.LIST)) ? true : null,
      25000, (label || '') + ' 文件列表'
    );
    await sleep(600);
  }

  async function scrollLoadAll() {
    let last = -1, stable = 0;
    for (let i = 0; i < 60; i++) {
      const n = document.querySelectorAll(SEL.ROW).length;
      if (n === last) { stable++; if (stable >= 3) break; } else { stable = 0; last = n; }
      findScrollers().forEach((sc) => { try { sc.scrollTop = sc.scrollHeight; } catch (e) { /* 忽略 */ } });
      await sleep(450);
    }
    findScrollers().forEach((sc) => { try { sc.scrollTop = 0; } catch (e) { /* 忽略 */ } });
    await sleep(300);
  }

  function scanRows() {
    const rows = Array.from(document.querySelectorAll(SEL.ROW));
    const videos = [], dirs = [], names = new Set();
    for (const tr of rows) {
      const a = tr.querySelector(SEL.NAME);
      if (!a) continue;
      const name = cleanName(a.textContent);
      if (!name) continue;
      names.add(norm(name));
      const looksLikeFile = /\.[^./]{1,6}$/.test(name);
      if (/文件夹/.test(tr.textContent || '') && !looksLikeFile) { dirs.push(name); continue; }
      if (CFG.VIDEO_EXT.test(name)) videos.push(name);
    }
    return { videos, dirs, names };
  }

  async function scanAll(label) {
    await waitListReady(label);
    await scrollLoadAll();
    return scanRows();
  }

  function findRow(name) {
    const rows = document.querySelectorAll(SEL.ROW);
    for (const tr of rows) {
      const a = tr.querySelector(SEL.NAME);
      if (a && cleanName(a.textContent) === cleanName(name)) return tr;
    }
    return null;
  }

  function hasDoc(fileName, names) {
    return names.has(norm(fileName.replace(/\.[^.]+$/, '') + '.doc'));
  }

  /* ---------- 目录跳转（三种模式共用） ---------- */

  // 只改 hash 的 SPA 跳转：不会整页刷新（刷新会带走正在跑的本轮任务），也不受按钮遮挡影响
  // 其余参数原样保留，path 用 encodeURIComponent（URLSearchParams 会把空格写成 +，百度解析会错）
  function hashWithPath(path) {
    const h = location.hash || '#/index';
    const qi = h.indexOf('?');
    const route = qi >= 0 ? h.slice(0, qi) : h;
    const raw = qi >= 0 ? h.slice(qi + 1) : '';
    const out = [];
    let hasCat = false, hasPath = false;
    (raw ? raw.split('&') : []).forEach((kv) => {
      if (!kv) return;
      const k = kv.split('=')[0];
      if (k === 'path') { out.push('path=' + encodeURIComponent(path)); hasPath = true; return; }
      if (k === 'category') hasCat = true;
      out.push(kv);
    });
    if (!hasPath) out.push('path=' + encodeURIComponent(path));
    if (!hasCat) out.push('category=all');
    return route + '?' + out.join('&');
  }

  function samePath(a, b) {
    return norm(safePath(a)) === norm(safePath(b));
  }

  function parentOf(p) {
    const s = String(p || '').replace(/\/+$/, '');
    const i = s.lastIndexOf('/');
    return i <= 0 ? '' : s.slice(0, i);
  }

  async function waitPath(target, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (samePath(getPathFromUrl(), target)) return true;
      await sleep(200);
    }
    // 后台标签页的定时器可能被节流，退出前再确认一次，避免误判没跳过去
    return samePath(getPathFromUrl(), target);
  }

  // 成功返回落地路径，失败返回空串；落地后等列表重渲染，避免读到上一个目录的行
  // 根目录路径本身是空串，成功时返回 '/' 以便调用方用真值判断
  async function gotoPath(target) {
    if (samePath(getPathFromUrl(), target)) return getPathFromUrl() || '/';
    if (hashNavFails >= 2) return '';
    try { location.hash = hashWithPath(target); } catch (e) { /* 忽略 */ }
    if (!(await waitPath(target, 5000))) {
      hashNavFails++;
      return '';
    }
    hashNavFails = 0;
    try { await waitListReady('目录 ' + (target || '/')); } catch (e) { /* 列表还没出来，交给上层判断 */ }
    await sleep(800);
    return getPathFromUrl() || '/';
  }

  // 列表是虚拟滚动的，目标行没渲染出来时边滚边找，不能直接判超时
  function listScroller() {
    return findScrollers()[0] || document.scrollingElement || document.documentElement;
  }

  async function findRowByScroll(name, timeout) {
    const end = Date.now() + timeout;
    const sc = listScroller();
    try { sc.scrollTop = 0; } catch (e) { /* 忽略 */ }
    await sleep(200);
    while (Date.now() < end) {
      const row = findRow(name);
      if (row) return row;
      let atBottom = true;
      try {
        atBottom = sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 8;
        sc.scrollTop = sc.scrollTop + Math.max(240, Math.round(sc.clientHeight * 0.8));
      } catch (e) { /* 忽略 */ }
      if (atBottom) break;
      await sleep(300);
    }
    return findRow(name);
  }

  // 反复「等一会儿再滚一遍」，应对列表重渲染期间的短暂空档
  async function waitRowAnywhere(name, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const row = await findRowByScroll(name, Math.min(6000, Math.max(1200, end - Date.now())));
      if (row) return row;
      await sleep(300);
    }
    return findRow(name);
  }

  // 面包屑里出现目标目录名，才算视图真的切过去了（改 hash 可能只是地址栏变了）
  async function waitCrumb(name, timeout) {
    const key = norm(cleanName(name)).slice(0, 12);
    const hit = () => Array.from(document.querySelectorAll(SEL.CRUMB))
      .some((el) => el.getClientRects().length && norm(el.textContent || '').indexOf(key) >= 0);
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (hit()) return true;
      await sleep(250);
    }
    return hit();
  }

  async function enterDir(name) {
    const target = safePath(getPathFromUrl()) + '/' + cleanName(name);
    // 先按真实双击进入；行没渲染出来就边滚边找，而不是直接空等 20 秒
    const row = findRow(name) || (await findRowByScroll(name, 15000));
    if (row) {
      try { (row.querySelector(SEL.NAME) || row).scrollIntoView({ block: 'center' }); } catch (e) { /* 忽略 */ }
      await sleep(250);
      // 虚拟列表滚动后行节点可能被重建，点击前重新取一次
      const fresh = findRow(name) || row;
      await dblClickEl(fresh.querySelector(SEL.NAME) || fresh);
      if (await waitPath(target, 15000)) { await sleep(1000); return getPathFromUrl(); }
      logLine('双击进入未生效，改用路径跳转：' + name);
    } else {
      logLine('列表里没找到文件夹行，改用路径跳转：' + name);
    }
    // 兜底：直接按路径跳；再用面包屑确认视图真的进去了，避免扫到父目录的内容
    if (!(await gotoPath(target))) {
      throw new Error('进入文件夹失败：' + name + '（当前 ' + (getPathFromUrl() || '/') + '）');
    }
    if (!(await waitCrumb(name, 8000))) {
      throw new Error('进入文件夹后视图未切换：' + name);
    }
    await sleep(800);
    return getPathFromUrl();
  }

  async function goUp(target, viaDir) {
    const before = getPathFromUrl();
    const dest = typeof target === 'string' ? target : parentOf(before);
    // hash 可能只改了地址栏、视图没动，所以除路径外还要确认来源文件夹重新出现在列表里
    const confirm = async () => {
      if (!samePath(getPathFromUrl(), dest)) return false;
      if (!viaDir) return true;
      return !!(await waitRowAnywhere(viaDir, 8000));
    };

    if (samePath(before, dest) && (await confirm())) return getPathFromUrl();

    // 1) 直接改 hash：最稳，且不依赖「返回上一级」节点是否真的可点
    await gotoPath(dest);
    if (await confirm()) return getPathFromUrl();

    // 2) 退回点「返回上一级」：先点标题节点，再点它所在的按钮
    const back = Array.from(document.querySelectorAll(SEL.CRUMB))
      .filter((el) => (el.textContent || '').trim() === '返回上一级' && el.getClientRects().length)[0];
    if (back) {
      clickEl(back);
      if (await waitPath(dest, 3000) && (await confirm())) return getPathFromUrl();
      const btn = back.closest('button');
      if (btn && btn !== back) {
        clickEl(btn);
        if (await waitPath(dest, 5000) && (await confirm())) return getPathFromUrl();
      }
    }

    // 3) 点面包屑里的上级目录名
    const seg = String(dest || '').replace(/\/+$/, '').split('/').pop();
    if (seg) {
      const item = Array.from(document.querySelectorAll(SEL.CRUMB))
        .filter((el) => (el.textContent || '').trim() === seg && el.getClientRects().length)[0];
      if (item) {
        clickEl(item);
        if (await waitPath(dest, 5000) && (await confirm())) return getPathFromUrl();
      }
    }

    throw new Error('返回上级失败，仍停在 ' + (getPathFromUrl() || '/'));
  }

  /* ---------- 批量调度 ---------- */

  let abortTask = null;

  function stopBatch() {
    if (!running) return;
    stopped = true;
    logLine('用户点击停止');
    setStatus('正在停止…');
    // 打断当前正在等待的任务，否则要等播放页超时才退出
    if (abortTask) { try { abortTask(); } catch (e) { /* 忽略 */ } }
    sendMsg({ type: 'stopVideo' });
    // Qwen 页此时可能还在生成：让它立刻作废任务，否则残留任务会串到下一轮
    sendMsg({ type: 'qwenCancel' });
  }

  function progressText(current) {
    return stats.handled + '/' + stats.total + ' · 成功 ' + stats.ok + ' 跳过 ' + stats.skip + ' 失败 ' + stats.fail +
      (current ? '\n当前：' + current : '');
  }

  const isSkipped = (dirPath, name, names) =>
    (currentMode === 'doc' && hasDoc(name, names)) || !!doneSet[dirPath + '|' + name];

  // 确认框里可勾选「只处理 mp4/mov」，其他容器格式百度网盘多半无法在线播放
  let onlySafeExt = true;
  const wantVideo = (n) => (!onlySafeExt || CFG.SAFE_EXT.test(n));

  // 两种模式共用的成功记账
  function markItemDone(key) {
    stats.ok++; stats.handled++; consecutiveFails = 0;
    doneSet[key] = Date.now();
    saveJSON(doneKey(), doneSet);
    if (failSet[key]) { delete failSet[key]; saveJSON(CFG.KEY_FAIL, failSet); }
    logLine('完成：' + String(key).split('|').pop());
    setStatus(progressText(''));
  }

  const doneKey = () =>
    currentMode === 'qwen' ? CFG.KEY_QWEN_DONE : (currentMode === 'md' ? CFG.KEY_MD_DONE : CFG.KEY_DONE);

  function buildVideoUrl(fullPath, taskId) {
    return location.origin + '/pfile/video?path=' + encodeURIComponent(fullPath) +
      '&theme=light&view_from=personal_file&from=home&jxt_task=' + encodeURIComponent(taskId) +
      '&jxt_mode=' + currentMode + (logOn ? '&jxt_log=1' : '');
  }

  // 统一「发消息 → 等指定回包」：超时、停止、发送失败共用一套逻辑
  function waitReply(taskId, types, timeout, label, send, onStage) {
    return new Promise((resolve) => {
      let settled = false;
      let abort = null;
      const finish = (res) => {
        if (settled) return;
        settled = true;
        if (abortTask === abort) abortTask = null;
        chrome.runtime.onMessage.removeListener(onMsg);
        clearTimeout(timer);
        resolve(res);
      };
      const onMsg = (msg) => {
        if (!msg || msg.taskId !== taskId) return;
        if (msg.type === 'qwenProgress') {
          if (onStage) onStage(msg.stage || '');
          return;
        }
        if (types.indexOf(msg.type) < 0) return;
        finish({ ok: !!msg.ok, reason: msg.reason || '', text: msg.text || '' });
      };
      chrome.runtime.onMessage.addListener(onMsg);
      const timer = setTimeout(() => finish({ ok: false, reason: '等待' + label + '超时' }), timeout);
      abort = () => finish({ ok: false, reason: '已停止' });
      abortTask = abort;
      try {
        const p = send();
        if (p && typeof p.then === 'function') {
          // 后台投递失败会返回 {ok:false}，不消费响应就会一直挂着
          p.then((res) => {
            if (!res || !res.ok) finish({ ok: false, reason: (res && res.reason) || ('无法连接' + label) });
          }).catch((err) => {
            finish({ ok: false, reason: '无法连接' + label + '：' + ((err && err.message) || '') });
          });
        }
      } catch (e) {
        finish({ ok: false, reason: '无法连接' + label });
      }
    });
  }

  // 打开视频标签页并等它回报结果
  const runVideoTask = (url, taskId) =>
    waitReply(taskId, ['videoDone'], 1400000, '播放页',
      () => chrome.runtime.sendMessage({ type: 'openVideo', url, taskId }));

  // 把文本交给 Qwen 并等它回答完成
  // deadline：旧轮次积压的请求在后台排队久了会晚到，投递前过期即丢弃，避免和新任务抢输入框
  const runQwenTask = (text, taskId, onStage) =>
    waitReply(taskId, ['qwenDone'], CFG.QWEN_WAIT + 180000, 'Qwen 标签页',
      () => chrome.runtime.sendMessage({ type: 'askQwen', taskId, text, log: logOn, deadline: Date.now() + 90000 }),
      onStage);

  // 长任务没有进度回调时，用计时器证明流程仍在推进
  function startQwenStatus(fileName, len, initial) {
    const t0 = Date.now();
    let stage = initial || '投递中';
    const render = () => {
      setStatus('已取稿 ' + len + ' 字，' + stage + '（' + Math.round((Date.now() - t0) / 1000) + 's）\n' + fileName);
    };
    render();
    const h = setInterval(render, 1000);
    return {
      setStage: (s) => { if (s) stage = s; render(); },
      stop: () => clearInterval(h),
    };
  }

  /* ---------- md 落盘（File System Access API） ---------- */

  let mdHandle = null;

  const mdName = () => { try { return mdHandle ? mdHandle.name : ''; } catch (e) { return ''; } };

  // 文件句柄存在 IndexedDB 里，下次直接复用，不再弹保存框
  function idbOpen() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('jxt_ext', 1);
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv'); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function idbGet(key) {
    try {
      const db = await idbOpen();
      return await new Promise((resolve) => {
        const r = db.transaction('kv', 'readonly').objectStore('kv').get(key);
        r.onsuccess = () => resolve(r.result || null);
        r.onerror = () => resolve(null);
      });
    } catch (e) { return null; }
  }
  async function idbSet(key, val) {
    try {
      const db = await idbOpen();
      await new Promise((resolve) => {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(val, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch (e) { /* 忽略 */ }
  }

  // 已有 md 文件就直接追加；只有拿不到可用句柄时才弹保存框
  async function pickMdFile() {
    if (mdHandle) return mdHandle;

    const saved = await idbGet('mdHandle');
    if (saved && typeof saved.queryPermission === 'function') {
      let perm = 'prompt';
      try { perm = await saved.queryPermission({ mode: 'readwrite' }); } catch (e) { perm = 'prompt'; }
      if (perm !== 'granted') {
        // 批量开始仍是用户手势，可以静默续授权（只弹浏览器权限条，不弹文件框）
        try { perm = await saved.requestPermission({ mode: 'readwrite' }); } catch (e) { perm = 'denied'; }
      }
      if (perm === 'granted') {
        try {
          await saved.getFile(); // 文件被删/改名时这里会抛错，转去重新选择
          mdHandle = saved;
          return mdHandle;
        } catch (e) { /* 落回选择器 */ }
      }
    }

    if (typeof window.showSaveFilePicker !== 'function') {
      throw new Error('当前浏览器不支持文件选择器（需 Chrome 86+）');
    }
    try {
      mdHandle = await window.showSaveFilePicker({
        suggestedName: 'qwen-清单体.md',
        types: [{ description: 'Markdown 文件', accept: { 'text/markdown': ['.md'] } }],
      });
    } catch (e) {
      if (e && e.name === 'AbortError') throw new Error('已取消选择 md 文件');
      throw new Error('无法打开 md 文件选择器：' + ((e && e.message) || ''));
    }
    await idbSet('mdHandle', mdHandle);
    return mdHandle;
  }

  let lastWrittenSize = 0;

  async function appendMd(text, expect) {
    const h = await pickMdFile();
    let perm = 'granted';
    try { perm = await h.queryPermission({ mode: 'readwrite' }); } catch (e) { /* 老版本无此方法 */ }
    if (perm !== 'granted') {
      try { perm = await h.requestPermission({ mode: 'readwrite' }); } catch (e) { /* 需用户手势 */ }
    }
    if (perm !== 'granted') throw new Error('md 文件写入权限已失效，请重新开始批量并重新选择文件');

    const before = (await h.getFile()).size;
    if (lastWrittenSize && before < lastWrittenSize) {
      throw new Error('文件被外部改写（' + lastWrittenSize + ' → ' + before + ' 字节），请关闭编辑器中该文件');
    }

    // 显式指定写入位置，确保是追加而不是从 0 覆盖
    const w = await h.createWritable({ keepExistingData: true });
    try {
      await w.write({ type: 'write', position: before, data: text });
    } finally {
      await w.close();
    }

    const afterFile = await h.getFile();
    lastWrittenSize = afterFile.size;
    if (afterFile.size <= before) {
      throw new Error('追加未生效（' + before + ' → ' + afterFile.size + ' 字节）');
    }

    // 回读文件尾部，确认标题与正文结尾都真的落盘
    const windowBytes = Math.min(afterFile.size, Math.max(4000, text.length * 4 + 2000));
    const tail = await afterFile.slice(afterFile.size - windowBytes).text();
    if (expect && expect.heading && tail.indexOf(expect.heading) < 0) {
      throw new Error('落盘校验失败：文件尾部找不到标题 ' + expect.heading);
    }
    if (expect && expect.tailProbe && tail.indexOf(expect.tailProbe) < 0) {
      throw new Error('落盘校验失败：文件尾部找不到正文结尾片段');
    }
  }

  // 目录路径规范化：防重复编码、NBSP 还原、补前导斜杠、去尾部斜杠
  function safePath(p) {
    let s = String(p || '');
    try { if (/%[0-9A-Fa-f]{2}/.test(s)) s = decodeURIComponent(s); } catch (e) { /* 忽略 */ }
    if (s.charAt(0) !== '/') s = '/' + s;
    s = s.split('/').map(cleanName).join('/');
    return s.replace(/\/+$/, '');
  }

  async function handleVideo(dirPath, fileName, names) {
    const key = dirPath + '|' + fileName;
    // 文件名里的 NBSP 必须换成普通空格，否则 URL 编码成 %C2%A0，百度直接报「视频不存在」
    const fullPath = safePath(dirPath) + '/' + cleanName(fileName);

    setStatus(progressText(fileName));
    logLine('开始：' + fullPath);

    // 列表里被 CSS 截断的文件名拼不出真实路径，直接判失败而不是打开错路径
    if (/…$/.test(fileName) || /\.{3}$/.test(fileName)) {
      stats.fail++; stats.handled++;
      failSet[key] = { reason: '列表中的文件名被截断，无法拼出完整路径', url: fullPath, time: Date.now() };
      saveJSON(CFG.KEY_FAIL, failSet);
      logLine('失败：文件名被截断 ' + fileName);
      setStatus(progressText(''));
      return;
    }

    if (isSkipped(dirPath, fileName, names)) {
      stats.skip++;
      stats.handled++;
      logLine('跳过（已有记录）：' + fileName);
      setStatus(progressText(''));
      return;
    }

    let lastReason = '';
    let lastUrl = '';
    for (let attempt = 0; attempt <= CFG.RETRY; attempt++) {
      if (stopped) return;

      const taskId = uid();
      const url = buildVideoUrl(fullPath, taskId);
      lastUrl = url;
      logLine('第 ' + (attempt + 1) + ' 次打开播放页');
      const res = await runVideoTask(url, taskId);

      if (res.ok) {
        if (currentMode === 'doc') {
          markItemDone(key);
          return;
        }

        const text = String(res.text || '');
        if (!text) {
          lastReason = '未取到文稿文本';
        } else if (currentMode === 'md') {
          // 文稿原文直接落盘，跳过 Qwen
          const body = text.trim();
          const chunk = '# ' + fileName + '\n\n' + body + '\n\n---\n\n';
          saveJSON(CFG.KEY_LAST, { file: fileName, time: Date.now(), size: chunk.length, chunk: chunk.slice(0, 200000) });
          setStatus('写入 md：' + fileName + '\n预览：' + body.slice(0, 60).replace(/\s+/g, ' '));
          logLine('文稿 ' + text.length + ' 字，写入 md ' + chunk.length + ' 字');
          try {
            await appendMd(chunk, { heading: '# ' + fileName, tailProbe: body.slice(-40) });
          } catch (e) {
            lastReason = '写入 md 失败：' + e.message;
            logLine('写入 md 失败：' + e.message);
            break;
          }
          markItemDone(key);
          return;
        } else {
          logLine('已取稿 ' + text.length + ' 字，投递 Qwen');
          const ticker = startQwenStatus(fileName, text.length);
          let q;
          let stageAt = 0;
          try {
            q = await runQwenTask(text, taskId + '_q', (stage) => {
              ticker.setStage(stage);
              // 步骤明细由 Qwen 页自己记，这里只留心跳（30 秒一条），避免同一事件记两遍
              if (!/生成中/.test(stage)) return;
              if (Date.now() - stageAt < 30000) return;
              stageAt = Date.now();
              logLine('Qwen：' + stage);
            });
          } finally {
            ticker.stop();
          }
          if (!q.ok) {
            lastReason = 'Qwen：' + (q.reason || '未知错误');
            logLine('失败：' + lastReason);
          } else {
            const answer = String(q.text || '').trim();
            if (!answer) {
              lastReason = 'Qwen 未取到回答正文';
              logLine('失败：Qwen 未取到回答正文');
              break;
            }
            // 回答过短：多半抓错了块或被旧任务干扰，判失败让外层重跑（不写进 md）
            const needLen = Math.max(200, Math.round(text.length * 0.05));
            if (answer.length < needLen) {
              lastReason = 'Qwen 回答过短（' + answer.length + ' 字 / 文稿 ' + text.length + ' 字，疑似截断）';
              logLine('失败：' + lastReason);
            } else {
              const chunk = '# ' + fileName + '\n\n' + answer + '\n\n---\n\n';
              // 留档：写入前把本条内容存下来，便于「最近一条」核对
              saveJSON(CFG.KEY_LAST, { file: fileName, time: Date.now(), size: chunk.length, chunk: chunk.slice(0, 200000) });
              setStatus('写入 md：' + fileName + '\n预览：' + answer.slice(0, 60).replace(/\s+/g, ' '));
              logLine('Qwen 回答 ' + answer.length + ' 字，写入 md ' + chunk.length + ' 字');
              try {
                await appendMd(chunk, { heading: '# ' + fileName, tailProbe: answer.slice(-40) });
              } catch (e) {
                // 写盘失败不重跑整条链（转写代价太高），直接记为失败
                lastReason = '写入 md 失败：' + e.message;
                logLine('写入 md 失败：' + e.message);
                break;
              }
              markItemDone(key);
              return;
            }
          }
        }
      } else {
        lastReason = res.reason || '未知错误';
        logLine('播放页失败：' + lastReason);
      }

      if (stopped) return;
      if (attempt < CFG.RETRY) {
        logLine('重试第 ' + (attempt + 1) + ' 次：' + lastReason);
        toast('重试第 ' + (attempt + 1) + ' 次：' + fileName + '\n原因：' + lastReason + '\n' + fullPath);
        await sleep(1500);
      }
    }

    stats.fail++; stats.handled++; consecutiveFails++;
    failSet[key] = { reason: lastReason || '未知', url: fullPath, openUrl: lastUrl, time: Date.now() };
    saveJSON(CFG.KEY_FAIL, failSet);
    logLine('失败：' + fileName + ' · ' + (lastReason || '未知'));
    toast('失败：' + fileName + '\n' + lastReason + '\n' + fullPath);
    setStatus(progressText(''));

    if (consecutiveFails >= 3) {
      stopped = true;
      logLine('连续失败 ' + consecutiveFails + ' 个，自动暂停');
      toast('连续失败 ' + consecutiveFails + ' 个，已自动暂停\n最后原因：' + lastReason);
    } else if (consecutiveFails >= 2) {
      toast('连续失败，等待 8 秒\n原因：' + lastReason);
      await sleep(8000);
    }
  }

  async function runBatch(mode) {
    if (running) return;
    currentMode = mode === 'qwen' ? 'qwen' : (mode === 'md' ? 'md' : 'doc');

    // 文件选择器必须落在点击的用户手势内，等扫描完再调会被浏览器拒绝
    if (currentMode !== 'doc' && !mdHandle) {
      try {
        await pickMdFile();
      } catch (e) {
        toast(e.message);
        setStatus('已取消');
        return;
      }
    }

    running = true;
    stopped = false;
    stats = { ok: 0, skip: 0, fail: 0, total: 0, handled: 0 };
    consecutiveFails = 0;
    // 只保留本轮：每次批量开始清空上一轮日志
    logs = [];
    logLine('===== 本轮开始 · ' + ({ doc: '视频转doc', qwen: '视频转清单体', md: '视频文字汇总' }[currentMode] || currentMode) + ' =====');
    // 上一轮若残留 Qwen 任务（已停止/页面刷新过），先作废，避免它和新任务抢输入框
    sendMsg({ type: 'qwenCancel' });
    setRunningUI(currentMode);
    setStatus('正在扫描目录…');

    try {
      const startPath = getPathFromUrl();
      if (!startPath) throw new Error('无法识别当前目录路径');

      doneSet = loadJSON(doneKey());
      failSet = loadJSON(CFG.KEY_FAIL);

      const snap = await scanAll('当前目录');
      const unsupported = snap.videos.filter((n) => !CFG.SAFE_EXT.test(n));
      const pending = snap.videos.filter((n) => !isSkipped(startPath, n, snap.names));
      const skipNow = snap.videos.length - pending.length;

      const info =
        '<div>目录：<b>' + startPath + '</b></div>' +
        '<div>视频：<b>' + snap.videos.length + '</b> 个，跳过：<b>' + skipNow + '</b> 个</div>' +
        '<div>子文件夹：<b>' + snap.dirs.length + '</b> 个（向下 1 层）</div>' +
        '<div style="margin-top:8px;color:#9fb3d9">本次将处理约 <b>' + pending.length + '</b> 个视频</div>' +
        (unsupported.length
          ? '<div style="margin-top:6px;color:#ffb4b4">其中 <b>' + unsupported.length +
            '</b> 个非 mp4/mov（' + unsupported.slice(0, 3).join('、') + (unsupported.length > 3 ? ' 等' : '') +
            '），百度网盘多半无法在线播放，也就没有「文稿」</div>'
          : '') +
        '<label style="display:block;margin-top:10px;cursor:pointer;color:#cfd9ec">' +
        '<input type="checkbox" id="jxt-ext-onlysafe" checked> 只处理 mp4/mov（跳过其他格式）</label>' +
        (currentMode !== 'doc'
          ? (currentMode === 'qwen' ? '<div style="margin-top:6px;color:#ffd08a">扩展会自动复用已打开的 Qwen 标签页</div>' : '') +
            '<div style="margin-top:4px;color:#9fb3d9">写入 md：<b>' + mdName() + '</b>（逐条追加）</div>'
          : '');

      const titleMap = { doc: '开始批量转文稿', qwen: '开始批量转清单体', md: '开始批量转 MD' };
      const go = await dialog(titleMap[currentMode] || titleMap.doc, info,
        [{ label: '取消', value: false }, { label: '开始', value: true, primary: true }],
        (box) => {
          const cb = box.querySelector('#jxt-ext-onlysafe');
          onlySafeExt = !!(cb && cb.checked);
        });
      if (!go) { setStatus('已取消'); return; }

      logLine('目录：' + startPath + ' · 视频 ' + snap.videos.length + ' · 子目录 ' + snap.dirs.length +
        ' · 待处理 ' + pending.length + ' · 只处理 mp4/mov：' + (onlySafeExt ? '是' : '否') +
        (currentMode !== 'doc' ? ' · 写入 ' + mdName() : ''));

      const firstList = snap.videos.filter(wantVideo);
      stats.total = firstList.length;
      for (const name of firstList) {
        if (stopped) break;
        await handleVideo(startPath, name, snap.names);
      }

      for (const dir of snap.dirs) {
        if (stopped) break;
        let entered = false;
        try {
          setStatus(progressText('进入子文件夹 ' + dir));
          logLine('进入子目录：' + dir);
          // 名字被截断的目录拼不出真实路径，路径跳转兜底会跳到错地方，直接跳过
          if (/…$/.test(dir) || /\.{3}$/.test(dir)) {
            throw new Error('子目录名在列表中被截断，无法拼出完整路径');
          }
          // 上一轮没退回成功的话，先兜回本轮根目录，否则后面每个子目录都会白等一轮超时
          if (!samePath(getPathFromUrl(), startPath)) {
            logLine('当前不在根目录（' + (getPathFromUrl() || '/') + '），先重新定位');
            if (!(await gotoPath(startPath))) {
              throw new Error('无法回到目录 ' + startPath + '（当前 ' + (getPathFromUrl() || '/') + '）');
            }
          }
          const subPath = await enterDir(dir);
          entered = true;
          const sub = await scanAll('子目录 ' + dir);
          const subList = sub.videos.filter(wantVideo);
          stats.total += subList.length;
          logLine('子目录 ' + dir + '：视频 ' + sub.videos.length + ' · 待处理 ' + subList.length);
          for (const name of subList) {
            if (stopped) break;
            await handleVideo(subPath, name, sub.names);
          }
        } catch (e) {
          stats.fail++;
          failSet[dir + '|（子目录）'] = { reason: e.message, time: Date.now() };
          saveJSON(CFG.KEY_FAIL, failSet);
          logLine('子目录失败：' + dir + ' · ' + e.message);
          toast('子文件夹失败：' + dir + '\n' + e.message);
        } finally {
          if (entered && !stopped) {
            try {
              await goUp(startPath, dir);
            } catch (e) {
              // 退不回去就别再试剩下的子目录，否则每个都要白等一整轮超时
              logLine('返回上级失败：' + e.message + '，停止后续子目录');
              toast('返回上级失败：' + e.message + '\n已停止后续子目录');
              stopped = true;
            }
          }
        }
      }

      finish(stopped ? '已停止' : '已完成');
    } catch (e) {
      logLine('中断：' + e.message);
      toast('批量任务中断：' + e.message);
      setStatus('已中断：' + e.message);
    } finally {
      running = false;
      setRunningUI(null);
      // 整个批量期间留在 Qwen 页，结束时切回网盘页
      if (currentMode === 'qwen') sendMsg({ type: 'restoreTab' });
      sendMsg({ type: 'stopVideo' }); // 收尾：关掉复用的播放页标签
    }
  }

  function finish(prefix) {
    const fails = Object.keys(failSet);
    const msg = prefix + '：成功 ' + stats.ok + ' · 跳过 ' + stats.skip + ' · 失败 ' + stats.fail;
    logLine('===== 本轮结束 · ' + msg + ' =====');
    setStatus(msg + (fails.length ? '\n本地失败记录 ' + fails.length + ' 条，重跑自动补跑' : '') +
      (logOn ? '\n日志 ' + logs.length + ' 条，点【日志】查看' : ''));
    toast(msg);

    if (fails.length) {
      const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const list = fails.slice(0, 20).map((k) => {
        const item = failSet[k] || {};
        const name = k.split('|').slice(-1)[0];
        return '<li>' + esc(name) +
          (item.reason ? '　<span style="color:#9fb3d9">' + esc(item.reason) + '</span>' : '') +
          (item.url ? '<br><span style="color:#6f7f9c;word-break:break-all">路径：' + esc(item.url) + '</span>' : '') +
          (item.openUrl ? '<br><span style="color:#55627a;word-break:break-all;font-size:11px">URL：' + esc(item.openUrl) + '</span>' : '') +
          '</li>';
      }).join('');
      dialog(msg + '（失败清单）', '<ul>' + list + '</ul>', [{ label: '知道了', value: true, primary: true }]);
    }
  }
})();
