import React from 'react';
import { usePlayerStore } from '../../store';
import { fetchAlbumTracks } from '../../utils/albumTracks';
import { TracksContextMenu } from './TracksContextMenu';

export interface AlbumMenuTarget {
    id: string;
    title: string;
    artist: string;
}

/**
 * An album's menu (AlbumCard's ⋯, right-click, long press; the Hub's album
 * tiles): Play album, Add to queue (all its tracks, behind the ones queued by
 * hand) and Add to playlist. The tracks are read from API v1 when an action
 * is chosen; the menu closes at once and a toast says how it went.
 */
export const AlbumContextMenu: React.FC<{
    album: AlbumMenuTarget;
    position: { x: number; y: number } | null;
    onClose: () => void;
}> = ({ album, position, onClose }) => (
    <TracksContextMenu
        title={album.title}
        subtitle={album.artist}
        loadTracks={() => fetchAlbumTracks(album.id, usePlayerStore.getState().getAuthHeader())}
        source={{ kind: 'album', id: album.id, name: album.title }}
        playLabel="Play Album"
        noun="album"
        position={position}
        onClose={onClose}
    />
);
