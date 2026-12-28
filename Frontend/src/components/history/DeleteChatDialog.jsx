import Dialog from "../websites/Dialog.jsx";

export default function DeleteChatDialog({ conversation, onCancel, onConfirm }) {
  if (!conversation) {
    return null;
  }

  return (
    <Dialog
      className="history-delete-dialog"
      labelledBy="delete-conversation-title"
      onClose={onCancel}
    >
      <div className="website-dialog-content">
        <span className="eyebrow">DELETE CONVERSATION</span>
        <h2 id="delete-conversation-title">
          Delete “{conversation.title}”?
        </h2>
        <p className="website-dialog-description">
          This conversation will be removed from the current preview. This
          action cannot be undone.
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
            Delete conversation
          </button>
        </div>
      </div>
    </Dialog>
  );
}
