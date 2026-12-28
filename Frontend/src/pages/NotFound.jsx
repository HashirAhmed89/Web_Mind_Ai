import { Link } from "react-router-dom";

export default function NotFound() {
  return (
    <section className="not-found-page">
      <span className="not-found-code">404</span>
      <h1>Page not found</h1>
      <p>We couldn&apos;t find the page you were looking for.</p>
      <Link className="button" to="/dashboard">
        Back to dashboard
      </Link>
    </section>
  );
}
