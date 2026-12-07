// src/admin/models/ModelsLayout.tsx
import { CircularProgress } from "@mui/material";
import { Suspense } from "react";
import { NavLink, Outlet, useLocation } from "react-router";
import { useAdmin } from "../adminContext";
import "../components/components.css";
import "./models.css";

/** Modelos: sub-navigation above the area's screens (spec §1). */
export const ModelsLayout = () => {
  const context = useAdmin();
  const { pathname } = useLocation();
  // Models is also active on /admin/models/:id
  const modelsActive = !/^\/admin\/models\/(providers|usage|agents)\/?$/.test(pathname);
  return (
    <>
      <nav className="admin-subnav" aria-label="Modelos">
        <NavLink to="/admin/models" className={() => (modelsActive ? "active" : "")}>
          Modelos
        </NavLink>
        <NavLink to="/admin/models/providers">Proveedores</NavLink>
        <NavLink to="/admin/models/usage">Uso mensual</NavLink>
        <NavLink to="/admin/models/agents">Por agente</NavLink>
      </nav>
      <Suspense
        fallback={
          <div className="admin-center">
            <CircularProgress size={24} />
          </div>
        }
      >
        <Outlet context={context} />
      </Suspense>
    </>
  );
};
