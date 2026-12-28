export default function ChatHeader({ children }) {
  return (
    <header className="dashboard-heading chat-page-heading">
      <div>
        <span className="eyebrow">WEBMIND AI</span>
        <h1>AI Chat</h1>
        <p className="dashboard-description">
          Ask questions about a website in your workspace.
        </p>
      </div>
      <div className="chat-header-actions">{children}</div>
    </header>
  );
}
