import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { getApiErrorMessage, websiteApi } from '../services/api';
import { formatDate } from '../utils/formatters';
import Loading from '../components/Loading';
import PageHeader from '../components/PageHeader';
import StatusBadge, { getWebsiteDisplayStatus, isWebsiteActive } from '../components/StatusBadge';
import { ChatIcon, GlobeIcon, HistoryIcon, PlusIcon } from '../components/Icons';

export const Dashboard = () => {
  const { user } = useAuth();
  const [websites, setWebsites] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    const loadWebsites = async () => {
      try {
        const data = await websiteApi.list();
        if (active) {
          setWebsites(Array.isArray(data.websites) ? data.websites : []);
        }
      } catch (err) {
        if (active) {
          setError(getApiErrorMessage(err, 'Failed to load dashboard data.'));
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    loadWebsites();
    return () => {
      active = false;
    };
  }, []);

  const hasActiveWebsite = websites.some(
    (site) => isWebsiteActive(site) || (site.processingStage === 'pending' && site.status === 'pending')
  );

  useEffect(() => {
    if (!hasActiveWebsite) return undefined;
    const timer = setInterval(() => {
      websiteApi
        .list()
        .then((data) => {
          setWebsites(Array.isArray(data.websites) ? data.websites : []);
        })
        .catch(() => {});
    }, 3500);
    return () => clearInterval(timer);
  }, [hasActiveWebsite]);

  const stats = websites.reduce(
    (acc, site) => {
      acc.total += 1;
      acc.pages += Number(site.pagesExtracted) || 0;
      acc.chunks += Number(site.chunksCount) || 0;
      const stage = getWebsiteDisplayStatus(site);
      if (stage === 'ready' || stage === 'completed' || site.status === 'completed') acc.completed += 1;
      else if (isWebsiteActive(site)) acc.processing += 1;
      else if (stage === 'failed' || site.status === 'failed') acc.failed += 1;
      return acc;
    },
    { total: 0, completed: 0, processing: 0, failed: 0, pages: 0, chunks: 0 }
  );

  const recentWebsites = websites.slice(0, 5);

  return (
    <div className="page-container">
      <PageHeader
        title={`Welcome back, ${user?.name?.split(' ')[0] || 'there'}`}
        subtitle="Here is an overview of your WebMind AI workspace."
        actions={
          <Link to="/websites" className="btn btn-primary">
            <PlusIcon size={16} />
            Add Website
          </Link>
        }
      />

      {error && (
        <div className="alert alert-error" role="alert">
          <span>{error}</span>
        </div>
      )}

      <div className="stats-grid">
        <div className="stat-card">
          <div className="stat-label">Total Websites</div>
          <div className="stat-value">{loading ? '—' : stats.total}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Ready Websites</div>
          <div className="stat-value success">{loading ? '—' : stats.completed}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Processing</div>
          <div className="stat-value primary">{loading ? '—' : stats.processing}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Failed</div>
          <div className="stat-value danger">{loading ? '—' : stats.failed}</div>
        </div>
      </div>

      <div className="indexed-summary-bar">
        <span>
          <strong>{loading ? '—' : stats.pages}</strong> indexed pages
        </span>
        <span aria-hidden="true">&middot;</span>
        <span>
          <strong>{loading ? '—' : stats.chunks}</strong> text chunks
        </span>
        <span className="indexed-summary-note">
          Only extracted and indexed website content is available for AI answers.
        </span>
      </div>

      <div className="quick-actions">
        <Link to="/websites" className="quick-action-card">
          <span className="quick-action-icon">
            <GlobeIcon size={18} />
          </span>
          <div>
            <div className="quick-action-title">Manage Websites</div>
            <div className="quick-action-desc">Submit URLs, monitor status, inspect pages</div>
          </div>
        </Link>
        <Link to="/chat" className="quick-action-card">
          <span className="quick-action-icon">
            <ChatIcon size={18} />
          </span>
          <div>
            <div className="quick-action-title">AI Chat</div>
            <div className="quick-action-desc">Ask grounded questions with sources</div>
          </div>
        </Link>
        <Link to="/history" className="quick-action-card">
          <span className="quick-action-icon">
            <HistoryIcon size={18} />
          </span>
          <div>
            <div className="quick-action-title">Chat History</div>
            <div className="quick-action-desc">Review saved conversations status</div>
          </div>
        </Link>
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">Recent Websites</h2>
          <Link to="/websites" className="btn btn-ghost btn-sm">
            View all
          </Link>
        </div>

        {loading ? (
          <Loading message="Loading your websites..." />
        ) : recentWebsites.length === 0 ? (
          <div className="empty-state">
            <h3>No websites added yet</h3>
            <p>Submit your first website URL to extract content and start asking questions with AI.</p>
            <Link to="/websites" className="btn btn-primary">
              <PlusIcon size={16} />
              Add your first website
            </Link>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Website</th>
                  <th>Status</th>
                  <th>Pages</th>
                  <th>Chunks</th>
                  <th>Added</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {recentWebsites.map((site) => (
                  <tr key={site._id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{site.title || site.url}</div>
                      <span className="table-url">{site.url}</span>
                    </td>
                    <td><StatusBadge status={getWebsiteDisplayStatus(site)} /></td>
                    <td>{site.pagesExtracted ?? 0}</td>
                    <td>{site.chunksCount ?? 0}</td>
                    <td>{formatDate(site.createdAt)}</td>
                    <td>
                      <Link to={`/websites/${site._id}`} className="btn btn-secondary btn-sm">
                        Details
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export default Dashboard;
