import { lazy, Suspense } from 'react'
import { BrowserRouter, Routes, Route } from 'react-router-dom'
import { AuthProvider } from './v2/providers/AuthProvider'
import { FleetProvider } from './v2/providers/FleetProvider'
import { AuthGate } from './v2/shell/AuthGate'
import { AppShell } from './v2/shell/AppShell'
import { NotFound } from './v2/routes/NotFound'
import { Spinner } from './v2/primitives/Spinner'
import LoginView from './components/LoginView.jsx'

const HomeView = lazy(() => import('./v2/routes/HomeView').then(m => ({ default: m.HomeView })))
const CustomerDetailView = lazy(() => import('./v2/routes/CustomerDetailView').then(m => ({ default: m.CustomerDetailView })))
const AlertDetailView = lazy(() => import('./v2/routes/AlertDetailView').then(m => ({ default: m.AlertDetailView })))
const AlertsListView = lazy(() => import('./v2/routes/AlertsListView').then(m => ({ default: m.AlertsListView })))
const SocQueueView = lazy(() => import('./v2/routes/SocQueueView').then(m => ({ default: m.SocQueueView })))
const SocIncidentDetail = lazy(() => import('./v2/routes/SocIncidentDetail').then(m => ({ default: m.SocIncidentDetail })))
const IrTemplatesView = lazy(() => import('./v2/routes/IrTemplatesView').then(m => ({ default: m.IrTemplatesView })))
const TrainingModulesView = lazy(() => import('./v2/routes/TrainingModulesView').then(m => ({ default: m.TrainingModulesView })))
const ActionsListView = lazy(() => import('./v2/routes/ActionsListView').then(m => ({ default: m.ActionsListView })))
const CustomersListView = lazy(() => import('./v2/routes/CustomersListView').then(m => ({ default: m.CustomersListView })))
const DeviceDetailView = lazy(() => import('./v2/routes/DeviceDetailView').then(m => ({ default: m.DeviceDetailView })))
const BotView = lazy(() => import('./v2/routes/BotView').then(m => ({ default: m.BotView })))
const SecurityView = lazy(() => import('./v2/routes/SecurityView').then(m => ({ default: m.SecurityView })))
const SecurityScanDetail = lazy(() => import('./v2/routes/SecurityScanDetail').then(m => ({ default: m.SecurityScanDetail })))
const SecurityScanReport = lazy(() => import('./v2/routes/SecurityScanReport').then(m => ({ default: m.SecurityScanReport })))
const EmailSecurityDigest = lazy(() => import('./v2/routes/EmailSecurityDigest').then(m => ({ default: m.EmailSecurityDigest })))
const PopiaReport = lazy(() => import('./v2/routes/PopiaReport').then(m => ({ default: m.PopiaReport })))
const PostIncidentReport = lazy(() => import('./v2/routes/PostIncidentReport').then(m => ({ default: m.PostIncidentReport })))
const TrainingPackView = lazy(() => import('./v2/routes/TrainingPackView').then(m => ({ default: m.TrainingPackView })))
const SoftwareView = lazy(() => import('./v2/routes/SoftwareView').then(m => ({ default: m.SoftwareView })))
const UnassignedView = lazy(() => import('./v2/routes/UnassignedView').then(m => ({ default: m.UnassignedView })))
const SecuritySettings = lazy(() => import('./v2/auth/SecuritySettings').then(m => ({ default: m.SecuritySettings })))

const RouteFallback = (
  <div className="flex items-center justify-center h-screen">
    <Spinner label="Loading…" />
  </div>
)

function LoginRoute() {
  return <LoginView onLoggedIn={() => { window.location.assign('/') }} />
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginRoute />} />
          <Route
            path="/"
            element={
              <AuthGate>
                <FleetProvider>
                  <AppShell>
                    <Suspense fallback={RouteFallback}>
                      <HomeView />
                    </Suspense>
                  </AppShell>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/customers"
            element={
              <AuthGate>
                <FleetProvider>
                  <AppShell>
                    <Suspense fallback={RouteFallback}>
                      <CustomersListView />
                    </Suspense>
                  </AppShell>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/customers/unassigned"
            element={
              <AuthGate>
                <FleetProvider>
                  <AppShell>
                    <Suspense fallback={RouteFallback}>
                      <UnassignedView />
                    </Suspense>
                  </AppShell>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/customers/:slug"
            element={
              <AuthGate>
                <FleetProvider>
                  <AppShell>
                    <Suspense fallback={RouteFallback}>
                      <CustomerDetailView />
                    </Suspense>
                  </AppShell>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/alerts"
            element={
              <AuthGate>
                <FleetProvider>
                  <AppShell>
                    <Suspense fallback={RouteFallback}>
                      <AlertsListView />
                    </Suspense>
                  </AppShell>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/alerts/:id"
            element={
              <AuthGate>
                <FleetProvider>
                  <AppShell>
                    <Suspense fallback={RouteFallback}>
                      <AlertDetailView />
                    </Suspense>
                  </AppShell>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/soc"
            element={
              <AuthGate>
                <FleetProvider>
                  <AppShell>
                    <Suspense fallback={RouteFallback}>
                      <SocQueueView />
                    </Suspense>
                  </AppShell>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/soc/:id"
            element={
              <AuthGate>
                <FleetProvider>
                  <AppShell>
                    <Suspense fallback={RouteFallback}>
                      <SocIncidentDetail />
                    </Suspense>
                  </AppShell>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/ir/templates"
            element={
              <AuthGate>
                <FleetProvider>
                  <AppShell>
                    <Suspense fallback={RouteFallback}>
                      <IrTemplatesView />
                    </Suspense>
                  </AppShell>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/training/modules"
            element={
              <AuthGate>
                <FleetProvider>
                  <AppShell>
                    <Suspense fallback={RouteFallback}>
                      <TrainingModulesView />
                    </Suspense>
                  </AppShell>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/actions"
            element={
              <AuthGate>
                <FleetProvider>
                  <AppShell>
                    <Suspense fallback={RouteFallback}>
                      <ActionsListView />
                    </Suspense>
                  </AppShell>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/devices/:id"
            element={
              <AuthGate>
                <FleetProvider>
                  <AppShell>
                    <Suspense fallback={RouteFallback}>
                      <DeviceDetailView />
                    </Suspense>
                  </AppShell>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/bot"
            element={
              <AuthGate>
                <FleetProvider>
                  <AppShell>
                    <Suspense fallback={RouteFallback}>
                      <BotView />
                    </Suspense>
                  </AppShell>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/security"
            element={
              <AuthGate>
                <FleetProvider>
                  <AppShell>
                    <Suspense fallback={RouteFallback}>
                      <SecurityView />
                    </Suspense>
                  </AppShell>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/security/scans/:id"
            element={
              <AuthGate>
                <FleetProvider>
                  <AppShell>
                    <Suspense fallback={RouteFallback}>
                      <SecurityScanDetail />
                    </Suspense>
                  </AppShell>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/security/scans/:id/report"
            element={
              <AuthGate>
                <FleetProvider>
                  <Suspense fallback={RouteFallback}>
                    <SecurityScanReport />
                  </Suspense>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/security/email/digest/:companyId"
            element={
              <AuthGate>
                <FleetProvider>
                  <Suspense fallback={RouteFallback}>
                    <EmailSecurityDigest />
                  </Suspense>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/security/compliance/popia/:companyId"
            element={
              <AuthGate>
                <FleetProvider>
                  <Suspense fallback={RouteFallback}>
                    <PopiaReport />
                  </Suspense>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/security/ir/report/:runbookId"
            element={
              <AuthGate>
                <FleetProvider>
                  <Suspense fallback={RouteFallback}>
                    <PostIncidentReport />
                  </Suspense>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/security/training/pack/:packId"
            element={
              <AuthGate>
                <FleetProvider>
                  <Suspense fallback={RouteFallback}>
                    <TrainingPackView />
                  </Suspense>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/account/security"
            element={
              <AuthGate>
                <FleetProvider>
                  <AppShell>
                    <Suspense fallback={RouteFallback}>
                      <SecuritySettings />
                    </Suspense>
                  </AppShell>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="/software"
            element={
              <AuthGate>
                <FleetProvider>
                  <AppShell>
                    <Suspense fallback={RouteFallback}>
                      <SoftwareView />
                    </Suspense>
                  </AppShell>
                </FleetProvider>
              </AuthGate>
            }
          />
          <Route
            path="*"
            element={
              <AuthGate>
                <FleetProvider>
                  <NotFound />
                </FleetProvider>
              </AuthGate>
            }
          />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  )
}
