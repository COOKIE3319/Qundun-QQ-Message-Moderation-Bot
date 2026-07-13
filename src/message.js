export function normalizeSegments(message, rawMessage = '') {
  if (Array.isArray(message)) return message;
  if (typeof message === 'string' && message) return [{ type: 'text', data: { text: message } }];
  if (typeof rawMessage === 'string' && rawMessage) return [{ type: 'text', data: { text: rawMessage } }];
  return [];
}

export function extractMessage(segments) {
  const textParts = [];
  const images = [];

  for (const segment of segments) {
    const type = String(segment?.type || 'unknown');
    const data = segment?.data || {};
    if (type === 'text') {
      textParts.push(String(data.text || ''));
    } else if (type === 'at') {
      textParts.push(data.qq === 'all' ? '[@全体成员]' : `[@${data.qq || '未知'}]`);
    } else if (type === 'reply') {
      textParts.push(`[回复消息 ${data.id || ''}]`);
    } else if (type === 'image' || type === 'mface') {
      images.push({
        type,
        url: data.url || '',
        file: data.file || '',
        summary: data.summary || (type === 'mface' ? '商城表情' : '图片')
      });
      textParts.push(`[${data.summary || (type === 'mface' ? '表情图片' : '图片')}]`);
    } else if (type === 'face') {
      textParts.push(`[QQ表情 ${data.id || ''}]`);
    } else if (type === 'record') {
      textParts.push('[语音消息]');
    } else if (type === 'video') {
      textParts.push('[视频消息]');
    } else if (type === 'file') {
      textParts.push(`[文件 ${data.file || data.name || ''}]`);
    } else {
      textParts.push(`[${type}消息]`);
    }
  }

  return {
    text: textParts.join('').trim() || (images.length ? '[纯图片消息]' : '[无文本内容]'),
    images
  };
}
