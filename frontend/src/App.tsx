import React, { lazy, Suspense } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { GoogleOAuthProvider } from '@react-oauth/google';
import { FluentProvider, Spinner, webLightTheme } from '@fluentui/react-components';
import { AuthProvider } from './contexts/AuthContext';
import { OfflineProvider } from './contexts/OfflineContext';
import { OfflineIndicator } from './components/OfflineIndicator';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { Login } from './components/auth/Login';
import { Register } from './components/auth/Register';
import Layout from './components/layout/Layout';
import AnimalList from './components/animals/AnimalList';
import AnimalForm from './components/animals/AnimalForm';
import AnimalDetail from './components/animals/AnimalDetail';
import AnimalCSVImport from './components/animals/AnimalCSVImport';
import EventList from './components/events/EventList';
import EventForm from './components/events/EventForm';
import EventCSVImport from './components/events/EventCSVImport';
import ExpenseList from './components/expenses/ExpenseList';
import ExpenseForm from './components/expenses/ExpenseForm';
import BatchReceiptUpload from './components/receipts/BatchReceiptUpload';
import VendorList from './components/vendors/VendorList';
import VendorForm from './components/vendors/VendorForm';
import LocationList from './components/locations/LocationList';
import LocationDetail from './components/locations/LocationDetail';
import LocationForm from './components/locations/LocationForm';
import ProductList from './components/products/ProductList';
import ProductForm from './components/products/ProductForm';
import ProfileView from './components/profile/ProfileView';
import CareScheduleList from './components/care-schedules/CareScheduleList';
import CareScheduleForm from './components/care-schedules/CareScheduleForm';
import CareScheduleCalendar from './components/care-schedules/CareScheduleCalendar';
import CareScheduleDetail from './components/care-schedules/CareScheduleDetail';
import LivestreamList from './components/livestreams/LivestreamList';
import LivestreamForm from './components/livestreams/LivestreamForm';
import LivestreamViewer from './components/livestreams/LivestreamViewer';
import UserManagement from './components/admin/UserManagement';
import WavePage from './components/wave/WavePage';
import CustomerDashboard from './components/customer/CustomerDashboard';
import { RoleGuard } from './components/auth/RoleGuard';
import { useAuth } from './contexts/AuthContext';
import { createQueryClient, persisterOptions } from './lib/queryPersister';
import { useTokenRefresh } from './hooks/useTokenRefresh';
import { useServerVersion } from './hooks/useServerVersion';
import { isMobileApp } from './mobile/platform';
import RestoreCamera from './mobile/RestoreCamera';
import { mobileTheme } from './mobile/theme';
import EventWizard from './mobile/EventWizard';
import AnimalWizard from './mobile/AnimalWizard';
import ExpenseWizard from './mobile/ExpenseWizard';
import { AnimalsScreen, AnimalScreen } from './mobile/AnimalScreens';
import { AddPhoto, MoveAnimal } from './mobile/AnimalActions';
import { TasksScreen, TaskWizard } from './mobile/Tasks';
import { HomeScreen, MoreScreen } from './mobile/HomeScreens';
import { AGENT_ENABLED, RECEIPT_UPLOADS_ENABLED, WAVE_ENABLED } from './lib/features';

const queryClient = createQueryClient();

// The chat UI and assistant-ui load only when the agent page opens.
const AgentQuery = lazy(() => import('./components/agent/AgentQuery'));

/** The Android app gets its own one-handed version of some screens. */
const view = (web: React.ReactElement, mobile: React.ReactElement) => (isMobileApp ? mobile : web);

const mobileOnly = (screen: React.ReactElement) => (
  <ProtectedRoute>
    <RoleGuard minRole="user">
      <Layout>{screen}</Layout>
    </RoleGuard>
  </ProtectedRoute>
);

export const HomePage: React.FC = () => {
  const { user } = useAuth();

  // Customer users see the customer dashboard
  if (user?.role === 'customer') {
    return <CustomerDashboard />;
  }

  // Users and admins see the animals list as the home page (big action buttons on Android)
  return view(<AnimalList />, <HomeScreen />);
};

// AppContent component that runs inside QueryClientProvider
const AppContent: React.FC = () => {
  // Enable automatic token refresh
  useTokenRefresh();

  // Check server version and clear cache on server restart
  useServerVersion();

  return (
    <Router>
      <RestoreCamera />
      {/* The Android layout has its own banner that does not cover buttons */}
      {!isMobileApp && <OfflineIndicator />}
      <Routes>
                  {/* Public routes */}
                  <Route path="/login" element={<Login />} />
                  <Route path="/register" element={<Register />} />

                  {/* Protected routes */}
                  <Route path="/" element={
                    <ProtectedRoute>
                      <Layout>
                        <HomePage />
                      </Layout>
                    </ProtectedRoute>
                  } />
                  <Route path="/animals" element={
                    <ProtectedRoute>
                      <Layout>
                        {view(<AnimalList />, <AnimalsScreen />)}
                      </Layout>
                    </ProtectedRoute>
                  } />
                  <Route path="/animals/new" element={
                    <ProtectedRoute>
                      <Layout>
                        {view(<AnimalForm />, <AnimalWizard />)}
                      </Layout>
                    </ProtectedRoute>
                  } />
                  <Route path="/animals/import" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <AnimalCSVImport />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/animals/:id" element={
                    <ProtectedRoute>
                      <Layout>
                        {view(<AnimalDetail />, <AnimalScreen />)}
                      </Layout>
                    </ProtectedRoute>
                  } />
                  <Route path="/animals/:id/edit" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          {view(<AnimalForm isEdit />, <AnimalWizard isEdit />)}
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/events" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <EventList />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/events/new" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          {view(<EventForm />, <EventWizard />)}
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/events/import" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <EventCSVImport />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/events/:id/edit" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          {view(<EventForm isEdit />, <EventWizard isEdit />)}
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/expenses" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <ExpenseList />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/expenses/new" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          {view(<ExpenseForm />, <ExpenseWizard />)}
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/expenses/:id/edit" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          {view(<ExpenseForm isEdit />, <ExpenseWizard isEdit />)}
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  {RECEIPT_UPLOADS_ENABLED && <Route path="/receipts/batch-upload" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <BatchReceiptUpload />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />}
                  <Route path="/vendors" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <VendorList />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/vendors/new" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <VendorForm />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/vendors/:id/edit" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <VendorForm isEdit />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/locations" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <LocationList />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/locations/new" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <LocationForm />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/locations/:id" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <LocationDetail />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/locations/:id/edit" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <LocationForm isEdit />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/products" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <ProductList />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/products/new" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <ProductForm />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/products/:id/edit" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <ProductForm isEdit />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/care-schedules" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <CareScheduleList />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/care-schedules/new" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <CareScheduleForm />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/care-schedules/calendar" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <CareScheduleCalendar />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/care-schedules/:id" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <CareScheduleDetail />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/care-schedules/:id/edit" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <CareScheduleForm isEdit />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/livestreams" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <LivestreamList />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/livestreams/new" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <LivestreamForm />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/livestreams/:id/view" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <LivestreamViewer />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/livestreams/:id/edit" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <LivestreamForm isEdit />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  <Route path="/profile" element={
                    <ProtectedRoute>
                      <Layout>
                        <ProfileView />
                      </Layout>
                    </ProtectedRoute>
                  } />
                  {AGENT_ENABLED && <Route path="/agent" element={
                    <ProtectedRoute>
                      <RoleGuard minRole="user">
                        <Layout>
                          <Suspense fallback={
                            <div style={{ display: 'flex', justifyContent: 'center', padding: '48px 0' }}>
                              <Spinner label="Loading…" />
                            </div>
                          }>
                            <AgentQuery />
                          </Suspense>
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />}
                  <Route path="/admin/users" element={
                    <ProtectedRoute>
                      <RoleGuard requiredRole="admin">
                        <Layout>
                          <UserManagement />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />
                  {WAVE_ENABLED && !isMobileApp && <Route path="/wave" element={
                    <ProtectedRoute>
                      <RoleGuard requiredRole="admin">
                        <Layout>
                          <WavePage />
                        </Layout>
                      </RoleGuard>
                    </ProtectedRoute>
                  } />}
                  {/* Screens that exist only in the Android app */}
                  {isMobileApp && (
                    <>
                      <Route path="/tasks" element={mobileOnly(<TasksScreen />)} />
                      <Route path="/tasks/:id" element={mobileOnly(<TaskWizard />)} />
                      <Route path="/animals/:id/move" element={mobileOnly(<MoveAnimal />)} />
                      <Route path="/animals/:id/photo" element={mobileOnly(<AddPhoto />)} />
                      <Route path="/more" element={
                        <ProtectedRoute>
                          <Layout>
                            <MoreScreen />
                          </Layout>
                        </ProtectedRoute>
                      } />
                    </>
                  )}
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </Router>
  );
};

function App() {
  return (
    <FluentProvider theme={isMobileApp ? mobileTheme : webLightTheme}>
      <GoogleOAuthProvider clientId={import.meta.env.VITE_GOOGLE_CLIENT_ID || 'your-google-client-id'}>
        <AuthProvider>
          <OfflineProvider>
            <PersistQueryClientProvider client={queryClient} persistOptions={persisterOptions}>
              <AppContent />
            </PersistQueryClientProvider>
          </OfflineProvider>
        </AuthProvider>
      </GoogleOAuthProvider>
    </FluentProvider>
  );
}

export default App;
