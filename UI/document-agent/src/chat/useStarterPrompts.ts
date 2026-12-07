import { useEffect, useState } from "react";
import { getStarterPrompts, type StarterPrompts } from "../utils/api/starterPrompts";

/** GET /me/starter-prompts once per token; null while loading, after an error or for another token */
export const useStarterPrompts = (token: string): StarterPrompts | null => {
  const [data, setData] = useState<{ token: string; prompts: StarterPrompts } | null>(null);
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    getStarterPrompts(token, controller.signal)
      .then(({ data: body }) => setData({ token, prompts: body.starter_prompts ?? {} }))
      .catch(() => {
        /* the fixed suggestions stay */
      });
    return () => controller.abort();
  }, [token]);
  return data?.token === token ? data.prompts : null;
};
