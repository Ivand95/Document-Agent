import './App.css'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import { ProtectedRoute } from './routes/ProtectedRoute'
import { PublicRoute } from './routes/PublicRoute'
import { lazy, Suspense, useEffect, useState } from 'react'
import { encrypt, decrypt } from './utils/crypto'
import { isAxiosError } from 'axios'
import { refreshSession } from './utils/axios'
import { tokenExpiry } from './utils/token'
import { AdminIndex } from './admin/AdminIndex'
import { RequireArea } from './admin/components/RequireArea'

// Each screen is its own chunk: login doesn't download the chat (markdown renderer, icons) and vice versa
const Login = lazy(() => import('./login/login').then((m) => ({ default: m.Login })))
const Chat = lazy(() => import('./chat/chat').then((m) => ({ default: m.Chat })))

const AdminLayout = lazy(() => import('./admin/AdminLayout').then((m) => ({ default: m.AdminLayout })))
const IngestionPage = lazy(() => import('./admin/ingestion/IngestionPage').then((m) => ({ default: m.IngestionPage })))
const UsersList = lazy(() => import('./admin/users/UsersList').then((m) => ({ default: m.UsersList })))
const UserDetail = lazy(() => import('./admin/users/UserDetail').then((m) => ({ default: m.UserDetail })))
const AuditPage = lazy(() => import('./admin/audit/AuditPage').then((m) => ({ default: m.AuditPage })))
const RbacLayout = lazy(() => import('./admin/rbac/RbacLayout').then((m) => ({ default: m.RbacLayout })))
const RolesList = lazy(() => import('./admin/rbac/RolesList').then((m) => ({ default: m.RolesList })))
const RoleDetail = lazy(() => import('./admin/rbac/RoleDetail').then((m) => ({ default: m.RoleDetail })))
const MappingsPage = lazy(() => import('./admin/rbac/MappingsPage').then((m) => ({ default: m.MappingsPage })))
const CapabilitiesList = lazy(() =>
  import('./admin/capabilities/CapabilitiesList').then((m) => ({ default: m.CapabilitiesList })),
)
const CapabilityDetail = lazy(() =>
  import('./admin/capabilities/CapabilityDetail').then((m) => ({ default: m.CapabilityDetail })),
)
const ModelsLayout = lazy(() => import('./admin/models/ModelsLayout').then((m) => ({ default: m.ModelsLayout })))
const ModelsList = lazy(() => import('./admin/models/ModelsList').then((m) => ({ default: m.ModelsList })))
const ProvidersPage = lazy(() => import('./admin/models/ProvidersPage').then((m) => ({ default: m.ProvidersPage })))
const UsagePage = lazy(() => import('./admin/models/UsagePage').then((m) => ({ default: m.UsagePage })))
const AgentModelsPage = lazy(() => import('./admin/models/AgentModelsPage').then((m) => ({ default: m.AgentModelsPage })))
const ModelDetail = lazy(() => import('./admin/models/ModelDetail').then((m) => ({ default: m.ModelDetail })))
const PromptToolsList = lazy(() =>
  import('./admin/prompt-tools/PromptToolsList').then((m) => ({ default: m.PromptToolsList })),
)
const PromptToolNew = lazy(() => import('./admin/prompt-tools/PromptToolNew').then((m) => ({ default: m.PromptToolNew })))
const PromptToolDetail = lazy(() =>
  import('./admin/prompt-tools/PromptToolDetail').then((m) => ({ default: m.PromptToolDetail })),
)
const CodeToolsList = lazy(() => import('./admin/code-tools/CodeToolsList').then((m) => ({ default: m.CodeToolsList })))
const CodeToolDetail = lazy(() => import('./admin/code-tools/CodeToolDetail').then((m) => ({ default: m.CodeToolDetail })))
const VersionReview = lazy(() => import('./admin/code-tools/VersionReview').then((m) => ({ default: m.VersionReview })))
const SkillsList = lazy(() => import('./admin/skills/SkillsList').then((m) => ({ default: m.SkillsList })))
const SkillDetail = lazy(() => import('./admin/skills/SkillDetail').then((m) => ({ default: m.SkillDetail })))
const SkillVersionReview = lazy(() => import('./admin/skills/SkillVersionReview').then((m) => ({ default: m.SkillVersionReview })))
const AgentPromptsList = lazy(() => import('./admin/agent-prompts/AgentPromptsList').then((m) => ({ default: m.AgentPromptsList })))
const AgentPromptDetail = lazy(() => import('./admin/agent-prompts/AgentPromptDetail').then((m) => ({ default: m.AgentPromptDetail })))
const AgentPromptVersion = lazy(() => import('./admin/agent-prompts/AgentPromptVersion').then((m) => ({ default: m.AgentPromptVersion })))
const AgentPromptEditor = lazy(() => import('./admin/agent-prompts/AgentPromptEditor').then((m) => ({ default: m.AgentPromptEditor })))

const STORAGE_KEY = 'document-agent-user'
const EMPTY_USER: UserInfo = { access_token: '', name: '', email: '', department: '' }
const REFRESH_MARGIN_MS = 5 * 60 * 1000
const RETRY_MS = 30 * 1000

function App() {
  const [userInfo, setUserInfo] = useState<UserInfo>(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY)
      if (stored) {
        const decrypted = decrypt(stored)
        if (decrypted) {
          const parsed = JSON.parse(decrypted) as UserInfo
          if (parsed.access_token) return parsed
        }
      }
    } catch {
      // ignore
    }
    return EMPTY_USER
  })

  // Tokens are short-lived: renew before they expire, and sign out when the server ends the session
  useEffect(() => {
    const token = userInfo.access_token
    const expiry = token ? tokenExpiry(token) : null
    if (!token || !expiry) return

    let timer: ReturnType<typeof setTimeout>
    const renew = async () => {
      try {
        const { data } = await refreshSession(token)
        setUserInfo((prev) => ({ ...prev, access_token: data.access_token }))
      } catch (error) {
        if (isAxiosError(error) && error.response?.status === 401) {
          setUserInfo(EMPTY_USER)
        } else {
          timer = setTimeout(renew, RETRY_MS) // network hiccup: try again
        }
      }
    }
    timer = setTimeout(renew, Math.max(expiry - Date.now() - REFRESH_MARGIN_MS, 5000))
    return () => clearTimeout(timer)
  }, [userInfo.access_token])

  useEffect(() => {
    if (userInfo.access_token) {
      localStorage.setItem(STORAGE_KEY, encrypt(JSON.stringify(userInfo)))
    } else {
      localStorage.removeItem(STORAGE_KEY)
    }
  }, [userInfo])

  // Declarative routes keep the screens mounted when userInfo changes (e.g. a token renewal)
  return (
    <BrowserRouter>
      <Suspense fallback={null}>
        <Routes>
          <Route
            path="/"
            element={
              <PublicRoute isLoggedIn={!!userInfo.access_token}>
                <Login userInfo={userInfo} setUserInfo={setUserInfo} />
              </PublicRoute>
            }
          />
          <Route
            path="/chat"
            element={
              <ProtectedRoute isLoggedIn={!!userInfo.access_token}>
                <Chat userInfo={userInfo} setUserInfo={setUserInfo} />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin"
            element={
              <ProtectedRoute isLoggedIn={!!userInfo.access_token}>
                <AdminLayout userInfo={userInfo} />
              </ProtectedRoute>
            }
          >
            <Route index element={<AdminIndex />} />
            <Route
              path="ingestion"
              element={
                <RequireArea area="ingestion">
                  <IngestionPage />
                </RequireArea>
              }
            />
            <Route
              path="users"
              element={
                <RequireArea area="users">
                  <UsersList />
                </RequireArea>
              }
            />
            <Route
              path="users/:id"
              element={
                <RequireArea area="users">
                  <UserDetail />
                </RequireArea>
              }
            />
            <Route
              path="audit"
              element={
                <RequireArea area="audit">
                  <AuditPage />
                </RequireArea>
              }
            />
            <Route
              path="rbac"
              element={
                <RequireArea area="rbac">
                  <RbacLayout />
                </RequireArea>
              }
            >
              <Route index element={<Navigate to="roles" replace />} />
              <Route path="roles" element={<RolesList />} />
              <Route path="roles/:id" element={<RoleDetail />} />
              <Route path="mappings" element={<MappingsPage />} />
            </Route>
            <Route
              path="capabilities"
              element={
                <RequireArea area="capabilities">
                  <CapabilitiesList />
                </RequireArea>
              }
            />
            <Route
              path="capabilities/:id"
              element={
                <RequireArea area="capabilities">
                  <CapabilityDetail />
                </RequireArea>
              }
            />
            <Route
              path="models"
              element={
                <RequireArea area="models">
                  <ModelsLayout />
                </RequireArea>
              }
            >
              <Route index element={<ModelsList />} />
              <Route path="providers" element={<ProvidersPage />} />
              <Route path="usage" element={<UsagePage />} />
              <Route path="agents" element={<AgentModelsPage />} />
              <Route path=":id" element={<ModelDetail />} />
            </Route>
            <Route
              path="prompt-tools"
              element={
                <RequireArea area="prompt_tools">
                  <PromptToolsList />
                </RequireArea>
              }
            />
            <Route
              path="prompt-tools/new"
              element={
                <RequireArea area="prompt_tools">
                  <PromptToolNew />
                </RequireArea>
              }
            />
            <Route
              path="prompt-tools/:id"
              element={
                <RequireArea area="prompt_tools">
                  <PromptToolDetail />
                </RequireArea>
              }
            />
            <Route
              path="code-tools"
              element={
                <RequireArea area="code_tools">
                  <CodeToolsList />
                </RequireArea>
              }
            />
            <Route
              path="code-tools/:id"
              element={
                <RequireArea area="code_tools">
                  <CodeToolDetail />
                </RequireArea>
              }
            />
            <Route
              path="code-tools/:id/versions/:versionId"
              element={
                <RequireArea area="code_tools">
                  <VersionReview />
                </RequireArea>
              }
            />
            <Route
              path="skills"
              element={
                <RequireArea area="skills">
                  <SkillsList />
                </RequireArea>
              }
            />
            <Route
              path="skills/:id"
              element={
                <RequireArea area="skills">
                  <SkillDetail />
                </RequireArea>
              }
            />
            <Route
              path="skills/:id/versions/:versionId"
              element={
                <RequireArea area="skills">
                  <SkillVersionReview />
                </RequireArea>
              }
            />
            <Route
              path="agent-prompts"
              element={
                <RequireArea area="agent_prompts">
                  <AgentPromptsList />
                </RequireArea>
              }
            />
            <Route
              path="agent-prompts/:agent"
              element={
                <RequireArea area="agent_prompts">
                  <AgentPromptDetail />
                </RequireArea>
              }
            />
            <Route
              path="agent-prompts/:agent/new"
              element={
                <RequireArea area="agent_prompts">
                  <AgentPromptEditor />
                </RequireArea>
              }
            />
            <Route
              path="agent-prompts/:agent/versions/:id"
              element={
                <RequireArea area="agent_prompts">
                  <AgentPromptVersion />
                </RequireArea>
              }
            />
            <Route path="*" element={<AdminIndex />} />
          </Route>
        </Routes>
      </Suspense>
    </BrowserRouter>
  )
}

export default App
