export default function TypingIndicator() {
  return (
    <div className="chat-typing" role="status" aria-live="polite">
      <span className="chat-ai-avatar" aria-hidden="true">
        W
      </span>
      <div className="chat-typing-bubble">
        <strong>WebMind AI demo</strong>
        <span className="typing-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="visually-hidden">Preparing a temporary demo response</span>
      </div>
    </div>
  );
}
