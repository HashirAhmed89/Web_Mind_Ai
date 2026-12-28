function formatTime(timestamp) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(timestamp));
}

export default function ChatMessage({ message, onCopy }) {
  const isUser = message.role === "user";

  return (
    <article className={`chat-message-row ${isUser ? "user" : "assistant"}`}>
      {!isUser && (
        <span className="chat-ai-avatar" aria-hidden="true">
          W
        </span>
      )}
      <div className="chat-message-content">
        <div className="chat-message-meta">
          <strong>{isUser ? "You" : "WebMind AI demo"}</strong>
          <time dateTime={message.timestamp}>
            {formatTime(message.timestamp)}
          </time>
        </div>
        <div className="chat-message-bubble">
          <p>{message.content}</p>
          {!isUser && (
            <button
              className="chat-copy-button"
              onClick={() => onCopy(message.content)}
              type="button"
            >
              Copy answer
            </button>
          )}
        </div>
      </div>
      {isUser && (
        <span className="chat-user-avatar" aria-hidden="true">
          You
        </span>
      )}
    </article>
  );
}
