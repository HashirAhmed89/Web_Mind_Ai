import { useState } from "react";
import { Link } from "react-router-dom";

function formatDate(timestamp) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(timestamp));
}

function formatUpdatedAt(timestamp) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(timestamp));
}

export default function ChatHistoryItem({
  conversation,
  websiteAvailable,
  onOpen,
  onRename,
  onDelete,
}) {
  const [editing, setEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState(conversation.title);
  const [titleError, setTitleError] = useState("");
  const lastMessage = conversation.messages.at(-1);
  const websiteName = conversation.websiteName || "Website unavailable";

  function saveTitle(event) {
    event.preventDefault();
    const title = titleDraft.trim();

    if (!title) {
      setTitleError("Enter a title before saving.");
      return;
    }

    onRename(conversation.id, title);
    setTitleDraft(title);
    setTitleError("");
    setEditing(false);
  }

  function cancelRename() {
    setTitleDraft(conversation.title);
    setTitleError("");
    setEditing(false);
  }

  return (
    <article className="history-conversation-card">
      <div className="history-conversation-main">
        {editing ? (
          <form className="history-rename-form" onSubmit={saveTitle}>
            <label
              className="visually-hidden"
              htmlFor={`rename-${conversation.id}`}
            >
              Conversation title
            </label>
            <input
              aria-invalid={Boolean(titleError)}
              aria-describedby={
                titleError ? `rename-error-${conversation.id}` : undefined
              }
              autoFocus
              id={`rename-${conversation.id}`}
              onChange={(event) => {
                setTitleDraft(event.target.value);
                setTitleError("");
              }}
              value={titleDraft}
            />
            <div className="history-rename-actions">
              <button className="button" type="submit">
                Save
              </button>
              <button
                className="button button-secondary"
                onClick={cancelRename}
                type="button"
              >
                Cancel
              </button>
            </div>
            {titleError && (
              <p
                className="history-rename-error"
                id={`rename-error-${conversation.id}`}
                role="alert"
              >
                {titleError}
              </p>
            )}
          </form>
        ) : (
          <Link
            className="history-open-link"
            onClick={() => onOpen(conversation.id)}
            to="/dashboard/chat"
          >
            <div className="history-conversation-title">
              <strong>{conversation.title}</strong>
              <span className="history-conversation-id">
                ID: {conversation.id}
              </span>
            </div>
            <span
              className={`history-website${websiteAvailable ? "" : " missing"}`}
            >
              {websiteAvailable ? websiteName : `${websiteName} · unavailable`}
            </span>
            <span className="history-message-preview">
              {lastMessage?.content || "No messages yet"}
            </span>
            <span className="history-conversation-dates">
              <span>
                Created{" "}
                <time dateTime={conversation.createdAt}>
                  {formatDate(conversation.createdAt)}
                </time>
              </span>
              <span>
                Updated{" "}
                <time dateTime={conversation.updatedAt}>
                  {formatUpdatedAt(conversation.updatedAt)}
                </time>
              </span>
            </span>
          </Link>
        )}
      </div>

      {!editing && (
        <div className="history-conversation-actions">
          <button
            aria-label={`Rename ${conversation.title}`}
            onClick={() => setEditing(true)}
            type="button"
          >
            Rename
          </button>
          <button
            aria-label={`Delete ${conversation.title}`}
            className="history-delete-action"
            onClick={() => onDelete(conversation)}
            type="button"
          >
            Delete
          </button>
        </div>
      )}
    </article>
  );
}
