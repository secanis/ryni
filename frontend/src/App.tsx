import { lazy, Loading, Show, type ParentProps } from 'solid-js';
import { createRouter, defineRoutes } from '@solidjs/router';
import { auth } from '~/stores/auth';
import Redirect from '~/components/Redirect';

const Login = lazy(() => import('~/pages/Login'));
const McpConsent = lazy(() => import('~/pages/McpConsent'));
const Setup = lazy(() => import('~/pages/Setup'));
const Sites = lazy(() => import('~/pages/Sites'));
const SiteNew = lazy(() => import('~/pages/SiteNew'));
const Dashboard = lazy(() => import('~/pages/Dashboard'));
const About = lazy(() => import('~/pages/About'));
const Settings = lazy(() => import('~/pages/Settings'));
const Activity = lazy(() => import('~/pages/Activity'));
const AdminUsers = lazy(() => import('~/pages/admin/Users'));
const Shell = lazy(() => import('~/components/layout/Shell'));

function RequireAuth(props: ParentProps) {
  return (
    <Show when={auth.ready()} fallback={<div class="p-8 text-muted">Loading…</div>}>
      <Show when={auth.isAuthenticated()} fallback={<Redirect href="/login" />}>
        <Shell>{props.children}</Shell>
      </Show>
    </Show>
  );
}

const routes = defineRoutes([
  { path: '/login', component: Login },
  { path: '/setup', component: Setup },
  { path: '/mcp/consent', component: McpConsent },
  {
    path: '/',
    component: RequireAuth,
    children: [
      { path: '/', component: Sites },
      { path: '/sites/new', component: SiteNew },
      { path: '/sites/:id', component: Dashboard },
      { path: '/activity', component: Activity },
      { path: '/settings', component: Settings },
      { path: '/about', component: About },
      { path: '/admin/users', component: AdminUsers },
    ],
  },
  { path: '*', component: () => <Redirect href="/" /> },
]);

const Router = createRouter({ routes });

export default function App() {
  return (
    <Router>
      {(props) => (
        <Loading fallback={<div class="p-8 text-muted">Loading…</div>}>
          {props.children}
        </Loading>
      )}
    </Router>
  );
}
