import { useEffect, useRef } from "react";

export default function Dialog({ labelledBy, className, onClose, children }) {
  const dialogRef = useRef(null);

  useEffect(() => {
    const dialog = dialogRef.current;

    if (!dialog) {
      return undefined;
    }

    dialog.showModal();

    return () => {
      if (dialog.open) {
        dialog.close();
      }
    };
  }, []);

  function handleCancel(event) {
    event.preventDefault();
    onClose();
  }

  function handleClick(event) {
    if (event.target === event.currentTarget) {
      onClose();
    }
  }

  return (
    <dialog
      aria-labelledby={labelledBy}
      className={`website-dialog ${className}`}
      onCancel={handleCancel}
      onClick={handleClick}
      ref={dialogRef}
    >
      {children}
    </dialog>
  );
}
