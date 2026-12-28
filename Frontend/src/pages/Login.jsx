import { Link } from "react-router-dom";

export default function Login() {
  return (
    <section className="auth-page">
      <div className="auth-card">
        <span className="eyebrow">WELCOME BACK</span>
        <h1>Log in to your account</h1>
        <p className="auth-description">
          Enter your details to access your workspace.
        </p>
        <form className="auth-form">
          <label htmlFor="login-email">Email address</label>
          <input
            autoComplete="email"
            id="login-email"
            name="email"
            placeholder="you@example.com"
            required
            type="email"
          />
          <label htmlFor="login-password">Password</label>
          <input
            autoComplete="current-password"
            id="login-password"
            name="password"
            placeholder="Enter your password"
            required
            type="password"
          />
          <button className="button auth-submit" type="button">
            Log in
          </button>
        </form>
        <p className="auth-switch">
          Don&apos;t have an account? <Link to="/register">Create one</Link>
        </p>
      </div>
    </section>
  );
}
