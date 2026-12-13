import { Suspense, lazy } from 'react'
import { BrowserRouter, Route, Routes } from 'react-router'
import AuthProvider from '@/components/AuthProvider'
import LoginClient from '@/components/login/LoginClient'
import RegisterClient from '@/components/register/RegisterClient'
import ResetClient from '@/components/reset/ResetClient'
import SignupClient from '@/components/signup/SignupClient'
import { appConfig } from '@/src/config'
import GuardedRoute from './routes/GuardedRoute'
import NotFound from './routes/NotFound'
import PendingRoute from './routes/PendingRoute'
import SignupCompleteRoute from './routes/SignupCompleteRoute'
import CliAuthRoute from './routes/CliAuthRoute'
import OAuthAuthorizeRoute from './routes/OAuthAuthorizeRoute'

// The editor is the heavy part (TipTap, CodeMirror, the keyring): keep it out
// of the login/register chunk so those pages stay light.
const EditorRoute = lazy(() => import('./routes/EditorRoute'))

/**
 * Same URLs as the Next app. `/` and the blog/discover/share pages are served
 * by the server (redirects and server-rendered HTML), so they are not routes
 * here. `/editor/<anything>` is a 404 by design: the active note is never in
 * the URL.
 */
export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route
            path="/editor"
            element={
              <GuardedRoute>
                <Suspense fallback={null}>
                  <EditorRoute />
                </Suspense>
              </GuardedRoute>
            }
          />
          <Route path="/login" element={<LoginClient appName={appConfig.appName} loginTagline={appConfig.loginTagline} />} />
          <Route path="/register" element={<RegisterClient appName={appConfig.appName} />} />
          <Route path="/reset" element={<ResetClient appName={appConfig.appName} />} />
          <Route path="/cli-auth" element={<CliAuthRoute />} />
          <Route path="/oauth/authorize" element={<OAuthAuthorizeRoute />} />
          <Route path="/signup" element={<SignupClient appName={appConfig.appName} />} />
          <Route
            path="/signup/complete"
            element={
              <GuardedRoute>
                <SignupCompleteRoute />
              </GuardedRoute>
            }
          />
          <Route
            path="/pending"
            element={
              <GuardedRoute>
                <PendingRoute />
              </GuardedRoute>
            }
          />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  )
}
