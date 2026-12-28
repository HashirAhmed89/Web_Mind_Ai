import Dialog from "./Dialog.jsx";
import WebsiteStatus from "./WebsiteStatus.jsx";

function formatDate(date) {
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(new Date(date));
}

export default function WebsiteDetails({ website, onClose }) {
  if (!website) {
    return null;
  }

  return (
    <Dialog
      className="website-details-dialog"
      labelledBy="website-details-title"
      onClose={onClose}
    >
      <div className="website-dialog-content">
        <span className="eyebrow">WEBSITE DETAILS</span>
        <h2 id="website-details-title">{website.name}</h2>
        <a
          className="website-details-url"
          href={website.url}
          rel="noopener noreferrer"
          target="_blank"
        >
          {website.url}
        </a>
        <dl className="website-detail-list">
          <div>
            <dt>Status</dt>
            <dd>
              <WebsiteStatus status={website.status} />
            </dd>
          </div>
          <div>
            <dt>Date added</dt>
            <dd>
              <time dateTime={website.dateAdded}>
                {formatDate(website.dateAdded)}
              </time>
            </dd>
          </div>
          {Number.isFinite(website.chunks) && (
            <div>
              <dt>Extracted chunks</dt>
              <dd>{website.chunks}</dd>
            </div>
          )}
          <div>
            <dt>Processing information</dt>
            <dd>
              {website.processingInfo ||
                "This is a sample status. Website processing is not connected."}
            </dd>
          </div>
        </dl>
        <div className="website-dialog-actions">
          <button
            className="button button-secondary"
            onClick={onClose}
            type="button"
          >
            Close
          </button>
          <a
            className="button"
            href={website.url}
            rel="noopener noreferrer"
            target="_blank"
          >
            Open original website
          </a>
        </div>
      </div>
    </Dialog>
  );
}
