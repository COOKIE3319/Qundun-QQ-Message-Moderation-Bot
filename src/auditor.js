import { normalizeSegments, extractMessage } from './message.js';

export class Auditor {
  constructor({ store, napcat, model, mediaStore, logger, broadcast }) {
    this.store = store;
    this.napcat = napcat;
    this.model = model;
    this.mediaStore = mediaStore;
    this.logger = logger;
    this.broadcast = broadcast;
    this.groupQueues = new Map();
  }

  handleEvent(event) {
    if (event.post_type !== 'message' || event.message_type !== 'group') return;
    const groupId = String(event.group_id || '');
    const policy = this.store.isMonitored(groupId);
    if (!policy.monitored) return;
    const previous = this.groupQueues.get(groupId) || Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(() => this.#auditEvent(event, policy))
      .finally(() => {
        if (this.groupQueues.get(groupId) === next) this.groupQueues.delete(groupId);
      });
    this.groupQueues.set(groupId, next);
    return next;
  }

  async reviewText(text, context = []) {
    const current = { userId: 'test-user', nickname: '测试输入', text };
    return this.model.review({ current, context, media: [] });
  }

  async manualRecall(message) {
    await this.napcat.deleteMessage(message.message_id);
    const category = message.category || '人工撤回';
    const notification = await this.#notifySender(message.group_id, message.user_id, category, message.message_id);
    this.store.finishAudit(message.id, {
      status: 'recalled',
      category,
      confidence: message.confidence,
      latencyMs: message.latency_ms,
      modelRaw: message.model_raw,
      recallOk: true,
      notifyOk: notification.ok,
      notifyError: notification.error
    });
    this.logger('success', 'recall', '消息已由管理员手动撤回', {
      messageId: message.message_id, groupId: message.group_id, senderNotified: notification.ok
    });
  }

  async #auditEvent(event, groupPolicy) {
    const segments = normalizeSegments(event.message, event.raw_message);
    const extracted = extractMessage(segments);
    const receivedAt = event.time
      ? new Date(Number(event.time) * 1000).toISOString()
      : new Date().toISOString();
    const message = {
      messageId: String(event.message_id),
      groupId: String(event.group_id),
      userId: String(event.user_id),
      nickname: event.sender?.card || event.sender?.nickname || '',
      text: extracted.text,
      segments,
      receivedAt
    };
    const rowId = this.store.insertMessage(message);
    if (!rowId) return;

    this.logger('info', 'message', '收到受监管群消息', {
      rowId, groupId: message.groupId, messageId: message.messageId,
      nickname: message.nickname, preview: message.text.slice(0, 100), imageCount: extracted.images.length
    });
    this.broadcast('message.pending', { id: rowId, ...message, imageCount: extracted.images.length });

    const settings = this.store.getSettings({ includeSecrets: true });
    const contextSize = Math.max(0, Math.min(50, Number(settings.context_size) || 12));
    try {
      const media = await this.mediaStore.capture(extracted.images, message.groupId, message.messageId, settings);
      this.store.updateMedia(rowId, media.map(({ dataUrl, ...item }) => item));
      const context = this.store.getContext(message.groupId, rowId, contextSize);
      const decision = await this.model.review({ current: message, context, media });
      const shouldRecall = decision.action === 'recall';
      let status = shouldRecall ? 'flagged' : 'allowed';
      let recallOk;
      let recallError = '';
      let notifyOk;
      let notifyError = '';

      const globalAutoRecall = settings.auto_recall !== '0';
      if (shouldRecall && globalAutoRecall && groupPolicy.autoRecall) {
        try {
          await this.napcat.deleteMessage(message.messageId);
          status = 'recalled';
          recallOk = true;
          const notification = await this.#notifySender(
            message.groupId, message.userId, decision.category, message.messageId
          );
          notifyOk = notification.ok;
          notifyError = notification.error;
        } catch (error) {
          status = 'recall_failed';
          recallOk = false;
          recallError = error.message;
        }
      }

      this.store.finishAudit(rowId, {
        status,
        category: decision.category,
        confidence: decision.confidence,
        latencyMs: decision.latencyMs,
        modelRaw: decision.raw,
        recallOk,
        recallError,
        notifyOk,
        notifyError
      });
      const level = status === 'recalled' ? 'success' : status === 'recall_failed' ? 'error' : shouldRecall ? 'warn' : 'info';
      this.logger(level, shouldRecall ? 'recall' : 'audit', statusLabel(status), {
        rowId, groupId: message.groupId, messageId: message.messageId,
        category: decision.category, confidence: decision.confidence,
        latencyMs: decision.latencyMs, error: recallError,
        senderNotified: notifyOk, notificationError: notifyError
      });
      this.broadcast('message.audited', {
        id: rowId, status, category: decision.category,
        confidence: decision.confidence, latencyMs: decision.latencyMs
      });
    } catch (error) {
      this.store.finishAudit(rowId, {
        status: 'error', category: '审核异常', recallOk: false, recallError: error.message
      });
      this.logger('error', 'audit', '模型审核失败，消息未自动撤回', {
        rowId, groupId: message.groupId, messageId: message.messageId, error: error.message
      });
      this.broadcast('message.audited', { id: rowId, status: 'error', error: error.message });
    }
  }

  async #notifySender(groupId, userId, category, messageId) {
    try {
      await this.napcat.sendRecallNotice(groupId, userId, category);
      this.logger('success', 'notice', '已在群内 @发送者告知撤回原因', {
        groupId: String(groupId), userId: String(userId), messageId: String(messageId), category
      });
      return { ok: true, error: '' };
    } catch (error) {
      this.logger('error', 'notice', '消息已撤回，但 @发送者通知失败', {
        groupId: String(groupId), userId: String(userId), messageId: String(messageId), error: error.message
      });
      return { ok: false, error: error.message };
    }
  }
}

function statusLabel(status) {
  return {
    allowed: '模型判定放行',
    flagged: '模型判定违规，自动撤回已关闭',
    recalled: '违规消息已撤回',
    recall_failed: '模型判定违规，但撤回失败'
  }[status] || status;
}
