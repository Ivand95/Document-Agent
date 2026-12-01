// src/admin/models/ModelsLayout.tsx
import { CircularProgress } from "@mui/material";
import { Suspense } from "react";
import { NavLink, Outlet } from "react-router";
import { useAdmin } from "../adminContext";
import "../components/components.css";
import "./models.css";

/** Modelos: sub-navigation above the area's screens (spec §1). */
export const ModelsLayout = () => {
  const context = useAdmin();
  return (
    <>
      <nav className="admin-subnav" aria-label="Modelos">
        <NavLink to="/admin/models" end>
          Modelos
        </NavLink>
        <NavLink to="/admin/models/providers">Proveedores</NavLink>
        <NavLink to="/admin/models/usage">Uso mensual</NavLink>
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
