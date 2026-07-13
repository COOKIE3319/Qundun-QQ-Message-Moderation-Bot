import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const MIME_EXTENSIONS = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp'
};

export class MediaStore {
  constructor(dataDir, logger) {
    this.root = path.join(dataDir, 'media');
    this.logger = logger;
  }

  async capture(images, groupId, messageId, settings) {
    const maxImages = Math.max(0, Math.min(6, Number(settings.max_images) || 3));
    const maxBytes = Math.max(1024, Number(settings.max_image_bytes) || 8 * 1024 * 1024);
    return Promise.all(images.slice(0, maxImages).map(async (image, index) => {
      try {
        const resource = await this.#readImage(image, maxBytes);
        const digest = crypto.createHash('sha256').update(resource.buffer).digest('hex').slice(0, 16);
        const extension = MIME_EXTENSIONS[resource.mime] || '.bin';
        const relativePath = path.join(String(groupId), `${messageId}-${index + 1}-${digest}${extension}`);
        const absolutePath = path.join(this.root, relativePath);
        await fs.mkdir(path.dirname(absolutePath), { recursive: true });
        await fs.writeFile(absolutePath, resource.buffer, { flag: 'wx' }).catch(async (error) => {
          if (error.code !== 'EEXIST') throw error;
        });
        return {
          type: image.type,
          summary: image.summary,
          mime: resource.mime,
          size: resource.buffer.length,
          path: `/media/${relativePath.split(path.sep).map(encodeURIComponent).join('/')}`,
          dataUrl: `data:${resource.mime};base64,${resource.buffer.toString('base64')}`
        };
      } catch (error) {
        this.logger('warn', 'media', '图片读取失败，继续审核文字', { messageId: String(messageId), error: error.message });
        return { type: image.type, summary: image.summary, error: error.message };
      }
    }));
  }

  async #readImage(image, maxBytes) {
    const source = image.url || image.file;
    if (!source) throw new Error('图片段没有 URL 或文件数据');
    if (source.startsWith('base64://')) {
      const buffer = Buffer.from(source.slice('base64://'.length), 'base64');
      if (buffer.length > maxBytes) throw new Error('图片超过大小限制');
      return { buffer, mime: sniffMime(buffer) };
    }
    if (source.startsWith('data:image/')) {
      const match = source.match(/^data:(image\/[^;,]+);base64,(.+)$/s);
      if (!match) throw new Error('不支持的图片 Data URL');
      const buffer = Buffer.from(match[2], 'base64');
      if (buffer.length > maxBytes) throw new Error('图片超过大小限制');
      return { buffer, mime: normalizeMime(match[1]) };
    }
    if (!/^https?:\/\//i.test(source)) throw new Error('不允许读取本地图片路径');

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(source, { signal: controller.signal, redirect: 'follow' });
      if (!response.ok) throw new Error(`下载图片失败 HTTP ${response.status}`);
      const declaredLength = Number(response.headers.get('content-length'));
      if (declaredLength > maxBytes) throw new Error('图片超过大小限制');
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length > maxBytes) throw new Error('图片超过大小限制');
      const mime = normalizeMime(response.headers.get('content-type')) || sniffMime(buffer);
      if (!mime.startsWith('image/')) throw new Error('资源不是图片');
      return { buffer, mime };
    } finally {
      clearTimeout(timeout);
    }
  }
}

function normalizeMime(value = '') {
  return String(value).split(';')[0].trim().toLowerCase();
}

function sniffMime(buffer) {
  if (buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer.subarray(0, 6).toString('ascii').startsWith('GIF8')) return 'image/gif';
  if (buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return 'image/jpeg';
}
