import React, { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useDialogFocus } from '../../hooks/useDialogFocus';

/** The last part of a folder path ("/srv/music/Jazz/" → "Jazz"), for a name to start from. */
export function folderNameFromPath(folderPath: string): string {
  const parts = folderPath.trim().split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? folderPath.trim();
}

const FIELD = 'w-full px-4 py-3 rounded-xl bg-[var(--color-surface-variant)] text-[var(--color-text-primary)] placeholder-[var(--color-text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)] text-sm';

/**
 * Map a folder: its name in Settings → Library and its path on the server.
 * The name follows the path's last part until it is typed in.
 */
export const LibraryFolderModal: React.FC<{
  onSubmit: (folder: { name: string; path: string }) => void;
  onCancel: () => void;
}> = ({ onSubmit, onCancel }) => {
  const [name, setName] = useState('');
  const [nameTyped, setNameTyped] = useState(false);
  const [path, setPath] = useState('');
  const titleId = useId();
  const nameId = useId();
  const pathId = useId();
  const pathHintId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  useDialogFocus(dialogRef, nameRef, onCancel);

  const shownName = nameTyped ? name : (path.trim() ? folderNameFromPath(path) : '');
  const ready = shownName.trim() !== '' && path.trim() !== '';

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (ready) onSubmit({ name: shownName.trim(), path: path.trim() });
  };

  return createPortal(
    <div className="fixed inset-0 z-[10000] flex items-center justify-center p-4" onClick={onCancel}>
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative z-10 w-full max-w-md bg-[var(--color-background)] border border-[var(--glass-border)] rounded-2xl p-6 shadow-2xl space-y-4 animate-slide-up"
        onClick={event => event.stopPropagation()}
      >
        <button type="button" onClick={onCancel} aria-label="Close" className="btn btn-icon absolute top-3 right-3">
          <X size={18} />
        </button>
        <h2 id={titleId} className="text-lg font-bold text-[var(--color-text-primary)]">Map a folder</h2>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor={nameId} className="block text-sm font-medium text-[var(--color-text-primary)]">Name</label>
            <input
              id={nameId}
              ref={nameRef}
              value={shownName}
              onChange={event => { setName(event.target.value); setNameTyped(true); }}
              placeholder="Music"
              maxLength={80}
              className={FIELD}
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor={pathId} className="block text-sm font-medium text-[var(--color-text-primary)]">Path</label>
            <input
              id={pathId}
              value={path}
              onChange={event => setPath(event.target.value)}
              placeholder="/srv/music"
              aria-describedby={pathHintId}
              autoComplete="off"
              spellCheck={false}
              className={`${FIELD} font-mono`}
            />
            <p id={pathHintId} className="text-xs text-[var(--color-text-muted)]">The absolute path to the folder on the server.</p>
          </div>
          <div className="flex gap-3">
            <button type="submit" disabled={!ready} className="btn btn-primary flex-1 disabled:opacity-50 disabled:cursor-not-allowed">
              Map folder
            </button>
            <button type="button" onClick={onCancel} className="btn btn-ghost flex-1">Cancel</button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
};
