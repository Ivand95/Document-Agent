// src/chat/WelcomeScreen.tsx
import AutoAwesome from "@mui/icons-material/AutoAwesome";
import type { AgentDef } from "./chatTypes";

export const WelcomeScreen = ({
  agent,
  suggestions,
  onSuggestion,
}: {
  agent: AgentDef;
  suggestions: string[];
  onSuggestion: (text: string) => void;
}) => (
  <div className="chat-welcome">
    <div className="chat-welcome-icon">
      <AutoAwesome sx={{ fontSize: 28 }} />
    </div>
    <h2>¿En qué puedo ayudarte?</h2>
    <p>{agent.description}</p>
    {suggestions.length > 0 && (
      <div className="chat-welcome-suggestions">
        {suggestions.map((s) => (
          <button
            key={s}
            type="button"
            className="suggestion-chip"
            onClick={() => onSuggestion(s)}
          >
            {s}
          </button>
        ))}
      </div>
    )}
  </div>
);
