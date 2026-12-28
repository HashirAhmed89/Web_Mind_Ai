export default function HistoryEmptyState({ searching, onNewChat, onClear }) {
  return (
    <div className="history-empty-state">
      <span className="history-empty-mark" aria-hidden="true">
        {searching ? "?" : "↗"}
      </span>
      <h2>{searching ? "No conversations found" : "No conversations yet"}</h2>
      <p>
        {searching
          ? "Try a different search term or clear your search."
          : "Start a chat with one of your websites. Your conversations will appear here."}
      </p>
      {searching ? (
        <button className="button button-secondary" onClick={onClear} type="button">
          Clear search
        </button>
      ) : (
        <button className="button" onClick={onNewChat} type="button">
          Start a new chat
        </button>
      )}
    </div>
  );
}
