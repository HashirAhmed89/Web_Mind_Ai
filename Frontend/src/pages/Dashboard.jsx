import { Link, useOutletContext } from "react-router-dom";
import MetricCard from "../components/MetricCard.jsx";
import WebsiteList from "../components/WebsiteList.jsx";

export default function Dashboard() {
  const { websites } = useOutletContext();
  const processedCount = websites.filter(
    (website) => website.status === "Processed",
  ).length;

  return (
    <div className="dashboard-content">
      <header className="dashboard-heading">
        <div>
          <span className="eyebrow">OVERVIEW</span>
          <h1>Welcome to WebMind AI</h1>
          <p className="dashboard-description">
            Bring your website knowledge together and make it easier to explore.
          </p>
        </div>
        <span className="preview-label">
          <span className="status-dot" />
          UI preview
        </span>
      </header>

      <section className="add-website-card" aria-labelledby="add-website-title">
        <div className="section-heading">
          <div>
            <h2 id="add-website-title">Add a website</h2>
            <p>Enter a website URL to get started.</p>
          </div>
          <span className="add-website-icon" aria-hidden="true">
            +
          </span>
        </div>
        <form className="website-form">
          <label className="visually-hidden" htmlFor="website-url">
            Website URL
          </label>
          <input
            id="website-url"
            name="websiteUrl"
            placeholder="https://yourwebsite.com"
            type="url"
          />
          <button className="button add-website-button" disabled type="button">
            Add Website
          </button>
        </form>
        <p className="preview-note">
          Website processing isn&apos;t connected yet. This dashboard uses
          sample preview data.
        </p>
      </section>

      <section className="metrics-grid" aria-label="Website overview">
        <MetricCard
          detail="In this workspace preview"
          icon="globe"
          label="Total websites"
          value={websites.length}
        />
        <MetricCard
          detail="Ready to explore"
          icon="check"
          label="Processed websites"
          value={processedCount}
        />
      </section>

      <section className="recent-websites-card" aria-labelledby="recent-title">
        <div className="section-heading recent-heading">
          <div>
            <h2 id="recent-title">Recent websites</h2>
            <p>Your latest websites in this workspace.</p>
          </div>
          <Link className="text-link" to="/dashboard/websites">
            View all
            <span aria-hidden="true">→</span>
          </Link>
        </div>
        <WebsiteList websites={websites.slice(0, 3)} />
      </section>
    </div>
  );
}
