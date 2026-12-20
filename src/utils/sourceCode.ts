import { SOURCE_REPOSITORY_URL } from '../../shared/sourceRepository';

export { SOURCE_REPOSITORY_URL };

/**
 * The source of the code this server runs: the exact commit for a container
 * image (built from a pushed commit), else the repository, since a checkout's
 * commit may never have been pushed.
 */
export function sourceCodeUrl(commit: string | null, container: boolean): string {
    return container && commit && /^[0-9a-f]{7,40}$/i.test(commit)
        ? `${SOURCE_REPOSITORY_URL}/tree/${commit}`
        : SOURCE_REPOSITORY_URL;
}
