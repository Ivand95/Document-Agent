// src/chat/UserMenu.tsx
import Logout from "@mui/icons-material/Logout";
import Settings from "@mui/icons-material/Settings";
import { Avatar, Button, IconButton } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import type { UserInfo } from "./chatTypes";

export const UserMenu = ({
  userInfo,
  onLogout,
  onOpenAdmin,
  showAdmin,
}: {
  userInfo: UserInfo;
  onLogout: () => void;
  onOpenAdmin: () => void;
  showAdmin: boolean;
}) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node))
        setOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  return (
    <div className="chat-header-user" ref={ref}>
      <IconButton
        size="small"
        aria-label="Abrir menú de usuario"
        onClick={() => setOpen((v) => !v)}
      >
        <Avatar sx={{ fontSize: 28, color: "var(--chat-text)" }} />
      </IconButton>
      {open && (
        <div className="chat-header-user-info">
          <div className="chat-header-user-info-header">
            <Avatar
              sx={{
                width: 40,
                height: 40,
                fontSize: "1rem",
                fontWeight: 600,
                bgcolor: "var(--chat-accent)",
                color: "var(--chat-text)",
              }}
            >
              {userInfo.name?.charAt(0).toUpperCase()}
            </Avatar>
            <div className="chat-header-user-info-content">
              <p className="chat-header-user-info-name">{userInfo.name}</p>
              <p className="chat-header-user-info-email">{userInfo.email}</p>
              <p className="chat-header-user-info-department">
                {userInfo.department}
              </p>
            </div>
          </div>
          <div className="chat-header-user-info-footer">
            {showAdmin && (
              <Button
                onClick={onOpenAdmin}
                size="small"
                aria-label="Abrir administración"
                variant="text"
                fullWidth
                sx={{
                  justifyContent: "flex-start",
                  gap: 1,
                  color: "var(--chat-text-muted)",
                  "&:hover": { bgcolor: "var(--chat-hover)", color: "var(--chat-text)" },
                }}
                startIcon={<Settings sx={{ fontSize: 18 }} />}
              >
                Administración
              </Button>
            )}
            <Button
              onClick={onLogout}
              size="small"
              aria-label="Cerrar sesión"
              variant="text"
              fullWidth
              sx={{
                justifyContent: "flex-start",
                gap: 1,
                color: "var(--chat-text-muted)",
                "&:hover": {
                  bgcolor: "var(--chat-hover)",
                  color: "var(--chat-text)",
                },
              }}
              startIcon={<Logout sx={{ fontSize: 18 }} />}
            >
              Cerrar sesión
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};
