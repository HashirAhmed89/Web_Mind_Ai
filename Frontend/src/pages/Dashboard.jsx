import { Link } from "react-router-dom";

export default function Dashboard() {
  return (
    <section className="dashboard-page">
      <div className="welcome-panel">
        <span className="eyebrow">YOUR WORKSPACE</span>
        <h1>Welcome to WebMind AI</h1>
        <p className="lead">
          Your workspace is ready. Get started by creating an account or signing
          in.
        </p>
        <div className="button-row">
          <Link className="button" to="/register">
            Create an account
          </Link>
          <Link className="button button-secondary" to="/login">
            Log in
          </Link>
        </div>
      </div>
      <div className="feature-grid" aria-label="Getting started">
        <article className="feature-card">
          <span className="feature-number">01</span>
          <h2>Simple workspace</h2>
          <p>A clear place to begin your WebMind AI journey.</p>
        </article>
        <article className="feature-card">
          <span className="feature-number">02</span>
          <h2>Ready when you are</h2>
          <p>Sign in or create an account to continue.</p>
        </article>
      </div>
    </section>
  );
}
