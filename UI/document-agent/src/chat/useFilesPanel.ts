// src/chat/useFilesPanel.ts
import { useMediaQuery } from "@mui/material";
import { useRef, useState } from "react";
import { readPanelPref, writePanelPref } from "./filesPanelRules";

const localStore = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

/** The files panel: a docked column on wide screens (≥ 1200 px; open or closed is remembered),
 * else a popover anchored to its header button (not remembered).
 * scope: what the panel shows (e.g. conversation and mode); null when there is no panel.
 * The popover closes when the scope or the layout changes. */
export const useFilesPanel = (scope: string | null) => {
  const wide = useMediaQuery("(min-width:1200px)", { noSsr: true });
  const [docked, setDocked] = useState(() => readPanelPref(localStore()));
  const [popover, setPopover] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);

  // Adjusted during render: an open popover never outlives its layout or what it showed
  const [seen, setSeen] = useState({ wide, scope });
  if (seen.wide !== wide || seen.scope !== scope) {
    setSeen({ wide, scope });
    setPopover(false);
  }

  const setDockedPref = (open: boolean) => {
    setDocked(open);
    writePanelPref(localStore(), open);
  };
  const open = scope !== null && (wide ? docked : popover);
  const show = () => (wide ? setDockedPref(true) : setPopover(true));
  const hide = () => {
    if (!wide) return setPopover(false);
    setDockedPref(false);
    // The docked column goes away with whatever had focus in it: back to its header button
    anchorRef.current?.focus();
  };
  const toggle = () => (open ? hide() : show());

  return { wide, open, show, hide, toggle, anchorRef };
};
