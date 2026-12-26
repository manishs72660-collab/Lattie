import { createSlice, createAsyncThunk } from "@reduxjs/toolkit";
import { fetchEventSource } from "@microsoft/fetch-event-source";
import { API } from "../api.js";

function storageKey(state) {
  let userId = state.auth.user?.id;
  if (!userId && state.auth.token) {
    try {
      const encoded = state.auth.token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      const payload = encoded.padEnd(Math.ceil(encoded.length / 4) * 4, "=");
      userId = JSON.parse(atob(payload)).id;
    } catch (error) {
      throw new Error("Could not identify the signed-in user for local chat history", { cause: error });
    }
  }
  if (!userId) throw new Error("Sign in before loading chat history");
  return `lattice:chats:${userId}`;
}

function readChats(state) {
  return JSON.parse(localStorage.getItem(storageKey(state)) || "[]");
}

function writeChats(state, chats) {
  localStorage.setItem(storageKey(state), JSON.stringify(chats));
}

const emptyLive = { steps: [], text: "", route: null };
const streamControllers = new Map();

function persistConversation(state, chatId) {
  const conversation = state.chat.conversations[chatId];
  if (!conversation) return;
  const chats = readChats(state).filter((item) => item._id !== chatId);
  const chat = {
    _id: chatId,
    title: conversation.messages.find((message) => message.role === "user")?.content.slice(0, 60) || "New chat",
    messages: conversation.messages,
    updatedAt: new Date().toISOString(),
  };
  writeChats(state, [chat, ...chats].slice(0, 50));
}

export const fetchChats = createAsyncThunk("chat/list", async (_, { getState }) => readChats(getState()));
export const openChat = createAsyncThunk("chat/open", async (id, { getState }) => {
  const chat = readChats(getState()).find((item) => item._id === id);
  if (!chat) throw new Error("Chat not found in this browser");
  return chat;
});
export const deleteChat = createAsyncThunk("chat/delete", async (id, { getState }) => {
  const chats = readChats(getState()).filter((item) => item._id !== id);
  writeChats(getState(), chats);
  return id;
});

export const cancelChatStream = createAsyncThunk("chat/cancel", async ({ chatId, requestId }, { dispatch }) => {
  streamControllers.get(requestId)?.abort();
  streamControllers.delete(requestId);
  dispatch(streamFailed({ chatId, requestId, error: "Response cancelled" }));
});

export const sendMessage = createAsyncThunk("chat/send", async (question, { dispatch, getState, requestId, signal }) => {
  const chatId = getState().chat.activeId || crypto.randomUUID();
  dispatch(chatStarted({ chatId }));
  // Take the history BEFORE adding the new question, so it is not sent twice.
  const history = getState().chat.conversations[chatId].messages
    .slice(-6)
    .map(({ role, content }) => ({ role, content: String(content || "").slice(0, 1500) }))
    .filter((message) => message.content.trim());
  dispatch(userMessageAdded({ chatId, requestId, content: question }));
  persistConversation(getState(), chatId);

  const controller = new AbortController();
  streamControllers.set(requestId, controller);
  signal.addEventListener("abort", () => controller.abort());
  let receivedAnswer = false;
  class Fatal extends Error {}

  try {
    await fetchEventSource(`${API}/chat/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${localStorage.getItem("token")}` },
      body: JSON.stringify({ question, chatId, history }),
      signal: controller.signal,
      openWhenHidden: true,
      async onopen(res) {
        if (res.ok) return;
        const data = await res.json().catch(() => ({}));
        throw new Fatal(data.error || "Could not reach the server");
      },
      onmessage(ev) {
        if (!ev.event) return;
        const data = ev.data ? JSON.parse(ev.data) : {};
        if (ev.event === "step") dispatch(liveStep({ chatId, requestId, text: data.text }));
        if (ev.event === "reset") dispatch(liveReset({ chatId, requestId }));
        if (ev.event === "token") dispatch(liveToken({ chatId, requestId, text: data.text }));
        if (ev.event === "done") {
          receivedAnswer = true;
          dispatch(streamDone({ chatId, requestId, ...data }));
        }
        if (ev.event === "error") throw new Fatal(data.error);
      },
      onerror(err) {
        throw err;
      },
    });

    if (!receivedAnswer) throw new Fatal("The server closed the response without an answer");
  } catch (error) {
    if (!controller.signal.aborted) {
      dispatch(streamFailed({ chatId, requestId, error: error.message || "Connection lost" }));
    }
  } finally {
    streamControllers.delete(requestId);
  }
  persistConversation(getState(), chatId);
  dispatch(fetchChats());
});

const slice = createSlice({
  name: "chat",
  initialState: { chats: [], activeId: null, conversations: {} },
  reducers: {
    newChat(s) { s.activeId = null; },
    chatStarted(s, { payload }) {
      s.activeId = payload.chatId;
      s.conversations[payload.chatId] ||= { messages: [], streaming: false, live: emptyLive, error: null, requestId: null };
    },
    userMessageAdded(s, { payload }) {
      const conversation = s.conversations[payload.chatId];
      if (!conversation) return;
      if (!conversation.messages.some((message) => message.role === "user" && message.requestId === payload.requestId)) {
        conversation.messages.push({ role: "user", content: payload.content, requestId: payload.requestId });
      }
      conversation.streaming = true;
      conversation.live = { steps: [], text: "", route: null };
      conversation.error = null;
      conversation.requestId = payload.requestId;
    },
    liveStep(s, { payload }) {
      const conversation = s.conversations[payload.chatId];
      if (conversation?.requestId === payload.requestId) conversation.live.steps.push(payload.text);
    },
    liveReset(s, { payload }) {
      const conversation = s.conversations[payload.chatId];
      if (conversation?.requestId === payload.requestId) conversation.live.text = "";
    },
    liveToken(s, { payload }) {
      const conversation = s.conversations[payload.chatId];
      if (conversation?.requestId === payload.requestId) conversation.live.text += payload.text;
    },
    streamDone(s, { payload }) {
      const conversation = s.conversations[payload.chatId];
      if (!conversation || conversation.requestId !== payload.requestId) return;
      if (!conversation.messages.some((message) => message.role === "assistant" && message.requestId === payload.requestId)) {
        conversation.messages.push({
          role: "assistant",
          content: payload.content,
          route: payload.route,
          grounded: payload.grounded,
          sources: payload.sources,
          steps: payload.steps,
          requestId: payload.requestId,
        });
      }
      conversation.streaming = false;
      conversation.live = emptyLive;
      conversation.error = null;
    },
    streamFailed(s, { payload }) {
      const conversation = s.conversations[payload.chatId];
      if (!conversation || conversation.requestId !== payload.requestId) return;
      conversation.streaming = false;
      conversation.live = emptyLive;
      conversation.error = payload.error;
    },
  },
  extraReducers: (b) => {
    b.addCase(fetchChats.fulfilled, (s, { payload }) => { s.chats = payload; });
    b.addCase(openChat.fulfilled, (s, { payload }) => {
      s.activeId = payload._id;
      // An answer is still streaming into this chat: do not overwrite it.
      if (s.conversations[payload._id]?.streaming) return;
      s.conversations[payload._id] = {
        messages: payload.messages,
        streaming: false,
        live: { ...emptyLive },
        error: null,
        requestId: null,
      };
    });
    b.addCase(deleteChat.fulfilled, (s, { payload }) => {
      s.chats = s.chats.filter((c) => c._id !== payload);
      delete s.conversations[payload];
      if (s.activeId === payload) s.activeId = null;
    });
  },
});

export const { newChat, chatStarted, userMessageAdded, liveStep, liveReset, liveToken, streamDone, streamFailed } = slice.actions;
export default slice.reducer;