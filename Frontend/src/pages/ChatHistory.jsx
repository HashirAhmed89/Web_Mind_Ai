import { Link } from 'react-router-dom';
import PageHeader from '../components/PageHeader';
import BackButton from '../components/BackButton';
import { ChatIcon, GlobeIcon, HistoryIcon } from '../components/Icons';

export const ChatHistory = () => (
  <div className="page-container">
    <PageHeader
      title="Chat History"
      subtitle="View and continue previous AI conversations saved to your account."
      back={<BackButton fallbackTo="/dashboard" label="Back" />}
      breadcrumbs={[
        { label: 'Dashboard', to: '/dashboard' },
        { label: 'Chat History' },
      ]}
      actions={
        <Link to="/chat" className="btn btn-primary">
          <ChatIcon size={16} />
          Open AI Chat
        </Link>
      }
    />

    <div className="card">
      <div className="empty-state">
        <div className="feature-icon" style={{ margin: '0 auto 14px' }}>
          <HistoryIcon size={20} />
        </div>
        <h3>Persistent chat history is not yet available</h3>
        <p>
          The current backend does not yet provide database endpoints to save, rename, search,
          or reload past conversations across refreshes and logins. To keep data accurate and
          secure, WebMind AI does not simulate history in browser storage.
        </p>
        <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
          <Link to="/chat" className="btn btn-primary">
            <ChatIcon size={16} />
            Start an AI Chat
          </Link>
          <Link to="/websites" className="btn btn-secondary">
            <GlobeIcon size={16} />
            Manage Websites
          </Link>
        </div>
      </div>
    </div>
  </div>
);

export default ChatHistory;
