import Dialog from "./Dialog.jsx";

export default function DeleteConfirmation({
  website,
  onCancel,
  onConfirm,
}) {
  if (!website) {
    return null;
  }

  return (
    <Dialog
      className="website-delete-dialog"
      labelledBy="delete-website-title"
      onClose={onCancel}
    >
      <div className="website-dialog-content">
        <span className="eyebrow">REMOVE WEBSITE</span>
        <h2 id="delete-website-title">Delete {website.name}?</h2>
        <p className="website-dialog-description">
          This removes the website from the current local preview only. The
          sample list will return when the page is reloaded.
        </p>
        <div className="website-dialog-actions">
          <button
            className="button button-secondary"
            onClick={onCancel}
            type="button"
          >
            Cancel
          </button>
          <button
            className="button button-danger"
            onClick={onConfirm}
            type="button"
          >
            Delete website
          </button>
        </div>
      </div>
    </Dialog>
  );
}
