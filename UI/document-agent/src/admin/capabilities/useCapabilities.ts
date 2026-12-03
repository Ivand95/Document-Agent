import { useCallback } from "react";
import {
  getCapability,
  getCapabilityCatalog,
  listCapabilities,
  type CapabilityKind,
} from "../../utils/api/capabilities";
import { useAdmin } from "../adminContext";
import { useApiResource } from "../useApiResource";

export const useCapabilityCatalog = () => {
  const { token } = useAdmin();
  const load = useCallback(
    (signal: AbortSignal) => getCapabilityCatalog(token, signal).then(({ data }) => data),
    [token],
  );
  return useApiResource("capability-catalog", load);
};

export const useCapabilityList = (kind: CapabilityKind | null) => {
  const { token } = useAdmin();
  const load = useCallback(
    (signal: AbortSignal) => listCapabilities(token, kind, signal).then(({ data }) => data.capabilities),
    [token, kind],
  );
  return useApiResource(`capabilities:${kind ?? "all"}`, load);
};

/** The capability with its operations and connections. id null: nothing to load yet. */
export const useCapabilityDetail = (id: string | null) => {
  const { token } = useAdmin();
  const load = useCallback(
    (signal: AbortSignal) => getCapability(token, id ?? "", signal).then(({ data }) => data),
    [token, id],
  );
  return useApiResource(id, load);
};
