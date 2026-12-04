// src/admin/skills/useSkills.ts
import { useCallback } from "react";
import { getSkill, getSkillVersion, listSkills } from "../../utils/api/skills";
import { useAdmin } from "../adminContext";
import { useApiResource } from "../useApiResource";

export const useSkillList = () => {
  const { token } = useAdmin();
  const load = useCallback((signal: AbortSignal) => listSkills(token, signal).then(({ data }) => data.skills), [token]);
  return useApiResource("skills", load);
};

/** The skill and its versions (without files). id null: nothing to load. */
export const useSkill = (id: string | null) => {
  const { token } = useAdmin();
  const load = useCallback(
    (signal: AbortSignal) => getSkill(token, id ?? "", signal).then(({ data }) => data),
    [token, id],
  );
  return useApiResource(id === null ? null : `skill:${id}`, load);
};

/** One version with its texts. versionId null: nothing to load. */
export const useSkillVersion = (versionId: string | null) => {
  const { token } = useAdmin();
  const load = useCallback(
    (signal: AbortSignal) => getSkillVersion(token, versionId ?? "", signal).then(({ data }) => data),
    [token, versionId],
  );
  return useApiResource(versionId === null ? null : `skill-version:${versionId}`, load);
};
