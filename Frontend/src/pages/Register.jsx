import { Link } from "react-router-dom";

export default function Register() {
  return (
    <section className="auth-page">
      <div className="auth-card">
        <span className="eyebrow">GET STARTED</span>
        <h1>Create your account</h1>
        <p className="auth-description">
          Set up your account to get started with WebMind AI.
        </p>
        <form className="auth-form">
          <label htmlFor="register-name">Name</label>
          <input
            autoComplete="name"
            id="register-name"
            name="name"
            placeholder="Your name"
            required
            type="text"
          />
          <label htmlFor="register-email">Email address</label>
          <input
            autoComplete="email"
            id="register-email"
            name="email"
            placeholder="you@example.com"
            required
            type="email"
          />
          <label htmlFor="register-password">Password</label>
          <input
            autoComplete="new-password"
            id="register-password"
            name="password"
            placeholder="Create a password"
            required
            type="password"
          />
          <button className="button auth-submit" type="button">
            Create account
          </button>
        </form>
        <p className="auth-switch">
          Already have an account? <Link to="/login">Log in</Link>
        </p>
      </div>
    </section>
  );
}
