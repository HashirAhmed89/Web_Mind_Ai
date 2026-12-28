import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import AuthCard from "../components/AuthCard.jsx";
import FormInput from "../components/FormInput.jsx";
import PasswordInput from "../components/PasswordInput.jsx";
import { validateLogin } from "../utils/authValidation.js";

const initialValues = { email: "", password: "" };

export default function Login() {
  const [values, setValues] = useState(initialValues);
  const [rememberMe, setRememberMe] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState(null);
  const timeoutRef = useRef(null);
  const errors = attempted ? validateLogin(values) : {};

  useEffect(() => () => window.clearTimeout(timeoutRef.current), []);

  function updateField(field, value) {
    setValues((current) => ({ ...current, [field]: value }));
    setMessage(null);
  }

  function handleSubmit(event) {
    event.preventDefault();
    setAttempted(true);

    if (Object.keys(validateLogin(values)).length > 0) {
      setMessage({
        type: "error",
        text: "Please check the highlighted fields and try again.",
      });
      return;
    }

    setSubmitting(true);
    setMessage(null);
    timeoutRef.current = window.setTimeout(() => {
      setSubmitting(false);
      setMessage({
        type: "info",
        text: "Authentication is not connected yet. Your details were not sent.",
      });
    }, 650);
  }

  return (
    <AuthCard
      description="Sign in to continue using WebMind AI."
      eyebrow="WELCOME BACK"
      footer={
        <>
          Don&apos;t have an account? <Link to="/register">Create an account</Link>
        </>
      }
      title="Welcome back"
    >
      <form className="auth-form" noValidate onSubmit={handleSubmit}>
        <FormInput
          autoComplete="email"
          disabled={submitting}
          error={errors.email}
          id="login-email"
          label="Email address"
          name="email"
          onChange={(value) => updateField("email", value)}
          placeholder="you@example.com"
          type="email"
          value={values.email}
        />
        <PasswordInput
          autoComplete="current-password"
          disabled={submitting}
          error={errors.password}
          id="login-password"
          label="Password"
          name="password"
          onChange={(value) => updateField("password", value)}
          placeholder="Enter your password"
          value={values.password}
        />
        <div className="auth-options">
          <label className="remember-control">
            <input
              checked={rememberMe}
              disabled={submitting}
              name="rememberMe"
              onChange={(event) => setRememberMe(event.target.checked)}
              type="checkbox"
            />
            <span>Remember me</span>
          </label>
          <button
            className="auth-hint"
            disabled={submitting}
            onClick={() =>
              setMessage({
                type: "info",
                text: "Password recovery is not connected yet.",
              })
            }
            type="button"
          >
            Forgot password?
          </button>
        </div>
        {message && (
          <p className={`auth-message ${message.type}`} role="status">
            {message.text}
          </p>
        )}
        <button className="button auth-submit" disabled={submitting} type="submit">
          {submitting ? "Signing in…" : "Log in"}
        </button>
      </form>
    </AuthCard>
  );
}
