// src/chat/ChatOptionsMenu.tsx
import Add from "@mui/icons-material/Add";
import ArrowRight from "@mui/icons-material/ArrowRight";
import AutoAwesome from "@mui/icons-material/AutoAwesome";
import AttachFile from "@mui/icons-material/AttachFile";
import Build from "@mui/icons-material/Build";
import { Badge, CircularProgress, IconButton, Menu, MenuItem, Switch } from "@mui/material";
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { MySkill } from "../utils/api/skills";
import { chatContainer } from "./chatContainer";
import type { McpToggle } from "./chatTypes";
import { toolsOffLabel } from "./reportRules";
import { formatTags, skillsSummary } from "./skillPrompt";

interface ChatOptionsMenuProps {
  /** A refusal panel is shown, or the chat is offline */
  disabled: boolean;
  /** The agent is answering */
  busy: boolean;
  /** Documents agent with the attachments feature */
  attach?: {
    accept: string;
    canAdd: boolean;
    max: number;
    onFiles: (files: File[]) => void;
  };
  /** Reports agent: its MCP servers */
  tools?: {
    mcps: McpToggle[] | null;
    /** The list couldn't be loaded */
    error: boolean;
    pendingKey: string | null;
    onToggle: (key: string, enabled: boolean) => void;
    /** Asks for the list again */
    onRetry: () => void;
  };
  /** Reports agent: the skills this user can use (GET /me/skills) */
  skills?: {
    list: MySkill[] | null;
    loading: boolean;
    error: boolean;
    /** The submenu opened: (re)load the list */
    onOpen: () => void;
    onRetry: () => void;
    /** Fills the text box; the menus close */
    onPick: (skill: MySkill) => void;
  };
}

/** A menu row in the agent selector's style: gradient icon square, bold name, muted description */
const OptionBody = ({ icon, name, desc, end }: { icon: ReactNode; name: string; desc?: string; end?: ReactNode }) => (
  <>
    <span className="agent-selector-option-icon" aria-hidden>
      {icon}
    </span>
    <span className="agent-selector-option-text">
      <span className="agent-selector-option-name">{name}</span>
      {desc && <span className="agent-selector-option-desc">{desc}</span>}
    </span>
    {end}
  </>
);

/** The ➕ button and its menu with the current agent's options (hidden when it has none) */
export const ChatOptionsMenu = ({
  disabled,
  busy,
  attach,
  tools,
  skills,
}: ChatOptionsMenuProps) => {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [toolsAnchor, setToolsAnchor] = useState<HTMLElement | null>(null);
  const [skillsAnchor, setSkillsAnchor] = useState<HTMLElement | null>(null);
  const skillsId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const menuId = useId();
  const toolsId = useId();
  // Offline or a refusal panel: the menus close (reset during render, so they don't reopen when it's enabled again)
  if (disabled && (anchor !== null || toolsAnchor !== null || skillsAnchor !== null)) {
    setAnchor(null);
    setToolsAnchor(null);
    setSkillsAnchor(null);
  }
  if (!attach && !tools && !skills) return null;

  const off = tools?.mcps?.filter((m) => !m.enabled).length ?? 0;
  const close = () => {
    setToolsAnchor(null);
    setSkillsAnchor(null);
    setAnchor(null);
  };
  const openTools = (el: HTMLElement) => {
    setSkillsAnchor(null);
    setToolsAnchor(el);
  };
  const openSkills = (el: HTMLElement) => {
    setToolsAnchor(null);
    setSkillsAnchor(el);
    skills?.onOpen();
  };

  return (
    <>
      {attach && (
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          accept={attach.accept}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (files.length) attach.onFiles(files);
          }}
        />
      )}
      <IconButton
        className={`chat-options${anchor !== null && !disabled ? " chat-options--open" : ""}`}
        aria-label={toolsOffLabel(tools?.mcps ?? null)}
        aria-haspopup="menu"
        aria-expanded={anchor !== null && !disabled}
        aria-controls={anchor ? menuId : undefined}
        disabled={disabled}
        onClick={(e) => setAnchor(e.currentTarget)}
      >
        <Badge
          variant="dot"
          color="warning"
          overlap="circular"
          invisible={off === 0}
        >
          <Add className="chat-options-icon" sx={{ fontSize: 22 }} />
        </Badge>
      </IconButton>
      <Menu
        id={menuId}
        anchorEl={anchor}
        open={anchor !== null && !disabled}
        onClose={close}
        container={chatContainer}
        anchorOrigin={{ vertical: "top", horizontal: "left" }}
        transformOrigin={{ vertical: "bottom", horizontal: "left" }}
        slotProps={{ paper: { className: "chat-menu" } }}
      >
        {attach && (
          <MenuItem
            className="chat-menu-option"
            disabled={busy || !attach.canAdd}
            onClick={() => {
              close();
              fileInputRef.current?.click();
            }}
          >
            <OptionBody
              icon={<AttachFile sx={{ fontSize: 18 }} />}
              name="Adjuntar archivos"
              desc={
                attach.canAdd
                  ? "PDF, Office, texto o imágenes. Se quedan en la conversación"
                  : `Máximo ${attach.max} archivos por conversación`
              }
            />
          </MenuItem>
        )}
        {tools && (
          <MenuItem
            className="chat-menu-option"
            aria-haspopup="menu"
            aria-expanded={toolsAnchor !== null}
            aria-controls={toolsAnchor ? toolsId : undefined}
            onClick={(e) => openTools(e.currentTarget)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight") {
                e.preventDefault();
                openTools(e.currentTarget);
              }
            }}
          >
            <OptionBody
              icon={<Build sx={{ fontSize: 18 }} />}
              name="Herramientas"
              desc={
                tools.mcps && tools.mcps.length
                  ? `${tools.mcps.length - off} de ${tools.mcps.length} activas en esta conversación`
                  : "Fuentes de datos para los informes"
              }
              end={<ArrowRight className="chat-menu-option-end" fontSize="small" />}
            />
          </MenuItem>
        )}
        {skills && (
          <MenuItem
            className="chat-menu-option"
            aria-haspopup="menu"
            aria-expanded={skillsAnchor !== null}
            aria-controls={skillsAnchor ? skillsId : undefined}
            onClick={(e) => openSkills(e.currentTarget)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight") {
                e.preventDefault();
                openSkills(e.currentTarget);
              }
            }}
          >
            <OptionBody
              icon={<AutoAwesome sx={{ fontSize: 18 }} />}
              name="Skills"
              desc={skillsSummary(skills.list) ?? "Procedimientos para tus informes"}
              end={<ArrowRight className="chat-menu-option-end" fontSize="small" />}
            />
          </MenuItem>
        )}
      </Menu>
      {tools && (
        <Menu
          id={toolsId}
          anchorEl={toolsAnchor}
          open={toolsAnchor !== null && !disabled}
          onClose={() => setToolsAnchor(null)}
          container={chatContainer}
          anchorOrigin={{ vertical: "top", horizontal: "right" }}
          transformOrigin={{ vertical: "top", horizontal: "left" }}
          slotProps={{
            paper: { className: "chat-menu chat-tools-menu" },
            list: {
              onKeyDown: (e: KeyboardEvent<HTMLUListElement>) => {
                if (e.key === "ArrowLeft") {
                  e.preventDefault();
                  setToolsAnchor(null);
                }
              },
            },
          }}
        >
          {tools.error ? (
            [
              <MenuItem key="error" className="chat-menu-option chat-menu-note" disabled>
                No se pudieron cargar las herramientas
              </MenuItem>,
              <MenuItem key="retry" className="chat-menu-option" disabled={busy} onClick={tools.onRetry}>
                <OptionBody icon={<Build sx={{ fontSize: 18 }} />} name="Reintentar" desc="Volver a cargar la lista" />
              </MenuItem>,
            ]
          ) : tools.mcps === null ? (
            <MenuItem className="chat-menu-option chat-menu-note" disabled>
              <CircularProgress size={16} aria-label="Cargando herramientas" sx={{ color: "var(--chat-text)" }} />
            </MenuItem>
          ) : tools.mcps.length === 0 ? (
            <MenuItem className="chat-menu-option chat-menu-note" disabled>
              No tienes herramientas disponibles
            </MenuItem>
          ) : (
            tools.mcps.map((mcp) => {
              const locked = busy || tools.pendingKey !== null;
              return (
                <MenuItem
                  key={mcp.key}
                  className="chat-menu-option chat-tool-row"
                  role="menuitemcheckbox"
                  aria-checked={mcp.enabled}
                  disabled={locked}
                  onClick={() => tools.onToggle(mcp.key, !mcp.enabled)}
                >
                  <OptionBody
                    icon={<span className="chat-tool-initial">{mcp.name.trim().charAt(0).toUpperCase() || "?"}</span>}
                    name={mcp.name}
                    desc={mcp.description || undefined}
                  />
                  <Switch
                    className="chat-tool-switch"
                    edge="end"
                    size="small"
                    checked={mcp.enabled}
                    disabled={locked}
                    // Visual only: the row is the checkbox for assistive tech and the keyboard
                    tabIndex={-1}
                    aria-hidden
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => tools.onToggle(mcp.key, !mcp.enabled)}
                  />
                </MenuItem>
              );
            })
          )}
        </Menu>
      )}
      {skills && (
        <Menu
          id={skillsId}
          anchorEl={skillsAnchor}
          open={skillsAnchor !== null && !disabled}
          onClose={() => setSkillsAnchor(null)}
          container={chatContainer}
          anchorOrigin={{ vertical: "top", horizontal: "right" }}
          transformOrigin={{ vertical: "top", horizontal: "left" }}
          slotProps={{
            paper: { className: "chat-menu chat-tools-menu chat-skills-menu" },
            list: {
              onKeyDown: (e: KeyboardEvent<HTMLUListElement>) => {
                if (e.key === "ArrowLeft") {
                  e.preventDefault();
                  setSkillsAnchor(null);
                }
              },
            },
          }}
        >
          {skills.error ? (
            [
              <MenuItem key="error" className="chat-menu-option chat-menu-note" disabled>
                No se pudieron cargar los skills.
              </MenuItem>,
              <MenuItem key="retry" className="chat-menu-option" onClick={skills.onRetry}>
                <OptionBody icon={<AutoAwesome sx={{ fontSize: 18 }} />} name="Reintentar" desc="Volver a cargar la lista" />
              </MenuItem>,
            ]
          ) : skills.list === null ? (
            <MenuItem className="chat-menu-option chat-menu-note" disabled>
              <CircularProgress size={16} aria-label="Cargando skills" sx={{ color: "var(--chat-text)" }} />
            </MenuItem>
          ) : skills.list.length === 0 ? (
            <MenuItem className="chat-menu-option chat-menu-note" disabled>
              No tienes skills disponibles.
            </MenuItem>
          ) : (
            skills.list.map((skill) => {
              const formats = formatTags(skill.output_formats ?? []);
              return (
                <MenuItem
                  key={skill.key}
                  className="chat-menu-option chat-skill-row"
                  title={skill.description}
                  onClick={() => {
                    close();
                    skills.onPick(skill);
                  }}
                >
                  <span className="agent-selector-option-text">
                    <span className="agent-selector-option-name">{skill.name}</span>
                    {skill.description && <span className="agent-selector-option-desc chat-skill-desc">{skill.description}</span>}
                  </span>
                  {formats && <span className="chat-skill-formats">{formats}</span>}
                </MenuItem>
              );
            })
          )}
        </Menu>
      )}
    </>
  );
};
