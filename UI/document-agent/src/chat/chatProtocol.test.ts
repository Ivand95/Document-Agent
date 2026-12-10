import { describe, expect, it } from "vitest";
import { authFrame, historyToMessages, mcpToggleFrame, mcpsFrame, messageFrame, parseFrame, webSourcesOf } from "./chatProtocol";
import { textContent } from "./chatTypes";

describe("authFrame", () => {
  it("sends only the token for a new conversation", () => {
    expect(JSON.parse(authFrame("jwt"))).toEqual({ type: "auth", token: "jwt" });
    expect(JSON.parse(authFrame("jwt", null))).toEqual({ type: "auth", token: "jwt" });
  });

  it("adds the conversation to reconnect to", () => {
    expect(JSON.parse(authFrame("jwt", "c1"))).toEqual({ type: "auth", token: "jwt", conversation_id: "c1" });
  });
});

describe("parseFrame", () => {
  it("reads ready with its history and warnings", () => {
    const raw = JSON.stringify({
      type: "ready",
      conversation_id: "c1",
      history: [{ role: "user", content: "hola" }, { role: "assistant", content: "¿qué tal?" }, { bad: true }],
      warnings: ["cambió", 3],
      attachments: [],
    });
    expect(parseFrame(raw)).toEqual({
      kind: "ready",
      conversationId: "c1",
      history: [
        { role: "user", content: "hola" },
        { role: "assistant", content: "¿qué tal?" },
      ],
      warnings: ["cambió"],
      attachments: [],
    });
  });

  it("reads a ready without the new fields (older backend)", () => {
    expect(parseFrame(JSON.stringify({ type: "ready" }))).toEqual({
      kind: "ready",
      conversationId: null,
      history: [],
      warnings: [],
      attachments: [],
    });
  });

  it("reads an answer", () => {
    const content = { answer: "a", document_reference: "", section_reference: "", department_reference: "", tags: "" };
    expect(parseFrame(JSON.stringify({ type: "answer", conversation_id: "c1", content }))).toEqual({
      kind: "answer",
      conversationId: "c1",
      content,
      attachments: null,
      report: null,
      mode: null,
      models: [],
    });
  });

  it("reads mode and models", () => {
    const event = parseFrame(
      JSON.stringify({ type: "answer", conversation_id: "c1", content: "Hola", mode: "chat", models: ["openai:gpt-x", 3] }),
    );
    expect(event).toMatchObject({ kind: "answer", mode: "chat", models: ["openai:gpt-x"] });
  });

  it("defaults them on other agents", () => {
    const event = parseFrame(JSON.stringify({ type: "answer", content: "Hola" }));
    expect(event).toMatchObject({ kind: "answer", mode: null, models: [] });
  });

  it("wraps a plain-text answer", () => {
    expect(parseFrame(JSON.stringify({ type: "answer", content: "hola" }))).toMatchObject({
      kind: "answer",
      content: textContent("hola"),
    });
  });

  it("reads errors with and without a code", () => {
    const conversations = [{ id: "c1" }];
    expect(parseFrame(JSON.stringify({ type: "error", code: "conversation_limit", content: "max", conversations }))).toEqual({
      kind: "error",
      code: "conversation_limit",
      content: "max",
      conversations,
    });
    expect(parseFrame(JSON.stringify({ type: "error", content: "falló" }))).toEqual({
      kind: "error",
      code: null,
      content: "falló",
      conversations: [],
    });
  });

  it("ignores other frames and rejects invalid JSON", () => {
    expect(parseFrame(JSON.stringify({ type: "something_else" }))).toEqual({ kind: "other" });
    expect(parseFrame("not json")).toBeNull();
    expect(parseFrame("null")).toBeNull();
  });
});

describe("historyToMessages", () => {
  it("turns the history into plain messages without times", () => {
    const messages = historyToMessages([
      { role: "user", content: "hola" },
      { role: "system", content: "x" },
      { role: "assistant", content: "**sí**" },
    ]);
    expect(messages.map((m) => [m.role, m.content.answer, m.timestamp])).toEqual([
      ["user", "hola", null],
      ["assistant", "**sí**", null],
    ]);
    expect(new Set(messages.map((m) => m.id)).size).toBe(2);
  });
});

describe("attachments in frames", () => {
  const file = {
    id: "f1",
    filename: "contrato.pdf",
    kind: "document",
    media_type: "application/pdf",
    size_bytes: 10,
    chars: 5,
    truncated: false,
    removed_sections: 0,
    expires_at: "2026-12-03T12:00:00Z",
  };

  it("reads the conversation's files from ready and answer", () => {
    const ready = parseFrame(JSON.stringify({ type: "ready", conversation_id: "c1", attachments: [file, { bad: 1 }] }));
    expect(ready).toMatchObject({ kind: "ready", attachments: [file] });
    const answer = parseFrame(JSON.stringify({ type: "answer", content: { answer: "a" }, attachments: [file] }));
    expect(answer).toMatchObject({ kind: "answer", attachments: [file] });
  });
});

describe("messageFrame", () => {
  it("sends plain text without new files", () => {
    expect(messageFrame("hola", [])).toBe("hola");
  });

  it("sends JSON with the new files", () => {
    expect(JSON.parse(messageFrame("¿y esto?", ["f1", "f2"]))).toEqual({ message: "¿y esto?", attachments: ["f1", "f2"] });
  });
});

describe("reports frames", () => {
  it("reads progress", () => {
    expect(parseFrame(JSON.stringify({ type: "progress", stage: "tool", content: "Consultando Meta Ads…" }))).toEqual({
      kind: "progress",
      stage: "tool",
      content: "Consultando Meta Ads…",
    });
  });

  it("reads a report answer's extras", () => {
    const file = { file_id: "f1", filename: "informe.xlsx", format: "xlsx", url: "/reports/files/f1" };
    const event = parseFrame(
      JSON.stringify({
        type: "answer",
        content: "# Informe",
        sources: [],
        unverified: ["Gasto: no aparece", 3],
        file,
        format: "xlsx",
        skill: "monthly",
      }),
    );
    expect(event).toMatchObject({
      kind: "answer",
      report: { unverified: ["Gasto: no aparece"], file, format: "xlsx", skill: "monthly" },
    });
  });

  it("drops an invalid report file", () => {
    const event = parseFrame(JSON.stringify({ type: "answer", content: "x", unverified: [], file: { filename: 3 } }));
    expect(event).toMatchObject({ report: { unverified: [], file: null, format: null, skill: null } });
  });

  it("reads the MCP list, dropping invalid rows", () => {
    expect(
      parseFrame(
        JSON.stringify({
          type: "mcps",
          mcps: [{ key: "meta", name: "Meta Ads", description: "Anuncios", enabled: false }, { key: 1 }, { key: "ghl", name: "GHL" }],
        }),
      ),
    ).toEqual({
      kind: "mcps",
      mcps: [
        { key: "meta", name: "Meta Ads", description: "Anuncios", enabled: false },
        { key: "ghl", name: "GHL", description: "", enabled: true },
      ],
    });
  });

  it("builds the MCP frames", () => {
    expect(JSON.parse(mcpsFrame())).toEqual({ type: "mcps" });
    expect(JSON.parse(mcpToggleFrame("meta", false))).toEqual({ type: "mcp_toggle", key: "meta", enabled: false });
  });
});

describe("webSourcesOf", () => {
  it("keeps http(s) links only, with the URL as a default title", () => {
    expect(
      webSourcesOf([
        { title: "BOE", url: "https://www.boe.es/a" },
        { title: "", url: "http://example.com/b" },
        { title: "Malo", url: "javascript:alert(1)" },
        { title: "Roto", url: "no es una url" },
        { title: "Sin url" },
        "texto",
        null,
      ]),
    ).toEqual([
      { title: "BOE", url: "https://www.boe.es/a" },
      { title: "http://example.com/b", url: "http://example.com/b" },
    ]);
    expect(webSourcesOf(undefined)).toEqual([]);
  });

  it("is applied to an answer's content", () => {
    const content = {
      answer: "a",
      document_reference: "",
      section_reference: "",
      department_reference: "",
      tags: "",
      web_sources: [{ title: "X", url: "javascript:x" }, { title: "Y", url: "https://y.com" }],
    };
    const event = parseFrame(JSON.stringify({ type: "answer", conversation_id: "c1", content }));
    expect(event).toMatchObject({ kind: "answer", content: { web_sources: [{ title: "Y", url: "https://y.com" }] } });
  });
});
