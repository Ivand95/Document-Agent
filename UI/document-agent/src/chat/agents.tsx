// src/chat/agents.tsx
import Assessment from "@mui/icons-material/Assessment";
import Description from "@mui/icons-material/Description";
import GraphicEq from "@mui/icons-material/GraphicEq";
import {
  audioAgentWebSocket,
  documentAgentWebSocket,
  reportsAgentWebSocket,
} from "../utils/axios";
import type { AgentDef, AgentId, ApiAgentId } from "./chatTypes";

export const API_AGENT_IDS: Record<AgentId, ApiAgentId> = {
  document: "documents",
  audio: "audio",
  reports: "reports",
};

export const AGENTS: AgentDef[] = [
  {
    id: "document",
    name: "Document Agent",
    title: "Document Agent",
    subtitle: "Asistente inteligente de documentación",
    description: "Consulta y analiza tus documentos",
    suggestions: [
      "Plan estratégico de la cooperativa",
      "Funciones del equipo de trabajo",
      "Valores de la cooperativa",
    ],
    icon: <Description sx={{ fontSize: 14 }} />,
    connect: documentAgentWebSocket,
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
  {
    id: "reports",
    name: "Informes",
    title: "Informes",
    subtitle: "Informes con los datos de tus herramientas",
    description: "Prepara informes con datos de tus herramientas",
    suggestions: [
      "Resumen de campañas de Meta Ads del último mes",
      "Comparativa de contactos nuevos por semana",
      "Informe mensual de resultados",
    ],
    icon: <Assessment sx={{ fontSize: 14 }} />,
    connect: reportsAgentWebSocket,
  },
];
