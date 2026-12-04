import React from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AdminLayout } from './components/AdminLayout';
import { OfflineIndicator } from './components/PWAControls';
const LandingPage = React.lazy(() => import('./pages/LandingPage').then(module => ({ default: module.LandingPage })));
const AdminLoginPage = React.lazy(() => import('./pages/AdminLoginPage').then(module => ({ default: module.AdminLoginPage })));
const DashboardOverview = React.lazy(() => import('./pages/admin/DashboardOverview').then(module => ({ default: module.DashboardOverview })));
const AnalyticsPage = React.lazy(() => import('./pages/admin/AnalyticsPage').then(module => ({ default: module.AnalyticsPage })));
const MembersPage = React.lazy(() => import('./pages/admin/MembersPage').then(module => ({ default: module.MembersPage })));
const MemberFormPage = React.lazy(() => import('./pages/admin/MemberFormPage').then(module => ({ default: module.MemberFormPage })));
const MemberProfilePage = React.lazy(() => import('./pages/admin/MemberProfilePage').then(module => ({ default: module.MemberProfilePage })));
const PlansPage = React.lazy(() => import('./pages/admin/PlansPage').then(module => ({ default: module.PlansPage })));
const SubscriptionsPage = React.lazy(() => import('./pages/admin/SubscriptionsPage').then(module => ({ default: module.SubscriptionsPage })));
const PaymentsPage = React.lazy(() => import('./pages/admin/PaymentsPage').then(module => ({ default: module.PaymentsPage })));
const NotificationsPage = React.lazy(() => import('./pages/admin/NotificationsPage').then(module => ({ default: module.NotificationsPage })));
const ExportsPage = React.lazy(() => import('./pages/admin/ExportsPage').then(module => ({ default: module.ExportsPage })));
const RecycleBinPage = React.lazy(() => import('./pages/admin/RecycleBinPage').then(module => ({ default: module.RecycleBinPage })));
const SettingsPage = React.lazy(() => import('./pages/admin/SettingsPage').then(module => ({ default: module.SettingsPage })));

const ProtectedAdminRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#080808] text-sm text-[#A0A0A0]">
        Loading TITAN X Admin...
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/admin/login" replace />;
  }
  return <>{children}</>;
};

export default function App() {
  return (
      <BrowserRouter>
        <OfflineIndicator />
        <React.Suspense fallback={<p role="status" className="p-5 text-neutral-400">Loading page...</p>}>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route element={<AuthProvider><Outlet /></AuthProvider>}>
          <Route path="/admin/login" element={<AdminLoginPage />} />

          <Route
            path="/admin"
            element={
              <ProtectedAdminRoute>
                <AdminLayout />
              </ProtectedAdminRoute>
            }
          >
            <Route index element={<DashboardOverview />} />
            <Route path="analytics" element={<AnalyticsPage />} />
            <Route path="members" element={<MembersPage />} />
            <Route path="members/new" element={<MemberFormPage />} />
            <Route path="members/:id" element={<MemberProfilePage />} />
            <Route path="plans" element={<PlansPage />} />
            <Route
              path="subscriptions"
              element={<SubscriptionsPage defaultStatus="all" pageTitle="Subscriptions" />}
            />
            <Route
              path="expiring-soon"
              element={
                <SubscriptionsPage defaultStatus="Expiring Soon" pageTitle="Expiring Soon Members" />
              }
            />
            <Route
              path="expired-members"
              element={<SubscriptionsPage defaultStatus="Expired" pageTitle="Expired Members" />}
            />
            <Route path="payments" element={<PaymentsPage />} />
            <Route path="notifications" element={<NotificationsPage />} />
            <Route path="exports" element={<ExportsPage />} />
            <Route path="recycle-bin" element={<RecycleBinPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>

          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </React.Suspense>
      </BrowserRouter>
  );
}
