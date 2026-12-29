import { fetchAlbumData } from '../utils/externalImagery';
import { useLastSeen } from './useLastSeen';

type AlbumData = Awaited<ReturnType<typeof fetchAlbumData>>;

/** What the providers know about an album: as last seen until they answer. */
export const useAlbumData = (
  albumName: string,
  artistName: string,
  mbAlbumId?: string | null,
  options?: { enabled?: boolean }
) => {
  const asked = options?.enabled !== false && !!albumName && !!artistName;
  const { data, loading } = useLastSeen<AlbumData>(
    asked ? `album-data\n${albumName}\n${artistName}\n${mbAlbumId ?? ''}` : null,
    async () => {
      const answer = await fetchAlbumData(albumName, artistName, mbAlbumId);
      // Also what a failed lookup gives: never kept over a real answer.
      if (Object.keys(answer).length === 0) throw new Error('No album data');
      return answer;
    },
  );
  return {
    description: data?.description, tags: data?.tags, listeners: data?.listeners, playcount: data?.playcount,
    isLoading: loading,
  };
};
