<script setup>
import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import twemoji from 'twemoji';
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';

const state = reactive({
  loading: true,
  sending: false,
  error: '',
  activeTab: 'chat',
  providers: [],
  settings: {},
  assistants: [],
  knowledge: [],
  conversations: []
});

const activeConversationId = ref('');
const draft = ref('');
const editingAssistantId = ref('');
const messagesRef = ref(null);
const messageInputRef = ref(null);
const streamAbortController = ref(null);
const streamingAssistantMessageId = ref('');
const shouldAutoScrollMessages = ref(true);
const editingMessageId = ref('');
const editingMessageDraft = ref('');
const providerDraft = reactive({
  id: '',
  name: '',
  baseUrl: '',
  apiKey: '',
  headersText: '',
  manualModelsText: '',
  discoveredModels: [],
  selectedModels: [],
  loadingModels: false
});
const assistantDraft = reactive({ name: '', description: '', prompt: '' });
const knowledgeDraft = reactive({ title: '', content: '' });
const copiedKey = ref('');
const sidebarCollapsed = ref(false);

const markdown = new MarkdownIt({
  breaks: true,
  html: false,
  linkify: true
});

const defaultFence = markdown.renderer.rules.fence?.bind(markdown.renderer.rules);
markdown.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const rawCode = token.content;
  const language = token.info.trim().split(/\s+/)[0] || 'text';
  const code = defaultFence ? defaultFence(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options);

  return [
    '<div class="code-block">',
    '<div class="code-toolbar">',
    `<span>${markdown.utils.escapeHtml(language)}</span>`,
    `<button type="button" class="copy-code" data-copy="${encodeURIComponent(rawCode)}">复制</button>`,
    '</div>',
    code,
    '</div>'
  ].join('');
};

const activeConversation = computed(() => {
  return state.conversations.find((item) => item.id === activeConversationId.value) || state.conversations[0];
});

const activeProvider = computed(() => {
  return state.providers.find((item) => item.id === state.settings.providerId) || state.providers[0];
});

const activeAssistant = computed(() => {
  return state.assistants.find((item) => item.id === activeConversation.value?.assistantId) || state.assistants[0];
});

const models = computed(() => activeProvider.value?.models || []);
const appFontSize = computed(() => normalizeFontSize(state.settings.fontSize));
const appShellStyle = computed(() => ({
  '--app-font-size': `${appFontSize.value}px`
}));

function normalizeFontSize(value) {
  const size = Number(value);
  if (!Number.isFinite(size)) return 16;
  return Math.min(22, Math.max(12, size));
}

function normalizeMaxTokens(value) {
  if (value === '' || value === null || value === undefined) return null;
  const tokens = Number(value);
  if (!Number.isFinite(tokens) || tokens <= 0) return null;
  return Math.floor(tokens);
}

function formatTime(value) {
  if (!value) return '';
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  }).format(new Date(value));
}

function renderMarkdown(content) {
  const html = DOMPurify.sanitize(markdown.render(content || ''));
  return DOMPurify.sanitize(
    twemoji.parse(html, {
      base: '/twemoji/',
      folder: '64',
      ext: '.png'
    })
  );
}

function parseThinking(content = '') {
  const openTag = '<think>';
  const closeTag = '</think>';
  const openIndex = content.indexOf(openTag);
  if (openIndex < 0) return { thinking: '', answer: content, thinkingDone: false };

  const before = content.slice(0, openIndex);
  const afterOpen = content.slice(openIndex + openTag.length);
  const closeIndex = afterOpen.indexOf(closeTag);
  if (closeIndex < 0) {
    return { thinking: afterOpen.trim(), answer: before.trim(), thinkingDone: false };
  }

  const thinking = afterOpen.slice(0, closeIndex).trim();
  const after = afterOpen.slice(closeIndex + closeTag.length);
  return {
    thinking,
    answer: `${before}${after}`.trim(),
    thinkingDone: true
  };
}

function messageParts(message) {
  return parseThinking(message.content);
}

function normalizeConversation(conversation) {
  return {
    ...conversation,
    messages: conversation.messages.map((message) => ({
      ...message,
      pending: false,
      done: message.role === 'assistant' && Boolean(message.content)
    }))
  };
}

function headersToText(headers = {}) {
  return Object.entries(headers)
    .map(([key, value]) => `${key}: ${value}`)
    .join('\n');
}

function parseHeadersText(text) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .reduce((headers, line) => {
      const separator = line.indexOf(':');
      if (separator <= 0) return headers;
      const key = line.slice(0, separator).trim();
      const value = line.slice(separator + 1).trim();
      if (key && value) headers[key] = value;
      return headers;
    }, {});
}

async function copyText(text, key) {
  if (!text) return;
  await navigator.clipboard.writeText(text);
  copiedKey.value = key;
  window.setTimeout(() => {
    if (copiedKey.value === key) copiedKey.value = '';
  }, 1400);
}

async function onMessagesClick(event) {
  const target = event.target.closest?.('[data-copy]');
  if (!target) return;
  await copyText(decodeURIComponent(target.dataset.copy || ''), target.dataset.copy);
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `请求失败：${response.status}`);
  }
  if (response.status === 204) return null;
  return response.json();
}

async function load() {
  state.loading = true;
  state.error = '';
  try {
    const data = await request('/api/bootstrap');
    Object.assign(state, {
      ...data,
      conversations: data.conversations.map(normalizeConversation),
      loading: false,
      sending: false,
      error: ''
    });
    activeConversationId.value = state.conversations[0]?.id || '';
    syncProviderDraft();
    scrollMessagesToBottom(true);
  } catch (error) {
    state.error = error.message;
    state.loading = false;
  }
}

function syncProviderDraft() {
  const provider = activeProvider.value;
  if (!provider) return;
  Object.assign(providerDraft, {
    id: provider.id,
    name: provider.name,
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey,
    headersText: headersToText(provider.headers),
    manualModelsText: provider.models.join('\n'),
    discoveredModels: [...provider.models],
    selectedModels: [...provider.models],
    loadingModels: false
  });
}

async function updateSettings(patch) {
  state.settings = await request('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({ ...state.settings, ...patch })
  });
  syncProviderDraft();
}

async function selectProvider(providerId) {
  const provider = state.providers.find((item) => item.id === providerId);
  await updateSettings({
    providerId,
    model: provider?.models?.[0] || ''
  });
}

async function createProvider() {
  const data = await request('/api/providers', {
    method: 'POST',
    body: JSON.stringify({})
  });
  state.providers = data.providers;
  state.settings = data.settings;
  syncProviderDraft();
}

async function deleteCurrentProvider() {
  if (state.providers.length <= 1) {
    state.error = '至少保留一个模型服务商';
    return;
  }
  const confirmed = window.confirm(`删除模型服务商“${activeProvider.value?.name}”？`);
  if (!confirmed) return;

  const data = await request(`/api/providers/${state.settings.providerId}`, { method: 'DELETE' });
  state.providers = data.providers;
  state.settings = data.settings;
  syncProviderDraft();
}

async function createConversation() {
  const conversation = await request('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ assistantId: state.assistants[0]?.id })
  });
  state.conversations.unshift(conversation);
  activeConversationId.value = conversation.id;
  state.activeTab = 'chat';
}

async function updateConversation(patch) {
  if (!activeConversation.value) return;
  const updated = await request(`/api/conversations/${activeConversation.value.id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch)
  });
  const index = state.conversations.findIndex((item) => item.id === updated.id);
  state.conversations[index] = updated;
}

async function removeConversation(id) {
  await request(`/api/conversations/${id}`, { method: 'DELETE' });
  state.conversations = state.conversations.filter((item) => item.id !== id);
  if (activeConversationId.value === id) activeConversationId.value = state.conversations[0]?.id || '';
}

async function removeMessage(message) {
  const conversation = activeConversation.value;
  if (!conversation || state.sending) return;
  const confirmed = window.confirm(message.role === 'user' ? '删除这一轮对话？' : '删除这条回复？');
  if (!confirmed) return;

  const updated = await request(`/api/conversations/${conversation.id}/messages/${message.id}`, { method: 'DELETE' });
  replaceConversation(updated);
  if (editingMessageId.value === message.id) cancelEditMessage();
}

async function branchFromMessage(message) {
  const conversation = activeConversation.value;
  if (!conversation || state.sending) return;

  const branch = await request(`/api/conversations/${conversation.id}/branches`, {
    method: 'POST',
    body: JSON.stringify({ messageId: message.id })
  });
  state.conversations.unshift(normalizeConversation(branch));
  activeConversationId.value = branch.id;
  state.activeTab = 'chat';
  cancelEditMessage();
  scrollMessagesToBottom(true);
}

function clearAssistantDraft() {
  editingAssistantId.value = '';
  Object.assign(assistantDraft, { name: '', description: '', prompt: '' });
}

function editAssistant(assistant) {
  editingAssistantId.value = assistant.id;
  Object.assign(assistantDraft, {
    name: assistant.name,
    description: assistant.description,
    prompt: assistant.prompt
  });
}

async function saveAssistant() {
  if (!assistantDraft.name.trim()) return;
  const method = editingAssistantId.value ? 'PUT' : 'POST';
  const url = editingAssistantId.value ? `/api/assistants/${editingAssistantId.value}` : '/api/assistants';
  const assistant = await request(url, {
    method,
    body: JSON.stringify(assistantDraft)
  });

  if (editingAssistantId.value) {
    const index = state.assistants.findIndex((item) => item.id === assistant.id);
    state.assistants[index] = assistant;
  } else {
    state.assistants.unshift(assistant);
  }
  clearAssistantDraft();
}

async function removeAssistant(assistant) {
  if (state.assistants.length <= 1) {
    state.error = '至少保留一个助手';
    return;
  }
  const confirmed = window.confirm(`删除助手“${assistant.name}”？关联对话会切换到默认助手。`);
  if (!confirmed) return;

  const data = await request(`/api/assistants/${assistant.id}`, { method: 'DELETE' });
  state.assistants = data.assistants;
  state.conversations = data.conversations.map(normalizeConversation);
  if (editingAssistantId.value === assistant.id) clearAssistantDraft();
}

function replaceConversation(conversation) {
  conversation = normalizeConversation(conversation);
  const index = state.conversations.findIndex((item) => item.id === conversation.id);
  if (index >= 0) state.conversations[index] = conversation;
  scrollMessagesToBottom();
}

function appendLocalMessage(message, forceScroll = false) {
  const conversation = activeConversation.value;
  if (!conversation) return;
  conversation.messages.push(message);
  scrollMessagesToBottom(forceScroll);
}

function patchLocalMessage(id, patch) {
  const conversation = activeConversation.value;
  const message = conversation?.messages.find((item) => item.id === id);
  if (message) Object.assign(message, patch);
  scrollMessagesToBottom();
}

function isMessagesNearBottom() {
  const messages = messagesRef.value;
  if (!messages) return true;
  return messages.scrollHeight - messages.scrollTop - messages.clientHeight <= 24;
}

function onMessagesScroll() {
  shouldAutoScrollMessages.value = isMessagesNearBottom();
}

function scrollMessagesToBottom(force = false) {
  if (force) shouldAutoScrollMessages.value = true;
  if (!force && !shouldAutoScrollMessages.value) return;
  nextTick(() => {
    if (!messagesRef.value) return;
    messagesRef.value.scrollTop = messagesRef.value.scrollHeight;
  });
}

function resizeMessageInput() {
  nextTick(() => {
    const input = messageInputRef.value;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 400)}px`;
  });
}

function createOptimisticMessages(content) {
  const createdAt = new Date().toISOString();
  const userMessage = {
    id: `local-user-${crypto.randomUUID()}`,
    role: 'user',
    content,
    createdAt
  };
  const assistantMessage = {
    id: `local-assistant-${crypto.randomUUID()}`,
    role: 'assistant',
    content: '',
    createdAt,
    pending: true,
    done: false
  };
  appendLocalMessage(userMessage, true);
  appendLocalMessage(assistantMessage, true);

  if (activeConversation.value?.title === '新的对话') {
    activeConversation.value.title = content.slice(0, 24);
  }

  return { userMessage, assistantMessage };
}

function createPendingAssistantMessage() {
  return {
    id: `local-assistant-${crypto.randomUUID()}`,
    role: 'assistant',
    content: '',
    createdAt: new Date().toISOString(),
    pending: true,
    done: false
  };
}

function applyStreamEvent(event, payload) {
  if (event === 'user') {
    patchLocalMessage(payload.message.id, payload.message);
    return;
  }
  if (event === 'assistant_start') {
    patchLocalMessage(payload.message.id, { ...payload.message, pending: true, done: false });
    return;
  }
  if (event === 'delta') {
    const conversation = activeConversation.value;
    const message = conversation?.messages.find((item) => item.id === payload.id);
    if (message) {
      message.content += payload.delta;
      message.pending = false;
    }
    scrollMessagesToBottom();
    return;
  }
  if (event === 'done') {
    replaceConversation(payload.conversation);
  }
  if (event === 'error') {
    throw new Error(payload.error || '流式输出失败');
  }
}

async function sendStreamingMessage(content, optimistic, signal, options = {}) {
  const response = await fetch(`/api/conversations/${activeConversation.value.id}/messages/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      content,
      userMessageId: optimistic.userMessage.id,
      assistantMessageId: optimistic.assistantMessage.id,
      replayFromMessageId: options.replayFromMessageId
    })
  });

  if (!response.ok || !response.body) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `请求失败：${response.status}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const packets = buffer.split('\n\n');
    buffer = packets.pop() || '';

    for (const packet of packets) {
      const event = packet.match(/^event:\s*(.+)$/m)?.[1]?.trim();
      const dataLine = packet.match(/^data:\s*(.+)$/m)?.[1];
      if (!event || !dataLine) continue;
      applyStreamEvent(event, JSON.parse(dataLine));
    }
  }
}

function stopStreamingMessage() {
  if (!streamAbortController.value) return;
  streamAbortController.value.abort();
  if (streamingAssistantMessageId.value) {
    patchLocalMessage(streamingAssistantMessageId.value, {
      pending: false,
      done: true
    });
  }
}

function startEditMessage(message) {
  if (state.sending || message.role !== 'user') return;
  editingMessageId.value = message.id;
  editingMessageDraft.value = message.content;
}

function cancelEditMessage() {
  editingMessageId.value = '';
  editingMessageDraft.value = '';
}

async function rerunEditedMessage(message) {
  const content = editingMessageDraft.value.trim();
  const conversation = activeConversation.value;
  if (!content || !conversation || state.sending) return;

  const index = conversation.messages.findIndex((item) => item.id === message.id);
  if (index < 0) return;

  const updatedUserMessage = {
    ...message,
    content,
    updatedAt: new Date().toISOString()
  };
  const assistantMessage = createPendingAssistantMessage();
  conversation.messages.splice(index, conversation.messages.length - index, updatedUserMessage, assistantMessage);
  cancelEditMessage();
  scrollMessagesToBottom(true);

  state.sending = true;
  state.error = '';
  const controller = new AbortController();
  streamAbortController.value = controller;
  streamingAssistantMessageId.value = assistantMessage.id;
  try {
    await sendStreamingMessage(
      content,
      { userMessage: updatedUserMessage, assistantMessage },
      controller.signal,
      { replayFromMessageId: updatedUserMessage.id }
    );
  } catch (error) {
    if (error.name === 'AbortError') {
      patchLocalMessage(assistantMessage.id, { pending: false, done: true });
      return;
    }
    state.error = error.message;
    patchLocalMessage(assistantMessage.id, {
      pending: false,
      done: true,
      content: `请求失败：${error.message}`
    });
  } finally {
    state.sending = false;
    streamAbortController.value = null;
    streamingAssistantMessageId.value = '';
  }
}

async function sendMessage() {
  const content = draft.value.trim();
  if (!content || !activeConversation.value || state.sending) return;
  draft.value = '';
  resizeMessageInput();
  state.sending = true;
  state.error = '';
  const optimistic = createOptimisticMessages(content);
  const controller = new AbortController();
  streamAbortController.value = controller;
  streamingAssistantMessageId.value = optimistic.assistantMessage.id;
  try {
    await sendStreamingMessage(content, optimistic, controller.signal);
  } catch (error) {
    if (error.name === 'AbortError') {
      patchLocalMessage(optimistic.assistantMessage.id, {
        pending: false,
        done: true
      });
      return;
    }
    state.error = error.message;
    patchLocalMessage(optimistic.assistantMessage.id, {
      pending: false,
      done: true,
      content: `请求失败：${error.message}`
    });
    draft.value = content;
    resizeMessageInput();
  } finally {
    state.sending = false;
    streamAbortController.value = null;
    streamingAssistantMessageId.value = '';
  }
}

async function fetchProviderModels() {
  providerDraft.loadingModels = true;
  state.error = '';
  try {
    const data = await request(`/api/providers/${providerDraft.id}/models`, {
      method: 'POST',
      body: JSON.stringify({
        baseUrl: providerDraft.baseUrl,
        apiKey: providerDraft.apiKey,
        headers: parseHeadersText(providerDraft.headersText)
      })
    });
    providerDraft.discoveredModels = data.models;
    providerDraft.selectedModels = data.models.filter((model) => providerDraft.selectedModels.includes(model));
    if (!providerDraft.selectedModels.length) providerDraft.selectedModels = data.models.slice(0, 1);
    providerDraft.manualModelsText = providerDraft.selectedModels.join('\n');
  } catch (error) {
    state.error = error.message;
  } finally {
    providerDraft.loadingModels = false;
  }
}

function toggleProviderModel(model, checked) {
  if (checked && !providerDraft.selectedModels.includes(model)) {
    providerDraft.selectedModels.push(model);
  }
  if (!checked) {
    providerDraft.selectedModels = providerDraft.selectedModels.filter((item) => item !== model);
  }
  providerDraft.manualModelsText = providerDraft.selectedModels.join('\n');
}

function syncManualModels() {
  const models = providerDraft.manualModelsText
    .split('\n')
    .map((model) => model.trim())
    .filter(Boolean);
  providerDraft.selectedModels = [...new Set(models)];
  providerDraft.discoveredModels = [...new Set([...providerDraft.discoveredModels, ...models])];
}

async function saveProvider() {
  syncManualModels();
  const models = providerDraft.selectedModels;
  if (!models.length) {
    state.error = '请至少选择一个模型';
    return;
  }
  const data = await request(`/api/providers/${providerDraft.id}`, {
    method: 'PUT',
    body: JSON.stringify({
      name: providerDraft.name,
      baseUrl: providerDraft.baseUrl,
      apiKey: providerDraft.apiKey,
      headers: parseHeadersText(providerDraft.headersText),
      models
    })
  });
  const index = state.providers.findIndex((item) => item.id === data.provider.id);
  state.providers[index] = data.provider;
  state.settings = data.settings;
  syncProviderDraft();
}

async function addKnowledge() {
  if (!knowledgeDraft.title.trim()) return;
  const item = await request('/api/knowledge', {
    method: 'POST',
    body: JSON.stringify(knowledgeDraft)
  });
  state.knowledge.unshift(item);
  Object.assign(knowledgeDraft, { title: '', content: '' });
}

function onEnter(event) {
  if (event.shiftKey) return;
  event.preventDefault();
  sendMessage();
}

onMounted(load);

watch(
  () => [activeConversationId.value, state.activeTab],
  () => {
    if (state.activeTab === 'chat') scrollMessagesToBottom(true);
    resizeMessageInput();
  },
  { flush: 'post' }
);

watch(
  () => activeConversation.value?.messages.length,
  () => {
    if (state.activeTab === 'chat') scrollMessagesToBottom();
  },
  { flush: 'post' }
);

watch(appFontSize, resizeMessageInput, { flush: 'post' });
</script>

<template>
  <div class="app-shell" :class="{ 'sidebar-collapsed': sidebarCollapsed }" :style="appShellStyle">
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-mark">C</div>
        <div>
          <strong>Cherry Copy</strong>
          <span>Web AI Client</span>
        </div>
        <button
          class="sidebar-toggle"
          type="button"
          :title="sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'"
          :aria-label="sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'"
          @click="sidebarCollapsed = !sidebarCollapsed"
        >
          {{ sidebarCollapsed ? '>' : '<' }}
        </button>
      </div>

      <button class="primary-action" @click="createConversation">+ 新建对话</button>

      <nav class="tabs">
        <button :class="{ active: state.activeTab === 'chat' }" @click="state.activeTab = 'chat'">聊天</button>
        <button :class="{ active: state.activeTab === 'assistants' }" @click="state.activeTab = 'assistants'">助手</button>
        <button :class="{ active: state.activeTab === 'knowledge' }" @click="state.activeTab = 'knowledge'">知识库</button>
        <button :class="{ active: state.activeTab === 'models' }" @click="state.activeTab = 'models'">模型</button>
        <button :class="{ active: state.activeTab === 'settings' }" @click="state.activeTab = 'settings'">设置</button>
      </nav>

      <div class="conversation-list">
        <article
          v-for="conversation in state.conversations"
          :key="conversation.id"
          class="conversation-item"
          :class="{ active: activeConversation?.id === conversation.id }"
        >
          <button class="conversation-main" @click="activeConversationId = conversation.id; state.activeTab = 'chat'">
            <span>{{ conversation.title }}</span>
            <small>{{ formatTime(conversation.updatedAt) }}</small>
          </button>
          <button class="conversation-delete" title="删除对话" @click.stop="removeConversation(conversation.id)">×</button>
        </article>
      </div>
    </aside>

    <main class="workspace">
      <div v-if="state.loading" class="empty-state">正在加载...</div>
      <template v-else>
        <header class="topbar">
          <div>
            <h1>{{ activeConversation?.title || '新的对话' }}</h1>
            <p>{{ activeAssistant?.name }} · {{ activeProvider?.name }} · {{ state.settings.model }}</p>
          </div>
          <div class="topbar-actions">
            <select :value="state.settings.model" @change="updateSettings({ model: $event.target.value })">
              <option v-for="model in models" :key="model" :value="model">{{ model }}</option>
            </select>
            <select
              :value="activeConversation?.assistantId"
              @change="updateConversation({ assistantId: $event.target.value })"
            >
              <option v-for="assistant in state.assistants" :key="assistant.id" :value="assistant.id">
                {{ assistant.name }}
              </option>
            </select>
          </div>
        </header>

        <section v-if="state.error" class="error-banner">{{ state.error }}</section>

        <section v-if="state.activeTab === 'chat'" class="chat-layout">
          <div ref="messagesRef" class="messages" @click="onMessagesClick" @scroll="onMessagesScroll">
            <div v-if="!activeConversation?.messages.length" class="empty-state">开始一段新的对话。</div>
            <article
              v-for="message in activeConversation?.messages"
              :key="message.id"
              class="message"
              :class="[message.role, { pending: message.pending }]"
            >
              <div class="avatar">{{ message.role === 'user' ? '你' : 'AI' }}</div>
              <div class="bubble">
                <div v-if="message.pending && !message.content" class="typing-indicator">
                  <span></span>
                  <span></span>
                  <span></span>
                </div>
                <template v-else-if="message.role === 'assistant'">
                  <details
                    v-if="messageParts(message).thinking"
                    class="thinking-box"
                    :class="{ active: !messageParts(message).thinkingDone }"
                    :open="!messageParts(message).thinkingDone"
                  >
                    <summary>
                      <span>{{ messageParts(message).thinkingDone ? '思考结束' : '思考中' }}</span>
                      <span v-if="!messageParts(message).thinkingDone" class="thinking-loader">
                        <span></span>
                        <span></span>
                        <span></span>
                      </span>
                    </summary>
                    <div class="markdown-body thinking-content" v-html="renderMarkdown(messageParts(message).thinking)"></div>
                  </details>
                  <div
                    v-if="messageParts(message).answer"
                    class="markdown-body"
                    v-html="renderMarkdown(messageParts(message).answer)"
                  ></div>
                </template>
                <template v-else-if="message.role === 'user' && editingMessageId === message.id">
                  <textarea
                    v-model="editingMessageDraft"
                    class="message-edit-textarea"
                    @keydown.enter.ctrl.prevent="rerunEditedMessage(message)"
                  />
                  <div class="message-edit-actions">
                    <button type="button" class="copy-message" @click="rerunEditedMessage(message)">保存并重跑</button>
                    <button type="button" class="copy-message" @click="cancelEditMessage">取消</button>
                  </div>
                </template>
                <pre v-else>{{ message.content }}</pre>
                <time>{{ formatTime(message.createdAt) }}</time>
              </div>
              <div
                v-if="message.role === 'user' && editingMessageId !== message.id"
                class="message-actions"
              >
                <button class="copy-message" :disabled="state.sending" @click="startEditMessage(message)">编辑重跑</button>
                <button class="copy-message" :disabled="state.sending" @click="branchFromMessage(message)">分支</button>
                <button class="copy-message danger" :disabled="state.sending" @click="removeMessage(message)">删除</button>
              </div>
              <div v-if="message.role === 'assistant' && message.content && message.done" class="message-actions">
                <button class="copy-message" @click="copyText(message.content, message.id)">
                  {{ copiedKey === message.id ? '已复制' : '复制全部' }}
                </button>
                <button class="copy-message" :disabled="state.sending" @click="branchFromMessage(message)">分支</button>
                <button class="copy-message danger" :disabled="state.sending" @click="removeMessage(message)">删除</button>
              </div>
            </article>
          </div>

          <form class="composer" @submit.prevent="sendMessage">
            <textarea
              ref="messageInputRef"
              v-model="draft"
              placeholder="输入消息，Enter 发送，Shift + Enter 换行"
              @input="resizeMessageInput"
              @keydown.enter="onEnter"
            />
            <button v-if="!state.sending" type="submit" :disabled="!draft.trim()">发送</button>
            <button v-else type="button" class="stop-action" @click="stopStreamingMessage">停止</button>
          </form>
        </section>

        <section v-else-if="state.activeTab === 'assistants'" class="two-column">
          <div class="panel">
            <h2>{{ editingAssistantId ? '编辑助手' : '新增助手' }}</h2>
            <label>名称</label>
            <input v-model="assistantDraft.name" placeholder="例如：产品经理、代码审查、翻译助手" />
            <label>描述</label>
            <input v-model="assistantDraft.description" placeholder="这个助手适合处理什么任务" />
            <label>系统提示词</label>
            <textarea v-model="assistantDraft.prompt" placeholder="定义助手的角色、输出风格、约束和工作流程" />
            <div class="button-row">
              <button class="primary-action" @click="saveAssistant">
                {{ editingAssistantId ? '保存修改' : '创建助手' }}
              </button>
              <button v-if="editingAssistantId" class="ghost" @click="clearAssistantDraft">取消</button>
            </div>
          </div>

          <div class="panel-list">
            <article v-for="assistant in state.assistants" :key="assistant.id" class="card assistant-card">
              <div>
                <h2>{{ assistant.name }}</h2>
                <p>{{ assistant.description }}</p>
              </div>
              <div class="button-row">
                <button class="ghost" @click="editAssistant(assistant)">自定义</button>
                <button class="ghost danger" @click="removeAssistant(assistant)">删除</button>
              </div>
              <pre>{{ assistant.prompt }}</pre>
            </article>
          </div>
        </section>

        <section v-else-if="state.activeTab === 'knowledge'" class="two-column">
          <div class="panel">
            <h2>新增知识</h2>
            <input v-model="knowledgeDraft.title" placeholder="标题" />
            <textarea v-model="knowledgeDraft.content" placeholder="内容、文档片段或项目背景" />
            <button class="primary-action" @click="addKnowledge">保存知识</button>
          </div>
          <div class="panel-list">
            <article v-for="item in state.knowledge" :key="item.id" class="card">
              <h2>{{ item.title }}</h2>
              <p>{{ item.content }}</p>
            </article>
          </div>
        </section>

        <section v-else-if="state.activeTab === 'models'" class="settings-page">
          <div class="panel provider-list-panel">
            <div class="panel-header">
              <h2>模型服务商</h2>
              <button class="ghost" @click="createProvider">新增</button>
            </div>
            <div class="provider-list">
              <button
                v-for="provider in state.providers"
                :key="provider.id"
                class="provider-list-item"
                :class="{ active: provider.id === state.settings.providerId }"
                @click="selectProvider(provider.id)"
              >
                <span>{{ provider.name }}</span>
                <small>{{ provider.models?.length || 0 }} 个模型</small>
              </button>
            </div>
          </div>

          <div class="provider-detail-stack">
            <div class="panel">
              <div class="panel-header">
                <h2>服务商配置</h2>
                <button class="ghost danger" @click="deleteCurrentProvider">删除当前服务商</button>
              </div>
              <label>名称</label>
              <input v-model="providerDraft.name" />
              <label>Base URL</label>
              <input v-model="providerDraft.baseUrl" placeholder="https://api.openai.com/v1" />
              <label>API Key</label>
              <input v-model="providerDraft.apiKey" type="password" placeholder="sk-..." />
              <label>自定义请求头</label>
              <textarea
                v-model="providerDraft.headersText"
                class="headers-textarea"
                placeholder="每行一个，例如：&#10;X-API-Key: your-key&#10;HTTP-Referer: https://example.com"
              />
              <span class="hint-text">没有填写 Authorization 时，会自动使用 API Key 生成 Bearer Token。</span>
              <div class="button-row">
                <button class="ghost" @click="fetchProviderModels">
                  {{ providerDraft.loadingModels ? '获取中...' : '获取模型列表' }}
                </button>
                <span class="hint-text">从 {{ providerDraft.baseUrl || 'Base URL' }}/models 读取</span>
              </div>
              <label>方式一：从模型列表勾选</label>
              <div class="model-picker">
                <label
                  v-for="model in providerDraft.discoveredModels"
                  :key="model"
                  class="model-option"
                >
                  <input
                    type="checkbox"
                    :checked="providerDraft.selectedModels.includes(model)"
                    @change="toggleProviderModel(model, $event.target.checked)"
                  />
                  <span>{{ model }}</span>
                </label>
                <div v-if="!providerDraft.discoveredModels.length" class="model-empty">
                  输入 Base URL 和 API Key 后点击“获取模型列表”。
                </div>
              </div>
              <label>方式二：直接输入模型名</label>
              <textarea
                v-model="providerDraft.manualModelsText"
                class="models-textarea"
                placeholder="每行一个模型名，例如：&#10;gpt-4o-mini&#10;deepseek-chat&#10;qwen-plus"
                @blur="syncManualModels"
              />
              <span class="hint-text">如果服务商不支持 /models，可以直接填写模型名后保存。</span>
              <button class="primary-action" @click="saveProvider">保存服务商</button>
            </div>

            <div class="panel">
              <h2>生成参数</h2>
              <label>当前模型</label>
              <select :value="state.settings.model" @change="updateSettings({ model: $event.target.value })">
                <option v-for="model in models" :key="model" :value="model">{{ model }}</option>
              </select>
              <label>Temperature {{ state.settings.temperature }}</label>
              <input
                type="range"
                min="0"
                max="2"
                step="0.1"
                :value="state.settings.temperature"
                @input="updateSettings({ temperature: Number($event.target.value) })"
              />
              <label>Max Tokens</label>
              <input
                type="number"
                min="1"
                placeholder="不限制"
                :value="state.settings.maxTokens ?? ''"
                @input="updateSettings({ maxTokens: normalizeMaxTokens($event.target.value) })"
              />
            </div>
          </div>
        </section>

        <section v-else-if="state.activeTab === 'settings'" class="system-settings-page">
          <div class="panel">
            <h2>系统设置</h2>
            <label>页面字号 {{ appFontSize }}px</label>
            <div class="font-size-control">
              <input
                type="range"
                min="12"
                max="22"
                step="1"
                :value="appFontSize"
                @input="updateSettings({ fontSize: Number($event.target.value) })"
              />
              <input
                class="font-size-number"
                type="number"
                min="12"
                max="22"
                :value="appFontSize"
                @change="updateSettings({ fontSize: Number($event.target.value) })"
              />
            </div>
          </div>
        </section>
      </template>
    </main>
  </div>
</template>
