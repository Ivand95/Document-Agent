// src/chat/useReports.ts
import { isAxiosError } from "axios";
import { useCallback, useEffect, useRef, useState } from "react";
import { deleteReport, listReports, type SavedReport } from "../utils/api/reports";
import { apiErrorMessage } from "../utils/apiError";

export interface ReportsList {
  reports: SavedReport[];
  retentionDays: number;
}

/** The user's reports (reports agent only: enabled). data and error are null while disabled. */
export const useReports = (token: string, enabled: boolean) => {
  // Tagged with the token that loaded it: another user's (or session's) list never shows
  const [data, setData] = useState<{ token: string; list: ReportsList } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Only the latest request may set the state
  const latest = useRef(0);

  const fetchList = useCallback(
    async (signal?: AbortSignal) => {
      const request = ++latest.current;
      try {
        const { data: body } = await listReports(token, signal);
        if (request === latest.current) {
          setData({ token, list: { reports: body.reports, retentionDays: body.retention_days } });
          setError(null);
        }
      } catch (e) {
        if (!signal?.aborted && request === latest.current) setError(apiErrorMessage(e));
      }
    },
    [token],
  );

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const request = ++latest.current;
    listReports(token, controller.signal)
      .then(({ data: body }) => {
        if (request === latest.current) {
          setData({ token, list: { reports: body.reports, retentionDays: body.retention_days } });
          setError(null);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted && request === latest.current) setError(apiErrorMessage(e));
      });
    return () => controller.abort();
  }, [token, enabled]);

  const reload = useCallback(() => fetchList(), [fetchList]);

  /** Deletes it (a 404 means it's already gone) and reloads; rejects on other errors */
  const remove = useCallback(
    async (id: string) => {
      try {
        await deleteReport(token, id);
      } catch (e) {
        if (!(isAxiosError(e) && e.response?.status === 404)) throw e;
      }
      await fetchList();
    },
    [token, fetchList],
  );

  return { data: enabled && data?.token === token ? data.list : null, error: enabled ? error : null, reload, remove };
};
