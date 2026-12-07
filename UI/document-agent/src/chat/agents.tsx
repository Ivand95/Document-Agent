// src/chat/agents.tsx
import AutoAwesome from "@mui/icons-material/AutoAwesome";
import GraphicEq from "@mui/icons-material/GraphicEq";
import { assistantWebSocket, audioAgentWebSocket } from "../utils/axios";
import type { AgentDef, AgentId, ApiAgentId } from "./chatTypes";

export const API_AGENT_IDS: Record<AgentId, ApiAgentId> = {
  assistant: "assistant",
  audio: "audio",
};

export const AGENTS: AgentDef[] = [
  {
    id: "assistant",
    name: "Asistente",
    title: "Asistente",
    subtitle: "Documentos e informes",
    description: "Consulta tus documentos y prepara informes con tus herramientas",
    suggestions: [
      "Plan estratégico de la cooperativa",
      "Funciones del equipo de trabajo",
      "Valores de la cooperativa",
      "Resumen de campañas de Meta Ads del último mes",
      "Comparativa de contactos nuevos por semana",
      "Informe mensual de resultados",
    ],
    icon: <AutoAwesome sx={{ fontSize: 14 }} />,
    connect: assistantWebSocket,
  },
  {
    id: "audio",
    name: "Llamadas",
    title: "Llamadas",
    subtitle: "Procesa y consulta transcripciones de audio",
    description: "Trabaja con grabaciones y transcripciones",
    suggestions: [
      "Resumen de la última reunión",
      "¿Qué decisiones se tomaron?",
      "Temas pendientes de seguimiento",
    ],
    icon: <GraphicEq sx={{ fontSize: 14 }} />,
    connect: audioAgentWebSocket,
  },
];
