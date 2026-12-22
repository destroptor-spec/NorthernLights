import React from 'react';
import { createPortal } from 'react-dom';
import { useToast } from '../hooks/useToast';
import { Toast } from './Toast';

export const ToastContainer: React.FC = () => {
  const { toasts, removeToast } = useToast();

  if (toasts.length === 0) return null;

  // On <body>, like Settings and the other dialogs: inside the app's layout
  // (its own stacking context) a toast stays under any dialog, whatever its z-index.
  return createPortal(
    <div className="fixed bottom-6 right-6 z-[10001] flex flex-col gap-3">
      {toasts.map((toast) => (
        <Toast
          key={toast.id}
          message={toast.message}
          type={toast.type}
          duration={toast.duration}
          actionLabel={toast.actionLabel}
          onAction={toast.onAction}
          onDismiss={() => removeToast(toast.id)}
        />
      ))}
    </div>,
    document.body,
  );
};
