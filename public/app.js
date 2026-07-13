const state = {
  currentView: 'overview',
  status: null,
  settings: null,
  groups: [],
  messages: [],
  recalls: [],
  logs: [],
  messagePage: 0,
  messageTotal: 0,
  pageSize: 50
};

const viewMeta = {
  overview: ['实时态势', '审核总览'],
  groups: ['MONITORED GROUPS', '监管群聊'],
  messages: ['MESSAGE ARCHIVE', '消息记录'],
  recalls: ['RECALL AUDIT', '撤回记录'],
  model: ['LOCAL INFERENCE', '模型与提示词'],
  source: ['CONNECTION', '消息接入']
};

document.querySelectorAll('.nav-item').forEach((button) => {
  button.addEventListener('click', () => goView(button.dataset.view));
});
document.querySelectorAll('[data-go]').forEach((button) => button.addEventListener('click', () => goView(button.dataset.go)));
document.getElementById('mobile-menu').addEventListener('click', () => document.querySelector('.sidebar').classList.toggle('open'));
document.getElementById('refresh-page').addEventListener('click', () => refreshView(state.currentView, true));
document.getElementById('theme-toggle').addEventListener('click', toggleTheme);
document.getElementById('refresh-groups').addEventListener('click', refreshGroups);
document.getElementById('apply-message-filter').addEventListener('click', () => { state.messagePage = 0; loadMessages(); });
document.getElementById('message-search').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') { state.messagePage = 0; loadMessages(); }
});
document.getElementById('model-form').addEventListener('submit', saveModelSettings);
document.getElementById('prompt-form').addEventListener('submit', savePrompt);
document.getElementById('source-form').addEventListener('submit', saveSource);
document.getElementById('run-model-test').addEventListener('click', testModel);
document.getElementById('reconnect-napcat').addEventListener('click', reconnectNapcat);
document.getElementById('prompt-input').addEventListener('input', updatePromptCount);
document.getElementById('dialog-close').addEventListener('click', () => document.getElementById('message-dialog').close());
document.getElementById('message-dialog').addEventListener('click', (event) => {
  if (event.target === event.currentTarget) event.currentTarget.close();
});

document.getElementById('group-grid').addEventListener('change', async (event) => {
  const input = event.target.closest('input[data-group]');
  if (!input) return;
  input.disabled = true;
  const group = state.groups.find((item) => item.group_id === input.dataset.group);
  try {
    await api(`/api/groups/${encodeURIComponent(input.dataset.group)}`, {
      method: 'PUT', body: { monitored: input.checked, auto_recall: group?.auto_recall !== false, group_name: group?.group_name || '' }
    });
    toast(input.checked ? '已启用该群监管' : '已停止该群监管', 'success');
    await Promise.all([loadGroups(), loadStatus()]);
  } catch (error) {
    input.checked = !input.checked;
    toast(error.message, 'error');
  } finally {
    input.disabled = false;
  }
});

async function api(url, options = {}) {
  const request = { ...options, headers: { ...(options.headers || {}) } };
  if (options.body !== undefined) {
    request.headers['Content-Type'] = 'application/json';
    request.body = JSON.stringify(options.body);
  }
  const response = await fetch(url, request);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `请求失败 HTTP ${response.status}`);
  return payload;
}

function goView(view) {
  if (!viewMeta[view]) return;
  state.currentView = view;
  document.querySelectorAll('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.view === view));
  document.querySelectorAll('.view').forEach((item) => item.classList.toggle('active', item.id === `view-${view}`));
  document.getElementById('page-eyebrow').textContent = viewMeta[view][0];
  document.getElementById('page-title').textContent = viewMeta[view][1];
  document.querySelector('.sidebar').classList.remove('open');
  refreshView(view);
}

async function refreshView(view, notify = false) {
  try {
    if (view === 'overview') await Promise.all([loadStatus(), loadLogs(), loadRecentMessages()]);
    if (view === 'groups') await loadGroups();
    if (view === 'messages') await loadMessages();
    if (view === 'recalls') await loadRecalls();
    if (view === 'model' || view === 'source') await Promise.all([loadSettings(), loadStatus()]);
    if (notify) toast('页面数据已刷新', 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function loadStatus() {
  state.status = await api('/api/status');
  const { napcat, model, stats } = state.status;
  setChip('model-chip', Boolean(model?.ok), model?.ok ? 'Gemma 已就绪' : (model?.error || '模型不可用'));
  setChip('napcat-chip', napcat?.state === 'connected', napcatLabel(napcat?.state));
  const allOk = model?.ok && napcat?.state === 'connected';
  const dot = document.getElementById('sidebar-dot');
  dot.className = `pulse-dot ${allOk ? 'ok' : 'bad'}`;
  document.getElementById('sidebar-status').textContent = allOk ? '系统运行正常' : '部分服务异常';
  document.getElementById('sidebar-detail').textContent = allOk ? '模型与消息源在线' : '请查看接入状态';
  document.getElementById('metric-today').textContent = number(stats?.today?.total);
  document.getElementById('metric-recalled').textContent = number(stats?.today?.recalled);
  document.getElementById('metric-latency').textContent = stats?.avg_latency_ms ? `${stats.avg_latency_ms}ms` : '—';
  document.getElementById('metric-groups').textContent = number(stats?.monitored_groups);
  const rate = stats?.today?.total ? Math.round((stats.today.recalled || 0) / stats.today.total * 100) : 0;
  document.getElementById('metric-recall-rate').textContent = `${rate}% 今日撤回率`;
  document.getElementById('nav-group-count').textContent = stats?.monitored_groups || 0;
  document.getElementById('nav-recall-count').textContent = stats?.recalled || 0;
  renderCategories(stats?.categories || []);
  renderConnection(napcat);
}

function setChip(id, ok, text) {
  const chip = document.getElementById(id);
  chip.classList.toggle('ok', ok);
  chip.classList.toggle('bad', !ok);
  chip.querySelector('strong').textContent = text;
  chip.title = text;
}

function renderCategories(categories) {
  const element = document.getElementById('category-chart');
  if (!categories.length) {
    element.innerHTML = '<div class="empty-state compact">尚无撤回记录</div>';
    return;
  }
  const max = Math.max(...categories.map((item) => item.count));
  element.innerHTML = categories.slice(0, 7).map((item) => `
    <div class="category-row"><label>${escapeHtml(item.category || '未分类')}</label><b>${item.count}</b>
      <div class="category-track"><i style="width:${Math.max(6, item.count / max * 100)}%"></i></div>
    </div>`).join('');
}

async function loadLogs() {
  const payload = await api('/api/logs?limit=80');
  state.logs = payload.items;
  renderLogs();
}

function renderLogs() {
  const element = document.getElementById('activity-list');
  if (!state.logs.length) {
    element.innerHTML = '<div class="empty-state compact">暂无运行日志</div>';
    return;
  }
  element.innerHTML = state.logs.slice(0, 35).map(logHtml).join('');
}

function logHtml(log) {
  const icon = { success: '✓', error: '!', warn: '△', info: '·' }[log.level] || '·';
  const detail = log.details?.preview || log.details?.category || log.details?.error || detailSummary(log.details);
  return `<div class="activity-item ${escapeHtml(log.level)}"><span class="activity-icon">${icon}</span><div><strong>${escapeHtml(log.message)}</strong><p>${escapeHtml(detail || log.kind)}</p></div><time>${formatTime(log.created_at, true)}</time></div>`;
}

async function loadRecentMessages() {
  const payload = await api('/api/messages?limit=7');
  state.messages = payload.items;
  document.getElementById('recent-messages').innerHTML = messageTableHtml(payload.items, false);
  bindMessageRows(document.getElementById('recent-messages'));
}

async function loadGroups() {
  const payload = await api('/api/groups');
  state.groups = payload.items;
  renderGroups();
  fillGroupFilters();
}

function renderGroups() {
  const element = document.getElementById('group-grid');
  const monitored = state.groups.filter((group) => group.monitored).length;
  document.getElementById('group-summary').textContent = state.groups.length
    ? `已发现 ${state.groups.length} 个群聊，其中 ${monitored} 个正在监管。`
    : '尚未从 NapCat 读取到群聊，请确认连接后刷新。';
  if (!state.groups.length) {
    element.innerHTML = '<div class="empty-state">尚未发现群聊<br>请确认 NapCat WebSocket 已连接</div>';
    return;
  }
  element.innerHTML = state.groups.map((group) => `
    <article class="group-card ${group.monitored ? 'monitored' : ''}">
      <div class="group-card-head"><div class="group-avatar">${escapeHtml((group.group_name || '群').slice(0, 1))}</div><div><strong>${escapeHtml(group.group_name || `群聊 ${group.group_id}`)}</strong><small>${escapeHtml(group.group_id)}</small></div>
        <span class="switch"><input data-group="${escapeHtml(group.group_id)}" type="checkbox" ${group.monitored ? 'checked' : ''}><i></i></span>
      </div>
      <div class="group-card-footer"><span>${group.member_count ? `${group.member_count} / ${group.max_member_count || '—'} 名成员` : '成员数未知'}</span><span>${group.monitored ? '审核中' : '未监管'}</span></div>
    </article>`).join('');
  document.getElementById('nav-group-count').textContent = monitored;
}

function fillGroupFilters() {
  const select = document.getElementById('message-group-filter');
  const previous = select.value;
  select.innerHTML = '<option value="">全部群聊</option>' + state.groups.map((group) => `<option value="${escapeHtml(group.group_id)}">${escapeHtml(group.group_name || group.group_id)}</option>`).join('');
  select.value = previous;
}

async function refreshGroups() {
  const button = document.getElementById('refresh-groups');
  button.disabled = true;
  button.textContent = '正在刷新…';
  try {
    await api('/api/groups/refresh', { method: 'POST' });
    await loadGroups();
    toast('群列表已从 NapCat 刷新', 'success');
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    button.disabled = false;
    button.textContent = '↻ 从 NapCat 刷新群列表';
  }
}

async function loadMessages() {
  const params = new URLSearchParams({ limit: state.pageSize, offset: state.messagePage * state.pageSize });
  const group = document.getElementById('message-group-filter').value;
  const status = document.getElementById('message-status-filter').value;
  const query = document.getElementById('message-search').value.trim();
  if (group) params.set('group_id', group);
  if (status) params.set('status', status);
  if (query) params.set('q', query);
  const payload = await api(`/api/messages?${params}`);
  state.messages = payload.items;
  state.messageTotal = payload.total;
  const element = document.getElementById('all-messages');
  element.innerHTML = messageTableHtml(payload.items, true);
  bindMessageRows(element);
  renderPagination();
}

function messageTableHtml(items, full) {
  if (!items.length) return '<div class="empty-state">没有符合条件的消息</div>';
  return `<div class="message-row header"><span>发送者</span><span>内容</span><span>状态</span><span>原因</span><span>时间</span></div>` + items.map((message) => `
    <div class="message-row" data-message-id="${message.id}">
      <div class="message-author"><strong>${escapeHtml(message.nickname || message.user_id)}</strong><small>${escapeHtml(message.group_id)}</small></div>
      <div class="message-preview">${escapeHtml(message.message_text)}</div>
      ${statusBadge(message.audit_status)}
      <span class="message-preview">${escapeHtml(message.category || '—')}</span>
      <time class="message-time">${formatTime(message.received_at, !full)}</time>
    </div>`).join('');
}

function bindMessageRows(container) {
  container.querySelectorAll('[data-message-id]').forEach((row) => row.addEventListener('click', () => openMessage(row.dataset.messageId)));
}

function renderPagination() {
  const totalPages = Math.max(1, Math.ceil(state.messageTotal / state.pageSize));
  const element = document.getElementById('message-pagination');
  element.innerHTML = `<span>共 ${state.messageTotal} 条 · 第 ${state.messagePage + 1}/${totalPages} 页</span>
    <button data-page="prev" ${state.messagePage === 0 ? 'disabled' : ''}>上一页</button>
    <button data-page="next" ${state.messagePage >= totalPages - 1 ? 'disabled' : ''}>下一页</button>`;
  element.querySelectorAll('button').forEach((button) => button.addEventListener('click', () => {
    state.messagePage += button.dataset.page === 'next' ? 1 : -1;
    loadMessages();
  }));
}

async function loadRecalls() {
  const payload = await api('/api/recalls?limit=200');
  state.recalls = payload.items;
  const element = document.getElementById('recall-grid');
  if (!payload.items.length) {
    element.innerHTML = '<div class="empty-state">尚无撤回记录</div>';
    return;
  }
  element.innerHTML = payload.items.map((message) => {
    const image = message.media?.find((item) => item.path);
    return `<article class="recall-card" data-message-id="${message.id}"><div>${statusBadge(message.audit_status)}<h4>${escapeHtml(message.category || '违规内容')}</h4><p>${escapeHtml(message.message_text)}</p><div class="recall-meta">${escapeHtml(message.nickname || message.user_id)} · 群 ${escapeHtml(message.group_id)} · ${formatTime(message.received_at)}</div></div>${image ? `<img class="recall-thumb" src="${escapeHtml(image.path)}" alt="被撤回消息图片">` : ''}</article>`;
  }).join('');
  bindMessageRows(element);
}

async function openMessage(id) {
  try {
    const message = await api(`/api/messages/${id}`);
    const dialog = document.getElementById('message-dialog');
    const canRecall = !['recalled'].includes(message.audit_status);
    document.getElementById('dialog-content').innerHTML = `
      <p class="section-kicker">MESSAGE DETAIL</p><h2 class="dialog-title">消息审核详情</h2>
      ${statusBadge(message.audit_status)}
      <div class="detail-grid">
        <div class="detail-cell"><small>发送者</small><strong>${escapeHtml(message.nickname || message.user_id)}</strong></div>
        <div class="detail-cell"><small>群号</small><strong>${escapeHtml(message.group_id)}</strong></div>
        <div class="detail-cell"><small>消息 ID</small><strong>${escapeHtml(message.message_id)}</strong></div>
        <div class="detail-cell"><small>风险大类</small><strong>${escapeHtml(message.category || '无')}</strong></div>
        <div class="detail-cell"><small>置信度</small><strong>${message.confidence === null ? '—' : `${Math.round(message.confidence * 100)}%`}</strong></div>
        <div class="detail-cell"><small>模型耗时</small><strong>${message.latency_ms ? `${message.latency_ms}ms` : '—'}</strong></div>
        <div class="detail-cell"><small>群内通知</small><strong>${message.notify_ok === true ? '已 @发送者' : message.notify_ok === false ? '通知失败' : '未发送'}</strong></div>
      </div>
      <div class="detail-message">${escapeHtml(message.message_text)}</div>
      ${message.media?.length ? `<div class="detail-images">${message.media.filter((item) => item.path).map((item) => `<a href="${escapeHtml(item.path)}" target="_blank" rel="noreferrer"><img src="${escapeHtml(item.path)}" alt="消息图片"></a>`).join('')}</div>` : ''}
      ${message.recall_error ? `<div class="prompt-warning">撤回错误：${escapeHtml(message.recall_error)}</div>` : ''}
      ${message.notify_error ? `<div class="prompt-warning">@发送者通知错误：${escapeHtml(message.notify_error)}</div>` : ''}
      ${canRecall ? `<button class="button secondary danger-action" id="manual-recall" data-id="${message.id}">手动撤回此消息</button>` : ''}`;
    dialog.showModal();
    document.getElementById('manual-recall')?.addEventListener('click', () => manualRecall(message.id));
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function manualRecall(id) {
  const button = document.getElementById('manual-recall');
  button.disabled = true;
  try {
    await api(`/api/messages/${id}/recall`, { method: 'POST' });
    toast('消息已撤回', 'success');
    document.getElementById('message-dialog').close();
    refreshView(state.currentView);
  } catch (error) {
    toast(error.message, 'error');
    button.disabled = false;
  }
}

async function loadSettings() {
  state.settings = await api('/api/settings');
  const modelForm = document.getElementById('model-form');
  setFormValue(modelForm, 'model_base_url', state.settings.model_base_url);
  setFormValue(modelForm, 'model_name', state.settings.model_name);
  setFormValue(modelForm, 'context_size', state.settings.context_size);
  setFormValue(modelForm, 'model_timeout_ms', state.settings.model_timeout_ms);
  setFormValue(modelForm, 'max_images', state.settings.max_images);
  modelForm.elements.auto_recall.checked = state.settings.auto_recall !== '0';
  modelForm.elements.model_api_key.placeholder = state.settings.model_api_key_configured ? '已配置（留空保持）' : '未配置';
  document.getElementById('prompt-input').value = state.settings.prompt || '';
  updatePromptCount();
  const sourceForm = document.getElementById('source-form');
  setFormValue(sourceForm, 'napcat_ws_url', state.settings.napcat_ws_url);
  sourceForm.elements.napcat_token.placeholder = state.settings.napcat_token_configured ? '已配置（留空保持）' : '未配置';
}

async function saveModelSettings(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('[type="submit"]');
  button.disabled = true;
  const data = Object.fromEntries(new FormData(form));
  data.auto_recall = form.elements.auto_recall.checked;
  if (!data.model_api_key) delete data.model_api_key;
  try {
    await api('/api/settings', { method: 'PUT', body: data });
    toast('模型设置已保存', 'success');
    await Promise.all([loadSettings(), loadStatus()]);
  } catch (error) { toast(error.message, 'error'); }
  finally { button.disabled = false; }
}

async function savePrompt(event) {
  event.preventDefault();
  const button = event.currentTarget.querySelector('[type="submit"]');
  button.disabled = true;
  try {
    await api('/api/settings', { method: 'PUT', body: { prompt: document.getElementById('prompt-input').value } });
    toast('审核提示词已保存', 'success');
  } catch (error) { toast(error.message, 'error'); }
  finally { button.disabled = false; }
}

async function saveSource(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('[type="submit"]');
  button.disabled = true;
  const data = Object.fromEntries(new FormData(form));
  if (!data.napcat_token) delete data.napcat_token;
  try {
    await api('/api/settings', { method: 'PUT', body: data });
    toast('消息来源已保存，正在重新连接', 'success');
    await loadSettings();
    setTimeout(loadStatus, 1200);
  } catch (error) { toast(error.message, 'error'); }
  finally { button.disabled = false; }
}

async function testModel() {
  const button = document.getElementById('run-model-test');
  const result = document.getElementById('model-test-result');
  const text = document.getElementById('model-test-input').value.trim();
  if (!text) return toast('请输入测试消息', 'error');
  button.disabled = true;
  button.textContent = '模型判断中…';
  result.className = 'test-result';
  result.innerHTML = '<span>正在调用本地 Gemma 模型</span>';
  try {
    const decision = await api('/api/model/test', { method: 'POST', body: { text } });
    result.className = `test-result ${decision.action}`;
    const confidence = decision.confidence === null ? '' : ` · ${Math.round(decision.confidence * 100)}%`;
    result.innerHTML = `<strong>${decision.action === 'recall' ? '建议撤回' : '建议放行'}</strong><span>${escapeHtml(decision.category)}${confidence} · ${decision.latencyMs}ms</span>`;
  } catch (error) {
    result.className = 'test-result recall';
    result.textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = '运行测试';
  }
}

async function reconnectNapcat() {
  const button = document.getElementById('reconnect-napcat');
  button.disabled = true;
  try {
    await api('/api/napcat/reconnect', { method: 'POST' });
    toast('已触发 NapCat 重连', 'success');
    setTimeout(loadStatus, 1200);
  } catch (error) { toast(error.message, 'error'); }
  finally { setTimeout(() => { button.disabled = false; }, 1200); }
}

function renderConnection(napcat) {
  const banner = document.getElementById('connection-banner');
  const dot = banner.querySelector('.pulse-dot');
  const connected = napcat?.state === 'connected';
  dot.className = `pulse-dot ${connected ? 'ok' : 'bad'}`;
  banner.querySelector('strong').textContent = connected ? 'NapCat WebSocket 已连接' : napcatLabel(napcat?.state);
  banner.querySelector('small').textContent = connected
    ? `机器人 ${napcat.selfId || '未知'} · 最近事件 ${napcat.lastEventAt ? formatTime(napcat.lastEventAt) : '等待中'}`
    : (napcat?.error || '正在等待连接');
}

function statusBadge(status) {
  const labels = { pending: '审核中', allowed: '已放行', recalled: '已撤回', flagged: '已标记', recall_failed: '撤回失败', error: '审核异常' };
  return `<span class="badge ${escapeHtml(status)}">${labels[status] || escapeHtml(status || '未知')}</span>`;
}

function napcatLabel(stateValue) {
  return { connected: '已连接', connecting: '连接中', reconnecting: '重连中', disconnected: '已断开', disabled: '未配置' }[stateValue] || '状态未知';
}

function setFormValue(form, name, value) {
  if (form.elements[name]) form.elements[name].value = value ?? '';
}

function updatePromptCount() {
  document.getElementById('prompt-count').textContent = `${document.getElementById('prompt-input').value.length} 字`;
}

function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('qqun-theme', next); } catch {}
  updateThemeButton();
}

function updateThemeButton() {
  const light = document.documentElement.dataset.theme === 'light';
  const button = document.getElementById('theme-toggle');
  document.getElementById('theme-icon').textContent = light ? '☾' : '☼';
  button.setAttribute('aria-label', light ? '切换为深色主题' : '切换为白色主题');
  button.title = light ? '切换为深色主题' : '切换为白色主题';
}

function detailSummary(details = {}) {
  return Object.entries(details).slice(0, 3).map(([key, value]) => `${key}: ${value}`).join(' · ');
}

function formatTime(value, short = false) {
  if (!value) return '—';
  const date = new Date(value.endsWith?.('Z') || /[+-]\d\d:\d\d$/.test(value) ? value : `${value}Z`);
  if (Number.isNaN(date.getTime())) return value;
  if (short) return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(date);
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
}

function number(value) { return Number(value || 0).toLocaleString('zh-CN'); }

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));
}

function toast(message, type = '') {
  const item = document.createElement('div');
  item.className = `toast ${type}`;
  item.textContent = message;
  document.getElementById('toast-stack').appendChild(item);
  setTimeout(() => item.remove(), 3800);
}

function connectEvents() {
  const stream = new EventSource('/api/events');
  stream.addEventListener('log', (event) => {
    const log = JSON.parse(event.data);
    state.logs.unshift(log);
    state.logs = state.logs.slice(0, 100);
    if (state.currentView === 'overview') renderLogs();
  });
  stream.addEventListener('message.audited', () => {
    loadStatus().catch(() => {});
    if (state.currentView === 'overview') loadRecentMessages().catch(() => {});
    if (state.currentView === 'messages') loadMessages().catch(() => {});
    if (state.currentView === 'recalls') loadRecalls().catch(() => {});
  });
  stream.addEventListener('groups.updated', () => {
    if (state.currentView === 'groups') loadGroups().catch(() => {});
  });
  stream.addEventListener('status', () => loadStatus().catch(() => {}));
}

async function boot() {
  updateThemeButton();
  connectEvents();
  try {
    await Promise.all([loadStatus(), loadLogs(), loadRecentMessages(), loadGroups(), loadSettings()]);
  } catch (error) {
    toast(`初始化失败：${error.message}`, 'error');
  }
  setInterval(() => loadStatus().catch(() => {}), 15000);
}

boot();
