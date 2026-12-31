import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { llmApi } from '../services/api';
import { formatDate } from '../utils/formatters';
import PageHeader from '../components/PageHeader';
import BackButton from '../components/BackButton';
import { LogoutIcon, ShieldIcon } from '../components/Icons';

export const Profile = () => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [llmInfo, setLlmInfo] = useState(null);

  useEffect(() => {
    let active = true;
    llmApi
      .status()
      .then((res) => {
        if (active) setLlmInfo(res.llm || null);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const handleLogout = () => {
    logout();
    navigate('/login', { replace: true });
  };

  return (
    <div className="page-container">
      <PageHeader
        title="Profile & Settings"
        subtitle="Your authenticated WebMind AI account details and session controls."
        back={<BackButton fallbackTo="/dashboard" label="Back" />}
        breadcrumbs={[
          { label: 'Dashboard', to: '/dashboard' },
          { label: 'Profile' },
        ]}
      />

      <div className="card" style={{ marginBottom: 20 }}>
        <h2 className="card-title" style={{ marginBottom: 16 }}>Account Information</h2>
        <div className="profile-grid">
          <div className="meta-item">
            <div className="meta-label">Full Name</div>
            <div className="meta-value">{user?.name || '—'}</div>
          </div>
          <div className="meta-item">
            <div className="meta-label">Email Address</div>
            <div className="meta-value">{user?.email || '—'}</div>
          </div>
          <div className="meta-item">
            <div className="meta-label">Member Since</div>
            <div className="meta-value">{formatDate(user?.createdAt)}</div>
          </div>
          <div className="meta-item">
            <div className="meta-label">Account Status</div>
            <div className="meta-value" style={{ color: 'var(--success)' }}>Authenticated</div>
          </div>
        </div>

        <button type="button" className="btn btn-danger-outline" onClick={handleLogout}>
          <LogoutIcon size={16} />
          Sign out of WebMind AI
        </button>
      </div>

      <div className="card">
        <div className="card-header" style={{ marginBottom: 12 }}>
          <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ShieldIcon size={18} />
            Active AI Engine
          </h2>
        </div>
        {llmInfo ? (
          <div className="profile-grid" style={{ marginBottom: 0 }}>
            <div className="meta-item">
              <div className="meta-label">Provider</div>
              <div className="meta-value" style={{ textTransform: 'capitalize' }}>{llmInfo.provider}</div>
            </div>
            <div className="meta-item">
              <div className="meta-label">Model</div>
              <div className="meta-value">{llmInfo.model}</div>
            </div>
          </div>
        ) : (
          <p style={{ color: 'var(--text-muted)', margin: 0 }}>
            Model status is unavailable right now.
          </p>
        )}
      </div>
    </div>
  );
};

export default Profile;
