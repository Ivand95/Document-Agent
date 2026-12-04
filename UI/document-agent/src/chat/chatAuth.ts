// src/chat/chatAuth.ts
import { createContext, useContext } from "react";

/** The signed-in user's token, for deep chat components that call the API (e.g. a report download) */
export const ChatTokenContext = createContext("");

export const useChatToken = () => useContext(ChatTokenContext);
