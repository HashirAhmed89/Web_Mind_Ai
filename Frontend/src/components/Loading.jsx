export const Loading = ({ message = 'Loading...', fullscreen = false }) => (
  <div className={`loading-wrap${fullscreen ? ' fullscreen' : ''}`} role="status" aria-live="polite">
    <div className="spinner" aria-hidden="true" />
    <span>{message}</span>
  </div>
);

export default Loading;
