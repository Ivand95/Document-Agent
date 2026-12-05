// src/chat/useMySkills.ts
import { useCallback, useEffect, useRef, useState } from "react";
import { listMySkills, type MySkill } from "../utils/api/skills";

/** The skills this user can use (GET /me/skills), loaded on demand: load() when the submenu opens.
 * Data and error are tagged with the token that produced them; null/false while disabled, not loaded yet or for another token. */
export const useMySkills = (token: string, enabled: boolean) => {
  const [data, setData] = useState<{ token: string; skills: MySkill[] } | null>(null);
  const [failedToken, setFailedToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // Only the latest request may set the state; superseded ones are aborted
  const latest = useRef(0);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  const load = useCallback(() => {
    if (!enabled) return;
    const request = ++latest.current;
    controller.current?.abort();
    const ctl = new AbortController();
    controller.current = ctl;
    setLoading(true);
    setFailedToken(null);
    listMySkills(token, ctl.signal)
      .then(({ data: body }) => {
        if (request === latest.current) setData({ token, skills: body.skills });
      })
      .catch(() => {
        if (request === latest.current && !ctl.signal.aborted) setFailedToken(token);
      })
      .finally(() => {
        if (request === latest.current) setLoading(false);
      });
  }, [token, enabled]);

  return {
    skills: enabled && data?.token === token ? data.skills : null,
    loading: enabled && loading,
    error: enabled && failedToken === token,
    load,
  };
};
