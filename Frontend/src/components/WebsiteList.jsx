export default function WebsiteList({ websites }) {
  return (
    <ul className="website-list">
      {websites.map((website) => (
        <li className="website-row" key={website.url}>
          <span className={`website-avatar ${website.color}`} aria-hidden="true">
            {website.initial}
          </span>
          <span className="website-details">
            <strong>{website.name}</strong>
            <span>{website.url}</span>
          </span>
          <span className="website-pages">{website.pages} pages</span>
          <span
            className={`website-status ${website.status.toLowerCase()}`}
          >
            <span className="status-dot" aria-hidden="true" />
            {website.status}
          </span>
        </li>
      ))}
    </ul>
  );
}
