import Icon from "../components/Icon.jsx";

export default function WorkspaceSection({ icon, title, description }) {
  return (
    <div className="dashboard-content">
      <header className="dashboard-heading">
        <div>
          <span className="eyebrow">WORKSPACE</span>
          <h1>{title}</h1>
          <p className="dashboard-description">{description}</p>
        </div>
      </header>
      <section className="workspace-empty-state">
        <span className="empty-state-icon">
          <Icon name={icon} size={23} />
        </span>
        <h2>{title} is coming soon</h2>
        <p>This section is part of the UI preview and isn&apos;t connected yet.</p>
      </section>
    </div>
  );
}
