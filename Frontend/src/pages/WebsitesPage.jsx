import WebsiteList from "../components/WebsiteList.jsx";
import { websitePreview } from "../data/websitePreview.js";

export default function WebsitesPage() {
  return (
    <div className="dashboard-content">
      <header className="dashboard-heading">
        <div>
          <span className="eyebrow">WORKSPACE</span>
          <h1>My websites</h1>
          <p className="dashboard-description">
            A preview of websites in your WebMind AI workspace.
          </p>
        </div>
        <span className="preview-label">
          <span className="status-dot" />
          Sample data
        </span>
      </header>
      <section className="recent-websites-card" aria-label="Website list">
        <WebsiteList websites={websitePreview} />
      </section>
    </div>
  );
}
