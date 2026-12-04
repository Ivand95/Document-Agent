// src/chat/MessageList.tsx
import ArrowDownward from "@mui/icons-material/ArrowDownward";
import AutoAwesome from "@mui/icons-material/AutoAwesome";
import { CircularProgress, IconButton } from "@mui/material";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Message } from "./chatTypes";
import { MessageBubble } from "./MessageBubble";
import type { StepView } from "./reportRules";

/** The messages, or `empty` (welcome screen or a refusal panel) when there are none. Keyed per conversation. */
export const MessageList = ({
  messages,
  thinking,
  steps,
  empty,
}: {
  messages: Message[];
  thinking: boolean;
  /** Reports agent: the steps of the answer being prepared */
  steps: StepView[];
  empty: ReactNode;
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const [showScrollDown, setShowScrollDown] = useState(false);

  // The smooth scroll fires scroll events: handleScroll hides the button when it reaches the bottom
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleScroll = () => {
    const el = containerRef.current;
    if (!el) return;
    setShowScrollDown(el.scrollHeight - el.scrollTop - el.clientHeight > 8);
  };

  const scrollToBottom = () => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
    setShowScrollDown(false);
  };

  return (
    <>
      <div ref={containerRef} className="chat-messages" onScroll={handleScroll}>
        {messages.length === 0 ? (
          empty
        ) : (
          <>
            {messages.map((msg) => (
              <MessageBubble key={msg.id} msg={msg} />
            ))}
            {thinking && (
              <div
                className="chat-message chat-message--assistant"
                role="status"
                aria-live="polite"
                aria-label={steps.length ? steps[steps.length - 1].text : "El agente está pensando"}
              >
                <div className="chat-message-avatar" aria-hidden>
                  <AutoAwesome sx={{ fontSize: 28 }} />
                </div>
                <div className="chat-message-bubble chat-message-bubble--thinking">
                  {steps.length === 0 ? (
                    <>
                      <CircularProgress size={18} sx={{ color: "var(--chat-text)" }} />
                      <span className="chat-message-thinking-text">Analizando…</span>
                    </>
                  ) : (
                    <div className="chat-steps">
                      <div className="chat-step chat-step--current">
                        <CircularProgress size={16} sx={{ color: "var(--chat-text)", flexShrink: 0 }} />
                        <span>{steps[steps.length - 1].text}…</span>
                      </div>
                      {steps.length > 1 && (
                        <ul className="chat-steps-done">
                          {steps.slice(0, -1).map((step, i) => (
                            <li key={`${i}:${step.text}`}>✓ {step.text}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
            <div ref={endRef} className="chat-messages-anchor" aria-hidden />
          </>
        )}
      </div>
      {showScrollDown && messages.length > 0 && (
        <IconButton className="chat-arrow-down" color="inherit" onClick={scrollToBottom} size="small" aria-label="Ir al final">
          <ArrowDownward fontSize="small" />
        </IconButton>
      )}
    </>
  );
};
