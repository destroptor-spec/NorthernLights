import React, { useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { X } from 'lucide-react';

interface ConfirmModalProps {
  title: string;
  message?: string;
  body?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  confirmTone?: 'danger' | 'primary';
  onConfirm: () => void;
  onCancel: () => void;
  /**
   * The second button's own action. Without it, that button cancels; with
   * it, only Escape, the backdrop and the close button cancel.
   */
  onCancelButton?: () => void;
  /** A wide dialog; by default, when there is a body. */
  wide?: boolean;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  title,
  message,
  body,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  confirmTone = 'danger',
  onConfirm,
  onCancel,
  onCancelButton,
  wide = !!body,
}) => {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);

  useDialogFocus(dialogRef, cancelButtonRef, onCancel);

  return createPortal(
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center p-4"
      onClick={onCancel}
    >
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className={`relative z-10 w-full ${wide ? 'max-w-2xl' : 'max-w-md'} dialog-panel p-6 space-y-4 animate-slide-up`}
        onClick={e => e.stopPropagation()}
      >
        {/* Only when both buttons are choices: then this is the way out that does neither. */}
        {onCancelButton && (
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close confirmation"
            className="settings-row-more absolute top-3 right-3"
          >
            <X size={18} aria-hidden="true" />
          </button>
        )}

        <div>
          <h2 id={titleId} className={`text-lg font-bold text-[var(--color-text-primary)] ${onCancelButton ? 'pr-10' : ''}`}>{title}</h2>
          {message && (
            <p id={descriptionId} className="text-sm text-[var(--color-text-secondary)] mt-2">{message}</p>
          )}
        </div>

        {body && (
          <div id={message ? undefined : descriptionId} className="text-sm text-[var(--color-text-secondary)]">
            {body}
          </div>
        )}

        <div className="flex gap-3 pt-2">
          <button
            type="button"
            onClick={onConfirm}
            className={`btn ${confirmTone === 'primary' ? 'btn-primary' : 'btn-danger-fill'} flex-1 py-2.5`}
          >
            {confirmLabel}
          </button>
          <button
            ref={cancelButtonRef}
            type="button"
            onClick={onCancelButton ?? onCancel}
            className="btn btn-ghost flex-1 py-2.5"
          >
            {cancelLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
