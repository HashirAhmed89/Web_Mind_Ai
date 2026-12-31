import { useNavigate } from 'react-router-dom';
import { ArrowLeftIcon } from './Icons';

/**
 * Smart back button that uses browser history when available and falls back
 * to a sensible route on direct URL entry.
 */
export const BackButton = ({ fallbackTo = '/dashboard', label = 'Back' }) => {
  const navigate = useNavigate();

  const handleClick = () => {
    const historyIdx = window.history?.state?.idx ?? 0;
    if (historyIdx > 0) {
      navigate(-1);
    } else {
      navigate(fallbackTo);
    }
  };

  return (
    <button
      type="button"
      className="back-btn"
      onClick={handleClick}
      aria-label={label}
    >
      <ArrowLeftIcon size={15} />
      <span>{label}</span>
    </button>
  );
};

export default BackButton;
