# 群盾 · QQ 消息审核机器人

一个本地优先的 QQ 群实时审核服务：通过 NapCat OneBot 11 正向 WebSocket 收取群消息，将当前文字/图片和同群最近上下文交给 LM Studio 中的 `google/gemma-4-12b-qat`，模型判断违规后调用 `delete_msg` 撤回。

## 已实现

- 只监管管理员明确启用的一个或多个群；只保存这些群的聊天记录。
- 支持 NapCat `messagePostFormat: array` 的文字、图片与 `mface` 表情图片。
- 同一群内按消息顺序审核，不同群可并行；默认最近 12 条上下文。
- LM Studio OpenAI 兼容接口、视觉输入、JSON Schema 结构化输出、20 秒失败保护。
- 自动撤回/仅标记两种模式；撤回原因只保留大类。
- 撤回成功后在原群 `@发送者`，并告知撤回原因大类；通知结果进入审计记录。
- SQLite WAL 持久化、违规原图本地归档、历史消息、撤回记录与实时日志。
- 本地 Web 管理端：群选择、消息检索、模型测试、提示词、模型和消息源管理。
- Web 管理端支持深色/白色主题切换，并在当前浏览器中记住选择。
- macOS `launchd` 常驻运行配置。

## 启动

```bash
npm install
npm test
npm start
```

管理端：<http://127.0.0.1:8787>

首次启动后进入“监管群聊”，从 NapCat 刷新群列表并开启需要监管的群。

## 常驻运行

```bash
./scripts/install-service.sh
```

该服务会确保 LM Studio API 运行在 `127.0.0.1:1234`，并以 8K 上下文、两路并发加载 Gemma。卸载：

```bash
./scripts/uninstall-service.sh
```

## 数据与安全

- `.env` 含 NapCat Token，已加入 `.gitignore` 且安装脚本会设为 `0600`。
- 数据库：`data/qqun-check.sqlite3`。
- 图片：`data/media/<群号>/`。
- 管理端默认仅监听 `127.0.0.1`。不要在没有登录鉴权或可信反向代理的情况下改为公网监听。
- 模型/API 故障时采取 fail-open：记录“审核异常”但不盲目撤回，避免故障导致误撤。

## 协议依据

- [NapCat 请求接口兼容情况](https://napneko.github.io/develop/api)
- [NapCat OneBot 网络通信](https://napneko.github.io/onebot/network)
- [NapCat 消息段定义](https://napneko.github.io/onebot/segment)
- [LM Studio OpenAI 兼容接口](https://lmstudio.ai/docs/developer/openai-compat)
- [LM Studio Structured Output](https://lmstudio.ai/docs/developer/openai-compat/structured-output)
