# Cherry Copy

一个参考 Cherry Studio 交互思路的 Web 版 AI 客户端：Vue 前端、Node 后端，支持本地开发和 Docker 部署。

## 功能

- 会话侧边栏、消息聊天、模型选择和参数面板
- OpenAI-compatible 服务商配置
- 助手预设、知识库条目、文件上下文占位管理
- 后端本地 JSON 持久化
- 未配置 API Key 时使用模拟回复，方便直接体验页面

## 本地启动

```bash
npm install
npm run dev
```

前端默认运行在 `http://localhost:5173`，接口代理到 `http://localhost:3000`。

## 生产启动

```bash
npm install
npm run build
npm start
```

访问 `http://localhost:3000`。

## Docker 部署

```bash
docker compose up --build -d
```

访问 `http://localhost:3000`。数据会写入 Docker volume `cherry-copy-data`。
