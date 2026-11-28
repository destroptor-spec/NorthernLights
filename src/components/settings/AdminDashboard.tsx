import React, { useState, useEffect, useRef } from 'react';
import { usePlayerStore } from '../../store/index';
import { useToast } from '../../hooks/useToast';
import { User, Shield, Crown, Link, Check, Trash2, Plus, Copy, KeyRound, MoreHorizontal } from 'lucide-react';
import { accountProtection, ACCOUNT_PROTECTION_MESSAGES, type AccountProtection } from '../../../shared/accountProtection';
import { ConfirmModal } from '../ConfirmModal';
import {
    ContextMenuButton,
    ContextMenuDivider,
    ContextMenuFrame,
    ContextMenuHeader,
    ContextMenuList,
    ContextMenuPortal,
} from '../ContextMenu';
import { useContextMenuTrigger } from '../../hooks/useContextMenuTrigger';

interface UserType {
    id: string;
    username: string;
    role: string;
    is_owner?: boolean;
    /** An admin reset the password and the user hasn't chosen their own yet. */
    must_change_password?: boolean;
    created_at: number;
    last_login_at: number;
}
  
interface Invite {
    token: string;
    created_by: string;
    role: string;
    max_uses: number;
    uses: number;
    expires_at: number | null;
    created_at: number;
}

/** What an admin may do to an account, as the server would allow it. */
interface UserActions {
    canReset: boolean;
    canDelete: boolean;
    /** Why Delete is missing, when it is. */
    protection: AccountProtection | null;
}

interface UserMenuState {
    user: UserType;
    actions: UserActions;
    /** Where a right-click or long press opened it; without it, it hangs from the ⋯ button. */
    position?: { x: number; y: number };
}

const UserRow: React.FC<{
    user: UserType;
    actions: UserActions | null;
    menuOpen: boolean;
    onOpenMenu: (anchor: HTMLElement | null, position?: { x: number; y: number }) => void;
}> = ({ user: u, actions, menuOpen, onOpenMenu }) => {
    const buttonRef = useRef<HTMLButtonElement>(null);
    const trigger = useContextMenuTrigger((x, y) => onOpenMenu(buttonRef.current, { x, y }));
    return (
        <tr className="hover:bg-[var(--glass-bg)] transition-colors" {...(actions ? trigger : {})}>
            <td className="px-4 py-3 font-medium text-[var(--color-text-primary)]">{u.username}</td>
            <td className="px-4 py-3">
                <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${u.role === 'admin' ? 'bg-amber-500/10 text-amber-500 border border-amber-500/20' : 'bg-emerald-500/10 text-emerald-500 border border-emerald-500/20'}`}>
                    {u.role === 'admin' ? <Shield size={10} className="mr-1" /> : <User size={10} className="mr-1" />}
                    {u.role.toUpperCase()}
                </span>
                {u.is_owner && (
                    <span className="ml-1.5 inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-primary/10 text-primary border border-primary/20" title="Server owner">
                        <Crown size={10} className="mr-1" aria-hidden="true" />
                        OWNER
                    </span>
                )}
                {u.must_change_password && (
                    <span className="ml-1.5 inline-flex items-center px-2 py-0.5 rounded text-xs font-medium text-[var(--color-text-secondary)] border border-[var(--glass-border)]" title="Must choose a new password at their next sign-in">
                        <KeyRound size={10} className="mr-1" aria-hidden="true" />
                        PASSWORD RESET
                    </span>
                )}
            </td>
            <td className="px-4 py-3 text-[var(--color-text-muted)] text-xs hidden md:table-cell">
                {new Date(u.created_at).toLocaleDateString()}
            </td>
            <td className="px-4 py-3 text-[var(--color-text-muted)] text-xs hidden md:table-cell">
                {u.last_login_at ? new Date(u.last_login_at).toLocaleString() : 'Never'}
            </td>
            <td className="px-4 py-2 text-right">
                {actions ? (
                    <button
                        ref={buttonRef}
                        type="button"
                        onClick={() => onOpenMenu(buttonRef.current)}
                        className="btn btn-icon"
                        aria-label={`Actions for ${u.username}`}
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                    >
                        <MoreHorizontal size={18} />
                    </button>
                ) : u.is_owner ? (
                    <span className="sr-only">{ACCOUNT_PROTECTION_MESSAGES.owner}</span>
                ) : null}
            </td>
        </tr>
    );
};

export const AdminDashboard: React.FC = () => {
    const currentUser = usePlayerStore(state => state.currentUser);
    const getAuthHeader = usePlayerStore(state => state.getAuthHeader);
    const { addToast } = useToast();
    const showToast = (msg: string, type: 'success' | 'error' | 'info') => addToast(msg, type);

    const [users, setUsers] = useState<UserType[]>([]);
    const [invites, setInvites] = useState<Invite[]>([]);
    const [adminTab, setAdminTab] = useState<'users' | 'invites'>('users');
    const [showCreateUser, setShowCreateUser] = useState(false);
    const [newUsername, setNewUsername] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [newRole, setNewRole] = useState('user');
    const [createError, setCreateError] = useState('');
    const [copiedToken, setCopiedToken] = useState('');
    const [inviteUrls, setInviteUrls] = useState<Record<string, string>>({});
    const [resetTarget, setResetTarget] = useState<UserType | null>(null);
    const [resetResult, setResetResult] = useState<{ username: string; password: string } | null>(null);
    const [passwordCopied, setPasswordCopied] = useState(false);
    const [userMenu, setUserMenu] = useState<UserMenuState | null>(null);
    const userMenuAnchor = useRef<HTMLElement | null>(null);
    const [deleteTarget, setDeleteTarget] = useState<UserType | null>(null);
    const closeUserMenu = React.useCallback(() => setUserMenu(null), []);
  
    const authHeaders = getAuthHeader();
  
    const fetchUsers = async () => {
        try {
            const res = await fetch('/api/admin/users', { headers: authHeaders });
            if (res.ok) {
                const data = await res.json();
                setUsers(data.users);
            }
        } catch (e) { console.error('Failed to fetch users', e); }
    };
  
    const fetchInvites = async () => {
        try {
            const res = await fetch('/api/admin/invites', { headers: authHeaders });
            if (res.ok) {
                const data = await res.json();
                setInvites(data.invites);
            }
        } catch (e) { console.error('Failed to fetch invites', e); }
    };
  
    useEffect(() => {
        fetchUsers();
        fetchInvites();
    }, []);
  
    const handleCreateUser = async (e: React.FormEvent) => {
        e.preventDefault();
        setCreateError('');
        try {
            const res = await fetch('/api/admin/users', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authHeaders },
                body: JSON.stringify({ username: newUsername, password: newPassword, role: newRole })
            });
            const data = await res.json();
            if (res.ok) {
                showToast(`Created user ${newUsername}`, 'success');
                setNewUsername('');
                setNewPassword('');
                setShowCreateUser(false);
                fetchUsers();
            } else {
                setCreateError(data.error || 'Failed to create user');
            }
        } catch (e) {
            setCreateError('Network error');
        }
    };
  
    const handleCreateInvite = async () => {
        try {
            const res = await fetch('/api/admin/invites', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authHeaders },
                body: JSON.stringify({ role: 'user', maxUses: 1, expiresInDays: 7 })
            });
            if (res.ok) {
                showToast('Invite link generated', 'success');
                fetchInvites();
            } else {
                const data = await res.json();
                showToast(data.error || 'Failed to create invite', 'error');
            }
        } catch (e) {
            showToast('Network error', 'error');
        }
    };
  
    const revokeInvite = async (token: string) => {
        try {
            const res = await fetch(`/api/admin/invites/${token}`, {
                method: 'DELETE',
                headers: authHeaders
            });
            if (res.ok) {
                showToast('Invite revoked', 'success');
                fetchInvites();
            }
        } catch (e) {
            showToast('Failed to revoke invite', 'error');
        }
    };
  
    const deleteUser = async ({ id, username }: UserType) => {
        setDeleteTarget(null);
        try {
            const res = await fetch(`/api/admin/users/${id}`, {
                method: 'DELETE',
                headers: authHeaders
            });
            if (res.ok) {
                showToast(`Deleted user ${username}`, 'success');
                fetchUsers();
            } else {
                const data = await res.json().catch(() => null);
                showToast(data?.error || 'Failed to delete user', 'error');
            }
        } catch (e) {
            showToast('Network error', 'error');
        }
    };

    const resetPassword = async (target: UserType) => {
        setResetTarget(null);
        try {
            const res = await fetch(`/api/admin/users/${target.id}/reset-password`, {
                method: 'POST',
                headers: authHeaders
            });
            const data = await res.json().catch(() => null);
            if (res.ok && data?.password) {
                setPasswordCopied(false);
                setResetResult({ username: data.username ?? target.username, password: data.password });
                fetchUsers();
            } else {
                showToast(data?.error || 'Failed to reset the password', 'error');
            }
        } catch (e) {
            showToast('Network error', 'error');
        }
    };

    const copyResetPassword = async () => {
        if (!resetResult) return;
        try {
            await navigator.clipboard.writeText(resetResult.password);
            setPasswordCopied(true);
        } catch {
            showToast('Couldn\'t copy it. Select the password and copy it by hand.', 'error');
        }
    };

    const adminCount = users.filter(x => x.role === 'admin').length;
    /** Null when there is nothing to offer: your own account, or the owner's. */
    const userActions = (u: UserType): UserActions | null => {
        if (u.id === currentUser?.id) return null;
        const protection = accountProtection({ role: u.role, isOwner: u.is_owner === true }, adminCount);
        const actions = { canReset: !u.is_owner, canDelete: !protection, protection };
        return actions.canReset || actions.canDelete ? actions : null;
    };

    const copyInviteLink = (token: string) => {
        const url = `${window.location.origin}/invite/${token}`;
        navigator.clipboard.writeText(url);
        setCopiedToken(token);
        setInviteUrls(prev => ({ ...prev, [token]: url }));
        setTimeout(() => setCopiedToken(''), 2000);
    };

    return (
        <div className="settings-section mb-8">
            <div className="settings-section-header mb-6">
                <h3 className="text-xl font-bold text-[var(--color-text-primary)]">User Management</h3>
            </div>
    
            <div className="flex gap-2 mb-6 border-b border-[var(--glass-border)] pb-4">
                <button 
                    onClick={() => setAdminTab('users')}
                    className={`btn-tab ${adminTab === 'users' ? 'active' : ''}`}
                >
                    <User size={16} className="inline mr-1 relative -top-[1px]" />
                    Users ({users.length})
                </button>
                <button 
                    onClick={() => setAdminTab('invites')}
                    className={`btn-tab ${adminTab === 'invites' ? 'active' : ''}`}
                >
                    <Link size={16} className="inline mr-1 relative -top-[1px]" />
                    Invites ({invites.length})
                </button>
            </div>
    
            {adminTab === 'users' && (
                <div className="space-y-4">
                    <div className="flex justify-between items-center">
                        <p className="text-sm text-[var(--color-text-muted)]">Active accounts on this server.</p>
                        <button 
                            onClick={() => setShowCreateUser(!showCreateUser)}
                            className="btn btn-sm btn-primary"
                        >
                            <Plus size={14} className="mr-1 inline" /> New User
                        </button>
                    </div>
    
                    {showCreateUser && (
                        <div className="bg-[var(--color-surface)] rounded-xl p-4 shadow-sm">
                            <h4 className="font-medium text-[var(--color-text-primary)] mb-3 text-sm">Create New User Account</h4>
                            <form onSubmit={handleCreateUser} className="space-y-3">
                                {createError && <div className="text-xs text-red-400 bg-red-400/10 p-2 rounded">{createError}</div>}
                                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                                    <input 
                                        type="text" 
                                        placeholder="Username" 
                                        required
                                        value={newUsername}
                                        onChange={e => setNewUsername(e.target.value)}
                                        className="w-full bg-background border border-[var(--glass-border)] rounded-lg px-3 py-2 text-sm text-[var(--color-text-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]"
                                    />
                                    <input 
                                        type="password" 
                                        placeholder="Password" 
                                        required
                                        value={newPassword}
                                        onChange={e => setNewPassword(e.target.value)}
                                        className="w-full bg-background border border-[var(--glass-border)] rounded-lg px-3 py-2 text-sm text-[var(--color-text-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]"
                                    />
                                    <select 
                                        value={newRole}
                                        onChange={e => setNewRole(e.target.value)}
                                        className="w-full bg-background border border-[var(--glass-border)] rounded-lg px-3 py-2 text-sm text-[var(--color-text-primary)]"
                                    >
                                        <option value="user">User</option>
                                        <option value="admin">Admin</option>
                                    </select>
                                </div>
                                <div className="flex justify-end gap-2 pt-1">
                                    <button type="button" onClick={() => setShowCreateUser(false)} className="btn btn-sm btn-ghost">Cancel</button>
                                    <button type="submit" className="btn btn-sm btn-primary">Create Account</button>
                                </div>
                            </form>
                        </div>
                    )}
    
                    <div className="bg-[var(--color-surface)] rounded-xl overflow-hidden">
                        <table className="w-full text-left text-sm">
                            <thead className="bg-[var(--glass-bg)] border-b border-[var(--glass-border)]">
                                <tr>
                                    <th className="px-4 py-3 font-medium text-[var(--color-text-secondary)]">User</th>
                                    <th className="px-4 py-3 font-medium text-[var(--color-text-secondary)]">Role</th>
                                    <th className="px-4 py-3 font-medium text-[var(--color-text-secondary)] hidden md:table-cell">Created</th>
                                    <th className="px-4 py-3 font-medium text-[var(--color-text-secondary)] hidden md:table-cell">Last Login</th>
                                    <th className="px-4 py-3"></th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-[var(--glass-border)]">
                                {users.map(u => {
                                    const actions = userActions(u);
                                    return (
                                        <UserRow
                                            key={u.id}
                                            user={u}
                                            actions={actions}
                                            menuOpen={userMenu?.user.id === u.id}
                                            onOpenMenu={(anchor, position) => {
                                                if (!actions) return;
                                                userMenuAnchor.current = anchor;
                                                setUserMenu(open => (open?.user.id === u.id && !position ? null : { user: u, actions, position }));
                                            }}
                                        />
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
    
            {adminTab === 'invites' && (
                <div className="space-y-4">
                    <div className="flex justify-between items-center">
                        <p className="text-sm text-[var(--color-text-muted)]">Generate magic links to let friends create accounts.</p>
                        <button onClick={handleCreateInvite} className="btn btn-sm btn-primary">
                            <Plus size={14} className="mr-1 inline" /> Generate Link
                        </button>
                    </div>
    
                    {invites.length === 0 ? (
                        <div className="p-8 text-center border border-dashed border-[var(--glass-border)] rounded-xl text-sm text-[var(--color-text-muted)]">
                            No active invitations.
                        </div>
                    ) : (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            {invites.map(inv => {
                                // expires_at is epoch ms (normalized in the DB
                                // layer). Comparing the raw column — a Date that
                                // JSON-serializes to an ISO string — against
                                // Date.now() is always false, so an expired
                                // invite rendered as "Active" forever.
                                const expiresAt = inv.expires_at == null ? null : Number(inv.expires_at);
                                const isExpired = expiresAt !== null && Number.isFinite(expiresAt) && expiresAt < Date.now();
                                const isUsedUp = inv.uses >= inv.max_uses;
                                const invalid = isExpired || isUsedUp;
                                
                                return (
                                    <div key={inv.token} className={`bg-[var(--color-surface)] rounded-xl p-4 ${invalid ? 'opacity-60' : ''}`}>
                                        <div className="flex justify-between mb-3">
                                            <span className={`text-xs font-medium px-2 py-0.5 rounded ${invalid ? 'bg-red-500/10 text-red-500' : 'bg-green-500/10 text-green-500'}`}>
                                                {isExpired ? 'Expired' : isUsedUp ? 'Used up' : 'Active'}
                                            </span>
                                            <button onClick={() => revokeInvite(inv.token)} className="text-[var(--color-text-muted)] hover:text-red-400">
                                                <Trash2 size={14} />
                                            </button>
                                        </div>
                                        
                                        <div className="flex flex-col gap-1.5 mb-4">
                                            <div className="text-xs text-[var(--color-text-secondary)] flex items-center justify-between">
                                                <span>Uses</span>
                                                <span className="font-mono">{inv.uses} / {inv.max_uses}</span>
                                            </div>
                                            <div className="text-xs text-[var(--color-text-secondary)] flex items-center justify-between">
                                                <span>Expires</span>
                                                <span>{expiresAt !== null && Number.isFinite(expiresAt) ? new Date(expiresAt).toLocaleDateString() : 'Never'}</span>
                                            </div>
                                        </div>
                                        
                                        {!invalid && (
                                            <button 
                                                onClick={() => copyInviteLink(inv.token)}
                                                className="w-full btn btn-sm btn-ghost border border-[var(--glass-border)] hover:border-[var(--color-primary)] transition-colors flex justify-center items-center gap-2"
                                            >
                                                {copiedToken === inv.token ? (
                                                    <><Check size={14} className="text-green-500" /> <span className="text-green-500">Copied!</span></>
                                                ) : (
                                                    <><Copy size={14} /> Copy Invite Link</>
                                                )}
                                            </button>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}

            <ContextMenuPortal
                open={!!userMenu}
                onClose={closeUserMenu}
                anchorRef={userMenuAnchor}
                position={userMenu?.position}
                desktopWidth={232}
                desktopHeight={170}
                zIndex={10001}
            >
                {({ isMobile }) => userMenu && (
                    <ContextMenuFrame isMobile={isMobile} widthClassName="w-[232px]">
                        <ContextMenuHeader
                            title={userMenu.user.username}
                            subtitle={userMenu.user.role === 'admin' ? 'Admin' : 'User'}
                        />
                        <ContextMenuList>
                            {userMenu.actions.canReset && (
                                <ContextMenuButton
                                    icon={<KeyRound size={15} />}
                                    label="Reset password"
                                    onClick={() => { setResetTarget(userMenu.user); closeUserMenu(); }}
                                />
                            )}
                            {userMenu.actions.canDelete ? (
                                <>
                                    <ContextMenuDivider />
                                    <ContextMenuButton
                                        icon={<Trash2 size={15} />}
                                        label="Delete user"
                                        onClick={() => { setDeleteTarget(userMenu.user); closeUserMenu(); }}
                                        danger
                                    />
                                </>
                            ) : userMenu.actions.protection && (
                                <p className="px-4 pt-2 pb-1 text-xs text-[var(--color-text-muted)]">
                                    {ACCOUNT_PROTECTION_MESSAGES[userMenu.actions.protection]}
                                </p>
                            )}
                        </ContextMenuList>
                    </ContextMenuFrame>
                )}
            </ContextMenuPortal>

            {deleteTarget && (
                <ConfirmModal
                    title={`Delete ${deleteTarget.username}?`}
                    message={`Their account, playlists and listening history are removed. This can't be undone.`}
                    confirmLabel="Delete user"
                    onConfirm={() => deleteUser(deleteTarget)}
                    onCancel={() => setDeleteTarget(null)}
                />
            )}

            {resetTarget && (
                <ConfirmModal
                    title={`Reset ${resetTarget.username}'s password?`}
                    message={`Aurora makes a new password and shows it to you once. ${resetTarget.username} is signed out on every device and paired app, and chooses their own password at their next sign-in.`}
                    confirmLabel="Reset password"
                    onConfirm={() => resetPassword(resetTarget)}
                    onCancel={() => setResetTarget(null)}
                />
            )}

            {resetResult && (
                <ConfirmModal
                    title={`New password for ${resetResult.username}`}
                    body={
                        <div className="space-y-3">
                            <p className="font-mono text-lg tracking-wide text-[var(--color-text-primary)] bg-[var(--color-surface)] border border-[var(--glass-border)] rounded-xl px-4 py-3 text-center select-all break-all">
                                {resetResult.password}
                            </p>
                            <p>Give it to {resetResult.username}. You won't see it again, and they'll choose their own when they sign in.</p>
                        </div>
                    }
                    wide={false}
                    confirmTone="primary"
                    confirmLabel={passwordCopied ? 'Copied' : 'Copy password'}
                    cancelLabel="Done"
                    onConfirm={copyResetPassword}
                    onCancel={() => setResetResult(null)}
                />
            )}
        </div>
    );
};
