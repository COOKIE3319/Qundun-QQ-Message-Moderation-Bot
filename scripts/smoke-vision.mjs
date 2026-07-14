import fs from 'node:fs';
import path from 'node:path';
import { ModerationModel } from '../src/model.js';

const imagePath = process.argv[2];
if (!imagePath) throw new Error('Usage: node scripts/smoke-vision.mjs /path/to/image.jpg');
const extension = path.extname(imagePath).toLowerCase();
const mimeType = extension === '.png' ? 'image/png' : extension === '.gif' ? 'image/gif' : 'image/jpeg';
const settings = await fetch('http://127.0.0.1:8787/api/settings').then((response) => response.json());
const model = new ModerationModel(() => ({ ...settings, model_api_key: 'lm-studio' }), () => {});
const result = await model.review({
  current: { userId: 'smoke-test', nickname: '视觉测试', text: '[一张纯白测试图片]' },
  context: [],
  media: [{
    dataUrl: `data:${mimeType};base64,${fs.readFileSync(imagePath).toString('base64')}`
  }]
});

console.log(JSON.stringify(result));
