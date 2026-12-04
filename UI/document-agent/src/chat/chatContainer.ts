// src/chat/chatContainer.ts
/** Where the chat's MUI portals (dialog, drawer) mount: inside the chat, so they take its styles */
export const chatContainer = () => document.querySelector<HTMLElement>(".chat-dashboard");
