import { useEffect } from 'react';
import { CloseIcon } from './Icons';

export const Toast = ({ message, type = 'success', onClose }) => {
  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => {
      onClose?.();
    }, 4000);
    return () => clearTimeout(timer);
  }, [message, onClose]);

  if (!message) return null;

  return (
    <div className={`toast toast-${type}`} role="status" aria-live="polite">
      <span>{message}</span>
      <button
        type="button"
        onClick={onClose}
        aria-label="Dismiss notification"
        style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer', padding: 2 }}
      >
        <CloseIcon size={15} />
      </button>
    </div>
  );
};

export default Toast;
