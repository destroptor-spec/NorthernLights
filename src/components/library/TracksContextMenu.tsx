import React, { useEffect } from 'react';
import { ChevronRight, ListPlus, Play } from 'lucide-react';
import { usePlayerStore, type QueueSource } from '../../store';
import type { TrackInfo } from '../../utils/fileSystem';
import {
    ContextMenuButton,
    ContextMenuDivider,
    ContextMenuFrame,
    ContextMenuHeader,
    ContextMenuList,
    ContextMenuPortal,
} from '../ContextMenu';
import { addablePlaylistItems, FilterableListPanel, useMenuNav } from './TrackContextMenu';

export interface TracksMenuAction {
    icon: React.ReactNode;
    label: string;
    onClick: () => void;
}

export interface TracksMenuProps {
    title: string;
    subtitle?: string;
    /** Its tracks, read only when an action is chosen (an album, an artist), or already at hand. */
    loadTracks: () => Promise<TrackInfo[]> | TrackInfo[];
    /** Where the queue says it plays from. */
    source?: QueueSource | null;
    /** "Play Album", "Play"… */
    playLabel?: string;
    /** What it is, for the messages: "album", "playlist", "mix". */
    noun?: string;
    /** More actions after Add to Queue (Pin, …). */
    extra?: TracksMenuAction[];
    position: { x: number; y: number } | null;
    onClose: () => void;
}

/**
 * The menu of anything that is a set of tracks (an album, a playlist, a mix,
 * an artist): Play, Add to Queue (behind the ones queued by hand) and Add to
 * Playlist, plus any extra actions. The menu closes at once; the tracks are
 * read then, and a toast says how it went.
 */
export const TracksContextMenu: React.FC<TracksMenuProps> = ({
    title, subtitle, loadTracks, source = null, playLabel = 'Play', noun = 'list', extra = [], position, onClose,
}) => {
    const playlists = usePlayerStore((state) => state.playlists);
    const nav = useMenuNav();
    const open = position !== null;
    const playlistItems = addablePlaylistItems(playlists);

    useEffect(() => {
        if (open) nav.reset();
    }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

    const withTracks = (act: (tracks: TrackInfo[]) => Promise<void> | void, failed: string) => {
        onClose();
        void (async () => {
            const { addToast } = usePlayerStore.getState();
            let tracks: TrackInfo[];
            try {
                tracks = await loadTracks();
            } catch {
                addToast(`Couldn't load this ${noun}. Try again.`, 'error');
                return;
            }
            if (tracks.length === 0) {
                addToast(`This ${noun} has no tracks to play.`, 'info');
                return;
            }
            try {
                await act(tracks);
            } catch {
                addToast(failed, 'error');
            }
        })();
    };

    const play = () => withTracks(
        (tracks) => usePlayerStore.getState().setPlaylist(tracks, 0, source),
        `Couldn't play this ${noun}.`,
    );
    const addToQueue = () => withTracks(
        (tracks) => usePlayerStore.getState().addTracksToQueue(tracks, { notify: true, undo: true, message: `Added "${title}" to queue.` }),
        `Couldn't add this ${noun} to the queue.`,
    );
    const addToPlaylist = (playlistId: string, playlistName: string) => withTracks(
        async (tracks) => {
            await usePlayerStore.getState().addTracksToUserPlaylist(playlistId, tracks.map((track) => track.id));
            usePlayerStore.getState().addToast(`Added "${title}" to ${playlistName}.`, 'success');
        },
        `Couldn't add "${title}" to ${playlistName}.`,
    );

    const subPanelOpen = nav.current !== null;

    return (
        <ContextMenuPortal
            open={open}
            onClose={onClose}
            position={position ?? undefined}
            desktopWidth={248}
            desktopHeight={200 + extra.length * 40}
        >
            {({ isMobile }) => (
                // Room for the playlist list when it slides in.
                <ContextMenuFrame isMobile={isMobile} className={subPanelOpen ? 'min-h-[320px]' : ''}>
                    <div
                        style={{
                            transition: 'opacity 0.2s',
                            opacity: subPanelOpen ? 0 : 1,
                            pointerEvents: subPanelOpen ? 'none' : 'auto',
                        }}
                    >
                        <ContextMenuHeader title={title} subtitle={subtitle} />
                        <ContextMenuList>
                            <ContextMenuButton icon={<Play size={15} />} label={playLabel} onClick={play} />
                            <ContextMenuButton icon={<ListPlus size={15} />} label="Add to Queue" onClick={addToQueue} />
                            {extra.map((action) => (
                                <ContextMenuButton
                                    key={action.label}
                                    icon={action.icon}
                                    label={action.label}
                                    onClick={() => { onClose(); action.onClick(); }}
                                />
                            ))}
                            {playlistItems.length > 0 && (
                                <>
                                    <ContextMenuDivider />
                                    <ContextMenuButton
                                        icon={<ListPlus size={15} />}
                                        label="Add to Playlist"
                                        onClick={() => nav.push('playlists')}
                                        trailingIcon={<ChevronRight size={15} />}
                                    />
                                </>
                            )}
                        </ContextMenuList>
                    </div>
                    <FilterableListPanel
                        title="Add to Playlist"
                        placeholder="Filter playlists…"
                        items={playlistItems}
                        onSelect={(id, label) => addToPlaylist(id, label)}
                        onBack={nav.pop}
                        isActive={nav.current === 'playlists'}
                        emptyText="No playlists found"
                    />
                </ContextMenuFrame>
            )}
        </ContextMenuPortal>
    );
};
