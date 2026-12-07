// src/admin/agent-prompts/common.tsx
import { Link } from "react-router";

export const UnknownAgent = () => (
  <section className="admin-card">
    <p>Agente desconocido.</p>
    <Link to="/admin/agent-prompts" className="admin-link">
      Volver a Prompts de agentes
    </Link>
  </section>
);
