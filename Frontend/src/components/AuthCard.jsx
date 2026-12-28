export default function AuthCard({
  eyebrow,
  title,
  description,
  children,
  footer,
}) {
  return (
    <section className="auth-page">
      <div className="auth-card">
        <span className="eyebrow">{eyebrow}</span>
        <h1>{title}</h1>
        <p className="auth-description">{description}</p>
        {children}
        <p className="auth-switch">{footer}</p>
      </div>
    </section>
  );
}
