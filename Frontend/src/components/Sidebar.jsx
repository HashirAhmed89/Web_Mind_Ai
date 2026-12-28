import { Link, NavLink } from "react-router-dom";
import Icon from "./Icon.jsx";

const navigationItems = [
  { label: "Dashboard", path: "/dashboard", icon: "dashboard", end: true },
  { label: "My Websites", path: "/dashboard/websites", icon: "globe" },
  { label: "AI Chat", path: "/dashboard/chat", icon: "chat" },
  { label: "Chat History", path: "/dashboard/history", icon: "history" },
  { label: "Settings", path: "/dashboard/settings", icon: "settings" },
];

export default function Sidebar() {
  return (
    <aside className="dashboard-sidebar">
      <Link className="sidebar-brand" to="/dashboard">
        <span className="brand-mark" aria-hidden="true">
          W
        </span>
        <span>WebMind AI</span>
      </Link>

      <nav className="sidebar-nav" aria-label="Workspace navigation">
        {navigationItems.map(({ label, path, icon, end }) => (
          <NavLink
            className={({ isActive }) =>
              `sidebar-link${isActive ? " active" : ""}`
            }
            end={end}
            key={path}
            to={path}
          >
            <Icon name={icon} />
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>

      <div className="sidebar-footer">
        <div className="workspace-profile">
          <span className="workspace-avatar" aria-hidden="true">
            W
          </span>
          <span className="workspace-profile-copy">
            <strong>WebMind workspace</strong>
            <span>Preview mode</span>
          </span>
        </div>
        <Link className="sidebar-link logout-link" to="/login">
          <Icon name="logout" />
          <span>Logout</span>
        </Link>
      </div>
    </aside>
  );
}
