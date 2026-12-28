import { NavLink, Outlet } from "react-router-dom";

export default function AppLayout() {
  return (
    <div className="app-shell">
      <header className="site-header">
        <nav className="navigation" aria-label="Main navigation">
          <NavLink className="brand" to="/dashboard">
            <span className="brand-mark" aria-hidden="true">
              W
            </span>
            <span>WebMind AI</span>
          </NavLink>
          <div className="navigation-links">
            <NavLink
              className={({ isActive }) =>
                `navigation-link${isActive ? " active" : ""}`
              }
              to="/dashboard"
            >
              Dashboard
            </NavLink>
            <NavLink
              className={({ isActive }) =>
                `navigation-link${isActive ? " active" : ""}`
              }
              to="/login"
            >
              Log in
            </NavLink>
            <NavLink className="button button-small" to="/register">
              Get started
            </NavLink>
          </div>
        </nav>
      </header>
      <main className="main-content">
        <Outlet />
      </main>
      <footer className="site-footer">
        <span>WebMind AI</span>
        <span>Understand your websites, simply.</span>
      </footer>
    </div>
  );
}
