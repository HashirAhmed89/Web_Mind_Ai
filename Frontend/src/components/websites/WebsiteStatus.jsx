const statusClasses = {
  Pending: "pending",
  Processing: "processing",
  Processed: "processed",
  Failed: "failed",
};

export default function WebsiteStatus({ status }) {
  const statusClass = statusClasses[status];

  if (!statusClass) {
    throw new Error(`Unknown website status: ${status}`);
  }

  return (
    <span className={`website-status-badge ${statusClass}`}>
      <span className="website-status-dot" aria-hidden="true" />
      {status}
    </span>
  );
}
