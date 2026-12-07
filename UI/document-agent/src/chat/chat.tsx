// src/chat/chat.tsx
import AutoAwesome from "@mui/icons-material/AutoAwesome";
import MenuIcon from "@mui/icons-material/Menu";
import ViewSidebarOutlined from "@mui/icons-material/ViewSidebarOutlined";
import {
  Badge,
  Drawer,
  IconButton,
  Popover,
  useMediaQuery,
} from "@mui/material";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { visibleAreas } from "../admin/areas";
import { ThemeToggle } from "../components/ThemeToggle";
import type { Attachment } from "../utils/api/attachments";
import type { SavedConversation } from "../utils/api/conversations";
import type { SavedReport } from "../utils/api/reports";
import { apiErrorMessage } from "../utils/apiError";
import { logoutSession } from "../utils/axios";
import { useMyPermissions } from "../utils/permissions";
import { agentFeatures, visibleAgents } from "./agentFeatures";
import { AGENTS, API_AGENT_IDS } from "./agents";
import { acceptAttr } from "./attachmentRules";
import { ChatOptionsMenu } from "./ChatOptionsMenu";
import { ChatTokenContext } from "./chatAuth";
import { chatContainer } from "./chatContainer";
import type { AgentId, ApiAgentId, UserInfo } from "./chatTypes";
import { Composer } from "./Composer";
import { ConfirmDeleteDialog } from "./ConfirmDeleteDialog";
import { ConversationFilesPanel } from "./ConversationFilesPanel";
import { ConversationLimit } from "./ConversationLimit";
import { NoticeBar, RefusalPanel } from "./ConversationNotice";
import { ConversationSidebar } from "./ConversationSidebar";
import {
  FALLBACK_NOTICES,
  initialTarget,
  nextAfterLoss,
  readStored,
  sessionStore,
  writeStored,
} from "./conversationChoice";
import { DropOverlay } from "./DropOverlay";
import { filesBadgeCount, filesModeFor } from "./filesPanelRules";
import { MessageList } from "./MessageList";
import { ModelSelector } from "./ModelSelector";
import { sectionsFor } from "./modelChoice";
import { PendingFilesNote } from "./PendingFilesNote";
import { progressSteps } from "./reportRules";
import { ReportsPanel } from "./ReportsPanel";
import { UserMenu } from "./UserMenu";
import { useAttachments } from "./useAttachments";
import { useChatSocket } from "./useChatSocket";
import { useConversations } from "./useConversations";
import { useFilesPanel } from "./useFilesPanel";
import { blockFileDrops, useFileDrop } from "./useFileDrop";
import { skillPrompt } from "./skillPrompt";
import { useMySkills } from "./useMySkills";
import { useMyModels } from "./useMyModels";
import { useStarterPrompts } from "./useStarterPrompts";
import { welcomeSuggestions } from "./starterPrompts";
import { useReports } from "./useReports";
import { WelcomeScreen } from "./WelcomeScreen";
import "./style.css";

/** Which conversation the chat shows. waiting: the tab had none, so the list decides (initialTarget). */
interface Target {
  seq: number;
  agent: AgentId;
  conversationId: string | null;
  waiting: boolean;
}

const startTarget = (
  seq: number,
  agent: AgentId,
  storedId: string | null,
): Target => {
  const choice = initialTarget(storedId, undefined);
  return {
    seq,
    agent,
    conversationId: choice.conversationId,
    waiting: choice.waitForList,
  };
};

const CONVERSATIONS_NAV_ID = "chat-conversations";
const FILES_PANEL_ID = "chat-files-panel";

type Deletable = Pick<SavedConversation, "id" | "title">;

export const Chat = (props: {
  userInfo: UserInfo;
  setUserInfo: (userInfo: UserInfo) => void;
}) => {
  const navigate = useNavigate();
  const token = props.userInfo.access_token;
  const { permissions } = useMyPermissions(token);
  // Only the agents RBAC allows (the assistant until permissions load); the server checks again
  const agents = useMemo(() => {
    const keys = visibleAgents(permissions);
    return AGENTS.filter((a) => keys.includes(a.id));
  }, [permissions]);
  // noSsr: phones get the drawer on the first render instead of flashing the inline sidebar
  const isMobile = useMediaQuery("(max-width:767px)", { noSsr: true });
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [input, setInput] = useState("");
  // Shown when the chat moved to another conversation by itself
  const [notice, setNotice] = useState<string | null>(null);
  // The target whose server warnings were dismissed
  const [dismissedSeq, setDismissedSeq] = useState<number | null>(null);
  const [toDelete, setToDelete] = useState<Deletable | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [reportToDelete, setReportToDelete] = useState<SavedReport | null>(null);
  const [reportDeleting, setReportDeleting] = useState(false);
  const [reportDeleteError, setReportDeleteError] = useState<string | null>(null);
  // This tab's conversation per agent: mirrors sessionStorage so rendering stays pure
  const [stored, setStored] = useState<Record<ApiAgentId, string | null>>(
    () => ({
      assistant: readStored(sessionStore(), "assistant"),
      audio: readStored(sessionStore(), "audio"),
    }),
  );
  const [target, setTarget] = useState<Target>(() =>
    startTarget(0, "assistant", readStored(sessionStore(), "assistant")),
  );
  // A conversation the user is deleting: its socket close (4002) is expected, not news
  const deletingId = useRef<string | null>(null);
  // Timers waiting for that 4002 (cleared on unmount)
  const deleteTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = deleteTimers.current;
    return () => timers.forEach(clearTimeout);
  }, []);

  const apiAgent = API_AGENT_IDS[target.agent];
  const currentAgent = AGENTS.find((a) => a.id === target.agent) ?? AGENTS[0];
  const conversations = useConversations(token, apiAgent);
  const features = agentFeatures(target.agent, permissions);
  // Files: the assistant with the chat_attachments feature (the server checks every upload too)
  const canAttach = features.attachments;
  const attachments = useAttachments(token, target.seq, canAttach);
  // The assistant's reports: the user's saved reports (the files panel)
  const reports = useReports(token, features.reports);
  const mySkills = useMySkills(token, features.skills);
  const starters = useStarterPrompts(token);
  const assistant = target.agent === "assistant";
  const myModels = useMyModels(token, assistant);
  // Bumped after a skill fills the text box: the composer takes the focus
  const [focusSignal, setFocusSignal] = useState<number | undefined>(undefined);

  // An admin may revoke the agent in use: fall back to the first allowed one (adjusted during render)
  if (!agents.some((a) => a.id === target.agent)) {
    const fallback = agents[0]?.id ?? "assistant";
    setNotice(null);
    setTarget(startTarget(target.seq + 1, fallback, stored[API_AGENT_IDS[fallback]]));
  } else if (target.waiting && (conversations.data || conversations.error)) {
    // The tab had no conversation: once the list is here, open the most recent one (or a new one).
    // else-if: after a fallback this render's list is the revoked agent's, and spreading the stale target would undo it
    const choice = initialTarget(null, conversations.data?.conversations ?? []);
    setTarget({
      ...target,
      seq: target.seq + 1,
      conversationId: choice.conversationId,
      waiting: false,
    });
  }

  const remember = (agent: ApiAgentId, id: string | null) => {
    writeStored(sessionStore(), agent, id);
    setStored((s) => (s[agent] === id ? s : { ...s, [agent]: id }));
  };

  /** Connects to that conversation (null: a new one) */
  const open = (conversationId: string | null, keepNotice = false) => {
    if (!keepNotice) setNotice(null);
    setDrawerOpen(false);
    setTarget((t) => ({
      seq: t.seq + 1,
      agent: t.agent,
      conversationId,
      waiting: false,
    }));
  };

  // The backend doesn't save conversations (saved: false)
  const unsaved = conversations.data?.saved === false;
  // The last list loaded: the fallback when a reload fails
  const lastList = conversations.data?.conversations ?? [];

  /** For async results: opens it only if the chat still shows target `seq` (the user may have moved on meanwhile) */
  const moveOn = (seq: number, conversationId: string | null) =>
    setTarget((t) =>
      t.seq === seq
        ? { seq: t.seq + 1, agent: t.agent, conversationId, waiting: false }
        : t,
    );

  const socket = useChatSocket(
    currentAgent,
    token,
    target.waiting
      ? null
      : { seq: target.seq, conversationId: target.conversationId },
    {
      onReady: (id, hasHistory) => {
        // A new conversation exists only after its first answer: remembering it earlier would reopen nothing.
        // Nor when the backend saves nothing: the next visit would only find it gone.
        if (!unsaved && (hasHistory || target.conversationId))
          remember(apiAgent, id);
      },
      onAnswer: (id, withFile) => {
        attachments.settle();
        if (id && !unsaved) remember(apiAgent, id);
        void conversations.reload();
        if (withFile) void reports.reload();
      },
      onMessageError: () => attachments.restore(),
      onLost: (code, lostId) => {
        const own = lostId !== null && deletingId.current === lostId;
        // Consumed: a later conversation_not_found for that id is news again
        if (own) deletingId.current = null;
        // One that was never saved (e.g. a new one reconnected before any answer) is not news either
        const known =
          lostId !== null &&
          (stored[apiAgent] === lostId ||
            lastList.some((c) => c.id === lostId));
        const seq = target.seq;
        const fallback = lastList;
        remember(apiAgent, null);
        setNotice(own || !known ? null : (FALLBACK_NOTICES[code] ?? null));
        void conversations
          .reload()
          .then((list) => moveOn(seq, nextAfterLoss(list ?? fallback, lostId)));
      },
    },
    { requestTools: features.tools },
  );

  /** The conversation on screen: the server's id once ready, else the one asked for */
  const openId = socket.conversationId ?? target.conversationId;
  const refusal = socket.refusal;
  const files = socket.attachments;
  // The files panel: attachments (with the feature, or with files to remove) and/or the user's saved reports
  const filesMode = filesModeFor(canAttach || files.length > 0, features.reports);
  const filesPanel = useFilesPanel(filesMode && `${target.seq}:${filesMode}`);
  const badge = filesBadgeCount(
    files.length,
    attachments.pending,
    filesMode === "generated" || filesMode === "both" ? (reports.data?.reports.length ?? 0) : 0,
  );
  const fileCount =
    files.length +
    attachments.pending.filter((p) => p.status !== "error").length;
  const addFiles = (list: File[]) => attachments.add(list, files);
  // Attaching (➕ menu and paste): the assistant with the feature
  const attach = canAttach
    ? {
        accept: acceptAttr(attachments.limits),
        canAdd: fileCount < attachments.limits.max_per_conversation,
        max: attachments.limits.max_per_conversation,
        onFiles: addFiles,
      }
    : undefined;

  /** Sends the question with the ready files; they go back to pending if it couldn't be sent */
  const sendQuestion = (text: string) => {
    const ids = attachments.markSent();
    if (socket.send(text, ids)) return true;
    attachments.restore();
    return false;
  };

  const removeConversationFile = async (file: Attachment) => {
    if (await attachments.removeFile(file.id)) socket.forgetAttachment(file.id);
  };
  const filesPanelContent = filesMode && (
    <ConversationFilesPanel
      id={FILES_PANEL_ID}
      title={filesMode === "generated" ? "Tus informes" : "Archivos de la conversación"}
      mode={filesMode}
      files={files}
      pending={attachments.pending}
      max={attachments.limits.max_per_conversation}
      removeError={attachments.removeError}
      disabled={socket.thinking}
      canAttach={canAttach}
      reportsContent={
        <ReportsPanel
          list={reports.data}
          error={reports.error}
          conversationId={openId}
          onRetry={() => void reports.reload()}
          onDelete={(report) => {
            setReportDeleteError(null);
            setReportToDelete(report);
          }}
          onMissing={() => void reports.reload()}
        />
      }
      onRemoveFile={(file) => void removeConversationFile(file)}
      onRemovePending={attachments.removePending}
      onClose={filesPanel.hide}
    />
  );
  const title =
    conversations.data?.conversations.find((c) => c.id === openId)?.title ||
    currentAgent.title;

  const selectAgent = (next: AgentId) => {
    if (next === target.agent) return;
    setNotice(null);
    setDrawerOpen(false);
    setTarget((t) => startTarget(t.seq + 1, next, stored[API_AGENT_IDS[next]]));
  };

  const startNew = () => {
    remember(apiAgent, null);
    open(null);
  };

  const openConversation = (id: string) => {
    if (id === openId && socket.status === "online") {
      setDrawerOpen(false);
      return;
    }
    open(id);
  };

  const askDelete = (conversation: Deletable) => {
    setDeleteError(null);
    setToDelete(conversation);
  };

  const confirmDelete = async () => {
    if (!toDelete) return;
    const id = toDelete.id;
    const seq = target.seq;
    const fallback = lastList;
    setDeleting(true);
    setDeleteError(null);
    deletingId.current = id;
    try {
      const list = (await conversations.remove(id)) ?? fallback;
      setToDelete(null);
      if (stored[apiAgent] === id) remember(apiAgent, null);
      // The limit panel was up: a slot is free now, start the new conversation it refused
      if (socket.refusal?.action === "limit") {
        deletingId.current = null;
        moveOn(seq, null);
        return;
      }
      if (id === openId && socket.status === "online") {
        // The server closes it with 4002 and onLost moves on (and clears deletingId). If that never
        // comes (another worker, a dying socket), move on anyway.
        const timer = setTimeout(() => {
          deleteTimers.current.delete(timer);
          if (deletingId.current !== id) return;
          deletingId.current = null;
          moveOn(seq, nextAfterLoss(list, id));
        }, 2000);
        deleteTimers.current.add(timer);
        return;
      }
      // No 4002 will come: another conversation, or a socket that is closed (or not ready yet)
      deletingId.current = null;
      if (id === openId) moveOn(seq, nextAfterLoss(list, id));
    } catch (e) {
      deletingId.current = null;
      setDeleteError(apiErrorMessage(e));
    } finally {
      setDeleting(false);
    }
  };

  const confirmReportDelete = async () => {
    if (!reportToDelete) return;
    setReportDeleting(true);
    setReportDeleteError(null);
    try {
      await reports.remove(reportToDelete.id);
      setReportToDelete(null);
    } catch (e) {
      setReportDeleteError(apiErrorMessage(e));
    } finally {
      setReportDeleting(false);
    }
  };

  const handleLogout = () => {
    // Revoke the token on the server; the local sign-out must not depend on it
    logoutSession(token).catch(() => {});
    navigate("/", { replace: true });
    props.setUserInfo({
      access_token: "",
      name: "",
      email: "",
      department: "",
    });
  };

  const panelSeq = target.seq;
  const panel = !refusal ? null : refusal.action === "limit" ? (
    <ConversationLimit
      token={token}
      conversations={refusal.conversations}
      onDeleted={() => {
        void conversations.reload();
        // The delete is async: the user may have switched agent meanwhile
        moveOn(panelSeq, null);
      }}
    />
  ) : (
    <RefusalPanel
      refusal={refusal}
      onNew={startNew}
      onDelete={() => {
        if (!openId) return;
        askDelete(
          conversations.data?.conversations.find((c) => c.id === openId) ?? {
            id: openId,
            title: "",
          },
        );
      }}
      onReopen={() => open(openId)}
    />
  );

  const drop = useFileDrop(
    canAttach && !panel && socket.status === "online" && !socket.thinking,
    addFiles,
  );

  const notices = [
    ...(notice ? [notice] : []),
    ...(dismissedSeq === target.seq ? [] : socket.warnings),
  ];

  const sidebar = (
    <ConversationSidebar
      id={CONVERSATIONS_NAV_ID}
      agentName={currentAgent.name}
      list={conversations.data}
      error={conversations.error}
      currentId={openId}
      disabled={socket.thinking}
      onNew={startNew}
      onOpen={openConversation}
      onDelete={askDelete}
      onRetry={() => void conversations.reload()}
    />
  );

  return (
    <ChatTokenContext.Provider value={token}>
    <div className="chat-dashboard" {...blockFileDrops}>
      {isMobile ? (
        <Drawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          keepMounted
          container={chatContainer}
          slotProps={{ paper: { className: "chat-drawer" } }}
        >
          {sidebar}
        </Drawer>
      ) : (
        sidebar
      )}
      <div className="chat-column" {...drop.bind}>
        {drop.dragging && (
          <DropOverlay maxBytes={attachments.limits.max_bytes} />
        )}
        <header className="chat-header">
          <div className="chat-header-inner">
            {isMobile && (
              <IconButton
                aria-label="Abrir conversaciones"
                aria-expanded={drawerOpen}
                aria-controls={CONVERSATIONS_NAV_ID}
                onClick={() => setDrawerOpen(true)}
                sx={{ color: "var(--chat-text)" }}
              >
                <MenuIcon />
              </IconButton>
            )}
            <div className="chat-header-icon">
              <AutoAwesome sx={{ fontSize: 28 }} />
            </div>
            <div>
              <h1 className="chat-title">{title}</h1>
              <p className="chat-subtitle">{currentAgent.subtitle}</p>
            </div>
          </div>
          <div className="chat-header-actions">
            {filesMode && (
              <IconButton
                ref={filesPanel.anchorRef}
                aria-label={`${filesPanel.open ? "Ocultar" : "Mostrar"} ${
                  filesMode === "generated" ? "tus informes" : "archivos de la conversación"
                }`}
                aria-expanded={filesPanel.open}
                aria-controls={FILES_PANEL_ID}
                onClick={filesPanel.toggle}
                sx={{ color: "var(--chat-text)" }}
              >
                <Badge
                  badgeContent={badge}
                  color="primary"
                  invisible={badge === 0}
                >
                  <ViewSidebarOutlined />
                </Badge>
              </IconButton>
            )}
            <ThemeToggle />
            <UserMenu
              userInfo={props.userInfo}
              onLogout={handleLogout}
              onOpenAdmin={() => navigate("/admin")}
              showAdmin={
                !!permissions &&
                visibleAreas(permissions.admin_areas).length > 0
              }
            />
          </div>
        </header>

        <main className="chat-main">
          <NoticeBar
            messages={notices}
            onDismiss={() => {
              setNotice(null);
              setDismissedSeq(target.seq);
            }}
          />
          <MessageList
            key={target.seq}
            messages={panel ? [] : socket.messages}
            thinking={socket.thinking}
            steps={progressSteps(socket.progress)}
            empty={
              panel ?? (
                <WelcomeScreen
                  agent={currentAgent}
                  suggestions={welcomeSuggestions(target.agent, starters, currentAgent.suggestions)}
                  onSuggestion={setInput}
                />
              )
            }
          />
          <Composer
            input={input}
            onInput={setInput}
            onSend={sendQuestion}
            thinking={socket.thinking}
            status={socket.status}
            locked={panel !== null}
            agents={agents}
            agentId={target.agent}
            onSelectAgent={selectAgent}
            uploading={attachments.uploading}
            focusSignal={focusSignal}
            attach={attach}
            modelSelector={
              assistant && (myModels.error || sectionsFor(myModels.view).length > 0) ? (
                <ModelSelector
                  view={myModels.view}
                  error={myModels.error}
                  saving={myModels.saving}
                  saveError={myModels.saveError}
                  disabled={socket.thinking}
                  onChoose={myModels.choose}
                  onClear={myModels.clear}
                  onRetry={myModels.reload}
                />
              ) : undefined
            }
            note={
              canAttach ? (
                <PendingFilesNote
                  pending={attachments.pending}
                  onShow={filesPanel.show}
                />
              ) : undefined
            }
            options={
              <ChatOptionsMenu
                disabled={panel !== null || socket.status !== "online"}
                busy={socket.thinking}
                attach={attach}
                tools={
                  features.tools
                    ? {
                        mcps: socket.mcps,
                        error: socket.mcpsError,
                        pendingKey: socket.pendingMcp,
                        onToggle: (key, enabled) =>
                          void socket.toggleMcp(key, enabled),
                        onRetry: () => void socket.reloadMcps(),
                      }
                    : undefined
                }
                skills={
                  features.skills
                    ? {
                        list: mySkills.skills,
                        loading: mySkills.loading,
                        error: mySkills.error,
                        onOpen: mySkills.load,
                        onRetry: mySkills.load,
                        onPick: (skill) => {
                          setInput((current) => skillPrompt(skill, current));
                          setFocusSignal((n) => (n ?? 0) + 1);
                        },
                      }
                    : undefined
                }
              />
            }
          />
        </main>
      </div>
      {filesPanel.wide && filesPanel.open && filesPanelContent}
      {!filesPanel.wide && filesMode && (
        <Popover
          open={filesPanel.open}
          anchorEl={() => filesPanel.anchorRef.current as HTMLElement}
          onClose={filesPanel.hide}
          container={chatContainer}
          anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
          transformOrigin={{ vertical: "top", horizontal: "right" }}
          slotProps={{ paper: { className: "chat-files-popover" } }}
        >
          {filesPanelContent}
        </Popover>
      )}
      <ConfirmDeleteDialog
        conversation={toDelete}
        busy={deleting}
        error={deleteError}
        onCancel={() => setToDelete(null)}
        onConfirm={() => void confirmDelete()}
      />
      <ConfirmDeleteDialog
        conversation={reportToDelete && { id: reportToDelete.id, title: reportToDelete.title || "Informe" }}
        message="No se puede deshacer."
        busy={reportDeleting}
        error={reportDeleteError}
        onCancel={() => setReportToDelete(null)}
        onConfirm={() => void confirmReportDelete()}
      />
    </div>
    </ChatTokenContext.Provider>
  );
};
