import { useState } from 'react';
import { Link } from 'react-router-dom';
import Sidebar from './Sidebar';
import { BrandIcon, MenuIcon } from './Icons';

export const AppLayout = ({ children }) => {
  const [sidebarOpen, setSidebarOpen] = useState(false);

  return (
    <div className="app-shell">
      <Sidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      <div className="app-main">
        <header className="mobile-topbar">
          <Link to="/dashboard" className="brand">
            <span className="brand-mark">
              <BrandIcon size={16} />
            </span>
            <span>WebMind AI</span>
          </Link>
          <button
            type="button"
            className="menu-btn"
            onClick={() => setSidebarOpen(true)}
            aria-label="Open navigation menu"
          >
            <MenuIcon size={20} />
          </button>
        </header>
        {children}
      </div>
    </div>
  );
};

export default AppLayout;
