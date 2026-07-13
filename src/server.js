import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnvironment } from './config.js';
import { Store } from './db.js';
import { NapCatClient } from './napcat.js';
import { ModerationModel } from './model.js';
import { MediaStore } from './media.js';
import { Auditor } from './auditor.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = loadEnvironment(rootDir);
const store = new Store(env.databasePath, {
  napcat_ws_url: env.napcatUrl,
  napcat_token: env.napcatToken,
  model_base_url: env.modelBaseUrl,
  model_name: env.modelName,
  model_api_key: env.modelApiKey
});
const sseClients = new Set();

function broadcast(type, data) {
  const chunk = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) client.write(chunk);
}

function logger(level, kind, message, details = {}) {
  const entry = store.addLog(level, kind, message, redactDetails(details));
  broadcast('log', entry);
  const method = level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'log';
  console[method](`[${entry.created_at}] [${kind}] ${message}`);
  return entry;
}

const getPrivateSettings = () => store.getSettings({ includeSecrets: true });
const napcat = new NapCatClient(getPrivateSettings, logger);
const model = new ModerationModel(getPrivateSettings, logger);
const mediaStore = new MediaStore(env.dataDir, logger);
const auditor = new Auditor({ store, napcat, model, mediaStore, logger, broadcast });
napcat.onEvent((event) => auditor.handleEvent(event));

async function refreshGroups() {
  try {
    const groups = await napcat.listGroups();
    store.upsertDiscoveredGroups(groups);
    broadcast('groups.updated', { count: groups.length });
    logger('info', 'napcat', '群列表已刷新', { count: groups.length });
    return groups;
  } catch (error) {
    logger('warn', 'napcat', '群列表刷新失败', { error: error.message });
    throw error;
  }
}

const server = http.createServer(async (request, response) => {
  try {
    setSecurityHeaders(response);
    const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
    const route = `${request.method} ${url.pathname}`;

    if (route === 'GET /api/events') return handleSse(request, response);
    if (route === 'GET /api/status') {
      return json(response, 200, {
        service: { ok: true, startedAt, version: '1.0.0' },
        napcat: napcat.status,
        model: model.lastHealth,
        stats: store.stats()
      });
    }
    if (route === 'GET /api/settings') return json(response, 200, store.getSettings());
    if (route === 'PUT /api/settings') {
      const body = await readJson(request);
      const before = getPrivateSettings();
      const update = validateSettings(body);
      store.updateSettings(update);
      const after = getPrivateSettings();
      if (before.napcat_ws_url !== after.napcat_ws_url || before.napcat_token !== after.napcat_token) {
        napcat.reconnect();
      }
      await model.health();
      logger('success', 'settings', '系统设置已更新');
      return json(response, 200, store.getSettings());
    }
    if (route === 'GET /api/groups') return json(response, 200, { items: store.listGroups() });
    if (route === 'POST /api/groups/refresh') {
      const groups = await refreshGroups();
      return json(response, 200, { count: groups.length, items: store.listGroups() });
    }
    const groupMatch = url.pathname.match(/^\/api\/groups\/([^/]+)$/);
    if (request.method === 'PUT' && groupMatch) {
      const groupId = decodeURIComponent(groupMatch[1]);
      if (!/^\d+$/.test(groupId)) throw httpError(400, '群号格式不正确');
      const body = await readJson(request);
      store.setGroup(groupId, body);
      logger('success', 'settings', body.monitored ? '已启用群监管' : '已停止群监管', { groupId });
      broadcast('groups.updated', { groupId });
      return json(response, 200, store.listGroups().find((group) => group.group_id === groupId));
    }
    if (route === 'GET /api/messages') {
      return json(response, 200, store.listMessages({
        groupId: url.searchParams.get('group_id'),
        status: url.searchParams.get('status'),
        query: url.searchParams.get('q'),
        limit: url.searchParams.get('limit'),
        offset: url.searchParams.get('offset')
      }));
    }
    if (route === 'GET /api/recalls') {
      return json(response, 200, { items: store.listRecalls(url.searchParams.get('limit')) });
    }
    if (route === 'GET /api/logs') {
      return json(response, 200, { items: store.listLogs(url.searchParams.get('limit')) });
    }
    const messageMatch = url.pathname.match(/^\/api\/messages\/(\d+)$/);
    if (request.method === 'GET' && messageMatch) {
      const message = store.getMessage(messageMatch[1]);
      if (!message) throw httpError(404, '消息不存在');
      return json(response, 200, message);
    }
    const recallMatch = url.pathname.match(/^\/api\/messages\/(\d+)\/recall$/);
    if (request.method === 'POST' && recallMatch) {
      const message = store.getMessage(recallMatch[1]);
      if (!message) throw httpError(404, '消息不存在');
      await auditor.manualRecall(message);
      broadcast('message.audited', { id: message.id, status: 'recalled' });
      return json(response, 200, { ok: true });
    }
    if (route === 'POST /api/model/test') {
      const body = await readJson(request);
      const text = String(body.text || '').trim();
      if (!text) throw httpError(400, '请输入测试消息');
      const decision = await auditor.reviewText(text.slice(0, 4000));
      logger('info', 'model', '模型测试完成', {
        action: decision.action, category: decision.category, latencyMs: decision.latencyMs
      });
      return json(response, 200, decision);
    }
    if (route === 'POST /api/napcat/reconnect') {
      napcat.reconnect();
      return json(response, 202, { ok: true });
    }
    if (url.pathname.startsWith('/media/')) return serveMedia(url.pathname, response);
    if (request.method === 'GET' || request.method === 'HEAD') return servePublic(url.pathname, response, request.method === 'HEAD');
    throw httpError(404, '接口不存在');
  } catch (error) {
    const status = error.statusCode || 500;
    if (status >= 500) logger('error', 'http', '管理接口请求失败', { error: error.message });
    json(response, status, { error: error.message || '服务器内部错误' });
  }
});

const startedAt = new Date().toISOString();
server.listen(env.port, env.host, () => {
  logger('success', 'service', 'QQ消息审核服务已启动', { address: `http://${env.host}:${env.port}` });
  napcat.start();
  model.health().then((health) => {
    logger(health.ok ? 'success' : 'error', 'model', health.ok ? 'LM Studio 模型已就绪' : 'LM Studio 模型不可用', health);
  });
  setTimeout(() => refreshGroups().catch(() => {}), 2500).unref();
});

const healthTimer = setInterval(() => model.health().then((health) => broadcast('status', { model: health })), 30000);
healthTimer.unref();
const groupTimer = setInterval(() => {
  if (napcat.status.state === 'connected') refreshGroups().catch(() => {});
}, 5 * 60 * 1000);
groupTimer.unref();

async function shutdown(signal) {
  logger('info', 'service', `收到 ${signal}，正在停止服务`);
  clearInterval(healthTimer);
  clearInterval(groupTimer);
  napcat.stop();
  for (const client of sseClients) client.end();
  await new Promise((resolve) => server.close(resolve));
  store.close();
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (error) => logger('error', 'process', '未捕获异常', { error: error.stack || error.message }));
process.on('unhandledRejection', (error) => logger('error', 'process', '未处理 Promise 拒绝', { error: error?.stack || String(error) }));

function handleSse(request, response) {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  response.write(`event: ready\ndata: ${JSON.stringify({ time: new Date().toISOString() })}\n\n`);
  sseClients.add(response);
  const keepAlive = setInterval(() => response.write(': keepalive\n\n'), 20000);
  request.on('close', () => {
    clearInterval(keepAlive);
    sseClients.delete(response);
  });
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw httpError(413, '请求体过大');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw httpError(400, 'JSON 格式错误'); }
}

function validateSettings(body) {
  const result = {};
  const strings = ['model_base_url', 'model_name', 'model_api_key', 'napcat_ws_url', 'napcat_token', 'prompt'];
  for (const key of strings) if (body[key] !== undefined) result[key] = String(body[key]);
  const numbers = {
    context_size: [0, 50], model_timeout_ms: [3000, 60000], max_images: [0, 6], max_image_bytes: [1024, 20 * 1024 * 1024]
  };
  for (const [key, [min, max]] of Object.entries(numbers)) {
    if (body[key] === undefined) continue;
    const value = Number(body[key]);
    if (!Number.isFinite(value) || value < min || value > max) throw httpError(400, `${key} 超出允许范围`);
    result[key] = String(Math.round(value));
  }
  if (body.auto_recall !== undefined) result.auto_recall = body.auto_recall ? '1' : '0';
  if (result.model_base_url && !/^https?:\/\//.test(result.model_base_url)) throw httpError(400, '模型地址必须是 HTTP(S) URL');
  if (result.napcat_ws_url && !/^wss?:\/\//.test(result.napcat_ws_url)) throw httpError(400, 'NapCat 地址必须是 WS(S) URL');
  if (result.prompt !== undefined && result.prompt.length < 50) throw httpError(400, '提示词过短');
  return result;
}

function servePublic(urlPath, response, headOnly = false) {
  const publicDir = path.join(rootDir, 'public');
  const requested = urlPath === '/' ? '/index.html' : urlPath;
  let filePath = safeJoin(publicDir, requested);
  if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) filePath = path.join(publicDir, 'index.html');
  const type = mimeType(filePath);
  response.writeHead(200, { 'Content-Type': type, 'Cache-Control': filePath.endsWith('index.html') ? 'no-cache' : 'public, max-age=3600' });
  if (headOnly) return response.end();
  fs.createReadStream(filePath).pipe(response);
}

function serveMedia(urlPath, response) {
  const mediaDir = path.join(env.dataDir, 'media');
  const relative = urlPath.slice('/media'.length).split('/').map(decodeURIComponent).join('/');
  const filePath = safeJoin(mediaDir, relative);
  if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) throw httpError(404, '图片不存在');
  response.writeHead(200, { 'Content-Type': mimeType(filePath), 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
  fs.createReadStream(filePath).pipe(response);
}

function safeJoin(root, requested) {
  const resolved = path.resolve(root, `.${requested.startsWith('/') ? requested : `/${requested}`}`);
  return resolved === root || resolved.startsWith(`${root}${path.sep}`) ? resolved : null;
}

function mimeType(filePath) {
  return {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
    '.webp': 'image/webp', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8'
  }[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

function json(response, status, data) {
  if (response.headersSent) return response.end();
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data));
}

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function setSecurityHeaders(response) {
  response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; connect-src 'self'; style-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'");
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
}

function redactDetails(details) {
  const serialized = JSON.stringify(details, (key, value) => /token|api_key|authorization/i.test(key) ? '***' : value);
  return JSON.parse(serialized || '{}');
}
