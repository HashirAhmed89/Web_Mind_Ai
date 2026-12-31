import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getApiErrorMessage, isSafeExternalUrl, websiteApi } from '../services/api';
import { formatDate } from '../utils/formatters';
import Loading from '../components/Loading';
import PageHeader from '../components/PageHeader';
import BackButton from '../components/BackButton';
import StatusBadge, { getWebsiteDisplayStatus, isWebsiteActive } from '../components/StatusBadge';
import ConfirmDialog from '../components/ConfirmDialog';
import Toast from '../components/Toast';
import { ChatIcon, ExternalLinkIcon, PlusIcon, TrashIcon } from '../components/Icons';

export const Websites = () => {
  const [websites, setWebsites] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const [toast, setToast] = useState({ message: '', type: 'success' });

  const fetchWebsites = useCallback(async ({ silent = false } = {}) => {
    if (!silent) {
      setLoading(true);
      setLoadError('');
    }
    try {
      const data = await websiteApi.list();
      setWebsites(Array.isArray(data.websites) ? data.websites : []);
    } catch (err) {
      if (!silent) {
        setLoadError(getApiErrorMessage(err, 'Failed to load websites.'));
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchWebsites();
  }, [fetchWebsites]);

  const hasActiveWebsite = websites.some(
    (site) => isWebsiteActive(site) || (site.processingStage === 'pending' && site.status === 'pending')
  );

  useEffect(() => {
    if (!hasActiveWebsite) return undefined;
    const timer = setInterval(() => {
      fetchWebsites({ silent: true });
    }, 3500);
    return () => clearInterval(timer);
  }, [hasActiveWebsite, fetchWebsites]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    const trimmedUrl = url.trim();
    const trimmedTitle = title.trim();

    if (!trimmedUrl) {
      setSubmitError('Please enter a website URL.');
      return;
    }

    if (!isSafeExternalUrl(trimmedUrl)) {
      setSubmitError('Please enter a valid public HTTP or HTTPS URL (e.g., https://example.com).');
      return;
    }

    setSubmitting(true);
    setSubmitError('');
    try {
      await websiteApi.create({
        url: trimmedUrl,
        ...(trimmedTitle ? { title: trimmedTitle } : {}),
      });
      setUrl('');
      setTitle('');
      setToast({
        message: 'Website added. Automatic processing has started in the background.',
        type: 'success',
      });
      await fetchWebsites();
    } catch (err) {
      setSubmitError(getApiErrorMessage(err, 'Failed to submit website URL.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await websiteApi.remove(deleteTarget._id);
      setDeleteTarget(null);
      setToast({ message: 'Website deleted successfully.', type: 'success' });
      await fetchWebsites();
    } catch (err) {
      setToast({ message: getApiErrorMessage(err, 'Failed to delete website.'), type: 'error' });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="page-container">
      <PageHeader
        title="Websites"
        subtitle="Submit, monitor, and manage websites in your WebMind AI workspace."
        back={<BackButton fallbackTo="/dashboard" label="Back" />}
        breadcrumbs={[
          { label: 'Dashboard', to: '/dashboard' },
          { label: 'Websites' },
        ]}
      />

      <div className="alert alert-info" style={{ marginBottom: 20 }}>
        <span>
          WebMind AI automatically extracts, cleans, chunks, and embeds submitted websites.
          Only extracted and indexed content is available for AI answers.
        </span>
      </div>

      <div className="card" style={{ marginBottom: 24 }}>
        <h2 className="card-title" style={{ marginBottom: 14 }}>Submit a Website URL</h2>
        {submitError && (
          <div className="alert alert-error" role="alert">
            <span>{submitError}</span>
          </div>
        )}
        <form onSubmit={handleSubmit} className="inline-form-grid" noValidate>
          <div className="form-group">
            <label htmlFor="website-url" className="form-label">Website URL</label>
            <input
              id="website-url"
              type="url"
              className="form-input"
              placeholder="https://example.com"
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                if (submitError) setSubmitError('');
              }}
              required
            />
          </div>
          <div className="form-group">
            <label htmlFor="website-title" className="form-label">Title (optional)</label>
            <input
              id="website-title"
              type="text"
              className="form-input"
              placeholder="My Documentation Site"
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            <PlusIcon size={16} />
            {submitting ? 'Adding...' : 'Add Website'}
          </button>
        </form>
      </div>

      {loadError && (
        <div className="alert alert-error" role="alert">
          <span>{loadError}</span>
        </div>
      )}

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">Your Websites ({websites.length})</h2>
          <button type="button" className="btn btn-secondary btn-sm" onClick={fetchWebsites} disabled={loading}>
            Refresh
          </button>
        </div>

        {loading ? (
          <Loading message="Loading websites..." />
        ) : websites.length === 0 ? (
          <div className="empty-state">
            <h3>No websites submitted yet</h3>
            <p>Add a public HTTP or HTTPS website above to begin extraction and RAG question answering.</p>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Title &amp; URL</th>
                  <th>Status</th>
                  <th>Pages</th>
                  <th>Chunks</th>
                  <th>Submitted</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {websites.map((site) => (
                  <tr key={site._id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{site.title || site.url}</div>
                      {isSafeExternalUrl(site.url) ? (
                        <a
                          href={site.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="table-url"
                          title={site.url}
                        >
                          {site.url} <ExternalLinkIcon size={12} />
                        </a>
                      ) : (
                        <span className="table-url">{site.url}</span>
                      )}
                    </td>
                    <td><StatusBadge status={getWebsiteDisplayStatus(site)} /></td>
                    <td>{site.pagesExtracted ?? 0}</td>
                    <td>{site.chunksCount ?? 0}</td>
                    <td>{formatDate(site.createdAt)}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <Link to={`/websites/${site._id}`} className="btn btn-secondary btn-sm">
                          Details
                        </Link>
                        <Link to={`/chat?websiteId=${site._id}`} className="btn btn-ghost btn-sm" title="Chat about this website">
                          <ChatIcon size={15} />
                        </Link>
                        <button
                          type="button"
                          className="btn btn-danger-outline btn-sm"
                          onClick={() => setDeleteTarget(site)}
                          aria-label={`Delete ${site.title || site.url}`}
                        >
                          <TrashIcon size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete website?"
        message={`This will permanently remove "${deleteTarget?.title || deleteTarget?.url || ''}" along with its extracted pages and processed text chunks.`}
        confirmText="Delete website"
        loading={deleting}
        onConfirm={handleDeleteConfirm}
        onCancel={() => setDeleteTarget(null)}
      />

      <Toast
        message={toast.message}
        type={toast.type}
        onClose={() => setToast({ message: '', type: 'success' })}
      />
    </div>
  );
};

export default Websites;
