import { Link } from "react-router-dom";
import WebsiteStatus from "../websites/WebsiteStatus.jsx";

function websiteKey(website) {
  return website.id || website.url;
}

export default function WebsiteSelector({
  websites,
  selectedWebsiteId,
  fallbackWebsiteName,
  onSelect,
}) {
  const selectedWebsite = websites.find(
    (website) => websiteKey(website) === selectedWebsiteId,
  );

  return (
    <div className="chat-website-selector">
      <label htmlFor="chat-website">Website</label>
      {websites.length === 0 ? (
        <div className="chat-no-websites">
          <span>No websites are available in this workspace.</span>
          <Link to="/dashboard/websites">Add a website</Link>
          {fallbackWebsiteName && (
            <span className="chat-missing-website-note">
              This conversation was linked to {fallbackWebsiteName}.
            </span>
          )}
        </div>
      ) : (
        <>
          <select
            id="chat-website"
            onChange={(event) => onSelect(event.target.value)}
            value={selectedWebsite ? selectedWebsiteId : ""}
          >
            <option value="">Select a website</option>
            {websites.map((website) => (
              <option key={websiteKey(website)} value={websiteKey(website)}>
                {website.name} — {website.url}
              </option>
            ))}
          </select>
          {selectedWebsite ? (
            <div className="chat-selected-website">
              <WebsiteStatus status={selectedWebsite.status} />
              <a
                href={selectedWebsite.url}
                rel="noopener noreferrer"
                target="_blank"
              >
                {selectedWebsite.url}
              </a>
            </div>
          ) : fallbackWebsiteName ? (
            <p className="chat-selector-hint">
              {fallbackWebsiteName} is no longer available. Select a website
              to start a separate conversation.
            </p>
          ) : (
            <p className="chat-selector-hint">
              Select a website before sending a question.
            </p>
          )}
        </>
      )}
    </div>
  );
}
