const statuses = ["All", "Pending", "Processing", "Processed", "Failed"];

export default function WebsiteFilters({
  search,
  status,
  counts,
  hasFilters,
  onSearchChange,
  onStatusChange,
  onClear,
}) {
  return (
    <div className="website-controls">
      <div className="website-search">
        <label className="visually-hidden" htmlFor="website-search">
          Search websites by name or URL
        </label>
        <input
          id="website-search"
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder="Search websites"
          type="search"
          value={search}
        />
      </div>
      <div
        aria-label="Filter by processing status"
        className="website-filters"
        role="group"
      >
        {statuses.map((item) => (
          <button
            aria-pressed={status === item}
            className={`website-filter-button${status === item ? " active" : ""}`}
            key={item}
            onClick={() => onStatusChange(item)}
            type="button"
          >
            {item}
            <span className="website-filter-count">{counts[item]}</span>
          </button>
        ))}
      </div>
      {hasFilters && (
        <button
          className="clear-website-filters"
          onClick={onClear}
          type="button"
        >
          Clear filters
        </button>
      )}
    </div>
  );
}
