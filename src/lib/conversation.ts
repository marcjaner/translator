import { useCallback, useMemo, useRef, useState } from "react";
import type { Message, Turn } from "./types";

export const uid = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

/** How many previous turns go to the translator as context. Short on purpose. */
const CONTEXT_TURNS = 6;

/**
 * The conversation lives in memory only (v1: no history is stored).
 * Live and written mode share it, so switching modes keeps the thread and the context.
 */
export function useConversation(initial: Message[] = []) {
  const [messages, setMessages] = useState<Message[]>(initial);
  const ref = useRef(messages);
  ref.current = messages;

  const add = useCallback((m: Message) => setMessages((ms) => [...ms, m]), []);
  const update = useCallback(
    (id: string, patch: Partial<Message>) => setMessages((ms) => ms.map((m) => (m.id === id ? { ...m, ...patch } : m))),
    [],
  );
  const clear = useCallback(() => setMessages([]), []);
  const context = useCallback(
    (): Turn[] =>
      ref.current
        .filter((m) => !m.status && m.translation)
        .slice(-CONTEXT_TURNS)
        .map((m) => ({ source: m.source_text, translation: m.translation })),
    [],
  );

  return useMemo(() => ({ messages, add, update, clear, context }), [messages, add, update, clear, context]);
}

export type Conversation = ReturnType<typeof useConversation>;
