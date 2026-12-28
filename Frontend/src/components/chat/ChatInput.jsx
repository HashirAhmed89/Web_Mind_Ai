export default function ChatInput({
  value,
  loading,
  websiteSelected,
  onChange,
  onSend,
}) {
  function handleSubmit(event) {
    event.preventDefault();
    onSend();
  }

  function handleKeyDown(event) {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      onSend();
    }
  }

  return (
    <form className="chat-composer" onSubmit={handleSubmit}>
      <label className="visually-hidden" htmlFor="chat-question">
        Ask a question about your website
      </label>
      <textarea
        disabled={loading}
        id="chat-question"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={
          websiteSelected
            ? "Ask a question about this website..."
            : "Select a website to start chatting..."
        }
        rows={2}
        value={value}
      />
      <div className="chat-composer-footer">
        <span>Enter to send · Shift + Enter for a new line</span>
        <button
          className="button chat-send-button"
          disabled={loading || !value.trim()}
          type="submit"
        >
          {loading ? "Thinking..." : "Send"}
        </button>
      </div>
    </form>
  );
}
