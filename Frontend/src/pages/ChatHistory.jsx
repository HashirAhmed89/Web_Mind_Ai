import { useState } from "react";
import { useNavigate, useOutletContext } from "react-router-dom";
import ChatHistoryItem from "../components/history/ChatHistoryItem.jsx";
import ChatSearch from "../components/history/ChatSearch.jsx";
import DeleteChatDialog from "../components/history/DeleteChatDialog.jsx";
import HistoryEmptyState from "../components/history/HistoryEmptyState.jsx";
import { groupConversationsByDate } from "../utils/conversationGrouping.js";
import "../styles/history.css";

function websiteKey(website) {
  return website.id || website.url;
}

export default function ChatHistory() {
  const {
    websites,
    conversations,
    setConversations,
    activeConversationId,
    setActiveConversationId,
    draftWebsiteId,
    setDraftWebsiteId,
  } = useOutletContext();
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [conversationToDelete, setConversationToDelete] = useState(null);
  const [notice, setNotice] = useState(null);
  const searchTerm = search.trim().toLowerCase();
  const filteredConversations = conversations.filter((conversation) => {
    if (!searchTerm) {
      return true;
    }

    const searchableText = [
      conversation.title,
      conversation.websiteName,
      ...conversation.messages.map((message) => message.content),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    return searchableText.includes(searchTerm);
  });
  const groups = groupConversationsByDate(filteredConversations);

  function startNewChat() {
    const activeConversation = conversations.find(
      (conversation) => conversation.id === activeConversationId,
    );
    const websiteId = activeConversation?.websiteId || draftWebsiteId;

    setActiveConversationId(null);
    setDraftWebsiteId(websiteId);
    navigate("/dashboard/chat");
  }

  function openConversation(conversationId) {
    setActiveConversationId(conversationId);
    navigate("/dashboard/chat");
  }

  function renameConversation(conversationId, title) {
    const updatedAt = new Date().toISOString();
    setConversations((current) =>
      current.map((conversation) =>
        conversation.id === conversationId
          ? { ...conversation, title, updatedAt }
          : conversation,
      ),
    );
    setNotice({ type: "success", text: "Conversation title updated." });
  }

  function confirmDelete() {
    const conversation = conversationToDelete;

    if (
      !conversation ||
      !conversations.some((item) => item.id === conversation.id)
    ) {
      setConversationToDelete(null);
      setNotice({
        type: "error",
        text: "That conversation is no longer in this history.",
      });
      return;
    }

    setConversations((current) =>
      current.filter((item) => item.id !== conversation.id),
    );
    setConversationToDelete(null);
    setNotice({ type: "success", text: "Conversation deleted." });

    if (activeConversationId === conversation.id) {
      setActiveConversationId(null);
      setDraftWebsiteId(conversation.websiteId || "");
      navigate("/dashboard/chat");
    }
  }

  return (
    <div className="dashboard-content history-page">
      <header className="dashboard-heading history-page-heading">
        <div>
          <span className="eyebrow">WORKSPACE</span>
          <h1>Chat History</h1>
          <p className="dashboard-description">
            Find and continue your conversations with connected websites.
          </p>
        </div>
        <button className="button" onClick={startNewChat} type="button">
          New Chat
        </button>
      </header>

      {notice && (
        <p
          className={`history-notice ${notice.type}`}
          role={notice.type === "error" ? "alert" : "status"}
        >
          {notice.text}
        </p>
      )}

      <section className="history-panel" aria-label="Conversation history">
        <div className="history-list-toolbar">
          <div>
            <h2>Your conversations</h2>
            <p>{conversations.length} conversations in this local preview</p>
          </div>
          <ChatSearch
            onChange={setSearch}
            onClear={() => setSearch("")}
            value={search}
          />
        </div>

        {filteredConversations.length === 0 ? (
          <HistoryEmptyState
            onClear={() => setSearch("")}
            onNewChat={startNewChat}
            searching={Boolean(searchTerm)}
          />
        ) : (
          <div className="history-groups">
            {groups.map((group) => (
              <section
                aria-label={group.label}
                className="history-group"
                key={group.label}
              >
                <div className="history-group-heading">
                  <h2>{group.label}</h2>
                  <span>{group.conversations.length}</span>
                </div>
                <div className="history-conversation-list">
                  {group.conversations.map((conversation) => (
                    <ChatHistoryItem
                      conversation={conversation}
                      key={conversation.id}
                      onDelete={setConversationToDelete}
                      onOpen={openConversation}
                      onRename={renameConversation}
                      websiteAvailable={websites.some(
                        (website) =>
                          websiteKey(website) === conversation.websiteId,
                      )}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </section>

      <DeleteChatDialog
        conversation={conversationToDelete}
        onCancel={() => setConversationToDelete(null)}
        onConfirm={confirmDelete}
      />
    </div>
  );
}
