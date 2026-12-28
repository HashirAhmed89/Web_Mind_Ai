import { useState } from "react";
import { useOutletContext } from "react-router-dom";
import MetricCard from "../components/MetricCard.jsx";
import DeleteConfirmation from "../components/websites/DeleteConfirmation.jsx";
import WebsiteCard from "../components/websites/WebsiteCard.jsx";
import WebsiteDetails from "../components/websites/WebsiteDetails.jsx";
import WebsiteFilters from "../components/websites/WebsiteFilters.jsx";
import WebsiteForm from "../components/websites/WebsiteForm.jsx";
import "../styles/websites.css";

function countStatuses(websites) {
  return websites.reduce(
    (counts, website) => ({
      ...counts,
      [website.status]: (counts[website.status] || 0) + 1,
    }),
    { Pending: 0, Processing: 0, Processed: 0, Failed: 0 },
  );
}

export default function WebsitesPage() {
  const { websites, setWebsites } = useOutletContext();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [formOpen, setFormOpen] = useState(false);
  const [selectedWebsite, setSelectedWebsite] = useState(null);
  const [websiteToDelete, setWebsiteToDelete] = useState(null);
  const [notice, setNotice] = useState(null);

  const statusCounts = countStatuses(websites);
  const filterCounts = {
    All: websites.length,
    ...statusCounts,
  };
  const searchTerm = search.trim().toLowerCase();
  const filteredWebsites = websites.filter((website) => {
    const matchesSearch =
      !searchTerm ||
      website.name.toLowerCase().includes(searchTerm) ||
      website.url.toLowerCase().includes(searchTerm);
    const matchesStatus =
      statusFilter === "All" || website.status === statusFilter;

    return matchesSearch && matchesStatus;
  });
  const hasFilters = Boolean(searchTerm) || statusFilter !== "All";

  function handleAdd(website) {
    setWebsites((current) => [website, ...current]);
    setNotice({
      type: "success",
      text: `${website.name} was added to your local preview.`,
    });
  }

  function handleDelete() {
    const website = websiteToDelete;

    if (!website || !websites.some((item) => item.id === website.id)) {
      setWebsiteToDelete(null);
      setNotice({
        type: "error",
        text: "That website is no longer in this list. Refresh the page and try again.",
      });
      return;
    }

    setWebsites((current) => current.filter((item) => item.id !== website.id));
    setWebsiteToDelete(null);
    setNotice({
      type: "success",
      text: `${website.name} was removed from your local preview.`,
    });
  }

  function clearFilters() {
    setSearch("");
    setStatusFilter("All");
  }

  return (
    <div className="dashboard-content websites-page">
      <header className="dashboard-heading">
        <div>
          <span className="eyebrow">WORKSPACE</span>
          <h1>My Websites</h1>
          <p className="dashboard-description">
            Manage the websites connected to your WebMind AI workspace.
          </p>
        </div>
        <div className="website-page-actions">
          <button
            className="button button-secondary website-refresh-button"
            onClick={() =>
              setNotice({
                type: "info",
                text: "Showing the current local preview data. No server was contacted.",
              })
            }
            type="button"
          >
            Refresh
          </button>
          <button
            className="button"
            onClick={() => {
              setNotice(null);
              setFormOpen(true);
            }}
            type="button"
          >
            Add Website
          </button>
        </div>
      </header>

      <p className="website-preview-notice">
        Sample websites, dates, and statuses are illustrative. Website
        extraction is not connected.
      </p>

      {notice && (
        <p className={`website-notice ${notice.type}`} role={notice.type === "error" ? "alert" : "status"}>
          {notice.text}
        </p>
      )}

      <section className="website-stats-grid" aria-label="Website statistics">
        <MetricCard
          detail="In this workspace"
          icon="globe"
          label="Total websites"
          value={websites.length}
        />
        <MetricCard
          detail="Sample status"
          icon="check"
          label="Processed websites"
          value={statusCounts.Processed}
        />
        <MetricCard
          detail="Sample status"
          icon="history"
          label="Processing websites"
          value={statusCounts.Processing}
        />
        <MetricCard
          detail="Sample status"
          icon="alert"
          label="Failed websites"
          value={statusCounts.Failed}
        />
      </section>

      <section
        aria-label="Website list"
        className="website-management-panel"
      >
        <div className="website-list-heading">
          <div>
            <h2>Connected websites</h2>
            <p>{websites.length} websites in your local preview</p>
          </div>
        </div>
        <WebsiteFilters
          counts={filterCounts}
          hasFilters={hasFilters}
          onClear={clearFilters}
          onSearchChange={setSearch}
          onStatusChange={setStatusFilter}
          search={search}
          status={statusFilter}
        />

        {websites.length === 0 ? (
          <div className="website-empty-state">
            <span className="empty-state-icon" aria-hidden="true">
              +
            </span>
            <h3>No websites added yet</h3>
            <p>Add a website URL to begin building your workspace preview.</p>
            <button
              className="button"
              onClick={() => setFormOpen(true)}
              type="button"
            >
              Add Website
            </button>
          </div>
        ) : filteredWebsites.length === 0 ? (
          <div className="website-empty-state compact">
            <h3>No websites match these filters</h3>
            <p>Try another search or clear the current filters.</p>
            <button
              className="clear-website-filters"
              onClick={clearFilters}
              type="button"
            >
              Clear filters
            </button>
          </div>
        ) : (
          <div className="managed-website-list">
            {filteredWebsites.map((website) => (
              <WebsiteCard
                key={website.id || website.url}
                onDelete={setWebsiteToDelete}
                onView={setSelectedWebsite}
                website={website}
              />
            ))}
          </div>
        )}
      </section>

      {formOpen && (
        <WebsiteForm
          onAdd={handleAdd}
          onClose={() => setFormOpen(false)}
          websites={websites}
        />
      )}
      <WebsiteDetails
        onClose={() => setSelectedWebsite(null)}
        website={selectedWebsite}
      />
      <DeleteConfirmation
        onCancel={() => setWebsiteToDelete(null)}
        onConfirm={handleDelete}
        website={websiteToDelete}
      />
    </div>
  );
}
