import { Navigate, Route, Routes } from "react-router-dom";
import DashboardLayout from "./layouts/DashboardLayout.jsx";
import AppLayout from "./layouts/AppLayout.jsx";
import Dashboard from "./pages/Dashboard.jsx";
import Login from "./pages/Login.jsx";
import NotFound from "./pages/NotFound.jsx";
import Register from "./pages/Register.jsx";
import WebsitesPage from "./pages/WebsitesPage.jsx";
import WorkspaceSection from "./pages/WorkspaceSection.jsx";

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/dashboard" replace />} />
      <Route element={<AppLayout />}>
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route path="*" element={<NotFound />} />
      </Route>
      <Route path="/dashboard" element={<DashboardLayout />}>
        <Route index element={<Dashboard />} />
        <Route path="websites" element={<WebsitesPage />} />
        <Route
          path="history"
          element={
            <WorkspaceSection
              icon="history"
              title="Chat history"
              description="Your website conversations will appear here."
            />
          }
        />
        <Route
          path="settings"
          element={
            <WorkspaceSection
              icon="settings"
              title="Settings"
              description="Workspace preferences will be available here."
            />
          }
        />
      </Route>
    </Routes>
  );
}
