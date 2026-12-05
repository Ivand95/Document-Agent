import { bearer, http } from "../axios";
import type { Capability } from "./capabilities";

/** A skill as GET /admin/skills lists it: the capability row plus its versions */
export interface Skill extends Capability {
  /** How many versions it has */
  versions: number;
  /** Versions newer than the active one (uploaded, not activated) */
  newer_versions: number[];
}

/** SKILL.md's frontmatter (app/capabilities/skills/package.py) */
export interface SkillFrontmatter {
  name: string;
  description: string;
  title?: string;
  required_capabilities?: string[];
  output_formats?: string[];
  model?: string;
  license?: string;
  version?: string | number;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface SkillVersion {
  id: string;
  capability_id: string;
  version: number;
  frontmatter: SkillFrontmatter;
  sha256: string;
  source: "upload" | "builtin";
  report: { warnings?: string[] };
  uploaded_by_user: string | null;
  uploaded_by: string;
  uploaded_at: string;
}

/** GET /admin/skills/versions/{id}: what the admin reads */
export interface SkillVersionDetail extends SkillVersion {
  /** Every file: binary ones only by size */
  files: { path: string; binary: boolean; chars: number }[];
  /** SKILL.md without its frontmatter */
  body: string;
  /** The text files' contents (SKILL.md included) */
  texts: Record<string, string>;
}

export interface SkillUploadResult {
  version: SkillVersion;
  capability: Capability;
  /** The first version of a skill is activated on upload; later ones wait for an admin */
  activated: boolean;
}

const BASE = "/admin/skills";

export const listSkills = (token: string, signal?: AbortSignal) =>
  http.get<{ skills: Skill[] }>(BASE, { ...bearer(token), signal });

export const getSkill = (token: string, id: string, signal?: AbortSignal) =>
  http.get<{ skill: Capability; versions: SkillVersion[] }>(`${BASE}/${id}`, { ...bearer(token), signal });

export const getSkillVersion = (token: string, versionId: string, signal?: AbortSignal) =>
  http.get<SkillVersionDetail>(`${BASE}/versions/${versionId}`, { ...bearer(token), signal });

/** The zip itself as the body */
export const uploadSkill = (token: string, file: Blob) =>
  http.post<SkillUploadResult>(`${BASE}/upload`, file, {
    headers: { ...bearer(token).headers, "Content-Type": "application/zip" },
  });

/** Makes the version the active one (also how an earlier version is restored) */
export const activateSkillVersion = (token: string, versionId: string) =>
  http.post<Capability>(`${BASE}/versions/${versionId}/activate`, null, bearer(token));

/** A skill this user can use now (GET /me/skills) */
export interface MySkill {
  key: string;
  name: string;
  description: string;
  version: number;
  output_formats: string[];
}

export const listMySkills = (token: string, signal?: AbortSignal) =>
  http.get<{ skills: MySkill[] }>("/me/skills", { ...bearer(token), signal });
