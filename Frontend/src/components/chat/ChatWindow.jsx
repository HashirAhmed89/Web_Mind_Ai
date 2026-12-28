import { useEffect, useRef } from "react";
import ChatMessage from "./ChatMessage.jsx";
import SuggestedQuestions from "./SuggestedQuestions.jsx";
import TypingIndicator from "./TypingIndicator.jsx";

export default function ChatWindow({
  messages,
  loading,
  error,
  onSuggestedQuestion,
  onCopy,
}) {
  const conversationRef = useRef(null);

  useEffect(() => {
    const conversation = conversationRef.current;

    if (conversation) {
      conversation.scrollTo({
        top: conversation.scrollHeight,
        behavior: "smooth",
      });
    }
  }, [messages, loading, error]);

  return (
    <section
      aria-label="Conversation"
      aria-live="polite"
      className="chat-conversation"
      ref={conversationRef}
      role="log"
    >
      {messages.length === 0 ? (
        <div className="chat-welcome">
          <span className="chat-welcome-mark" aria-hidden="true">
            W
          </span>
          <span className="eyebrow">YOUR WEBSITE, IN CONVERSATION</span>
          <h2>What would you like to know?</h2>
          <p>
            Choose a website and start with a question. This interface uses
            temporary demo replies, not website content or a real AI model.
          </p>
          <SuggestedQuestions onSelect={onSuggestedQuestion} />
        </div>
      ) : (
        <div className="chat-message-list">
          {messages.map((message) => (
            <ChatMessage key={message.id} message={message} onCopy={onCopy} />
          ))}
          {loading && <TypingIndicator />}
        </div>
      )}
      {error && (
        <p className="chat-error-message" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
