import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import AuthCard from "../components/AuthCard.jsx";
import FormInput from "../components/FormInput.jsx";
import PasswordInput from "../components/PasswordInput.jsx";
import PasswordRequirements from "../components/PasswordRequirements.jsx";
import { validateRegistration } from "../utils/authValidation.js";

const initialValues = {
  name: "",
  email: "",
  password: "",
  confirmPassword: "",
};

export default function Register() {
  const [values, setValues] = useState(initialValues);
  const [attempted, setAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState(null);
  const timeoutRef = useRef(null);
  const errors = attempted ? validateRegistration(values) : {};

  useEffect(() => () => window.clearTimeout(timeoutRef.current), []);

  function updateField(field, value) {
    setValues((current) => ({ ...current, [field]: value }));
    setMessage(null);
  }

  function handleSubmit(event) {
    event.preventDefault();
    setAttempted(true);

    if (Object.keys(validateRegistration(values)).length > 0) {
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
        type: "success",
        text: "Your details are valid. Account creation is not connected yet.",
      });
    }, 650);
  }

  return (
    <AuthCard
      description="Create an account to get started with WebMind AI."
      eyebrow="GET STARTED"
      footer={
        <>
          Already have an account? <Link to="/login">Log in</Link>
        </>
      }
      title="Create your account"
    >
      <form className="auth-form" noValidate onSubmit={handleSubmit}>
        <FormInput
          autoComplete="name"
          disabled={submitting}
          error={errors.name}
          id="register-name"
          label="Full name"
          name="name"
          onChange={(value) => updateField("name", value)}
          placeholder="Your full name"
          value={values.name}
        />
        <FormInput
          autoComplete="email"
          disabled={submitting}
          error={errors.email}
          id="register-email"
          label="Email address"
          name="email"
          onChange={(value) => updateField("email", value)}
          placeholder="you@example.com"
          type="email"
          value={values.email}
        />
        <PasswordInput
          autoComplete="new-password"
          disabled={submitting}
          error={errors.password}
          id="register-password"
          label="Password"
          name="password"
          onChange={(value) => updateField("password", value)}
          placeholder="Create a password"
          value={values.password}
        />
        <PasswordRequirements
          id="register-password-requirements"
          password={values.password}
        />
        <PasswordInput
          autoComplete="new-password"
          disabled={submitting}
          descriptionId="register-password-requirements"
          error={errors.confirmPassword}
          id="register-confirm-password"
          label="Confirm password"
          name="confirmPassword"
          onChange={(value) => updateField("confirmPassword", value)}
          placeholder="Enter your password again"
          value={values.confirmPassword}
        />
        {message && (
          <p className={`auth-message ${message.type}`} role="status">
            {message.text}
          </p>
        )}
        <button className="button auth-submit" disabled={submitting} type="submit">
          {submitting ? "Creating account…" : "Create account"}
        </button>
      </form>
    </AuthCard>
  );
}
