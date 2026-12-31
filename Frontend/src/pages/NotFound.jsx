import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import BackButton from '../components/BackButton';

export const NotFound = () => {
  const { isAuthenticated } = useAuth();
  const homePath = isAuthenticated ? '/dashboard' : '/';

  return (
    <div className="auth-page">
      <div className="auth-card" style={{ textAlign: 'center' }}>
        <p style={{ fontSize: '2.5rem', fontWeight: 800, color: 'var(--primary)', marginBottom: 8 }}>
          404
        </p>
        <h1 className="auth-title">Page not found</h1>
        <p className="auth-subtitle">
          The page you are looking for doesn&apos;t exist or may have been moved.
        </p>
        <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
          <BackButton fallbackTo={homePath} label="Go back" />
          <Link to={homePath} className="btn btn-primary">
            {isAuthenticated ? 'Go to Dashboard' : 'Go to Home'}
          </Link>
        </div>
      </div>
    </div>
  );
};

export default NotFound;
