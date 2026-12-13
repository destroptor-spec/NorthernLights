/**
 * Where Aurora's source code lives. Aurora is AGPL-3.0: anyone who runs a
 * modified Aurora for other people over a network must offer them its source
 * (section 13), so a fork that does should point this at its own repository.
 */
export const SOURCE_REPOSITORY_URL = 'https://github.com/destroptor-spec/NorthernLights';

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
