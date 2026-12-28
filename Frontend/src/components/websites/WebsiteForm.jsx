import { useEffect, useRef, useState } from "react";
import Dialog from "./Dialog.jsx";
import {
  getWebsiteName,
  normalizeWebsiteUrl,
  validateWebsiteUrl,
} from "../../utils/websiteValidation.js";

export default function WebsiteForm({ websites, onAdd, onClose }) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const timeoutRef = useRef(null);

  useEffect(() => () => window.clearTimeout(timeoutRef.current), []);

  function handleSubmit(event) {
    event.preventDefault();

    if (submitting) {
      return;
    }

    const validationError = validateWebsiteUrl(url);

    if (validationError) {
      setError(validationError);
      return;
    }

    const displayedUrl = url.trim();
    const normalizedUrl = normalizeWebsiteUrl(displayedUrl);
    const isDuplicate = websites.some(
      (website) => normalizeWebsiteUrl(website.url) === normalizedUrl,
    );

    if (isDuplicate) {
      setError("This website is already in your workspace.");
      return;
    }

    setError("");
    setSubmitting(true);
    timeoutRef.current = window.setTimeout(() => {
      const name = getWebsiteName(displayedUrl);

      onAdd({
        id: normalizedUrl,
        name,
        url: displayedUrl,
        status: "Pending",
        dateAdded: new Date().toISOString(),
        initial: name.charAt(0).toUpperCase(),
        color: "lavender",
      });
      setUrl("");
      onClose();
    }, 500);
  }

  return (
    <Dialog
      className="website-form-dialog"
      labelledBy="add-website-dialog-title"
      onClose={onClose}
    >
      <div className="website-dialog-content">
        <span className="eyebrow">WEBSITE</span>
        <h2 id="add-website-dialog-title">Add a website</h2>
        <p className="website-dialog-description">
          Add a URL to your local workspace preview. No website will be
          processed.
        </p>
        <form className="website-modal-form" noValidate onSubmit={handleSubmit}>
          <div className="form-field">
            <label htmlFor="new-website-url">Website URL</label>
            <input
              aria-describedby={error ? "new-website-url-error" : undefined}
              aria-invalid={Boolean(error)}
              autoFocus
              id="new-website-url"
              onChange={(event) => {
                setUrl(event.target.value);
                setError("");
              }}
              placeholder="https://books.toscrape.com"
              required
              type="url"
              value={url}
            />
            {error && (
              <span
                className="field-error"
                id="new-website-url-error"
                role="alert"
              >
                {error}
              </span>
            )}
          </div>
          <div className="website-dialog-actions">
            <button
              className="button button-secondary"
              disabled={submitting}
              onClick={onClose}
              type="button"
            >
              Cancel
            </button>
            <button className="button" disabled={submitting} type="submit">
              {submitting ? "Adding website..." : "Add Website"}
            </button>
          </div>
        </form>
      </div>
    </Dialog>
  );
}
