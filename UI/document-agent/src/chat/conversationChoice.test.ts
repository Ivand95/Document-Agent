import { describe, expect, it } from "vitest";
import type { SavedConversation } from "../utils/api/conversations";
import {
  closeCode,
  formatWhen,
  initialTarget,
  nextAfterLoss,
  readStored,
  refusalFor,
  retentionHours,
  storageKey,
  writeStored,
} from "./conversationChoice";

const conv = (id: string, lastUsed = "2026-12-03T10:00:00Z", deleteAt = "2026-12-05T10:00:00Z"): SavedConversation => ({
  id,
  agent: "assistant",
  title: id,
  created_at: lastUsed,
  last_used_at: lastUsed,
  delete_at: deleteAt,
  messages: 2,
  attachments: 0,
  state: "sleeping",
});

describe("initialTarget", () => {
  it("reopens the tab's conversation without waiting for the list", () => {
    expect(initialTarget("c9", undefined)).toEqual({ conversationId: "c9", waitForList: false });
  });

  it("waits for the list when the tab had none", () => {
    expect(initialTarget(null, undefined)).toEqual({ conversationId: null, waitForList: true });
  });

  it("opens the most recent one, or a new one", () => {
    expect(initialTarget(null, [conv("a"), conv("b")])).toEqual({ conversationId: "a", waitForList: false });
    expect(initialTarget(null, [])).toEqual({ conversationId: null, waitForList: false });
  });
});

describe("nextAfterLoss", () => {
  it("skips the lost one", () => {
    expect(nextAfterLoss([conv("a"), conv("b")], "a")).toBe("b");
    expect(nextAfterLoss([conv("a"), conv("b")], "x")).toBe("a");
    expect(nextAfterLoss([conv("a")], "a")).toBeNull();
    expect(nextAfterLoss([], null)).toBeNull();
  });
});

describe("refusalFor", () => {
  it.each([
    ["conversation_limit", "limit"],
    ["conversation_not_found", "fallback"],
    ["conversation_deleted", "fallback"],
    ["conversation_unavailable", "unavailable"],
    ["conversation_taken_over", "taken_over"],
    ["conversations_unavailable", "retry"],
    ["something_new", "message"],
    ["toString", "message"],
  ])("%s → %s", (code, action) => {
    expect(refusalFor(code)).toBe(action);
  });

  it("treats an error without a code as a message", () => {
    expect(refusalFor(null)).toBe("message");
  });
});

describe("closeCode", () => {
  it("maps the server's own close codes", () => {
    expect(closeCode(4001)).toBe("conversation_taken_over");
    expect(closeCode(4002)).toBe("conversation_deleted");
    expect(closeCode(1006)).toBeNull();
  });
});

describe("stored conversation", () => {
  it("is per agent", () => {
    expect(storageKey("assistant")).toBe("chat.conversation.assistant");
    expect(storageKey("audio")).toBe("chat.conversation.audio");
  });

  it("reads, writes and removes", () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    };
    expect(readStored(storage, "assistant")).toBeNull();
    writeStored(storage, "assistant", "c1");
    expect(readStored(storage, "assistant")).toBe("c1");
    expect(readStored(storage, "audio")).toBeNull();
    writeStored(storage, "assistant", null);
    expect(readStored(storage, "assistant")).toBeNull();
  });

  it("survives a storage that throws or is missing", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(readStored(broken, "assistant")).toBeNull();
    expect(() => writeStored(broken, "assistant", "c1")).not.toThrow();
    expect(readStored(null, "assistant")).toBeNull();
    expect(() => writeStored(null, "assistant", "c1")).not.toThrow();
  });
});

describe("retentionHours", () => {
  it("is the gap between last use and deletion", () => {
    expect(retentionHours([conv("a")])).toBe(48);
    expect(retentionHours([])).toBeNull();
  });
});

describe("formatWhen", () => {
  const now = new Date(2026, 11, 3, 18, 0);
  it("says today and yesterday", () => {
    expect(formatWhen(new Date(2026, 11, 3, 10, 42).toISOString(), now)).toBe("hoy 10:42");
    expect(formatWhen(new Date(2026, 11, 2, 9, 5).toISOString(), now)).toBe("ayer 09:05");
  });

  it("gives the date for older ones", () => {
    expect(formatWhen(new Date(2026, 10, 28, 9, 5).toISOString(), now)).toMatch(/28/);
  });
});
