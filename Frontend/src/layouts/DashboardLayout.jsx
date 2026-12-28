import { useState } from "react";
import { Outlet } from "react-router-dom";
import Sidebar from "../components/Sidebar.jsx";
import { conversationPreview } from "../data/conversationPreview.js";
import { websitePreview } from "../data/websitePreview.js";

export default function DashboardLayout() {
  const [websites, setWebsites] = useState(websitePreview);
  const [conversations, setConversations] = useState(conversationPreview);
  const [activeConversationId, setActiveConversationId] = useState(null);
  const [draftWebsiteId, setDraftWebsiteId] = useState("");

  return (
    <div className="workspace-shell">
      <Sidebar />
      <main className="workspace-main">
        <Outlet
          context={{
            websites,
            setWebsites,
            conversations,
            setConversations,
            activeConversationId,
            setActiveConversationId,
            draftWebsiteId,
            setDraftWebsiteId,
          }}
        />
      </main>
    </div>
  );
}
