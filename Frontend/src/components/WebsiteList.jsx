import WebsiteStatus from "./websites/WebsiteStatus.jsx";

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
            <a href={website.url} rel="noopener noreferrer" target="_blank">
              {website.url}
            </a>
          </span>
          <WebsiteStatus status={website.status} />
        </li>
      ))}
    </ul>
  );
}
