import WebSocket from 'ws';
import crypto from 'node:crypto';

export class NapCatClient {
  constructor(getSettings, logger) {
    this.getSettings = getSettings;
    this.logger = logger;
    this.socket = null;
    this.stopping = false;
    this.reconnectTimer = null;
    this.reconnectAttempt = 0;
    this.pending = new Map();
    this.listeners = new Set();
    this.status = {
      state: 'disconnected',
      connectedAt: null,
      lastEventAt: null,
      lastHeartbeatAt: null,
      selfId: null,
      error: ''
    };
  }

  onEvent(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start() {
    this.stopping = false;
    this.#connect();
  }

  stop() {
    this.stopping = true;
    clearTimeout(this.reconnectTimer);
    this.#rejectPending(new Error('NapCat 连接已停止'));
    this.socket?.close(1000, 'service stopping');
    this.socket = null;
    this.status.state = 'disconnected';
  }

  reconnect() {
    this.stop();
    this.stopping = false;
    this.reconnectAttempt = 0;
    this.#connect();
  }

  async call(action, params = {}, timeoutMs = 10000) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      throw new Error('NapCat WebSocket 未连接');
    }
    const echo = `qqun-${crypto.randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(echo);
        reject(new Error(`NapCat ${action} 请求超时`));
      }, timeoutMs);
      this.pending.set(echo, { resolve, reject, timeout, action });
      this.socket.send(JSON.stringify({ action, params, echo }), (error) => {
        if (!error) return;
        clearTimeout(timeout);
        this.pending.delete(echo);
        reject(error);
      });
    });
  }

  async deleteMessage(messageId) {
    const response = await this.call('delete_msg', { message_id: String(messageId) });
    if (response.status !== 'ok' || Number(response.retcode) !== 0) {
      throw new Error(response.message || response.wording || `retcode=${response.retcode}`);
    }
    return response;
  }

  async sendRecallNotice(groupId, userId, category) {
    const response = await this.call('send_group_msg', {
      group_id: String(groupId),
      message: [
        { type: 'at', data: { qq: String(userId) } },
        { type: 'text', data: { text: ` 你的消息因“${String(category)}”被撤回。` } }
      ]
    });
    if (response.status !== 'ok' || Number(response.retcode) !== 0) {
      throw new Error(response.message || response.wording || `retcode=${response.retcode}`);
    }
    return response;
  }

  async listGroups() {
    const response = await this.call('get_group_list', { no_cache: false }, 15000);
    if (response.status !== 'ok' || !Array.isArray(response.data)) {
      throw new Error(response.message || response.wording || 'get_group_list 返回异常');
    }
    return response.data;
  }

  #connect() {
    if (this.stopping) return;
    const settings = this.getSettings();
    if (!settings.napcat_ws_url) {
      this.status = { ...this.status, state: 'disabled', error: '未配置 WebSocket URL' };
      return;
    }
    this.status = { ...this.status, state: 'connecting', error: '' };
    this.logger('info', 'napcat', '正在连接 NapCat WebSocket', { endpoint: redactUrl(settings.napcat_ws_url) });

    const headers = {};
    if (settings.napcat_token) headers.Authorization = `Bearer ${settings.napcat_token}`;
    const socket = new WebSocket(settings.napcat_ws_url, { headers, handshakeTimeout: 10000 });
    this.socket = socket;

    socket.on('open', async () => {
      this.reconnectAttempt = 0;
      this.status = {
        ...this.status,
        state: 'connected',
        connectedAt: new Date().toISOString(),
        error: ''
      };
      this.logger('success', 'napcat', 'NapCat WebSocket 已连接');
      try {
        const login = await this.call('get_login_info', {}, 8000);
        if (login.status === 'ok') {
          this.status.selfId = login.data?.user_id ? String(login.data.user_id) : null;
          this.logger('info', 'napcat', 'NapCat 登录信息已确认', { nickname: login.data?.nickname || '', selfId: this.status.selfId });
        }
      } catch (error) {
        this.logger('warn', 'napcat', '无法读取 NapCat 登录信息', { error: error.message });
      }
    });

    socket.on('message', (buffer) => this.#handleMessage(buffer));
    socket.on('error', (error) => {
      this.status = { ...this.status, error: sanitizeError(error.message) };
      this.logger('error', 'napcat', 'NapCat WebSocket 错误', { error: sanitizeError(error.message) });
    });
    socket.on('close', (code, reason) => {
      if (this.socket === socket) this.socket = null;
      this.#rejectPending(new Error(`NapCat 连接关闭 (${code})`));
      this.status = { ...this.status, state: this.stopping ? 'disconnected' : 'reconnecting' };
      if (this.stopping) return;
      const delay = Math.min(30000, 1000 * 2 ** Math.min(this.reconnectAttempt++, 5));
      this.logger('warn', 'napcat', 'NapCat 连接断开，准备重连', {
        code, reason: sanitizeError(reason.toString()), retryInMs: delay
      });
      this.reconnectTimer = setTimeout(() => this.#connect(), delay);
    });
  }

  #handleMessage(buffer) {
    let payload;
    try {
      payload = JSON.parse(buffer.toString());
    } catch {
      this.logger('warn', 'napcat', '收到无法解析的 WebSocket 数据');
      return;
    }
    this.status.lastEventAt = new Date().toISOString();
    if (payload.echo && this.pending.has(payload.echo)) {
      const pending = this.pending.get(payload.echo);
      clearTimeout(pending.timeout);
      this.pending.delete(payload.echo);
      pending.resolve(payload);
      return;
    }
    if (payload.post_type === 'meta_event' && payload.meta_event_type === 'heartbeat') {
      this.status.lastHeartbeatAt = new Date().toISOString();
      return;
    }
    for (const listener of this.listeners) {
      Promise.resolve(listener(payload)).catch((error) => {
        this.logger('error', 'napcat', '处理 NapCat 事件失败', { error: error.message });
      });
    }
  }

  #rejectPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }
}

function redactUrl(value) {
  try {
    const url = new URL(value);
    for (const key of ['access_token', 'token']) if (url.searchParams.has(key)) url.searchParams.set(key, '***');
    return url.toString();
  } catch {
    return '配置的 WebSocket 地址';
  }
}

function sanitizeError(value = '') {
  return String(value).replace(/(access_token|token)=([^&\s]+)/gi, '$1=***').slice(0, 500);
}
