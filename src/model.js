import { REVIEW_SCHEMA, normalizeDecision } from './prompt.js';

export class ModerationModel {
  constructor(getSettings, logger) {
    this.getSettings = getSettings;
    this.logger = logger;
    this.lastHealth = { ok: false, checkedAt: null, error: '尚未检测' };
  }

  async health() {
    const settings = this.getSettings();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    try {
      const response = await fetch(`${settings.model_base_url}/models`, {
        headers: this.#headers(settings), signal: controller.signal
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      const available = Array.isArray(payload.data) && payload.data.some((item) => item.id === settings.model_name);
      this.lastHealth = {
        ok: available,
        checkedAt: new Date().toISOString(),
        model: settings.model_name,
        error: available ? '' : '模型未出现在 LM Studio 模型列表中'
      };
    } catch (error) {
      this.lastHealth = { ok: false, checkedAt: new Date().toISOString(), error: error.message };
    } finally {
      clearTimeout(timeout);
    }
    return this.lastHealth;
  }

  async review({ current, context, media }) {
    const settings = this.getSettings();
    const timeoutMs = Math.max(3000, Math.min(60000, Number(settings.model_timeout_ms) || 20000));
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error('模型审核超时')), timeoutMs);
    const userContent = [
      {
        type: 'text',
        text: buildReviewInput(current, context, media)
      },
      ...media.filter((item) => item.dataUrl).map((item) => ({
        type: 'image_url',
        image_url: { url: item.dataUrl }
      }))
    ];
    const started = performance.now();
    try {
      const response = await fetch(`${settings.model_base_url}/chat/completions`, {
        method: 'POST',
        headers: this.#headers(settings),
        body: JSON.stringify({
          model: settings.model_name,
          messages: [
            { role: 'system', content: settings.prompt },
            { role: 'user', content: userContent }
          ],
          response_format: REVIEW_SCHEMA,
          temperature: 0,
          reasoning_effort: 'none',
          max_tokens: 24,
          stream: true
        }),
        signal: controller.signal
      });
      if (!response.ok) {
        const body = await response.text();
        throw new Error(`LM Studio HTTP ${response.status}: ${body.slice(0, 300)}`);
      }
      const { decision, raw } = await readStreamingDecision(response);
      return { ...decision, latencyMs: Math.round(performance.now() - started), raw };
    } finally {
      clearTimeout(timeout);
    }
  }

  #headers(settings) {
    return {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.model_api_key || 'lm-studio'}`
    };
  }
}

async function readStreamingDecision(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let raw = '';
  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      let event;
      try { event = JSON.parse(data); } catch { continue; }
      raw += event?.choices?.[0]?.delta?.content || '';
      if (raw.includes('}')) {
        try {
          const decision = normalizeDecision(raw);
          await reader.cancel();
          return { decision, raw };
        } catch {
          // A closing brace can occur before the final valid object; keep reading.
        }
      }
    }
    if (done) break;
  }
  if (!raw) throw new Error('LM Studio 流式响应没有内容');
  return { decision: normalizeDecision(raw), raw };
}

function buildReviewInput(current, context, media) {
  const history = context.length
    ? context.map((item, index) => {
        const imageHint = item.media?.length ? ` [含${item.media.length}张图片]` : '';
        return `${index + 1}. ${item.nickname || item.user_id}: ${item.message_text}${imageHint}`;
      }).join('\n')
    : '（没有历史消息）';
  const currentImages = media.length
    ? `当前消息附带 ${media.length} 个图片段；下方可读取的图片与当前消息一一对应。`
    : '当前消息没有图片。';
  return `【最近上下文，仅用于消歧】\n${history}\n\n【当前消息，唯一处置对象】\n发送者：${current.nickname || current.userId}\n内容：${current.text}\n${currentImages}\n\n立即判断当前消息。`;
}
