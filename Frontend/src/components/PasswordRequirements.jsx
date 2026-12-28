import { passwordRules } from "../utils/authValidation.js";

export default function PasswordRequirements({ password, id }) {
  return (
    <div
      aria-label="Password requirements"
      className="password-requirements"
      id={id}
    >
      <span className="requirements-title">Your password must include:</span>
      <ul>
        {passwordRules.map(({ id, label, test }) => {
          const valid = test(password);

          return (
            <li className={valid ? "requirement-met" : ""} key={id}>
              <span aria-hidden="true">{valid ? "✓" : "○"}</span>
              {label}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
