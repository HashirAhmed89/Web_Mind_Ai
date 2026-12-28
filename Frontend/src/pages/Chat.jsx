import { useEffect, useRef, useState } from "react";
import { useOutletContext } from "react-router-dom";
import ChatActions from "../components/chat/ChatActions.jsx";
import ChatHeader from "../components/chat/ChatHeader.jsx";
import ChatInput from "../components/chat/ChatInput.jsx";
import ChatWindow from "../components/chat/ChatWindow.jsx";
import WebsiteSelector from "../components/chat/WebsiteSelector.jsx";
import "../styles/chat.css";

function websiteKey(website) {
  return website.id || website.url;
}

export default function Chat() {
  const {
    websites,
    conversations,
    setConversations,
    activeConversationId,
    setActiveConversationId,
    draftWebsiteId,
    setDraftWebsiteId,
  } = useOutletContext();
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(null);
  const responseTimeoutRef = useRef(null);
  const messageSequenceRef = useRef(0);
  const conversationSequenceRef = useRef(0);
  const activeConversation = conversations.find(
    (conversation) => conversation.id === activeConversationId,
  );
  const messages = activeConversation?.messages || [];
  const selectedWebsiteId = activeConversation
    ? activeConversation.websiteId
    : draftWebsiteId;
  const selectedWebsite = websites.find(
    (website) => websiteKey(website) === selectedWebsiteId,
  );

  function createMessage(role, content) {
    const existingMessageIds = new Set(
      conversations.flatMap((conversation) =>
        conversation.messages.map((message) => message.id),
      ),
    );
    let id;

    do {
      messageSequenceRef.current += 1;
      id = `message-${Date.now()}-${messageSequenceRef.current}`;
    } while (existingMessageIds.has(id));

    return {
      id,
      role,
      content,
      timestamp: new Date().toISOString(),
    };
  }

  function createConversationId() {
    let id;

    do {
      conversationSequenceRef.current += 1;
      id = `conversation-${Date.now()}-${conversationSequenceRef.current}`;
    } while (conversations.some((conversation) => conversation.id === id));

    return id;
  }

  useEffect(() => {
    if (
      selectedWebsiteId &&
      !websites.some((website) => websiteKey(website) === selectedWebsiteId)
    ) {
      window.clearTimeout(responseTimeoutRef.current);
      responseTimeoutRef.current = null;
      setLoading(false);
      if (activeConversation) {
        setError(
          "The website linked to this conversation is no longer available. Select a website to start a separate conversation.",
        );
      } else {
        setDraftWebsiteId("");
      }
    }
  }, [activeConversation, selectedWebsiteId, setDraftWebsiteId, websites]);

  useEffect(
    () => () => window.clearTimeout(responseTimeoutRef.current),
    [],
  );

  function cancelPendingResponse() {
    window.clearTimeout(responseTimeoutRef.current);
    responseTimeoutRef.current = null;
    setLoading(false);
  }

  function handleWebsiteSelect(websiteId) {
    if (websiteId === selectedWebsiteId) {
      return;
    }

    cancelPendingResponse();
    if (activeConversationId) {
      setActiveConversationId(null);
    }
    setDraftWebsiteId(websiteId);
    setInput("");
    setError("");
    setNotice(
      activeConversationId
        ? {
            type: "info",
            text: "Your saved conversation was kept. A different website starts a new chat.",
          }
        : null,
    );
  }

  function handleSend() {
    const question = input.trim();

    if (!question) {
      setError("Type a question before sending.");
      return;
    }

    if (!selectedWebsite) {
      setError(
        websites.length
          ? "Select a website before sending a question."
          : "Add a website before starting a chat.",
      );
      return;
    }

    const userMessage = createMessage("user", question);
    setInput("");
    setError("");
    setNotice(null);

    let conversationId = activeConversation?.id || null;
    if (conversationId) {
      setConversations((current) =>
        current.map((conversation) =>
          conversation.id === conversationId
            ? {
                ...conversation,
                messages: [...conversation.messages, userMessage],
                updatedAt: userMessage.timestamp,
              }
            : conversation,
        ),
      );
    } else {
      conversationId = createConversationId();
      setActiveConversationId(conversationId);
      setConversations((current) => [
        {
          id: conversationId,
          title:
            question.length > 72 ? `${question.slice(0, 69).trimEnd()}...` : question,
          websiteId: websiteKey(selectedWebsite),
          websiteName: selectedWebsite.name,
          createdAt: userMessage.timestamp,
          updatedAt: userMessage.timestamp,
          messages: [userMessage],
        },
        ...current,
      ]);
    }

    if (selectedWebsite.status === "Failed") {
      setError(
        "Demo error: this website has a Failed sample status. No website or AI service was contacted.",
      );
      return;
    }

    setLoading(true);
    responseTimeoutRef.current = window.setTimeout(() => {
      const response = `Thanks for asking: “${question}”\n\nThis is a temporary demonstration response. It is not based on ${selectedWebsite.name} website content, and no AI model was called.`;
      const assistantMessage = createMessage("assistant", response);
      setConversations((current) =>
        current.map((conversation) =>
          conversation.id === conversationId
            ? {
                ...conversation,
                messages: [...conversation.messages, assistantMessage],
                updatedAt: assistantMessage.timestamp,
              }
            : conversation,
        ),
      );
      setLoading(false);
      responseTimeoutRef.current = null;
    }, 850);
  }

  function startNewChat() {
    cancelPendingResponse();
    setActiveConversationId(null);
    setDraftWebsiteId(selectedWebsiteId || "");
    setInput("");
    setError("");
    setNotice({ type: "info", text: "New temporary chat started." });
  }

  function clearConversation() {
    cancelPendingResponse();
    if (activeConversationId) {
      const updatedAt = new Date().toISOString();
      setConversations((current) =>
        current.map((conversation) =>
          conversation.id === activeConversationId
            ? { ...conversation, messages: [], updatedAt }
            : conversation,
        ),
      );
    }
    setInput("");
    setError("");
    setNotice({
      type: "info",
      text: "Chat cleared. Your selected website was kept.",
    });
  }

  function handleSuggestion(question) {
    setInput(question);
    setError("");
  }

  async function handleCopyAnswer(answer) {
    try {
      await navigator.clipboard.writeText(answer);
      setNotice({ type: "success", text: "Demo answer copied to clipboard." });
    } catch {
      setNotice({
        type: "error",
        text: "Clipboard access is unavailable. You can select and copy the answer manually.",
      });
    }
  }

  return (
    <div className="dashboard-content chat-page">
      <ChatHeader>
        <WebsiteSelector
          fallbackWebsiteName={
            activeConversation && !selectedWebsite
              ? activeConversation.websiteName
              : ""
          }
          onSelect={handleWebsiteSelect}
          selectedWebsiteId={selectedWebsiteId}
          websites={websites}
        />
        <ChatActions
          hasMessages={messages.length > 0}
          onClearChat={clearConversation}
          onNewChat={startNewChat}
        />
      </ChatHeader>

      {notice && (
        <p
          className={`chat-notice ${notice.type}`}
          role={notice.type === "error" ? "alert" : "status"}
        >
          {notice.text}
        </p>
      )}

      <section className="chat-panel" aria-label="AI chat preview">
        <ChatWindow
          error={error}
          loading={loading}
          messages={messages}
          onCopy={handleCopyAnswer}
          onSuggestedQuestion={handleSuggestion}
        />
        <ChatInput
          loading={loading}
          onChange={(value) => {
            setInput(value);
            setError("");
          }}
          onSend={handleSend}
          value={input}
          websiteSelected={Boolean(selectedWebsite)}
        />
        <p className="chat-disclaimer">
          Demo only. Replies are temporary and are not generated from website
          content.
        </p>
      </section>
    </div>
  );
}
