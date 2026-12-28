import { useRef } from "react";
import WebsiteStatus from "./WebsiteStatus.jsx";

function formatDate(date) {
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(new Date(date));
}

export default function WebsiteCard({ website, onView, onDelete }) {
  const menuRef = useRef(null);

  function closeMenu() {
    if (menuRef.current) {
      menuRef.current.open = false;
    }
  }

  return (
    <article className="managed-website-card">
      <div className="managed-website-main">
        <span
          className={`website-avatar ${website.color}`}
          aria-hidden="true"
        >
          {website.initial}
        </span>
        <div className="managed-website-name">
          <h2>{website.name}</h2>
          <a
            href={website.url}
            rel="noopener noreferrer"
            target="_blank"
          >
            {website.url}
          </a>
        </div>
      </div>
      <div className="managed-website-meta">
        <WebsiteStatus status={website.status} />
        <span className="website-added-date">
          Added <time dateTime={website.dateAdded}>{formatDate(website.dateAdded)}</time>
        </span>
        {Number.isFinite(website.chunks) && (
          <span className="website-chunks">{website.chunks} chunks</span>
        )}
      </div>
      <details className="website-actions" ref={menuRef}>
        <summary aria-label={`Actions for ${website.name}`}>
          <span aria-hidden="true">...</span>
        </summary>
        <div className="website-actions-menu">
          <button
            onClick={() => {
              closeMenu();
              onView(website);
            }}
            type="button"
          >
            View details
          </button>
          <a
            href={website.url}
            onClick={closeMenu}
            rel="noopener noreferrer"
            target="_blank"
          >
            Open website
          </a>
          <button
            className="website-delete-action"
            onClick={() => {
              closeMenu();
              onDelete(website);
            }}
            type="button"
          >
            Delete
          </button>
        </div>
      </details>
    </article>
  );
}
