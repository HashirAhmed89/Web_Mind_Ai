export default function ChatActions({
  hasMessages,
  onNewChat,
  onClearChat,
}) {
  return (
    <div className="chat-actions">
      <button
        className="button button-secondary"
        disabled={!hasMessages}
        onClick={onNewChat}
        type="button"
      >
        New Chat
      </button>
      <button
        className="chat-clear-button"
        disabled={!hasMessages}
        onClick={onClearChat}
        type="button"
      >
        Clear Chat
      </button>
    </div>
  );
}
