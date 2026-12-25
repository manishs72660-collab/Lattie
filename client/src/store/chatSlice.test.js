import test from "node:test";
import assert from "node:assert/strict";
import reducer, {
  chatStarted,
  userMessageAdded,
  liveToken,
  streamDone,
  streamFailed,
  newChat,
} from "./chatSlice.js";

const initial = reducer(undefined, { type: "@@INIT" });

test("Chat A tokens do not enter Chat B", () => {
  let state = reducer(initial, chatStarted({ chatId: "a" }));
  state = reducer(state, userMessageAdded({ chatId: "a", requestId: "r1", content: "Question A" }));
  state = reducer(state, chatStarted({ chatId: "b" }));
  state = reducer(state, liveToken({ chatId: "a", requestId: "r1", text: "Answer A" }));
  assert.equal(state.conversations.b.messages.length, 0);
  assert.equal(state.conversations.a.live.text, "Answer A");
});

test("New Chat remains empty while Chat A completes", () => {
  let state = reducer(initial, chatStarted({ chatId: "a" }));
  state = reducer(state, userMessageAdded({ chatId: "a", requestId: "r1", content: "Question A" }));
  state = reducer(state, newChat());
  state = reducer(state, streamDone({
    chatId: "a",
    requestId: "r1",
    content: "Final answer",
    route: "vector",
    grounded: true,
    sources: [],
    steps: [],
  }));
  assert.equal(state.activeId, null);
  assert.equal(state.conversations.a.messages.length, 2);
  assert.equal(state.conversations.a.messages[1].content, "Final answer");
});

test("simultaneous requests never mix", () => {
  let state = reducer(initial, chatStarted({ chatId: "a" }));
  state = reducer(state, userMessageAdded({ chatId: "a", requestId: "r1", content: "A" }));
  state = reducer(state, chatStarted({ chatId: "b" }));
  state = reducer(state, userMessageAdded({ chatId: "b", requestId: "r2", content: "B" }));
  state = reducer(state, liveToken({ chatId: "a", requestId: "r1", text: "A1" }));
  state = reducer(state, liveToken({ chatId: "b", requestId: "r2", text: "B1" }));
  assert.equal(state.conversations.a.live.text, "A1");
  assert.equal(state.conversations.b.live.text, "B1");
});

test("stream failure updates only the original conversation", () => {
  let state = reducer(initial, chatStarted({ chatId: "a" }));
  state = reducer(state, userMessageAdded({ chatId: "a", requestId: "r1", content: "A" }));
  state = reducer(state, chatStarted({ chatId: "b" }));
  state = reducer(state, streamFailed({ chatId: "a", requestId: "r1", error: "cancelled" }));
  assert.equal(state.conversations.a.error, "cancelled");
  assert.equal(state.conversations.b.error, null);
});
