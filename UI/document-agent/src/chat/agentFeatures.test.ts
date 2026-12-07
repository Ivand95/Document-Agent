import { describe, expect, it } from "vitest";
import type { MyPermissions } from "../utils/axios";
import { agentFeatures, visibleAgents } from "./agentFeatures";

const perms = (agents: string[], features: string[] = []): MyPermissions => ({
  user_id: "u",
  perm_version: 1,
  roles: [],
  agents,
  admin_areas: [],
  doc_categories: [],
  capabilities: [],
  features,
});

describe("visibleAgents", () => {
  it("offers the assistant while permissions load", () => {
    expect(visibleAgents(null)).toEqual(["assistant"]);
  });

  it("shows the assistant for documents or reports, and audio for audio", () => {
    expect(visibleAgents(perms(["documents"]))).toEqual(["assistant"]);
    expect(visibleAgents(perms(["reports"]))).toEqual(["assistant"]);
    expect(visibleAgents(perms(["documents", "reports", "audio"]))).toEqual(["assistant", "audio"]);
    expect(visibleAgents(perms(["audio"]))).toEqual(["audio"]);
  });

  it("falls back to the assistant when nothing is allowed", () => {
    expect(visibleAgents(perms([]))).toEqual(["assistant"]);
  });
});

describe("agentFeatures", () => {
  const none = { attachments: false, tools: false, skills: false, reports: false };

  it("offers nothing until permissions load", () => {
    expect(agentFeatures("assistant", null)).toEqual(none);
  });

  it("gives the assistant attachments with the feature", () => {
    expect(agentFeatures("assistant", perms(["documents"], ["chat_attachments"]))).toEqual({ ...none, attachments: true });
    expect(agentFeatures("assistant", perms(["documents"]))).toEqual(none);
  });

  it("gives the assistant tools, skills and reports with the reports agent", () => {
    expect(agentFeatures("assistant", perms(["reports"]))).toEqual({ attachments: false, tools: true, skills: true, reports: true });
    expect(agentFeatures("assistant", perms(["documents", "reports"], ["chat_attachments"]))).toEqual({
      attachments: true,
      tools: true,
      skills: true,
      reports: true,
    });
  });

  it("gives audio nothing", () => {
    expect(agentFeatures("audio", perms(["audio", "reports"], ["chat_attachments"]))).toEqual(none);
  });
});
