import { Link } from 'react-router-dom';

/**
 * Shared consistent page header with optional breadcrumbs, title, subtitle, and actions.
 */
export const PageHeader = ({ title, subtitle, badge, breadcrumbs = [], actions = null, back = null }) => (
  <header className="page-header">
    <div style={{ minWidth: 0 }}>
      {(back || breadcrumbs.length > 0) && (
        <div className="header-nav-row">
          {back}
          {breadcrumbs.length > 0 && (
            <nav aria-label="Breadcrumb" className="breadcrumbs">
              {breadcrumbs.map((crumb, idx) => {
                const isLast = idx === breadcrumbs.length - 1;
                return (
                  <span key={`${crumb.label}-${idx}`} className="breadcrumb-item">
                    {!isLast && crumb.to ? (
                      <Link to={crumb.to}>{crumb.label}</Link>
                    ) : (
                      <span aria-current={isLast ? 'page' : undefined}>{crumb.label}</span>
                    )}
                    {!isLast && <span className="breadcrumb-sep" aria-hidden="true">/</span>}
                  </span>
                );
              })}
            </nav>
          )}
        </div>
      )}
      <div className="page-title-row">
        <h1 className="page-title">{title}</h1>
        {badge}
      </div>
      {subtitle && <p className="page-subtitle">{subtitle}</p>}
    </div>
    {actions && <div className="page-actions">{actions}</div>}
  </header>
);

export default PageHeader;
