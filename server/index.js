import cors from 'cors';
import dotenv from 'dotenv';
import express from 'express';
import fetch from 'node-fetch';
import { exec } from 'child_process';
import * as fsModule from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';

dotenv.config();

const fs = fsModule.promises;
const app = express();
const port = Number(process.env.PORT || 3000);
const isPkg = Boolean(process.pkg);
const runtimeDir = isPkg ? path.dirname(process.execPath) : process.cwd();
const assetRoot = isPkg && typeof __dirname === 'string' ? path.join(__dirname, '..') : runtimeDir;
const dataDir = path.resolve(process.env.DATA_DIR || path.join(runtimeDir, 'data'));
const storeFile = path.join(dataDir, 'store.json');

app.use(cors());
app.use(express.json({ limit: '2mb' }));

const defaultStore = {
  providers: [
    {
      id: 'openai',
      name: 'OpenAI Compatible',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      headers: {},
      models: ['gpt-4o-mini', 'gpt-4.1-mini', 'o4-mini']
    },
    {
      id: 'local',
      name: 'Local Mock',
      baseUrl: '',
      apiKey: '',
      headers: {},
      models: ['cherry-local']
    }
  ],
  settings: {
    providerId: 'local',
    model: 'cherry-local',
    temperature: 0.7,
    maxTokens: null,
    fontSize: 16
  },
  assistants: [
    {
      id: 'assistant-general',
      name: '通用助手',
      description: '适合日常问答、写作和代码解释',
      prompt: '你是一个清晰、可靠、友好的 AI 助手。'
    },
    {
      id: 'assistant-code',
      name: '代码搭档',
      description: '专注工程实现、调试和重构建议',
      prompt: '你是资深全栈工程师，回答要给出可执行方案。'
    }
  ],
  knowledge: [
    {
      id: 'kb-quickstart',
      title: '项目说明',
      content: '这里可以保存长期上下文、产品文档、接口说明或团队规范。'
    }
  ],
  conversations: [
    {
      id: 'conv-welcome',
      title: '欢迎使用 Cherry Copy',
      assistantId: 'assistant-general',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [
        {
          id: 'msg-welcome',
          role: 'assistant',
          content: '你好，我是 Cherry Copy。你可以配置模型服务商，也可以直接用本地模拟回复体验聊天界面。',
          createdAt: new Date().toISOString()
        }
      ]
    }
  ]
};

async function ensureStore() {
  await fs.mkdir(dataDir, { recursive: true });
  try {
    await fs.access(storeFile);
  } catch {
    await writeStore(defaultStore);
  }
}

async function readStore() {
  await ensureStore();
  const raw = await fs.readFile(storeFile, 'utf8');
  const store = JSON.parse(raw);
  return {
    ...store,
    settings: {
      ...defaultStore.settings,
      ...(store.settings || {})
    }
  };
}

async function writeStore(store) {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(storeFile, JSON.stringify(store, null, 2), 'utf8');
}

function now() {
  return new Date().toISOString();
}

function id(prefix) {
  return `${prefix}-${randomBytes(16).toString('hex')}`;
}

function publicProvider(provider) {
  return {
    ...provider,
    headers: provider.headers || {},
    apiKey: provider.apiKey ? '********' : ''
  };
}

function normalizeHeaders(headers) {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return {};
  return Object.fromEntries(
    Object.entries(headers)
      .map(([key, value]) => [String(key).trim(), String(value).trim()])
      .filter(([key, value]) => key && value)
  );
}

function hasHeader(headers, name) {
  return Object.keys(headers).some((key) => key.toLowerCase() === name.toLowerCase());
}

function requestHeaders(provider, extra = {}) {
  const headers = {
    ...normalizeHeaders(provider.headers),
    ...extra
  };
  if (provider.apiKey && !hasHeader(headers, 'Authorization')) {
    headers.Authorization = `Bearer ${provider.apiKey}`;
  }
  return headers;
}

function getActiveProvider(store) {
  return store.providers.find((item) => item.id === store.settings.providerId) || store.providers[0];
}

function normalizeBaseUrl(baseUrl) {
  const normalized = baseUrl.replace(/\/$/, '');
  return normalized.endsWith('/v1') ? normalized : `${normalized}/v1`;
}

function endpoint(baseUrl, pathname) {
  return `${normalizeBaseUrl(baseUrl)}${pathname}`;
}

function assistantPrompt(store, assistantId) {
  return store.assistants.find((item) => item.id === assistantId)?.prompt || '';
}

function buildModelMessages({ store, conversation, userMessage }) {
  const system = assistantPrompt(store, conversation.assistantId);
  const history = conversation.messages
    .filter((message) => ['user', 'assistant'].includes(message.role))
    .slice(-16)
    .map(({ role, content }) => ({ role, content }));
  const lastMessage = history[history.length - 1];

  return [
    ...(system ? [{ role: 'system', content: system }] : []),
    ...history,
    ...(lastMessage?.role === 'user' && lastMessage.content === userMessage ? [] : [{ role: 'user', content: userMessage }])
  ];
}

function applyMaxTokens(body, maxTokens) {
  const value = Number(maxTokens);
  if (Number.isFinite(value) && value > 0) {
    body.max_tokens = Math.floor(value);
  }
  return body;
}

async function callModel({ store, conversation, userMessage }) {
  const provider = getActiveProvider(store);
  const model = store.settings.model || provider.models[0];
  const messages = buildModelMessages({ store, conversation, userMessage });

  if (!provider.apiKey || !provider.baseUrl) {
    return [
      `已收到：${userMessage}`,
      '',
      '当前使用的是本地模拟回复。到“模型”面板填入 OpenAI-compatible 的 Base URL、API Key 和模型名后，就会由后端转发真实模型请求。'
    ].join('\n');
  }

  const body = applyMaxTokens(
    {
      model,
      messages,
      temperature: store.settings.temperature
    },
    store.settings.maxTokens
  );

  const response = await fetch(endpoint(provider.baseUrl, '/chat/completions'), {
    method: 'POST',
    headers: requestHeaders(provider, { 'Content-Type': 'application/json' }),
    signal,
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`模型请求失败：${response.status} ${detail.slice(0, 300)}`);
  }

  const data = await response.json();
  return data.choices?.[0]?.message?.content || '模型没有返回内容。';
}

async function streamModel({ store, conversation, userMessage, onDelta, signal }) {
  const provider = getActiveProvider(store);
  const model = store.settings.model || provider.models[0];
  const messages = buildModelMessages({ store, conversation, userMessage });

  if (!provider.apiKey || !provider.baseUrl) {
    const text = [
      `已收到：${userMessage}`,
      '',
      '当前使用的是本地模拟流式回复。配置真实模型服务商后，会按模型接口逐段输出。'
    ].join('\n');
    for (const chunk of text.match(/.{1,4}/gs) || []) {
      if (signal?.aborted) break;
      onDelta(chunk);
      await new Promise((resolve) => setTimeout(resolve, 35));
    }
    return signal?.aborted ? '' : text;
  }

  const body = applyMaxTokens(
    {
      model,
      messages,
      temperature: store.settings.temperature,
      stream: true
    },
    store.settings.maxTokens
  );

  const fetchOptions = {
    method: 'POST',
    headers: requestHeaders(provider, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(body)
  };
  if (signal?.addEventListener) fetchOptions.signal = signal;

  const response = await fetch(endpoint(provider.baseUrl, '/chat/completions'), fetchOptions);

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`模型请求失败：${response.status} ${detail.slice(0, 300)}`);
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let answer = '';

  try {
    for await (const chunk of response.body) {
      if (signal?.aborted) break;
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;

        const data = JSON.parse(payload);
        const delta = data.choices?.[0]?.delta?.content || '';
        if (delta) {
          answer += delta;
          onDelta(delta);
        }
      }
    }
  } catch (error) {
    if (error.name !== 'AbortError') throw error;
  }

  return answer || '模型没有返回内容。';
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/api/bootstrap', async (_req, res, next) => {
  try {
    const store = await readStore();
    res.json({
      ...store,
      providers: store.providers.map(publicProvider)
    });
  } catch (error) {
    next(error);
  }
});

app.put('/api/settings', async (req, res, next) => {
  try {
    const store = await readStore();
    store.settings = { ...store.settings, ...req.body };
    await writeStore(store);
    res.json(store.settings);
  } catch (error) {
    next(error);
  }
});

app.post('/api/providers', async (req, res, next) => {
  try {
    const store = await readStore();
    const provider = {
      id: id('provider'),
      name: String(req.body.name || '').trim() || '新的模型服务商',
      baseUrl: String(req.body.baseUrl || '').trim(),
      apiKey: String(req.body.apiKey || '').trim(),
      headers: normalizeHeaders(req.body.headers),
      models: Array.isArray(req.body.models) ? req.body.models : []
    };
    store.providers.unshift(provider);
    store.settings.providerId = provider.id;
    store.settings.model = provider.models[0] || '';
    await writeStore(store);
    res.status(201).json({
      provider: publicProvider(provider),
      providers: store.providers.map(publicProvider),
      settings: store.settings
    });
  } catch (error) {
    next(error);
  }
});

app.put('/api/providers/:id', async (req, res, next) => {
  try {
    const store = await readStore();
    const index = store.providers.findIndex((provider) => provider.id === req.params.id);
    if (index < 0) return res.status(404).json({ error: 'Provider not found' });

    const incoming = { ...req.body };
    if (incoming.apiKey === '********') delete incoming.apiKey;
    if ('headers' in incoming) incoming.headers = normalizeHeaders(incoming.headers);
    store.providers[index] = { ...store.providers[index], ...incoming };
    if (store.settings.providerId === req.params.id && !store.providers[index].models.includes(store.settings.model)) {
      store.settings.model = store.providers[index].models[0] || '';
    }
    await writeStore(store);
    res.json({ provider: publicProvider(store.providers[index]), settings: store.settings });
  } catch (error) {
    next(error);
  }
});

app.delete('/api/providers/:id', async (req, res, next) => {
  try {
    const store = await readStore();
    if (store.providers.length <= 1) return res.status(400).json({ error: 'At least one provider is required' });

    const index = store.providers.findIndex((provider) => provider.id === req.params.id);
    if (index < 0) return res.status(404).json({ error: 'Provider not found' });

    store.providers.splice(index, 1);
    if (store.settings.providerId === req.params.id) {
      const nextProvider = store.providers[0];
      store.settings.providerId = nextProvider.id;
      store.settings.model = nextProvider.models[0] || '';
    }
    await writeStore(store);
    res.json({
      providers: store.providers.map(publicProvider),
      settings: store.settings
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/providers/:id/models', async (req, res, next) => {
  try {
    const store = await readStore();
    const provider = store.providers.find((item) => item.id === req.params.id);
    if (!provider) return res.status(404).json({ error: 'Provider not found' });

    const baseUrl = String(req.body.baseUrl || provider.baseUrl || '').trim();
    const apiKey = req.body.apiKey && req.body.apiKey !== '********' ? String(req.body.apiKey).trim() : provider.apiKey;
    const headers = normalizeHeaders(req.body.headers || provider.headers);
    if (!baseUrl) return res.status(400).json({ error: 'Base URL is required' });
    if (!apiKey) return res.status(400).json({ error: 'API Key is required' });

    const modelProvider = { ...provider, baseUrl, apiKey, headers };
    const response = await fetch(endpoint(baseUrl, '/models'), {
      headers: requestHeaders(modelProvider)
    });

    if (!response.ok) {
      const detail = await response.text();
      throw new Error(`模型列表获取失败：${response.status} ${detail.slice(0, 300)}`);
    }

    const data = await response.json();
    const models = (data.data || [])
      .map((item) => item.id)
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));

    res.json({ models });
  } catch (error) {
    next(error);
  }
});

app.post('/api/assistants', async (req, res, next) => {
  try {
    const store = await readStore();
    const assistant = {
      id: id('assistant'),
      name: String(req.body.name || '').trim() || '未命名助手',
      description: String(req.body.description || '').trim(),
      prompt: String(req.body.prompt || '').trim()
    };
    store.assistants.unshift(assistant);
    await writeStore(store);
    res.status(201).json(assistant);
  } catch (error) {
    next(error);
  }
});

app.put('/api/assistants/:id', async (req, res, next) => {
  try {
    const store = await readStore();
    const index = store.assistants.findIndex((assistant) => assistant.id === req.params.id);
    if (index < 0) return res.status(404).json({ error: 'Assistant not found' });

    store.assistants[index] = {
      ...store.assistants[index],
      name: String(req.body.name || '').trim() || store.assistants[index].name,
      description: String(req.body.description || '').trim(),
      prompt: String(req.body.prompt || '').trim()
    };
    await writeStore(store);
    res.json(store.assistants[index]);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/assistants/:id', async (req, res, next) => {
  try {
    const store = await readStore();
    const index = store.assistants.findIndex((assistant) => assistant.id === req.params.id);
    if (index < 0) return res.status(404).json({ error: 'Assistant not found' });
    if (store.assistants.length <= 1) return res.status(400).json({ error: 'At least one assistant is required' });

    const [deleted] = store.assistants.splice(index, 1);
    const fallbackAssistantId = store.assistants[0]?.id;
    store.conversations = store.conversations.map((conversation) => {
      if (conversation.assistantId !== deleted.id) return conversation;
      return {
        ...conversation,
        assistantId: fallbackAssistantId,
        updatedAt: now()
      };
    });

    await writeStore(store);
    res.json({ assistants: store.assistants, conversations: store.conversations });
  } catch (error) {
    next(error);
  }
});

app.post('/api/conversations', async (req, res, next) => {
  try {
    const store = await readStore();
    const conversation = {
      id: id('conv'),
      title: req.body.title || '新的对话',
      assistantId: req.body.assistantId || store.assistants[0]?.id,
      createdAt: now(),
      updatedAt: now(),
      messages: []
    };
    store.conversations.unshift(conversation);
    await writeStore(store);
    res.status(201).json(conversation);
  } catch (error) {
    next(error);
  }
});

app.patch('/api/conversations/:id', async (req, res, next) => {
  try {
    const store = await readStore();
    const conversation = store.conversations.find((item) => item.id === req.params.id);
    if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
    Object.assign(conversation, req.body, { updatedAt: now() });
    await writeStore(store);
    res.json(conversation);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/conversations/:id', async (req, res, next) => {
  try {
    const store = await readStore();
    store.conversations = store.conversations.filter((item) => item.id !== req.params.id);
    await writeStore(store);
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.delete('/api/conversations/:id/messages/:messageId', async (req, res, next) => {
  try {
    const store = await readStore();
    const conversation = store.conversations.find((item) => item.id === req.params.id);
    if (!conversation) return res.status(404).json({ error: 'Conversation not found' });

    const messageIndex = conversation.messages.findIndex((message) => message.id === req.params.messageId);
    if (messageIndex < 0) return res.status(404).json({ error: 'Message not found' });

    const message = conversation.messages[messageIndex];
    const deleteCount =
      message.role === 'user' && conversation.messages[messageIndex + 1]?.role === 'assistant' ? 2 : 1;

    conversation.messages.splice(messageIndex, deleteCount);
    conversation.updatedAt = now();
    await writeStore(store);
    res.json(conversation);
  } catch (error) {
    next(error);
  }
});

app.post('/api/conversations/:id/branches', async (req, res, next) => {
  try {
    const store = await readStore();
    const conversation = store.conversations.find((item) => item.id === req.params.id);
    if (!conversation) return res.status(404).json({ error: 'Conversation not found' });

    const messageIndex = conversation.messages.findIndex((message) => message.id === req.body.messageId);
    if (messageIndex < 0) return res.status(404).json({ error: 'Message not found' });

    const message = conversation.messages[messageIndex];
    const endIndex =
      message.role === 'user' && conversation.messages[messageIndex + 1]?.role === 'assistant'
        ? messageIndex + 1
        : messageIndex;
    const createdAt = now();
    const branch = {
      id: id('conv'),
      title: `${conversation.title || 'Conversation'} 分支`,
      assistantId: conversation.assistantId,
      createdAt,
      updatedAt: createdAt,
      messages: conversation.messages.slice(0, endIndex + 1).map((item) => ({
        ...item,
        id: id('msg')
      }))
    };

    store.conversations.unshift(branch);
    await writeStore(store);
    res.status(201).json(branch);
  } catch (error) {
    next(error);
  }
});

app.post('/api/conversations/:id/messages', async (req, res, next) => {
  try {
    const store = await readStore();
    const conversation = store.conversations.find((item) => item.id === req.params.id);
    if (!conversation) return res.status(404).json({ error: 'Conversation not found' });

    const content = String(req.body.content || '').trim();
    if (!content) return res.status(400).json({ error: 'Message content is required' });

    const replayFromMessageId = String(req.body.replayFromMessageId || '');
    const replayIndex = replayFromMessageId
      ? conversation.messages.findIndex((message) => message.id === replayFromMessageId && message.role === 'user')
      : -1;
    if (replayFromMessageId && replayIndex < 0) return res.status(404).json({ error: 'User message not found' });

    const userMessage =
      replayIndex >= 0
        ? { ...conversation.messages[replayIndex], content, updatedAt: now() }
        : { id: req.body.userMessageId || id('msg'), role: 'user', content, createdAt: now() };
    if (replayIndex >= 0) {
      conversation.messages = conversation.messages.slice(0, replayIndex + 1);
      conversation.messages[replayIndex] = userMessage;
    } else {
      conversation.messages.push(userMessage);
    }
    conversation.title = conversation.title === '新的对话' ? content.slice(0, 24) : conversation.title;

    const answer = await callModel({ store, conversation, userMessage: content });
    const assistantMessage = {
      id: req.body.assistantMessageId || id('msg'),
      role: 'assistant',
      content: answer,
      createdAt: now()
    };
    conversation.messages.push(assistantMessage);
    conversation.updatedAt = now();

    await writeStore(store);
    res.status(201).json({ conversation, messages: [userMessage, assistantMessage] });
  } catch (error) {
    next(error);
  }
});

app.post('/api/conversations/:id/messages/stream', async (req, res) => {
  let completed = false;
  let clientClosed = false;
  const controller = typeof AbortController === 'undefined' ? null : new AbortController();
  const signal = controller?.signal || {
    get aborted() {
      return clientClosed;
    }
  };
  res.on('close', () => {
    if (completed) return;
    clientClosed = true;
    controller?.abort();
  });

  const sendEvent = (event, data) => {
    if (clientClosed || res.writableEnded) return;
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  try {
    const store = await readStore();
    const conversation = store.conversations.find((item) => item.id === req.params.id);
    if (!conversation) return res.status(404).json({ error: 'Conversation not found' });

    const content = String(req.body.content || '').trim();
    if (!content) return res.status(400).json({ error: 'Message content is required' });

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });

    const replayFromMessageId = String(req.body.replayFromMessageId || '');
    const replayIndex = replayFromMessageId
      ? conversation.messages.findIndex((message) => message.id === replayFromMessageId && message.role === 'user')
      : -1;
    if (replayFromMessageId && replayIndex < 0) return res.status(404).json({ error: 'User message not found' });

    const userMessage =
      replayIndex >= 0
        ? { ...conversation.messages[replayIndex], content, updatedAt: now() }
        : { id: req.body.userMessageId || id('msg'), role: 'user', content, createdAt: now() };
    const assistantMessage = {
      id: req.body.assistantMessageId || id('msg'),
      role: 'assistant',
      content: '',
      createdAt: now()
    };

    if (replayIndex >= 0) {
      conversation.messages = conversation.messages.slice(0, replayIndex + 1);
      conversation.messages[replayIndex] = userMessage;
    } else {
      conversation.messages.push(userMessage);
    }
    conversation.title = conversation.title === '新的对话' ? content.slice(0, 24) : conversation.title;
    sendEvent('user', { message: userMessage });
    sendEvent('assistant_start', { message: assistantMessage });

    const answer = await streamModel({
      store,
      conversation,
      userMessage: content,
      signal,
      onDelta: (delta) => sendEvent('delta', { id: assistantMessage.id, delta })
    });

    assistantMessage.content = answer;
    conversation.messages.push(assistantMessage);
    conversation.updatedAt = now();
    await writeStore(store);
    sendEvent('done', { conversation });
    completed = true;
    res.end();
  } catch (error) {
    completed = true;
    console.error(error);
    if (!res.headersSent) {
      res.status(500).json({ error: error.message || 'Internal Server Error' });
    } else {
      sendEvent('error', { error: error.message || 'Internal Server Error' });
      res.end();
    }
  }
});

app.post('/api/knowledge', async (req, res, next) => {
  try {
    const store = await readStore();
    const item = {
      id: id('kb'),
      title: req.body.title || '未命名知识',
      content: req.body.content || ''
    };
    store.knowledge.unshift(item);
    await writeStore(store);
    res.status(201).json(item);
  } catch (error) {
    next(error);
  }
});

const distDir = path.join(assetRoot, 'dist');
app.use(express.static(distDir));
app.get('*', async (_req, res, next) => {
  try {
    await fs.access(path.join(distDir, 'index.html'));
    res.sendFile(path.join(distDir, 'index.html'));
  } catch {
    next();
  }
});

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ error: error.message || 'Internal Server Error' });
});

function openBrowser(url) {
  if (process.env.OPEN_BROWSER === 'false') return;
  const command =
    process.platform === 'win32'
      ? `start "" "${url}"`
      : process.platform === 'darwin'
        ? `open "${url}"`
        : `xdg-open "${url}"`;
  exec(command, () => {});
}

app.listen(port, () => {
  const url = `http://localhost:${port}`;
  console.log(`Cherry Copy server listening on ${url}`);
  console.log(`Data directory: ${dataDir}`);
  openBrowser(url);
});
