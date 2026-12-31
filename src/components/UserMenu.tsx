import React, { useCallback, useEffect, useRef, useState } from 'react';
import { usePlayerStore } from '../store/index';
import { LogOut, ChevronDown, Settings, Download, Moon, X, ScanLine, Server, Smartphone } from 'lucide-react';
import { ownAvatar, UserAvatar } from './UserAvatar';
import { useNavigate } from 'react-router-dom';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { firstTimeTold, GET_APP_PATH, installMenuLabel, installSurface, useAndroidApp } from '../utils/getApp';
import { useSleepTimerRemaining } from '../hooks/useSleepTimerRemaining';
import { SleepTimerModal } from './SleepTimerModal';
import { nativeBridge } from '../utils/nativeBridge';
import {
  ContextMenuButton,
  ContextMenuDivider,
  ContextMenuFrame,
  ContextMenuHeader,
  ContextMenuList,
  ContextMenuPortal,
} from './ContextMenu';

interface UserMenuProps {
  onOpenSettings?: () => void;
  /** `pill`: the desktop header's pill. `tab`: Profile, last in the phone's bottom bar. */
  variant?: 'pill' | 'tab';
  /** The scan progress panel, offered to admins while a scan runs (the phone has no header button for it). */
  scanner?: { visible: boolean; onToggle: () => void };
}

/**
 * The user's menu: the desktop header's pill (.header-pill) or the phone's
 * Profile tab, and a menu in the context menus' design (frame, header, rows;
 * a sheet on phones). Settings (phones), scan progress (phones, admins while
 * scanning), Install or the app's updates (/get-app), the sleep timer and Sign out.
 */
export const UserMenu: React.FC<UserMenuProps> = ({ onOpenSettings, variant = 'pill', scanner }) => {
  const currentUser = usePlayerStore(state => state.currentUser);
  const showScan = usePlayerStore(state => state.currentUser?.role === 'admin' && state.isScanning) && !!scanner;
  const clearAuthToken = usePlayerStore(state => state.clearAuthToken);
  const { canInstall, isInstalled, platform } = usePWAInstall();
  const surface = installSurface({ native: !!nativeBridge, standalone: isInstalled, ios: platform === 'ios-manual', userAgent: navigator.userAgent });
  const { state: androidApp, hidden: getAppHidden, updateToShow } = useAndroidApp(surface === 'android-app' || surface === 'android-pwa');
  const installLabel = installMenuLabel(surface, { hasAndroidApp: !!androidApp?.app, hidden: getAppHidden, canInstallWeb: canInstall, update: !!updateToShow });
  const navigate = useNavigate();
  const [isOpen, setIsOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  // The sleep timer lives here: set in a modal, its countdown in the menu.
  const [sleepModalOpen, setSleepModalOpen] = useState(false);
  const sleep = useSleepTimerRemaining();
  const cancelSleepTimer = usePlayerStore(state => state.cancelSleepTimer);
  const close = useCallback(() => setIsOpen(false), []);

  // A newer Android app is told once; after that the dot on Profile and its row say so.
  const addToast = usePlayerStore(state => state.addToast);
  const newVersion = updateToShow?.version;
  useEffect(() => {
    if (!newVersion || !firstTimeTold(newVersion)) return;
    addToast(`Version ${newVersion} of the app is available.`, 'info', { actionLabel: 'View', onAction: () => navigate(GET_APP_PATH), duration: 10_000 });
  }, [newVersion, addToast, navigate]);

  if (!currentUser) return null;

  return (
    <div className={variant === 'tab' ? 'mobile-tab-slot' : 'relative'}>
      {variant === 'tab' ? (
        <button
          ref={buttonRef}
          type="button"
          onClick={() => setIsOpen(open => !open)}
          className="mobile-tab"
          aria-haspopup="menu"
          aria-expanded={isOpen}
          aria-label={updateToShow ? 'Profile, app update available' : 'Profile'}
        >
          <span className="mobile-tab__pill">
            <span className="mobile-tab__avatar">
              <UserAvatar avatar={ownAvatar(currentUser)} size="xs" />
              {(showScan || updateToShow) && <span className={`scan-indicator-dot mobile-tab__badge ${showScan ? '' : 'is-still'}`} aria-hidden="true" />}
            </span>
          </span>
        </button>
      ) : (
        <button
          ref={buttonRef}
          onClick={() => setIsOpen(open => !open)}
          className="header-pill gap-2 px-3"
          aria-haspopup="menu"
          aria-expanded={isOpen}
        >
          <UserAvatar avatar={ownAvatar(currentUser)} size="xs" />
          <span className="font-medium hidden md:inline">{currentUser.username}</span>
          <ChevronDown className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />
        </button>
      )}

      <ContextMenuPortal
        open={isOpen}
        onClose={close}
        anchorRef={buttonRef}
        menuAlign="right"
        desktopWidth={240}
        desktopHeight={220}
      >
        {({ isMobile }) => (
          <ContextMenuFrame isMobile={isMobile} widthClassName="w-60">
            <ContextMenuHeader title={currentUser.username} subtitle={<span className="capitalize">{currentUser.role}</span>} />
            <ContextMenuList>
              {onOpenSettings && (
                <div className="md:hidden">
                  <ContextMenuButton
                    icon={<Settings size={15} />}
                    label="Settings"
                    onClick={() => { onOpenSettings(); close(); }}
                  />
                </div>
              )}

              {showScan && scanner && (
                <ContextMenuButton
                  icon={<ScanLine size={15} />}
                  label={scanner.visible ? 'Hide scan progress' : 'Show scan progress'}
                  onClick={() => { scanner.onToggle(); close(); }}
                />
              )}

              {installLabel && (
                <ContextMenuButton
                  icon={surface === 'desktop' && !canInstall ? <Smartphone size={15} /> : <Download size={15} />}
                  label={installLabel}
                  onClick={() => { navigate(GET_APP_PATH); close(); }}
                  trailingIcon={updateToShow ? <span className="scan-indicator-dot is-still block" aria-hidden="true" /> : undefined}
                />
              )}

              {/* Sleep timer: one at a time. While it runs, its countdown and a cancel. */}
              {sleep.active ? (
                <div className="w-full flex items-center gap-3 pl-4 pr-2 py-1.5 text-sm text-[var(--color-text-primary)]">
                  <span className="flex-shrink-0 text-[var(--color-primary)]"><Moon size={15} /></span>
                  <span className="flex-1 min-w-0 truncate">Sleep timer</span>
                  <span className="tabular-nums" role="timer" aria-label={`Sleep timer: ${sleep.label} left`}>{sleep.label}</span>
                  <button
                    type="button"
                    onClick={() => cancelSleepTimer()}
                    aria-label="Cancel sleep timer"
                    title="Cancel sleep timer"
                    className="p-1.5 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-white/5 transition-colors"
                  >
                    <X size={14} />
                  </button>
                </div>
              ) : (
                <ContextMenuButton
                  icon={<Moon size={15} />}
                  label="Sleep timer"
                  onClick={() => { setSleepModalOpen(true); close(); }}
                />
              )}

              {/* The Android app is told which server is its own; a browser has an address bar. */}
              {nativeBridge && (
                <ContextMenuButton
                  icon={<Server size={15} />}
                  label="Change server"
                  onClick={() => { nativeBridge?.send({ type: 'changeServer' }); close(); }}
                />
              )}

              <ContextMenuDivider />
              <ContextMenuButton
                icon={<LogOut size={15} />}
                label="Sign Out"
                onClick={() => { clearAuthToken(); close(); }}
                danger
              />
            </ContextMenuList>
          </ContextMenuFrame>
        )}
      </ContextMenuPortal>
      {sleepModalOpen && !sleep.active && <SleepTimerModal onClose={() => setSleepModalOpen(false)} />}
    </div>
  );
};
