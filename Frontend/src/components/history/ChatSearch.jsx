export default function ChatSearch({ value, onChange, onClear }) {
  return (
    <div className="history-search">
      <label htmlFor="conversation-search">Search conversations</label>
      <div className="history-search-input">
        <input
          id="conversation-search"
          onChange={(event) => onChange(event.target.value)}
          placeholder="Search titles, websites, or messages"
          type="search"
          value={value}
        />
        {value && (
          <button onClick={onClear} type="button">
            Clear
          </button>
        )}
      </div>
    </div>
  );
}
