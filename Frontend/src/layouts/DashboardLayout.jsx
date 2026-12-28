import { Outlet } from "react-router-dom";
import Sidebar from "../components/Sidebar.jsx";

export default function DashboardLayout() {
  return (
    <div className="workspace-shell">
      <Sidebar />
      <main className="workspace-main">
        <Outlet />
      </main>
    </div>
  );
}
