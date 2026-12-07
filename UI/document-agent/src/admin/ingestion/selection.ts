export const MAX_SELECTION = 5;

/** Adds `path` (up to `max`) or removes it if already selected. Returns a new array. */
export const toggleSelection = (selected: string[], path: string, max = MAX_SELECTION): string[] => {
  if (selected.includes(path)) return selected.filter((p) => p !== path);
  return selected.length >= max ? selected : [...selected, path];
};

/** A manual run is waiting only for a "batch" request; a legacy {mode: "now"} one is inert. */
export const isRunWaiting = (request: { mode: string } | null | undefined): boolean =>
  request?.mode === "batch";
