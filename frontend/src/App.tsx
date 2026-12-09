import { lazy, Show, type ParentProps } from 'solid-js';
import { Router, Route, Navigate } from '@solidjs/router';
import { auth } from '~/stores/auth';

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
      <Show when={auth.isAuthenticated()} fallback={<Navigate href="/login" />}>
        <Shell>{props.children}</Shell>
      </Show>
    </Show>
  );
}

export default function App() {
  return (
    <Router>
      <Route path="/login" component={Login} />
      <Route path="/setup" component={Setup} />
      <Route path="/mcp/consent" component={McpConsent} />
      <Route path="/" component={RequireAuth}>
        <Route path="/" component={Sites} />
        <Route path="/sites/new" component={SiteNew} />
        <Route path="/sites/:id" component={Dashboard} />
        <Route path="/activity" component={Activity} />
        <Route path="/settings" component={Settings} />
        <Route path="/about" component={About} />
        <Route path="/admin/users" component={AdminUsers} />
      </Route>
    </Router>
  );
}
